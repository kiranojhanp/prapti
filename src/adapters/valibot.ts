import type { ValidationAdapter } from "../types";

// Standard Schema spec (https://github.com/standard-schema/standard-schema)
type ValibotIssue = { message?: string };
type ValibotResult<O> = { value: O } | { issues: ArrayLike<ValibotIssue> };
type ValibotSchema<O = unknown> = {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: "valibot";
    readonly validate: (value: unknown) => ValibotResult<O> | Promise<ValibotResult<O>>;
    readonly types?: { readonly input?: unknown; readonly output?: O };
  };
};

/**
 * Structured error preserving Valibot's issues (instead of flattening them
 * into a message string). Exposed as `cause` on `PraptiValidationError`.
 */
export class ValibotValidationError extends Error {
  readonly issues: ArrayLike<ValibotIssue>;

  constructor(issues: ArrayLike<ValibotIssue>) {
    const message = Array.from(issues)
      .map((issue) => issue?.message ?? "Unknown issue")
      .join("; ");
    super(`Valibot validation failed: ${message}`);
    this.name = "ValibotValidationError";
    this.issues = issues;
  }
}

function unwrap<O>(result: ValibotResult<O>): O {
  if ("issues" in result) {
    throw new ValibotValidationError(result.issues);
  }
  return result.value;
}

/**
 * Adapter for Valibot (https://valibot.dev).
 * Import directly for tree-shaking: import { valibotAdapter } from "prapti/adapters/valibot"
 */
export const valibotAdapter: ValidationAdapter<ValibotSchema> = {
  parse: <O>(schema: ValibotSchema<O>, data: unknown): O => {
    const result = schema["~standard"].validate(data);
    if (result instanceof Promise) {
      throw new Error(
        "Valibot returned an async result. Prapti uses parseAsync automatically when available — this sync path is only hit for synchronous header validation."
      );
    }
    return unwrap(result);
  },
  parseAsync: async <O>(
    schema: ValibotSchema<O>,
    data: unknown
  ): Promise<O> => unwrap(await schema["~standard"].validate(data)),
};
