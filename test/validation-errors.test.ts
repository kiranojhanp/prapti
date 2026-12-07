import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { z } from "zod";
import * as v from "valibot";
import {
  Prapti,
  PraptiValidationError,
  ValibotValidationError,
  prapti,
} from "../src/index";
import { zodAdapter } from "../src/adapters/zod";
import { valibotAdapter } from "../src/adapters/valibot";
import { createFetchMock } from "./helpers/fetch-mock";

const fetchMock = createFetchMock();

function makeResponse(
  body: BodyInit | null = null,
  init: ResponseInit & {
    url?: string;
    redirected?: boolean;
    type?: ResponseType;
  } = {}
): Response {
  const { url, redirected, type, ...responseInit } = init;
  const response = new Response(body, { status: 200, ...responseInit });
  Object.defineProperties(response, {
    url: { value: url ?? "https://example.com/", configurable: true },
    redirected: { value: redirected ?? false, configurable: true },
    type: { value: type ?? "basic", configurable: true },
  });
  return response;
}

const jsonResponse = (payload: unknown) =>
  makeResponse(JSON.stringify(payload), {
    headers: { "Content-Type": "application/json" },
  });

beforeEach(() => {
  fetchMock.reset();
});

afterEach(() => {
  fetchMock.restore();
});

describe("destructured fetch", () => {
  test("works when the fetch method is destructured from the instance", async () => {
    fetchMock.useMockFetch(() => jsonResponse({ id: 1 }));
    const { fetch } = prapti(zodAdapter);

    const response = await fetch("https://example.com/users/1", {
      validate: { response: { body: z.object({ id: z.number() }) } },
    });

    expect(await response.json()).toEqual({ id: 1 });
  });
});

describe("response parity", () => {
  test("preserves url, redirected, and type", async () => {
    fetchMock.useMockFetch(() =>
      makeResponse("{}", {
        url: "https://example.com/redirected",
        redirected: true,
        type: "cors",
      })
    );
    const p = new Prapti(zodAdapter);

    const response = await p.fetch("https://example.com/redirected", {
      validate: { response: { body: z.object({}) } },
    });

    expect(response.url).toBe("https://example.com/redirected");
    expect(response.redirected).toBe(true);
    expect(response.type).toBe("cors");
  });

  test("validatedHeaders without a schema returns lowercase headers", async () => {
    fetchMock.useMockFetch(() =>
      makeResponse(null, {
        headers: { "X-Foo": "bar", "Content-Type": "application/json" },
      })
    );
    const p = new Prapti(zodAdapter);

    const response = await p.fetch("https://example.com/");
    expect(response.validatedHeaders["x-foo"]).toBe("bar");
    expect(response.validatedHeaders["content-type"]).toContain("json");
  });
});

describe("structured validation errors", () => {
  test("wraps request body failures with source and cause", async () => {
    fetchMock.useMockFetch(() => jsonResponse({}));
    const p = new Prapti(zodAdapter);

    const error = await p
      .fetch("https://example.com/users", {
        method: "POST",
        body: { name: 123 },
        validate: { request: { body: z.object({ name: z.string() }) } },
      })
      .catch((cause) => cause);

    expect(error).toBeInstanceOf(PraptiValidationError);
    expect(error.source).toBe("request.body");
    expect(error.method).toBe("POST");
    expect(error.url).toBe("https://example.com/users");
    expect(error.cause).toBeInstanceOf(z.ZodError);
    expect(error.message).toContain("request.body");
    // Validation failed before the network call
    expect(fetchMock.getCaptured().capturedInit).toBeUndefined();
  });

  test("wraps request header failures", async () => {
    fetchMock.useMockFetch(() => jsonResponse({}));
    const p = new Prapti(zodAdapter);

    const error = await p
      .fetch("https://example.com/", {
        headers: { "x-token": "short" },
        validate: {
          request: { headers: z.object({ "x-token": z.string().min(10) }) },
        },
      })
      .catch((cause) => cause);

    expect(error).toBeInstanceOf(PraptiValidationError);
    expect(error.source).toBe("request.headers");
    expect(error.cause).toBeInstanceOf(z.ZodError);
  });

  test("wraps response body failures", async () => {
    fetchMock.useMockFetch(() => jsonResponse({ id: "not-a-number" }));
    const p = new Prapti(zodAdapter);

    const response = await p.fetch("https://example.com/users/1", {
      validate: { response: { body: z.object({ id: z.number() }) } },
    });

    const error = await response.json().catch((cause) => cause);
    expect(error).toBeInstanceOf(PraptiValidationError);
    expect(error.source).toBe("response.body");
    expect(error.cause).toBeInstanceOf(z.ZodError);
  });

  test("wraps response header failures lazily", async () => {
    fetchMock.useMockFetch(() => makeResponse(null, { headers: {} }));
    const p = new Prapti(zodAdapter);

    const response = await p.fetch("https://example.com/", {
      validate: {
        response: { headers: z.object({ "x-request-id": z.string() }) },
      },
    });

    let error: unknown;
    try {
      void response.validatedHeaders;
    } catch (cause) {
      error = cause;
    }

    expect(error).toBeInstanceOf(PraptiValidationError);
    expect((error as PraptiValidationError).source).toBe("response.headers");
    expect((error as PraptiValidationError).cause).toBeInstanceOf(z.ZodError);
  });

  test("preserves structured Valibot issues as cause", async () => {
    fetchMock.useMockFetch(() => jsonResponse({ id: "not-a-number" }));
    const p = new Prapti(valibotAdapter);

    const response = await p.fetch("https://example.com/users/1", {
      validate: {
        response: { body: v.object({ id: v.number() }) },
      },
    });

    const error = await response.json().catch((cause) => cause);
    expect(error).toBeInstanceOf(PraptiValidationError);
    expect(error.cause).toBeInstanceOf(ValibotValidationError);
    expect((error.cause as ValibotValidationError).issues.length).toBeGreaterThan(0);
  });
});

describe("async schemas", () => {
  test("supports async request body schemas", async () => {
    fetchMock.useMockFetch(() => jsonResponse({ ok: true }));
    const p = new Prapti(zodAdapter);
    const schema = z.object({
      name: z.string().refine(async (value) => value.length > 2),
    });

    await p.fetch("https://example.com/users", {
      method: "POST",
      body: { name: "abc" },
      validate: { request: { body: schema } },
    });

    expect(fetchMock.getCaptured().capturedInit?.body).toBe('{"name":"abc"}');
  });

  test("supports async response body schemas", async () => {
    fetchMock.useMockFetch(() => jsonResponse({ id: 1 }));
    const p = new Prapti(zodAdapter);
    const schema = z.object({
      id: z.number().refine(async (value) => value > 0),
    });

    const response = await p.fetch("https://example.com/users/1", {
      validate: { response: { body: schema } },
    });

    expect(await response.json()).toEqual({ id: 1 });
  });
});

describe("content type handling", () => {
  test("sets JSON content type even when request headers are validated", async () => {
    fetchMock.useMockFetch(() => jsonResponse({ ok: true }));
    const p = new Prapti(zodAdapter);

    await p.fetch("https://example.com/", {
      method: "POST",
      body: { name: "prapti" },
      headers: { "x-token": "token-123" },
      validate: {
        request: { headers: z.object({ "x-token": z.string() }) },
      },
    });

    const sentHeaders = new Headers(fetchMock.getCaptured().capturedInit?.headers);
    expect(sentHeaders.get("content-type")).toBe("application/json");
    expect(sentHeaders.get("x-token")).toBe("token-123");
  });
});
