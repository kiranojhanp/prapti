import type { PraptiRequestContext, ValidationSource } from "./types";

/**
 * Unified error raised when a schema rejects request or response data.
 *
 * The original library error (e.g. `ZodError`, `ValibotValidationError`) is
 * preserved as `cause`, so consumers can still inspect structured issues.
 */
export class PraptiValidationError extends Error {
  /** Which part of the exchange failed validation. */
  readonly source: ValidationSource;
  /** Request URL that produced the failure. */
  readonly url: string;
  /** Request method that produced the failure. */
  readonly method: string;
  /** The original error thrown by the validation adapter. */
  override readonly cause: unknown;

  constructor(
    source: ValidationSource,
    request: PraptiRequestContext,
    cause: unknown
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(
      `Prapti validation failed for ${source} (${request.method} ${request.url}): ${detail}`
    );
    this.name = "PraptiValidationError";
    this.source = source;
    this.url = request.url;
    this.method = request.method;
    this.cause = cause;
  }
}
