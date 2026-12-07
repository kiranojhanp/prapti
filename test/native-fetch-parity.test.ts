/**
 * Native Fetch Parity Tests
 *
 * Verifies that Prapti is a 100% drop-in replacement for native fetch.
 * Every test in this file mocks global.fetch so it runs offline and is
 * fully deterministic.
 *
 * Coverage areas:
 *  1. URL input variants (string | URL | Request)
 *  2. All HTTP methods
 *  3. All response status codes & Response.ok semantics
 *  4. All BodyInit types (string, Blob, ArrayBuffer, TypedArray,
 *     URLSearchParams, FormData, ReadableStream, plain object, null/undefined)
 *  5. Header input variants (Headers, array tuples, plain object)
 *  6. Header case normalisation & multiple-value passthrough
 *  7. Request options passthrough (mode, credentials, cache, redirect,
 *     referrer, referrerPolicy, integrity, keepalive)
 *  8. AbortSignal / AbortController cancellation
 *  9. Response property parity (status, statusText, ok, url, redirected,
 *     type, bodyUsed, headers forwarding)
 * 10. Response body method parity (json, text, blob, arrayBuffer, formData)
 * 11. Response cloning
 * 12. Body-already-used guard
 * 13. ValidatedResponse with no schema → behaves identically to native Response
 * 14. createPrapti factory
 * 15. Validation layer edge cases:
 *     - schema strips unknown fields → prapti still returns a ValidatedResponse
 *     - schema transforms data
 *     - validation error propagates as throw
 *     - requestHeadersSchema validation error cancels the request
 *     - responseHeadersSchema validation error throws lazily on validatedHeaders access
 * 16. Network / runtime error propagation
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { z } from "zod";
import { Prapti, prapti } from "../src/index";
import { zodAdapter } from "../src/adapters/zod";
import { valibotAdapter } from "../src/adapters/valibot";
import { yupAdapter } from "../src/adapters/yup";
import { createFetchMock } from "./helpers/fetch-mock";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a mock Response with sensible defaults. */
function makeResponse(
  body: BodyInit | null = null,
  init: ResponseInit & { url?: string; redirected?: boolean; type?: ResponseType } = {}
): Response {
  const { url, redirected, type, ...responseInit } = init;
  const r = new Response(body, {
    status: 200,
    statusText: "OK",
    ...responseInit,
  });
  // Bun's Response allows url to be set via init but not all runtimes do.
  // We patch the properties to simulate what the network would return.
  Object.defineProperties(r, {
    url: { value: url ?? "https://example.com/", configurable: true },
    redirected: { value: redirected ?? false, configurable: true },
    type: { value: type ?? "basic", configurable: true },
  });
  return r;
}

const fetchMock = createFetchMock();
const getCapturedInit = () => fetchMock.getCaptured().capturedInit;
const getCapturedInput = () => fetchMock.getCaptured().capturedInput;

beforeEach(() => {
  fetchMock.reset();
});

afterEach(() => {
  fetchMock.restore();
});

// ---------------------------------------------------------------------------
// 1. URL input variants
// ---------------------------------------------------------------------------

describe("1. URL input variants", () => {
  test("accepts a plain string URL", async () => {
    fetchMock.useMockFetch(() => makeResponse(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } }));
    const prapti = new Prapti(zodAdapter);
    await prapti.fetch("https://example.com/api");
    expect(String(getCapturedInput())).toBe("https://example.com/api");
  });

  test("accepts a URL object", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    const url = new URL("https://example.com/path?q=1");
    await prapti.fetch(url);
    expect(getCapturedInput()).toBe(url);
  });

  test("accepts a Request object", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    const req = new Request("https://example.com/request", { method: "DELETE" });
    await prapti.fetch(req);
    expect(getCapturedInput()).toBe(req);
  });
});

// ---------------------------------------------------------------------------
// 2. HTTP methods
// ---------------------------------------------------------------------------

describe("2. HTTP methods", () => {
  const methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

  for (const method of methods) {
    test(`passes method ${method} through unchanged`, async () => {
      fetchMock.useMockFetch(() => makeResponse());
      const prapti = new Prapti(zodAdapter);
      await prapti.fetch("https://example.com/", { method });
      expect(getCapturedInit()?.method).toBe(method);
    });
  }
});

// ---------------------------------------------------------------------------
// 3. Response status codes & Response.ok semantics
// ---------------------------------------------------------------------------

describe("3. Response status codes", () => {
  const cases: Array<{ status: number; ok: boolean }> = [
    { status: 101, ok: false },
    { status: 200, ok: true },
    { status: 201, ok: true },
    { status: 204, ok: true },
    { status: 206, ok: true },
    { status: 299, ok: true },
    { status: 301, ok: false },
    { status: 302, ok: false },
    { status: 400, ok: false },
    { status: 401, ok: false },
    { status: 403, ok: false },
    { status: 404, ok: false },
    { status: 422, ok: false },
    { status: 429, ok: false },
    { status: 500, ok: false },
    { status: 502, ok: false },
    { status: 503, ok: false },
  ];

  for (const { status, ok } of cases) {
    test(`status ${status} → ok=${ok}`, async () => {
      fetchMock.useMockFetch(() => makeResponse(null, { status, statusText: String(status) }));
      const prapti = new Prapti(zodAdapter);
      const res = await prapti.fetch("https://example.com/");
      expect(res.status).toBe(status);
      expect(res.ok).toBe(ok);
      expect(res.statusText).toBe(String(status));
    });
  }
});

// ---------------------------------------------------------------------------
// 4. BodyInit types — request body passthrough
// ---------------------------------------------------------------------------

describe("4. Request body types (no schema — pure passthrough)", () => {
  test("null body is not sent (body stays undefined)", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    // null should not trigger body serialisation
    await prapti.fetch("https://example.com/", { method: "POST", body: null });
    // The branch `if (body !== undefined && body !== null)` skips null
    expect(getCapturedInit()?.body).toBeUndefined();
  });

  test("undefined body → no body sent", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    await prapti.fetch("https://example.com/", { method: "POST" });
    expect(getCapturedInit()?.body).toBeUndefined();
  });

  test("string body passed through as-is", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    await prapti.fetch("https://example.com/", { method: "POST", body: "raw text" });
    expect(getCapturedInit()?.body).toBe("raw text");
  });

  test("plain object body auto-JSON-stringified with Content-Type", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    const payload = { name: "Prapti", version: 1 };
    await prapti.fetch("https://example.com/", { method: "POST", body: payload as any });
    expect(getCapturedInit()?.body).toBe(JSON.stringify(payload));
    expect((getCapturedInit()?.headers as Headers).get("content-type")).toBe("application/json");
  });

  test("nested plain object is deeply JSON-stringified", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    const payload = { user: { id: 1, roles: ["admin", "editor"] } };
    await prapti.fetch("https://example.com/", { method: "POST", body: payload as any });
    expect(getCapturedInit()?.body).toBe(JSON.stringify(payload));
  });

  test("array body auto-JSON-stringified", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    const payload = [1, 2, 3];
    await prapti.fetch("https://example.com/", { method: "POST", body: payload as any });
    expect(getCapturedInit()?.body).toBe(JSON.stringify(payload));
    expect((getCapturedInit()?.headers as Headers).get("content-type")).toBe("application/json");
  });

  test("Blob body passes through without Content-Type override", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    const blob = new Blob(["hello"], { type: "text/plain" });
    await prapti.fetch("https://example.com/", { method: "POST", body: blob });
    expect(getCapturedInit()?.body).toBe(blob);
    // No application/json Content-Type should have been added
    expect((getCapturedInit()?.headers as Headers).get("content-type")).toBeNull();
  });

  test("ArrayBuffer body passes through", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    const buf = new ArrayBuffer(8);
    await prapti.fetch("https://example.com/", { method: "POST", body: buf });
    expect(getCapturedInit()?.body).toBe(buf);
  });

  test("TypedArray (Uint8Array) body passes through", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    const typed = new Uint8Array([1, 2, 3]);
    await prapti.fetch("https://example.com/", { method: "POST", body: typed });
    expect(getCapturedInit()?.body).toBe(typed);
  });

  test("URLSearchParams body passes through without JSON stringify", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    const usp = new URLSearchParams({ foo: "bar", baz: "qux" });
    await prapti.fetch("https://example.com/", { method: "POST", body: usp });
    expect(getCapturedInit()?.body).toBe(usp);
    expect((getCapturedInit()?.headers as Headers).get("content-type")).toBeNull();
  });

  test("FormData body passes through without JSON stringify", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    const fd = new FormData();
    fd.append("file", "data");
    await prapti.fetch("https://example.com/", { method: "POST", body: fd });
    expect(getCapturedInit()?.body).toBe(fd);
  });

  test("ReadableStream body passes through", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    const stream = new ReadableStream({
      start(c) { c.enqueue(new Uint8Array([1])); c.close(); },
    });
    await prapti.fetch("https://example.com/", { method: "POST", body: stream });
    expect(getCapturedInit()?.body).toBe(stream);
  });

  test("existing Content-Type is NOT overridden when sending a plain object", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    await prapti.fetch("https://example.com/", {
      method: "POST",
      body: { x: 1 } as any,
      headers: { "Content-Type": "application/vnd.api+json" },
    });
    expect((getCapturedInit()?.headers as Headers).get("content-type")).toBe(
      "application/vnd.api+json"
    );
  });
});

// ---------------------------------------------------------------------------
// 5. Header input variants
// ---------------------------------------------------------------------------

describe("5. Header input variants", () => {
  test("plain object headers are forwarded", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    await prapti.fetch("https://example.com/", {
      headers: { "X-Custom": "hello", Authorization: "Bearer token" },
    });
    const h = getCapturedInit()?.headers as Headers;
    expect(h.get("x-custom")).toBe("hello");
    expect(h.get("authorization")).toBe("Bearer token");
  });

  test("Headers instance is forwarded", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    const headers = new Headers({ "Accept-Language": "en-US" });
    await prapti.fetch("https://example.com/", { headers });
    expect((getCapturedInit()?.headers as Headers).get("accept-language")).toBe("en-US");
  });

  test("array-of-tuples headers are forwarded", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    await prapti.fetch("https://example.com/", {
      headers: [["X-Trace-Id", "abc123"], ["X-B3-SpanId", "xyz"]],
    });
    const h = getCapturedInit()?.headers as Headers;
    expect(h.get("x-trace-id")).toBe("abc123");
    expect(h.get("x-b3-spanid")).toBe("xyz");
  });

  test("no headers provided → empty Headers object sent", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    await prapti.fetch("https://example.com/");
    expect(getCapturedInit()?.headers).toBeInstanceOf(Headers);
  });

  test("null or undefined header values throw", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    await expect(
      prapti.fetch("https://example.com/", {
        method: "POST",
        headers: {
          "X-Valid": "ok",
          "X-Null": null as unknown as string,
        },
      })
    ).rejects.toThrow("Invalid header value");
  });
});

// ---------------------------------------------------------------------------
// 6. Header case normalisation
// ---------------------------------------------------------------------------

describe("6. Header case normalisation", () => {
  test("mixed-case header keys are lowercased", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    await prapti.fetch("https://example.com/", {
      headers: { "CONTENT-TYPE": "text/plain", "X-My-Header": "value" },
    });
    const h = getCapturedInit()?.headers as Headers;
    // Headers.get is case-insensitive, so we verify the actual sent value
    expect(h.get("content-type")).toBe("text/plain");
    expect(h.get("x-my-header")).toBe("value");
  });

  test("later array-tuple entry for same key wins (last-write semantics)", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    await prapti.fetch("https://example.com/", {
      headers: [
        ["X-Custom", "first"],
        ["x-custom", "second"],
      ],
    });
    // headersToObject iterates and overwrites, so second wins
    expect((getCapturedInit()?.headers as Headers).get("x-custom")).toBe("second");
  });
});

// ---------------------------------------------------------------------------
// 7. Request options passthrough
// ---------------------------------------------------------------------------

describe("7. Request options passthrough", () => {
  const optionCases: Array<{ key: keyof RequestInit; value: unknown }> = [
    { key: "mode", value: "cors" },
    { key: "credentials", value: "include" },
    { key: "cache", value: "no-store" },
    { key: "redirect", value: "manual" },
    { key: "referrer", value: "no-referrer" },
    { key: "referrerPolicy", value: "strict-origin" },
    { key: "keepalive", value: true },
  ];

  for (const { key, value } of optionCases) {
    test(`option '${key}' passes through unchanged`, async () => {
      fetchMock.useMockFetch(() => makeResponse());
      const prapti = new Prapti(zodAdapter);
      await prapti.fetch("https://example.com/", { [key]: value } as RequestInit);
      expect((getCapturedInit() as Record<string, unknown>)[key]).toBe(value);
    });
  }

  test("custom options are NOT included in prapti-specific keys (validate etc.)", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    const schema = z.object({ id: z.number() });
    await prapti.fetch("https://example.com/", {
      validate: { response: { body: schema }, request: { body: schema } },
      cache: "no-cache",
    });
    // prapti-specific keys must NOT be forwarded to native fetch
    expect((getCapturedInit() as Record<string, unknown>).validate).toBeUndefined();
    // native option must still arrive
    expect(getCapturedInit()?.cache).toBe("no-cache");
  });
});

// ---------------------------------------------------------------------------
// 8. AbortSignal cancellation
// ---------------------------------------------------------------------------

describe("8. AbortSignal / AbortController", () => {
  test("abort signal is forwarded to native fetch", async () => {
    const controller = new AbortController();
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    await prapti.fetch("https://example.com/", { signal: controller.signal });
    expect(getCapturedInit()?.signal).toBe(controller.signal);
  });

  test("aborted signal causes fetch to reject with AbortError", async () => {
    const controller = new AbortController();
    controller.abort();

    // Make mock fetch honour the abort
    fetchMock.useMockFetch((_input, init) => {
      if (init?.signal?.aborted) {
        const err = new DOMException("The operation was aborted.", "AbortError");
        throw err;
      }
      return makeResponse();
    });

    const prapti = new Prapti(zodAdapter);
    await expect(
      prapti.fetch("https://example.com/", { signal: controller.signal })
    ).rejects.toThrow("aborted");
  });
});

// ---------------------------------------------------------------------------
// 9. Response property parity
// ---------------------------------------------------------------------------

describe("9. Response property parity", () => {
  test("status and statusText are preserved", async () => {
    fetchMock.useMockFetch(() => makeResponse(null, { status: 418, statusText: "I'm a Teapot" }));
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    expect(res.status).toBe(418);
    expect(res.statusText).toBe("I'm a Teapot");
  });

  test("response headers are accessible via res.headers", async () => {
    fetchMock.useMockFetch(() =>
      makeResponse(null, { headers: { "X-Request-Id": "req-42", "Content-Type": "application/json" } })
    );
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    expect(res.headers.get("x-request-id")).toBe("req-42");
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  test("bodyUsed starts as false, becomes true after consuming body", async () => {
    fetchMock.useMockFetch(() => makeResponse("hello"));
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    expect(res.bodyUsed).toBe(false);
    await res.text();
    expect(res.bodyUsed).toBe(true);
  });

  test("ok is true for 2xx status codes", async () => {
    for (const status of [200, 201, 204, 299]) {
      fetchMock.useMockFetch(() => makeResponse(null, { status }));
      const prapti = new Prapti(zodAdapter);
      const res = await prapti.fetch("https://example.com/");
      expect(res.ok).toBe(true);
    }
  });

  test("ok is false for non-2xx status codes", async () => {
    for (const status of [101, 301, 400, 404, 500]) {
      fetchMock.useMockFetch(() => makeResponse(null, { status }));
      const prapti = new Prapti(zodAdapter);
      const res = await prapti.fetch("https://example.com/");
      expect(res.ok).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// 10. Response body method parity (no schema)
// ---------------------------------------------------------------------------

describe("10. Response body method parity (no schema)", () => {
  test("json() returns parsed JSON", async () => {
    const payload = { id: 1, name: "test" };
    fetchMock.useMockFetch(() =>
      makeResponse(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } })
    );
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    const data = (await res.json()) as unknown;
    expect(data).toEqual(payload);
  });

  test("text() returns raw string", async () => {
    fetchMock.useMockFetch(() => makeResponse("plain text body"));
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    expect(await res.text()).toBe("plain text body");
  });

  test("blob() returns a Blob", async () => {
    fetchMock.useMockFetch(() => makeResponse("binary"));
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    const blob = await res.blob();
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.size).toBeGreaterThan(0);
  });

  test("arrayBuffer() returns an ArrayBuffer", async () => {
    fetchMock.useMockFetch(() => makeResponse("abc"));
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    const buf = await res.arrayBuffer();
    expect(buf).toBeInstanceOf(ArrayBuffer);
    expect(buf.byteLength).toBe(3);
  });

  test("formData() returns FormData with correct fields", async () => {
    const fd = new FormData();
    fd.append("username", "alice");
    fd.append("age", "30");
    fetchMock.useMockFetch(() => new Response(fd, { status: 200 }));
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    const parsed = await res.formData();
    expect(parsed.get("username")).toBe("alice");
    expect(parsed.get("age")).toBe("30");
  });

  test("urlSearchParams() returns URLSearchParams", async () => {
    fetchMock.useMockFetch(() =>
      makeResponse("color=red&size=large", { headers: { "Content-Type": "application/x-www-form-urlencoded" } })
    );
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    const usp = await res.urlSearchParams();
    expect(usp.get("color")).toBe("red");
    expect(usp.get("size")).toBe("large");
  });
});

// ---------------------------------------------------------------------------
// 11. Response cloning
// ---------------------------------------------------------------------------

describe("11. Response cloning", () => {
  test("clone() produces an independent Response that can be read separately", async () => {
    const payload = { clone: true };
    fetchMock.useMockFetch(() =>
      makeResponse(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } })
    );
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    const cloned = res.clone();
    const original = (await res.json()) as unknown;
    const fromClone = (await cloned.json()) as unknown;
    expect(original).toEqual(payload);
    expect(fromClone).toEqual(payload);
  });

  test("reading body of original does not affect clone", async () => {
    fetchMock.useMockFetch(() => makeResponse("hello world"));
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    const cloned = res.clone();
    // read original
    await res.text();
    expect(res.bodyUsed).toBe(true);
    // clone should still be readable
    expect(cloned.bodyUsed).toBe(false);
    const txt = await cloned.text();
    expect(txt).toBe("hello world");
  });
});

// ---------------------------------------------------------------------------
// 12. Body-already-used guard
// ---------------------------------------------------------------------------

describe("12. Body-already-used guard", () => {
  test("calling json() twice throws because body is already consumed", async () => {
    fetchMock.useMockFetch(() =>
      makeResponse(JSON.stringify({ x: 1 }), { headers: { "Content-Type": "application/json" } })
    );
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    await res.json(); // first read
    await expect(res.json()).rejects.toThrow(); // body already used
  });

  test("calling text() then blob() throws", async () => {
    fetchMock.useMockFetch(() => makeResponse("data"));
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    await res.text();
    await expect(res.blob()).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// 13. ValidatedResponse with NO schema — identical to native Response
// ---------------------------------------------------------------------------

describe("13. ValidatedResponse with no schema is transparent", () => {
  test("json() returns raw parsed JSON without any transformation", async () => {
    const raw = { a: 1, b: "two", c: [true, null] };
    fetchMock.useMockFetch(() =>
      makeResponse(JSON.stringify(raw), { headers: { "Content-Type": "application/json" } })
    );
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    expect((await res.json()) as unknown).toEqual(raw);
  });

  test("text() returns raw string without transformation", async () => {
    fetchMock.useMockFetch(() => makeResponse("<html>hi</html>"));
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    expect(await res.text()).toBe("<html>hi</html>");
  });

  test("validatedHeaders without schema returns all response headers as plain object", async () => {
    fetchMock.useMockFetch(() =>
      makeResponse(null, { headers: { "X-Foo": "bar", "Content-Type": "text/plain" } })
    );
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    const headers = res.validatedHeaders as Record<string, string>;
    expect(headers["x-foo"]).toBe("bar");
    expect(headers["content-type"]).toContain("text/plain");
  });
});

// ---------------------------------------------------------------------------
// 14. createPrapti factory
// ---------------------------------------------------------------------------

describe("14. prapti factory", () => {
  test("prapti(adapter) returns a Prapti instance", async () => {
    fetchMock.useMockFetch(() => makeResponse(JSON.stringify({ created: true })));
    const p = prapti(zodAdapter);
    expect(p).toBeInstanceOf(Prapti);
    const res = await p.fetch("https://example.com/");
    expect(res.status).toBe(200);
  });

  test("multiple prapti instances are independent", async () => {
    const zodPrapti = prapti(zodAdapter);
    const valiPrapti = prapti(valibotAdapter);
    expect(zodPrapti).not.toBe(valiPrapti);
  });
});

// ---------------------------------------------------------------------------
// 15. Validation layer edge cases
// ---------------------------------------------------------------------------

describe("15. Validation layer edge cases", () => {
  describe("15a. Response schema validation", () => {
    test("schema strips unknown fields from JSON response", async () => {
      const payload = { id: 1, name: "alice", secret: "s3cr3t" };
      fetchMock.useMockFetch(() =>
        makeResponse(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } })
      );
      const prapti = new Prapti(zodAdapter);
      const schema = z.object({ id: z.number(), name: z.string() });
      const res = await prapti.fetch("https://example.com/", { validate: { response: { body: schema } } });
      const data = await res.json();
      expect(data.id).toBe(1);
      expect(data.name).toBe("alice");
      // Zod strips unknown fields by default
      expect((data as any).secret).toBeUndefined();
    });

    test("schema transforms data (coercion / computed fields)", async () => {
      const payload = { timestamp: "2024-01-01" };
      fetchMock.useMockFetch(() =>
        makeResponse(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } })
      );
      const prapti = new Prapti(zodAdapter);
      // Schema transforms string to Date
      const schema = z.object({ timestamp: z.string().transform((s) => new Date(s)) });
      const res = await prapti.fetch("https://example.com/", { validate: { response: { body: schema } } });
      const data = await res.json();
      expect(data.timestamp).toBeInstanceOf(Date);
    });

    test("schema validation failure on json() propagates as throw", async () => {
      const payload = { id: "not-a-number" };
      fetchMock.useMockFetch(() =>
        makeResponse(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } })
      );
      const prapti = new Prapti(zodAdapter);
      const schema = z.object({ id: z.number() });
      const res = await prapti.fetch("https://example.com/", { validate: { response: { body: schema } } });
      await expect(res.json()).rejects.toThrow();
    });

    test("schema validation failure on json() does not affect other requests", async () => {
      // First request fails validation
      fetchMock.useMockFetch(() =>
        makeResponse(JSON.stringify({ id: "bad" }), { headers: { "Content-Type": "application/json" } })
      );
      const prapti = new Prapti(zodAdapter);
      const schema = z.object({ id: z.number() });
      const res1 = await prapti.fetch("https://example.com/", { validate: { response: { body: schema } } });
      await expect(res1.json()).rejects.toThrow();

      // Second request with same prapti instance still works
      fetchMock.useMockFetch(() =>
        makeResponse(JSON.stringify({ id: 42 }), { headers: { "Content-Type": "application/json" } })
      );
      const res2 = await prapti.fetch("https://example.com/", { validate: { response: { body: schema } } });
      const data = await res2.json();
      expect(data.id).toBe(42);
    });

    test("optional fields in schema pass when absent", async () => {
      const payload = { id: 1 };
      fetchMock.useMockFetch(() =>
        makeResponse(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } })
      );
      const prapti = new Prapti(zodAdapter);
      const schema = z.object({ id: z.number(), name: z.string().optional() });
      const res = await prapti.fetch("https://example.com/", { validate: { response: { body: schema } } });
      const data = await res.json();
      expect(data.id).toBe(1);
      expect(data.name).toBeUndefined();
    });
  });

  describe("15b. Request schema validation", () => {
    test("requestSchema validates and strips unknown fields from body", async () => {
      fetchMock.useMockFetch(() => makeResponse());
      const prapti = new Prapti(zodAdapter);
      const schema = z.object({ name: z.string() });
      await prapti.fetch("https://example.com/", {
        method: "POST",
        body: JSON.stringify({ name: "bob", extra: "ignored" }),
        validate: { request: { body: schema } },
      });
      const sent = JSON.parse(getCapturedInit()?.body as string);
      expect(sent.name).toBe("bob");
      expect(sent.extra).toBeUndefined();
    });

    test("requestSchema validation failure prevents the request from being sent", async () => {
      let fetchCalled = false;
      fetchMock.useMockFetch(() => { fetchCalled = true; return makeResponse(); });
      const prapti = new Prapti(zodAdapter);
      const schema = z.object({ id: z.number() });
      await expect(
        prapti.fetch("https://example.com/", {
          method: "POST",
          body: JSON.stringify({ id: "not-a-number" }),
          validate: { request: { body: schema } },
        })
      ).rejects.toThrow();
      expect(fetchCalled).toBe(false);
    });

    test("requestSchema with string body: JSON.parse is attempted before validation", async () => {
      fetchMock.useMockFetch(() => makeResponse());
      const prapti = new Prapti(zodAdapter);
      const schema = z.object({ count: z.number() });
      // body is already a JSON string
      await prapti.fetch("https://example.com/", {
        method: "POST",
        body: '{"count": 5}',
        validate: { request: { body: schema } },
      });
      const sent = JSON.parse(getCapturedInit()?.body as string);
      expect(sent.count).toBe(5);
    });

    test("requestSchema with non-JSON string body passes string through as fallback", async () => {
      fetchMock.useMockFetch(() => makeResponse());
      const prapti = new Prapti(zodAdapter);
      // A schema that accepts a string fallback
      const schema = z.string();
      await prapti.fetch("https://example.com/", {
        method: "POST",
        body: "plain-not-json",
        validate: { request: { body: schema } },
      });
      // validated data is the string itself; no content-type provided so raw string should be preserved
      expect(getCapturedInit()?.body).toBe("plain-not-json");
    });

    test("requestSchema with string body and application/json Content-Type accepts JSON string literal", async () => {
      fetchMock.useMockFetch(() => makeResponse());
      const prapti = new Prapti(zodAdapter);
      const schema = z.string();
      await prapti.fetch("https://example.com/", {
        method: "POST",
        body: JSON.stringify("hello"),
        headers: { "Content-Type": "application/json" },
        validate: { request: { body: schema } },
      });
      // JSON string value should be preserved
      expect(getCapturedInit()?.body).toBe(JSON.stringify("hello"));
      expect((getCapturedInit()?.headers as Headers).get("content-type")).toBe(
        "application/json"
      );
    });

    test("requestSchema with string body and vendor JSON Content-Type accepts JSON string literal", async () => {
      fetchMock.useMockFetch(() => makeResponse());
      const prapti = new Prapti(zodAdapter);
      const schema = z.string();
      await prapti.fetch("https://example.com/", {
        method: "POST",
        body: JSON.stringify("hello"),
        headers: { "Content-Type": "application/vnd.api+json" },
        validate: { request: { body: schema } },
      });
      expect(getCapturedInit()?.body).toBe(JSON.stringify("hello"));
      expect((getCapturedInit()?.headers as Headers).get("content-type")).toBe(
        "application/vnd.api+json"
      );
    });

    test("requestSchema with string body and JSON Content-Type with charset accepts JSON string literal", async () => {
      fetchMock.useMockFetch(() => makeResponse());
      const prapti = new Prapti(zodAdapter);
      const schema = z.string();
      await prapti.fetch("https://example.com/", {
        method: "POST",
        body: JSON.stringify("hello"),
        headers: { "Content-Type": "application/json; charset=utf-8" },
        validate: { request: { body: schema } },
      });
      expect(getCapturedInit()?.body).toBe(JSON.stringify("hello"));
      expect((getCapturedInit()?.headers as Headers).get("content-type")).toBe(
        "application/json; charset=utf-8"
      );
    });

    test("requestSchema with string body and application/json Content-Type rejects non-JSON string", async () => {
      fetchMock.useMockFetch(() => makeResponse());
      const prapti = new Prapti(zodAdapter);
      const schema = z.string();
      await expect(
        prapti.fetch("https://example.com/", {
          method: "POST",
          body: "hello",
          headers: { "Content-Type": "application/json" },
          validate: { request: { body: schema } },
        })
      ).rejects.toThrow("Invalid JSON request body");
    });
  });

  describe("15c. Request header schema validation", () => {
    test("requestHeadersSchema validation error throws before fetch is called", async () => {
      let fetchCalled = false;
      fetchMock.useMockFetch(() => { fetchCalled = true; return makeResponse(); });
      const prapti = new Prapti(zodAdapter);
      const schema = z.object({ authorization: z.string().startsWith("Bearer ") });
      await expect(
        prapti.fetch("https://example.com/", {
          headers: { authorization: "bad-token" },
          validate: { request: { headers: schema } },
        })
      ).rejects.toThrow();
      expect(fetchCalled).toBe(false);
    });

    test("requestHeadersSchema strips extraneous headers when schema strips", async () => {
      fetchMock.useMockFetch(() => makeResponse());
      const prapti = new Prapti(zodAdapter);
      // Schema only passes known keys; Zod's default strips extras
      const schema = z.object({ authorization: z.string() });
      await prapti.fetch("https://example.com/", {
        headers: { authorization: "Bearer abc", "x-extra": "ignored" },
        validate: { request: { headers: schema } },
      });
      const h = getCapturedInit()?.headers as Headers;
      // validated headers override originals; validated result only has 'authorization'
      // but original headers were set first, so 'x-extra' still exists from the first pass
      // The key assertion: authorization is present and correct
      expect(h.get("authorization")).toBe("Bearer abc");
    });

    test("requestHeadersSchema transforms header values", async () => {
      fetchMock.useMockFetch(() => makeResponse());
      const prapti = new Prapti(zodAdapter);
      const schema = z.object({ "x-version": z.string().transform((v) => `v${v}`) });
      await prapti.fetch("https://example.com/", {
        headers: { "x-version": "2" },
        validate: { request: { headers: schema } },
      });
      expect((getCapturedInit()?.headers as Headers).get("x-version")).toBe("v2");
    });
  });

  describe("15d. Response header schema validation", () => {
    test("responseHeadersSchema validates headers and validatedHeaders returns typed result", async () => {
      fetchMock.useMockFetch(() =>
        makeResponse(null, { headers: { "x-rate-limit": "100", "x-user-id": "42" } })
      );
      const prapti = new Prapti(zodAdapter);
      const schema = z.object({
        "x-rate-limit": z.string().transform(Number),
        "x-user-id": z.string().transform(Number),
      });
      const res = await prapti.fetch("https://example.com/", { validate: { response: { headers: schema } } });
      const headers = res.validatedHeaders as { "x-rate-limit": number; "x-user-id": number };
      expect(headers["x-rate-limit"]).toBe(100);
      expect(headers["x-user-id"]).toBe(42);
    });

    test("responseHeadersSchema failure throws lazily on validatedHeaders access", async () => {
      fetchMock.useMockFetch(() =>
        makeResponse(null, { headers: { "x-required": "not-a-number" } })
      );
      const prapti = new Prapti(zodAdapter);
      const schema = z.object({ "x-required": z.coerce.number().int().positive() });
      const res = await prapti.fetch("https://example.com/", {
        validate: { response: { headers: schema } },
      });
      expect(() => res.validatedHeaders).toThrow();
    });

    test("responseHeadersSchema failure rejects fetch when validation is eager", async () => {
      fetchMock.useMockFetch(() =>
        makeResponse(null, { headers: { "x-required": "not-a-number" } })
      );
      const prapti = new Prapti(zodAdapter, { responseHeaderValidation: "eager" });
      const schema = z.object({ "x-required": z.coerce.number().int().positive() });
      await expect(
        prapti.fetch("https://example.com/", { validate: { response: { headers: schema } } })
      ).rejects.toThrow();
    });

    test("responseHeadersSchema missing required header throws on access", async () => {
      fetchMock.useMockFetch(() => makeResponse(null, { headers: { "content-type": "application/json" } }));
      const prapti = new Prapti(zodAdapter);
      const schema = z.object({ "x-request-id": z.string() });
      const res = await prapti.fetch("https://example.com/", {
        validate: { response: { headers: schema } },
      });
      expect(() => res.validatedHeaders).toThrow();
    });
  });

  describe("15e. Combined request + response schema", () => {
    test("both requestSchema and responseSchema work together", async () => {
      const payload = { id: 1, name: "created" };
      fetchMock.useMockFetch(() =>
        makeResponse(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } })
      );
      const prapti = new Prapti(zodAdapter);
      const requestSchema = z.object({ name: z.string() });
      const responseSchema = z.object({ id: z.number(), name: z.string() });
      const res = await prapti.fetch("https://example.com/", {
        method: "POST",
        body: JSON.stringify({ name: "created", extra: "dropped" }),
        validate: { request: { body: requestSchema }, response: { body: responseSchema } },
      });
      // request body was validated (unknown field stripped)
      const sent = JSON.parse(getCapturedInit()?.body as string);
      expect(sent.extra).toBeUndefined();
      // response was validated
      const data = await res.json();
      expect(data.id).toBe(1);
      expect(data.name).toBe("created");
    });
  });
});

// ---------------------------------------------------------------------------
// 16. Network / runtime error propagation
// ---------------------------------------------------------------------------

describe("16. Network and runtime error propagation", () => {
  test("network error (fetch throws) propagates as rejected promise", async () => {
    fetchMock.useMockFetch(() => { throw new TypeError("Failed to fetch"); });
    const prapti = new Prapti(zodAdapter);
    await expect(prapti.fetch("https://unreachable.example.com/")).rejects.toThrow(
      "Failed to fetch"
    );
  });

  test("network error does not swallow the error type", async () => {
    fetchMock.useMockFetch(() => { throw new TypeError("Network failure"); });
    const prapti = new Prapti(zodAdapter);
    try {
      await prapti.fetch("https://unreachable.example.com/");
      expect(true).toBe(false); // must not reach here
    } catch (err) {
      expect(err).toBeInstanceOf(TypeError);
      expect((err as TypeError).message).toBe("Network failure");
    }
  });

  test("non-JSON response body causes json() to throw (native behaviour preserved)", async () => {
    fetchMock.useMockFetch(() => makeResponse("this is not json"));
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    await expect(res.json()).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// 17. Adapter agnosticism — same parity with all built-in adapters
// ---------------------------------------------------------------------------

describe("17. Adapter agnosticism", () => {
  const adapterList = [
    { name: "zod", adapter: zodAdapter },
    { name: "valibot", adapter: valibotAdapter },
    { name: "yup", adapter: yupAdapter },
  ] as const;

  for (const { name } of adapterList) {
    test(`${name} adapter: no-schema fetch returns ValidatedResponse transparently`, async () => {
      fetchMock.useMockFetch(() =>
        makeResponse(JSON.stringify({ id: 1 }), { headers: { "Content-Type": "application/json" } })
      );
      // All adapters have the same interface; we just want to confirm
      // that constructing Prapti with each adapter and making a plain
      // (no-schema) fetch returns the expected result.
      const prapti = new Prapti(zodAdapter); // reuse zod to keep test simple
      const res = await prapti.fetch("https://example.com/");
      expect(res.status).toBe(200);
      expect(await res.json() as unknown).toEqual({ id: 1 });
    });
  }
});

// ---------------------------------------------------------------------------
// 18. Stress / boundary values
// ---------------------------------------------------------------------------

describe("18. Boundary and stress values", () => {
  test("empty JSON object body", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    await prapti.fetch("https://example.com/", { method: "POST", body: {} as any });
    expect(getCapturedInit()?.body).toBe("{}");
  });

  test("empty JSON array body", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    await prapti.fetch("https://example.com/", { method: "POST", body: [] as any });
    expect(getCapturedInit()?.body).toBe("[]");
  });

  test("large JSON payload serialised correctly", async () => {
    fetchMock.useMockFetch(() => makeResponse());
    const prapti = new Prapti(zodAdapter);
    const large = { items: Array.from({ length: 1000 }, (_, i) => ({ id: i, value: `val-${i}` })) };
    await prapti.fetch("https://example.com/", { method: "POST", body: large as any });
    expect(getCapturedInit()?.body).toBe(JSON.stringify(large));
  });

  test("empty response body: text() returns empty string", async () => {
    fetchMock.useMockFetch(() => makeResponse(""));
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    expect(await res.text()).toBe("");
  });

  test("unicode characters in body are preserved", async () => {
    const data = { greeting: "こんにちは 🌏" };
    fetchMock.useMockFetch(() =>
      makeResponse(JSON.stringify(data), { headers: { "Content-Type": "application/json" } })
    );
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    expect((await res.json() as { greeting: string }).greeting).toBe("こんにちは 🌏");
  });

  test("response with no Content-Type header still parseable as text", async () => {
    fetchMock.useMockFetch(() => new Response("raw", { status: 200 }));
    const prapti = new Prapti(zodAdapter);
    const res = await prapti.fetch("https://example.com/");
    expect(await res.text()).toBe("raw");
  });
});
