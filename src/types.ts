/**
 * Validation adapter interface for different schema libraries
 * Supports Zod, Valibot, Yup, Joi, and other validation libraries
 */
export interface ValidationAdapter<TSchema = unknown> {
  /**
   * Parse and validate data against the provided schema.
   * Returns `unknown`; callers derive the output type via `InferOutput<TSchema>`.
   * @param schema - The validation schema
   * @param data - Data to validate
   * @returns Validated data (untyped — use InferOutput<TSchema> at call sites)
   * @throws Validation error if data doesn't match schema
   */
  parse(schema: TSchema, data: unknown): unknown;

  /**
   * Async variant used for schemas with async refinements/transforms
   * (for example Zod's `parseAsync`). When present, Prapti prefers this
   * over `parse` so async schemas are supported end-to-end.
   */
  parseAsync?(schema: TSchema, data: unknown): Promise<unknown>;
}

/**
 * Where a validation failure originated.
 */
export type ValidationSource =
  | "request.body"
  | "request.headers"
  | "response.body"
  | "response.headers";

/**
 * Minimal request information attached to validation errors.
 */
export interface PraptiRequestContext {
  url: string;
  method: string;
}

/**
 * When response headers are validated.
 * - `"lazy"` (default): validate on first `validatedHeaders` access, consistent with body validation.
 * - `"eager"`: validate as soon as the response is wrapped, so failures reject `fetch()`.
 */
export type ResponseHeaderValidation = "lazy" | "eager";

/**
 * Serialization adapter for transforming request/response payloads.
 */
export interface SerializationAdapter {
  /** Serialize a payload into a transport-friendly form. */
  stringify(value: unknown): string;
  /** Deserialize a payload from the transport format. */
  parse(value: string): unknown;
  /** Optional content-type check for JSON payloads. */
  isJsonContentType?: (contentType: string | null) => boolean;
  /** Optional FormData handling mode for complex values. */
  formDataValueMode?: "native" | "strict";
}

/**
 * Header validation behavior when a schema is provided.
 */
export type HeaderValidationMode = "preserve" | "strict";

/**
 * Optional configuration for serialization and header validation.
 */
export interface PraptiConfig {
  serializer?: SerializationAdapter;
  headerValidationMode?: HeaderValidationMode;
  /** Response header validation timing. Defaults to `"lazy"`. */
  responseHeaderValidation?: ResponseHeaderValidation;
}

/**
 * Type helper to infer output type from various schema formats.
 *
 * Convention coverage:
 *  - Zod:     schema._output
 *  - Yup:     schema.__outputType (via InferType)
 *  - Valibot: schema["~standard"].types.output  (Standard Schema spec)
 *  - Fallback: unknown
 */
export type InferOutput<T> =
  // Zod: ZodType exposes _output
  T extends { _output: infer U }
    ? U
    // Yup: ObjectSchema exposes __outputType
    : T extends { __outputType: infer U }
    ? U
    // Standard Schema spec (Valibot ≥ 0.31, ArkType, others)
    : T extends { readonly "~standard": { readonly types?: { readonly output?: infer U } } }
    ? U
    // Function-based schemas
    : T extends (...args: any[]) => infer U
    ? U
    // Fallback
    : unknown;

/**
 * Nested validation schema options grouped by HTTP direction
 */
export interface ValidateOptions<
  TRequestBodySchema = unknown,
  TResponseBodySchema = unknown,
  TRequestHeadersSchema = unknown,
  TResponseHeadersSchema = unknown
> {
  /** Schemas applied to the outgoing request */
  request?: {
    /** Schema to validate request body against */
    body?: TRequestBodySchema;
    /** Schema to validate request headers against */
    headers?: TRequestHeadersSchema;
  };
  /** Schemas applied to the incoming response */
  response?: {
    /** Schema to validate response body against */
    body?: TResponseBodySchema;
    /** Schema to validate response headers against */
    headers?: TResponseHeadersSchema;
  };
}

/**
 * Extended fetch options with optional validation schemas.
 * Maintains compatibility with native RequestInit while adding validation
 * via the `validate` block.
 */
export interface PraptiOptions<
  TRequestBodySchema = unknown,
  TResponseBodySchema = unknown,
  TRequestHeadersSchema = unknown,
  TResponseHeadersSchema = unknown
> extends Omit<RequestInit, "body" | "headers"> {
  /** Request body — accepts native BodyInit types or a plain object/array (auto-JSON-stringified) */
  body?: BodyInit | null | Record<string, unknown> | unknown[];
  /** Request headers - can be HeadersInit or plain object */
  headers?: HeadersInit | Record<string, unknown>;
  /** All schema validation options, grouped by direction */
  validate?: ValidateOptions<
    TRequestBodySchema,
    TResponseBodySchema,
    TRequestHeadersSchema,
    TResponseHeadersSchema
  >;
}
