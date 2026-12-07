import type {
  ValidationAdapter,
  InferOutput,
  SerializationAdapter,
  PraptiRequestContext,
  ResponseHeaderValidation,
} from "./types";
import { PraptiValidationError } from "./errors";
import {
  formDataToObject,
  objectToFormData,
  objectToUrlSearchParams,
  urlSearchParamsToObject,
} from "./body-helpers";

const defaultSerializer: SerializationAdapter = {
  stringify: (value: unknown) => JSON.stringify(value),
  parse: (value: string) => JSON.parse(value),
};

/**
 * Enhanced Response class with validation-aware methods.
 *
 * Extends native `Response` and preserves `url`, `redirected`, and `type`
 * (which the `Response` constructor cannot carry over) so it stays a
 * drop-in replacement. The underlying body is adopted directly instead of
 * cloned, avoiding a teed stream and its buffering overhead.
 */
export class ValidatedResponse<
  T = unknown,
  THeadersSchema = never,
  TSchema = unknown
> extends Response {
  private validatedHeadersCache:
    | InferOutput<THeadersSchema>
    | Record<string, string>
    | undefined = undefined;
  private hasValidatedHeaders = false;

  private readonly responseUrl: string;
  private readonly responseRedirected: boolean;
  private readonly responseType: ResponseType;
  private readonly request: PraptiRequestContext;
  private readonly headerValidation: ResponseHeaderValidation;

  constructor(
    response: Response,
    private adapter: ValidationAdapter<TSchema>,
    private responseSchema?: TSchema,
    private responseHeadersSchema?: THeadersSchema,
    private serializer: SerializationAdapter = defaultSerializer,
    request: PraptiRequestContext = { url: "", method: "GET" },
    headerValidation: ResponseHeaderValidation = "lazy"
  ) {
    const body = response.bodyUsed ? null : response.body;
    super(body, response);
    Object.setPrototypeOf(this, ValidatedResponse.prototype);

    this.responseUrl = response.url;
    this.responseRedirected = response.redirected;
    this.responseType = response.type;
    this.request = request;
    this.headerValidation = headerValidation;

    if (this.responseHeadersSchema && this.headerValidation === "eager") {
      this.validateResponseHeaders();
    }
  }

  /** Original response URL, preserved from the wrapped response. */
  override get url(): string {
    return this.responseUrl;
  }

  /** Original redirect flag, preserved from the wrapped response. */
  override get redirected(): boolean {
    return this.responseRedirected;
  }

  /** Original response type, preserved from the wrapped response. */
  override get type(): ResponseType {
    return this.responseType;
  }

  private validateResponseHeaders(): void {
    if (!this.responseHeadersSchema || this.hasValidatedHeaders) return;

    const headersObj = this.rawHeaders();

    try {
      this.validatedHeadersCache = this.adapter.parse(
        this.responseHeadersSchema as unknown as TSchema,
        headersObj
      ) as InferOutput<THeadersSchema>;
    } catch (cause) {
      throw new PraptiValidationError("response.headers", this.request, cause);
    }

    this.hasValidatedHeaders = true;
  }

  /**
   * Get validated headers as a typed object.
   * Returns the schema-validated result if a response headers schema was provided,
   * otherwise returns a plain lowercase-keyed object of all response headers.
   */
  get validatedHeaders(): [THeadersSchema] extends [never]
    ? Record<string, string>
    : InferOutput<THeadersSchema> {
    type R = [THeadersSchema] extends [never]
      ? Record<string, string>
      : InferOutput<THeadersSchema>;

    if (!this.responseHeadersSchema) {
      return this.rawHeaders() as R;
    }

    this.validateResponseHeaders();
    return this.validatedHeadersCache as R;
  }

  /**
   * Get raw response headers as an lowercase-keyed object.
   */
  rawHeaders(): Record<string, string> {
    const headersObj: Record<string, string> = {};
    this.headers.forEach((value, key) => {
      headersObj[key.toLowerCase()] = value;
    });
    return headersObj;
  }

  // -------------------------
  // Response parsing methods
  // -------------------------

  private async parseResponseBody(data: unknown): Promise<T> {
    if (!this.responseSchema) return data as T;

    try {
      const result = this.adapter.parseAsync
        ? await this.adapter.parseAsync(this.responseSchema, data)
        : await this.adapter.parse(this.responseSchema, data);
      return result as T;
    } catch (cause) {
      if (cause instanceof PraptiValidationError) throw cause;
      throw new PraptiValidationError("response.body", this.request, cause);
    }
  }

  /**
   * Parse JSON response and validate with schema if provided
   * @returns Promise resolving to validated JSON data
   */
  async json(): Promise<T> {
    const text = await super.text();
    const data = this.serializer.parse(text);
    return this.parseResponseBody(data);
  }

  /**
   * Get raw text response - no schema validation applied.
   * Text is a raw byte representation; use json() for structured validation.
   * @returns Promise resolving to the raw response text
   */
  async text(): Promise<string> {
    return super.text();
  }

  /**
   * Get blob response - no validation as it's binary data
   * @returns Promise resolving to Blob
   */
  async blob(): Promise<Blob> {
    return super.blob();
  }

  /**
   * Get array buffer response - no validation as it's binary data
   * @returns Promise resolving to ArrayBuffer
   */
  async arrayBuffer(): Promise<ArrayBuffer> {
    return super.arrayBuffer();
  }

  /**
   * Parse form data response and validate with schema if provided
   * Note: Validation converts FormData to plain object for schema checking
   * @returns Promise resolving to FormData
   */
  async formData(): Promise<FormData> {
    const formData = await super.formData();
    if (!this.responseSchema) return formData;

    // Convert FormData to plain object for validation
    const obj = formDataToObject(formData);

    // Validate the object against schema
    const validatedData = await this.parseResponseBody(obj);

    // If validation changes data, create new FormData with validated values
    if (validatedData && typeof validatedData === "object") {
      return objectToFormData(
        validatedData as Record<string, unknown>,
        this.serializer.formDataValueMode ?? "native"
      );
    }

    // If schema returns non-object (e.g. primitive), we can't represent it as FormData.
    // It's likely a schema mismatch or transformation to non-FormData structure.
    // Throwing error is safer than returning unvalidated original data.
    throw new Error(
      "Schema validation result is not an object, cannot be converted to FormData"
    );
  }

  /**
   * Parse URLSearchParams response and validate with schema if provided
   * @returns Promise resolving to URLSearchParams
   */
  async urlSearchParams(): Promise<URLSearchParams> {
    const text = await super.text();
    const params = new URLSearchParams(text);
    if (!this.responseSchema) return params;

    // Convert URLSearchParams to plain object for validation
    const obj = urlSearchParamsToObject(params);

    // Validate the object against schema
    const validatedData = await this.parseResponseBody(obj);

    // If validation changes data, create new URLSearchParams with validated values
    if (validatedData && typeof validatedData === "object") {
      return objectToUrlSearchParams(validatedData as Record<string, unknown>);
    }

    // Same as formData, must return object to be representable as URLSearchParams.
    throw new Error(
      "Schema validation result is not an object, cannot be converted to URLSearchParams"
    );
  }
}
