import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { supabaseStorage } from "../storage";

const calls: { url: string; method: string; body?: unknown }[] = [];

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("SUPABASE_URL", "https://storage.example.test");
  vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function stubFetch(responses: Response[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body });
      return responses.shift() ?? new Response("{}", { status: 200 });
    })
  );
}

describe("supabaseStorage.put", () => {
  it("uploads once when the bucket exists", async () => {
    stubFetch([new Response("{}", { status: 200 })]);
    await supabaseStorage.put("client-requests", "default/a.webm", Buffer.from("x"), "audio/webm");
    expect(calls.map((c) => c.url)).toEqual(["https://storage.example.test/storage/v1/object/client-requests/default/a.webm"]);
  });

  it("creates a missing bucket as private, then uploads again", async () => {
    stubFetch([
      new Response(JSON.stringify({ statusCode: "404", error: "Bucket not found", message: "Bucket not found" }), { status: 400 }),
      new Response("{}", { status: 200 }),
      new Response("{}", { status: 200 }),
    ]);
    await supabaseStorage.put("client-requests", "default/a.webm", Buffer.from("x"), "audio/webm");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST https://storage.example.test/storage/v1/object/client-requests/default/a.webm",
      "POST https://storage.example.test/storage/v1/bucket",
      "POST https://storage.example.test/storage/v1/object/client-requests/default/a.webm",
    ]);
    expect(JSON.parse(String(calls[1].body))).toEqual({ id: "client-requests", name: "client-requests", public: false });
  });

  it("does not create buckets for other errors", async () => {
    stubFetch([new Response("forbidden", { status: 403 })]);
    await expect(supabaseStorage.put("client-requests", "a.webm", Buffer.from("x"), "audio/webm")).rejects.toThrow("Storage refused the file (403)");
    expect(calls).toHaveLength(1);
  });
});
