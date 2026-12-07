/**
 * Compile-time assertions (not a runtime test file).
 * `bun test` ignores this file; `bun run typecheck` enforces it.
 */
import { z } from "zod";
import { prapti } from "../src/index";
import { zodAdapter } from "../src/adapters/zod";

async function typeAssertions() {
  const p = prapti(zodAdapter);

  const noSchema = await p.fetch("https://example.com");
  const headers: Record<string, string> = noSchema.validatedHeaders;

  const withHeaders = await p.fetch("https://example.com", {
    validate: { response: { headers: z.object({ "x-rate-limit": z.string() }) } },
  });
  const rateLimit: string = withHeaders.validatedHeaders["x-rate-limit"];

  const withBody = await p.fetch("https://example.com", {
    validate: { response: { body: z.object({ id: z.number() }) } },
  });
  const id: number = (await withBody.json()).id;

  const error = new Error("boom");
  const validationError = error as unknown;
  if (validationError instanceof Error) {
    const message: string = validationError.message;
    void message;
  }

  return { headers, rateLimit, id };
}

void typeAssertions;
