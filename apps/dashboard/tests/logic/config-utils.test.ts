import { afterEach, describe, expect, it } from "bun:test";

import { defaultApiBase } from "@/config";
import { cn } from "@/lib/utils";

/**
 * config.ts resolves the API base once, at import time, from Vite's
 * import.meta.env (process.env under Bun). Each case imports a fresh copy of
 * the module (a distinct query string) after setting the variables.
 */
describe("defaultApiBase", () => {
  const saved = { base: process.env.VITE_API_BASE_URL, prod: process.env.PROD };
  let copy = 0;

  afterEach(() => {
    if (saved.base === undefined) delete process.env.VITE_API_BASE_URL;
    else process.env.VITE_API_BASE_URL = saved.base;
    if (saved.prod === undefined) delete process.env.PROD;
    else process.env.PROD = saved.prod;
  });

  async function resolveWith(base: string | undefined, prod: string | undefined): Promise<string> {
    if (base === undefined) delete process.env.VITE_API_BASE_URL;
    else process.env.VITE_API_BASE_URL = base;
    if (prod === undefined) delete process.env.PROD;
    else process.env.PROD = prod;
    copy += 1;
    const mod = (await import(`../../src/config.ts?copy=${copy}`)) as typeof import("@/config");
    return mod.defaultApiBase;
  }

  it("is a string URL in the test environment", () => {
    expect(() => new URL(defaultApiBase)).not.toThrow();
  });

  it("uses the local API in development when nothing is configured", async () => {
    expect(await resolveWith(undefined, undefined)).toBe("http://localhost:3000");
  });

  it("uses the hosted API in a production build when nothing is configured", async () => {
    expect(await resolveWith(undefined, "true")).toBe("https://hub.rin.ci");
  });

  it("uses VITE_API_BASE_URL when set, in development and production", async () => {
    expect(await resolveWith("https://api.example.test", undefined)).toBe("https://api.example.test");
    expect(await resolveWith("https://api.example.test", "true")).toBe("https://api.example.test");
  });

  it("'same-origin' means the page's own origin", async () => {
    expect(await resolveWith("same-origin", "true")).toBe(window.location.origin);
    expect(window.location.origin).toBe("http://localhost:5173");
  });
});

describe("cn", () => {
  it("joins class names and drops falsy values", () => {
    expect(cn("a", false, null, undefined, 0, "", "b")).toBe("a b");
  });

  it("accepts arrays and condition objects", () => {
    expect(cn(["a", ["b"]], { c: true, d: false })).toBe("a b c");
  });

  it("lets later Tailwind classes win over conflicting earlier ones", () => {
    expect(cn("px-2 py-1", "px-4")).toBe("py-1 px-4");
    expect(cn("text-sm text-red-500", { "text-blue-500": true })).toBe("text-sm text-blue-500");
  });

  it("keeps non-conflicting classes", () => {
    expect(cn("p-2", "m-2", "rounded")).toBe("p-2 m-2 rounded");
  });

  it("returns an empty string for nothing", () => {
    expect(cn()).toBe("");
  });
});
