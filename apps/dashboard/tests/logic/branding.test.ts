import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import * as brandingModule from "@/branding";
import {
  applyBranding,
  brandingFileSource,
  cachedBranding,
  forgetBranding,
  defaultBranding,
  isDefaultBrand,
  loadBranding,
  mergeBrandingSources,
  parseBranding,
  type Branding,
} from "@/branding";
import { json, stubFetch, type FetchStub } from "./fetch-stub";

const RADIUS_SIZES = ["xs", "sm", "md", "lg", "xl", "2xl", "pill"] as const;

describe("parseBranding", () => {
  // Each case is wrapped in a tuple: it.each spreads array rows into arguments.
  it.each([[null], [undefined], ["branding"], [42], [true], [[]], [[{ name: "Acme" }]]])(
    "returns the defaults for non-object input %p",
    (raw) => {
      expect(parseBranding(raw)).toEqual(defaultBranding);
    },
  );

  it("returns the defaults for an empty object", () => {
    expect(parseBranding({})).toEqual(defaultBranding);
  });

  it("reads every field of a complete, valid file", () => {
    const parsed = parseBranding({
      name: "Acme Hub",
      tagline: "Mail for Acme",
      logoUrl: "/branding/logo.svg",
      markUrl: "https://cdn.example.com/mark.png",
      scheme: "light",
      colors: {
        ink: "#101010",
        ink2: "#202020",
        paper: "#fafafa",
        dim: "rgb(120, 120, 120)",
        faint: "hsl(0 0% 40%)",
        line: "rgba(0,0,0,.1)",
        signal: "oklch(0.7 0.2 30)",
      },
      corners: "round",
      asciiArt: false,
      dashboardUrl: "https://in.acme.example",
      landing: {
        enabled: false,
        headline: "Ship mail",
        headlineAccent: "fast.",
        subtext: "All of it.",
      },
      footer: { label: "ACME", url: "https://acme.example", sourceUrl: "https://git.acme.example/hub" },
    });
    expect(parsed).toEqual({
      name: "Acme Hub",
      tagline: "Mail for Acme",
      logoUrl: "/branding/logo.svg",
      markUrl: "https://cdn.example.com/mark.png",
      scheme: "light",
      colors: {
        ink: "#101010",
        ink2: "#202020",
        paper: "#fafafa",
        dim: "rgb(120, 120, 120)",
        faint: "hsl(0 0% 40%)",
        line: "rgba(0,0,0,.1)",
        signal: "oklch(0.7 0.2 30)",
      },
      corners: "round",
      asciiArt: false,
      dashboardUrl: "https://in.acme.example",
      landing: { enabled: false, headline: "Ship mail", headlineAccent: "fast.", subtext: "All of it." },
      footer: { label: "ACME", url: "https://acme.example", sourceUrl: "https://git.acme.example/hub" },
    });
  });

  it("ignores unknown keys at every level", () => {
    const parsed = parseBranding({
      name: "Acme",
      favicon: "/x.ico",
      colors: { accent: "#ff0000", ink: "#000" },
      landing: { video: "/x.mp4" },
      footer: { twitter: "https://x.com/acme" },
    }) as Branding & Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(Object.keys(defaultBranding).sort());
    expect(parsed.colors).toEqual({ ink: "#000" });
    expect(Object.keys(parsed.landing).sort()).toEqual(Object.keys(defaultBranding.landing).sort());
    expect(Object.keys(parsed.footer).sort()).toEqual(Object.keys(defaultBranding.footer).sort());
  });

  it("merges a partial object over the defaults", () => {
    const parsed = parseBranding({ name: "Acme", footer: { label: "ACME" } });
    expect(parsed).toEqual({
      ...defaultBranding,
      name: "Acme",
      footer: { ...defaultBranding.footer, label: "ACME" },
    });
  });

  it("does not mutate the defaults", () => {
    const before = structuredClone(defaultBranding);
    parseBranding({ name: "Acme", colors: { ink: "#000" }, landing: { headline: "x" } });
    expect(defaultBranding).toEqual(before);
  });

  describe("text fields", () => {
    it("trims and caps name (60), tagline (80), headline (80), subtext (240)", () => {
      const parsed = parseBranding({
        name: `  ${"n".repeat(100)}  `,
        tagline: "t".repeat(100),
        landing: { headline: "h".repeat(100), subtext: "s".repeat(300) },
      });
      expect(parsed.name).toBe("n".repeat(60));
      expect(parsed.tagline).toBe("t".repeat(80));
      expect(parsed.landing.headline).toBe("h".repeat(80));
      expect(parsed.landing.subtext).toBe("s".repeat(240));
    });

    it.each([[""], ["   "], [7], [null], [{}], [["Acme"]]])("keeps the default name for %p", (name) => {
      expect(parseBranding({ name }).name).toBe(defaultBranding.name);
      expect(parseBranding({ tagline: name }).tagline).toBe(defaultBranding.tagline);
    });

    it("takes headlineAccent as given (trimmed, max 40, may be empty)", () => {
      expect(parseBranding({ landing: { headlineAccent: "  now.  " } }).landing.headlineAccent).toBe("now.");
      expect(parseBranding({ landing: { headlineAccent: "a".repeat(50) } }).landing.headlineAccent).toBe("a".repeat(40));
      expect(parseBranding({ landing: { headlineAccent: "" } }).landing.headlineAccent).toBe("");
    });

    it("keeps the default accent only when the headline is the default too", () => {
      expect(parseBranding({ landing: {} }).landing.headlineAccent).toBe(defaultBranding.landing.headlineAccent);
      // A custom headline without an accent must not get "workflows." glued on.
      expect(parseBranding({ landing: { headline: "Hello" } }).landing.headlineAccent).toBe("");
      expect(parseBranding({ landing: { headline: "Hello", headlineAccent: 3 } }).landing.headlineAccent).toBe("");
    });

    it("footer label: string trimmed to 40, null hides it, anything else keeps the default", () => {
      expect(parseBranding({ footer: { label: "  ACME  " } }).footer.label).toBe("ACME");
      expect(parseBranding({ footer: { label: "L".repeat(60) } }).footer.label).toBe("L".repeat(40));
      expect(parseBranding({ footer: { label: null } }).footer.label).toBeNull();
      expect(parseBranding({ footer: { label: "" } }).footer.label).toBe(defaultBranding.footer.label);
      expect(parseBranding({ footer: { label: 5 } }).footer.label).toBe(defaultBranding.footer.label);
    });
  });

  describe("enums and booleans", () => {
    it("scheme is light only for exactly 'light'", () => {
      expect(parseBranding({ scheme: "light" }).scheme).toBe("light");
      expect(parseBranding({ scheme: "dark" }).scheme).toBe("dark");
      expect(parseBranding({ scheme: "LIGHT" }).scheme).toBe("dark");
      expect(parseBranding({ scheme: "sepia" }).scheme).toBe("dark");
    });

    it("corners accepts sharp, soft and round, else soft", () => {
      expect(parseBranding({ corners: "sharp" }).corners).toBe("sharp");
      expect(parseBranding({ corners: "round" }).corners).toBe("round");
      expect(parseBranding({ corners: "soft" }).corners).toBe("soft");
      expect(parseBranding({ corners: "pill" }).corners).toBe("soft");
      expect(parseBranding({ corners: 4 }).corners).toBe("soft");
    });

    it("asciiArt and landing.enabled only take real booleans", () => {
      expect(parseBranding({ asciiArt: false }).asciiArt).toBe(false);
      expect(parseBranding({ asciiArt: "false" }).asciiArt).toBe(true);
      expect(parseBranding({ asciiArt: 0 }).asciiArt).toBe(true);
      expect(parseBranding({ landing: { enabled: false } }).landing.enabled).toBe(false);
      expect(parseBranding({ landing: { enabled: "no" } }).landing.enabled).toBe(true);
    });

    it("treats non-object landing, footer and colors as empty", () => {
      const parsed = parseBranding({ landing: "off", footer: [1], colors: ["#000"] });
      expect(parsed.landing).toEqual(defaultBranding.landing);
      expect(parsed.footer).toEqual(defaultBranding.footer);
      expect(parsed.colors).toEqual({});
    });
  });

  describe("colours", () => {
    it.each([
      "#fff",
      "#FFF",
      "#ffff",
      "#112233",
      "#11223344",
      "rgb(1, 2, 3)",
      "rgba(1,2,3,0.5)",
      "rgb(1 2 3 / 50%)",
      "hsl(210 40% 50%)",
      "hsla(210, 40%, 50%, .5)",
      "oklch(0.72 0.11 220)",
      "oklab(0.5 -0.1 0.1)",
    ])("accepts %p", (color) => {
      expect(parseBranding({ colors: { signal: color } }).colors.signal).toBe(color);
    });

    it("trims a valid colour", () => {
      expect(parseBranding({ colors: { ink: "  #000  " } }).colors.ink).toBe("#000");
    });

    it.each([
      "red",
      "transparent",
      "#12",
      "#ggg",
      "#123456789",
      "fff",
      "url(https://evil.example/x.png)",
      "var(--other)",
      "rgb(1,2,3); background: url(x)",
      "rgb(1,2,3)}body{display:none",
      "expression(alert(1))",
      "calc(1px)",
      "rgb()",
      "",
      123,
      null,
      { r: 1 },
    ])("rejects %p", (color) => {
      expect(parseBranding({ colors: { ink: color } }).colors).toEqual({});
    });

    // BUG: COLOR_PATTERN is /#[0-9a-f]{3,8}/, so 5- and 7-digit hex strings pass
    // although they are not CSS colours; the variable is then set to an invalid
    // value and the theme colour silently falls back to the stylesheet's initial value.
    it("rejects hex colours of invalid length (5 or 7 digits)", () => {
      expect(parseBranding({ colors: { ink: "#12345" } }).colors).toEqual({});
      expect(parseBranding({ colors: { ink: "#1234567" } }).colors).toEqual({});
    });
  });

  describe("URLs", () => {
    const urlFields = (value: unknown) =>
      parseBranding({ logoUrl: value, markUrl: value, footer: { url: value, sourceUrl: value } });

    it.each([
      "/branding/logo.svg",
      "/x",
      "http://cdn.example.com/a.png",
      "https://cdn.example.com/a.png",
      "HTTPS://CDN.EXAMPLE.COM/A.PNG",
    ])("accepts %p", (url) => {
      const parsed = urlFields(url);
      expect(parsed.logoUrl).toBe(url);
      expect(parsed.markUrl).toBe(url);
      expect(parsed.footer.url).toBe(url);
      expect(parsed.footer.sourceUrl).toBe(url);
    });

    it("trims a valid URL", () => {
      expect(urlFields("  /logo.svg  ").logoUrl).toBe("/logo.svg");
    });

    it.each([
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "  javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox",
      "//evil.example/logo.png",
      "///evil.example",
      "ftp://example.com/a.png",
      "logo.png",
      "./logo.png",
      "../logo.png",
      "https:evil.example",
      "",
      42,
      {},
    ])("rejects %p and keeps the default", (url) => {
      const parsed = urlFields(url);
      expect(parsed.logoUrl).toBe(defaultBranding.logoUrl);
      expect(parsed.markUrl).toBe(defaultBranding.markUrl);
      expect(parsed.footer.url).toBe(defaultBranding.footer.url);
      expect(parsed.footer.sourceUrl).toBe(defaultBranding.footer.sourceUrl);
    });

    it("accepts base64 image data URLs for the images, never for links", () => {
      const url = "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=";
      const parsed = urlFields(url);
      expect(parsed.logoUrl).toBe(url);
      expect(parsed.markUrl).toBe(url);
      expect(parsed.footer.url).toBe(defaultBranding.footer.url);
      expect(parsed.footer.sourceUrl).toBe(defaultBranding.footer.sourceUrl);
      expect(urlFields("data:image/svg+xml,<svg onload=alert(1)>").markUrl).toBe(defaultBranding.markUrl);
    });

    it("null hides a link (footer.url, footer.sourceUrl) or clears an image", () => {
      const parsed = urlFields(null);
      expect(parsed.logoUrl).toBeNull();
      expect(parsed.markUrl).toBeNull();
      expect(parsed.footer.url).toBeNull();
      expect(parsed.footer.sourceUrl).toBeNull();
    });

    // BUG: asUrl only checks /^\/(?!\/)/, but browsers normalise "\" to "/" and strip
    // tabs/newlines inside http(s) URLs, so these "same-site paths" resolve to another
    // host (protocol-relative). They end up in <img src>, <link rel=icon> and <a href>.
    it("rejects paths that browsers resolve to another host", () => {
      for (const url of ["/\\evil.example/x.png", "/\t/evil.example/x.png", "/\n/evil.example/x.png"]) {
        // Shows the problem: the accepted value leaves the site.
        expect(new URL(url, "https://hub.example/").host).toBe("evil.example");
        expect(urlFields(url).logoUrl).toBe(defaultBranding.logoUrl);
        expect(urlFields(url).footer.url).toBe(defaultBranding.footer.url);
      }
    });
  });
});

describe("applyBranding", () => {
  let root: HTMLElement;
  const savedTitle = document.title;
  const added: Element[] = [];

  beforeEach(() => {
    root = document.createElement("div");
  });

  afterEach(() => {
    applyBranding(defaultBranding, document.createElement("div"));
    document.title = savedTitle;
    for (const el of added.splice(0)) el.remove();
  });

  function addLink(rel: string, href: string, type?: string): HTMLLinkElement {
    const link = document.createElement("link");
    link.rel = rel;
    link.setAttribute("href", href);
    if (type) link.setAttribute("type", type);
    document.head.append(link);
    added.push(link);
    return link;
  }

  it("writes each brand colour to its CSS variable and removes missing ones", () => {
    applyBranding(parseBranding({ colors: { paper: "#ffffff" }, corners: "sharp" }), root);
    applyBranding(parseBranding({ colors: { ink: "#010101", ink2: "#020202", signal: "rgb(1, 2, 3)" } }), root);
    expect(root.style.getPropertyValue("--rinci-radius-lg")).toBe("");
    expect(root.style.getPropertyValue("--rinci-ink")).toBe("#010101");
    expect(root.style.getPropertyValue("--rinci-ink-2")).toBe("#020202");
    expect(root.style.getPropertyValue("--rinci-signal")).toBe("rgb(1, 2, 3)");
    for (const name of ["--rinci-paper", "--rinci-dim", "--rinci-faint", "--rinci-line"]) {
      expect(root.style.getPropertyValue(name)).toBe("");
    }
  });

  it("maps every colour key to its variable", () => {
    applyBranding(
      parseBranding({
        colors: { ink: "#000001", ink2: "#000002", paper: "#000003", dim: "#000004", faint: "#000005", line: "#000006", signal: "#000007" },
      }),
      root,
    );
    expect(
      ["ink", "ink-2", "paper", "dim", "faint", "line", "signal"].map((v) => root.style.getPropertyValue(`--rinci-${v}`)),
    ).toEqual(["#000001", "#000002", "#000003", "#000004", "#000005", "#000006", "#000007"]);
  });

  it("sharp corners set every radius token to 0px", () => {
    applyBranding(parseBranding({ corners: "sharp" }), root);
    for (const size of RADIUS_SIZES) expect(root.style.getPropertyValue(`--rinci-radius-${size}`)).toBe("0px");
  });

  it("round corners set the larger radius scale", () => {
    applyBranding(parseBranding({ corners: "round" }), root);
    expect(RADIUS_SIZES.map((size) => root.style.getPropertyValue(`--rinci-radius-${size}`))).toEqual([
      "6px",
      "10px",
      "12px",
      "16px",
      "20px",
      "26px",
      "999px",
    ]);
  });

  it("soft corners leave the stylesheet's radius tokens alone", () => {
    applyBranding(parseBranding({ corners: "soft" }), root);
    for (const size of RADIUS_SIZES) expect(root.style.getPropertyValue(`--rinci-radius-${size}`)).toBe("");
  });

  it("sets color-scheme from the scheme", () => {
    applyBranding(parseBranding({ scheme: "light" }), root);
    expect(root.style.colorScheme).toBe("light");
    applyBranding(parseBranding({}), root);
    expect(root.style.colorScheme).toBe("dark");
  });

  it("sets the document title to the product name", () => {
    applyBranding(parseBranding({ name: "Acme Hub" }), root);
    expect(document.title).toBe("Acme Hub");
  });

  it("points the favicon and apple-touch-icon at the mark and drops their type", () => {
    const icon = addLink("icon", "/favicon.svg", "image/svg+xml");
    const touch = addLink("apple-touch-icon", "/apple-touch-icon.png", "image/png");
    const manifest = addLink("manifest", "/site.webmanifest", "application/manifest+json");
    applyBranding(parseBranding({ markUrl: "/branding/mark.png" }), root);
    expect(icon.getAttribute("href")).toBe("/branding/mark.png");
    expect(touch.getAttribute("href")).toBe("/branding/mark.png");
    expect(icon.hasAttribute("type")).toBe(false);
    expect(touch.hasAttribute("type")).toBe(false);
    expect(manifest.getAttribute("href")).toBe("/site.webmanifest");
    expect(manifest.getAttribute("type")).toBe("application/manifest+json");
  });

  it("leaves the favicon alone without a mark", () => {
    const icon = addLink("icon", "/favicon.svg", "image/svg+xml");
    applyBranding(parseBranding({ name: "Acme" }), root);
    expect(icon.getAttribute("href")).toBe("/favicon.svg");
    expect(icon.getAttribute("type")).toBe("image/svg+xml");
  });

  it("defaults to document.documentElement", () => {
    const html = document.documentElement;
    applyBranding(parseBranding({ colors: { ink: "#0a0b0c" }, scheme: "light" }));
    try {
      expect(html.style.getPropertyValue("--rinci-ink")).toBe("#0a0b0c");
      expect(html.style.colorScheme).toBe("light");
    } finally {
      html.style.removeProperty("--rinci-ink");
      html.style.removeProperty("color-scheme");
    }
  });

  it("replaces the live `branding` export", () => {
    const next = parseBranding({ name: "Live" });
    applyBranding(next, root);
    expect(brandingModule.branding).toBe(next);
  });
});

describe("isDefaultBrand", () => {
  afterEach(() => {
    applyBranding(defaultBranding, document.createElement("div"));
  });

  it("is true for the stock branding", () => {
    applyBranding(defaultBranding, document.createElement("div"));
    expect(isDefaultBrand()).toBe(true);
  });

  it("stays true when only colours or texts other than the name change", () => {
    applyBranding(parseBranding({ tagline: "x", colors: { ink: "#000" }, corners: "round" }), document.createElement("div"));
    expect(isDefaultBrand()).toBe(true);
  });

  it.each([{ name: "Acme" }, { logoUrl: "/logo.svg" }, { markUrl: "/mark.svg" }])("is false for %p", (raw) => {
    applyBranding(parseBranding(raw), document.createElement("div"));
    expect(isDefaultBrand()).toBe(false);
  });
});

describe("loadBranding", () => {
  let stub: FetchStub | undefined;
  afterEach(() => {
    stub?.restore();
    stub = undefined;
  });

  it("fetches /branding/branding.json without the HTTP cache and with an abort signal", async () => {
    stub = stubFetch(() => json({ name: "Acme" }));
    await loadBranding();
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]!.url).toBe("/branding/branding.json");
    expect(stub.calls[0]!.cache).toBe("no-cache");
    expect(stub.calls[0]!.signal).toBeInstanceOf(AbortSignal);
  });

  it("parses a 200 JSON answer", async () => {
    stub = stubFetch(() =>
      json({ name: "Acme", logoUrl: "javascript:alert(1)" }, { headers: { "content-type": "application/json; charset=utf-8" } }),
    );
    const result = await loadBranding();
    expect(result.name).toBe("Acme");
    expect(result.logoUrl).toBeNull();
    expect(result.tagline).toBe(defaultBranding.tagline);
  });

  it("returns the defaults on 404", async () => {
    stub = stubFetch(() => new Response("not found", { status: 404, headers: { "content-type": "text/plain" } }));
    expect(await loadBranding()).toBe(defaultBranding);
  });

  it("returns the defaults on a non-2xx JSON answer", async () => {
    stub = stubFetch(() => json({ name: "Error page" }, { status: 500 }));
    expect(await loadBranding()).toBe(defaultBranding);
  });

  it("returns the defaults for an HTML fallback page", async () => {
    stub = stubFetch(
      () => new Response("<!doctype html><title>app</title>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    expect(await loadBranding()).toBe(defaultBranding);
  });

  it("returns the defaults when there is no content-type", async () => {
    stub = stubFetch(() => new Response(new Blob([JSON.stringify({ name: "Acme" })]), { status: 200 }));
    expect(await loadBranding()).toBe(defaultBranding);
  });

  it("returns the defaults for malformed JSON", async () => {
    stub = stubFetch(() => new Response("{ name: ", { status: 200, headers: { "content-type": "application/json" } }));
    expect(await loadBranding()).toBe(defaultBranding);
  });

  it("returns the defaults (as values) for a JSON array", async () => {
    stub = stubFetch(() => json([1, 2]));
    expect(await loadBranding()).toEqual(defaultBranding);
  });

  it("returns the defaults on a network error", async () => {
    stub = stubFetch(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(await loadBranding()).toBe(defaultBranding);
  });

  it("returns the defaults when the answer is slower than the timeout", async () => {
    stub = stubFetch(
      (call) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => resolve(json({ name: "Too late" })), 5_000);
          call.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(call.signal?.reason ?? new DOMException("aborted", "AbortError"));
          });
        }),
    );
    const started = performance.now();
    expect(await loadBranding(25)).toBe(defaultBranding);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("loadBranding with the API", () => {
  let stub: FetchStub | undefined;
  afterEach(() => {
    stub?.restore();
    stub = undefined;
  });

  it("fetches branding.json and /api/branding together, and the API wins field by field", async () => {
    stub = stubFetch((call) =>
      call.url.endsWith("/branding/branding.json")
        ? json({ name: "File", tagline: "From the file", colors: { ink: "#000000", signal: "#111111" } })
        : json({ branding: { name: "Mulfu", colors: { signal: "#22c55e" }, markUrl: "data:image/png;base64,AAAA" } }),
    );
    const result = await loadBranding(1500, "https://hub.example.com/");
    expect(stub.calls.map((call) => call.url).sort()).toEqual(["/branding/branding.json", "https://hub.example.com/api/branding"]);
    expect(result.name).toBe("Mulfu");
    expect(result.tagline).toBe("From the file");
    expect(result.colors).toEqual({ ink: "#000000", signal: "#22c55e" });
    expect(result.markUrl).toBe("data:image/png;base64,AAAA");
    expect(brandingFileSource()).toMatchObject({ name: "File" });
  });

  it("uses the API alone when there is no file, and the defaults when neither answers", async () => {
    stub = stubFetch((call) =>
      call.url.endsWith("/api/branding")
        ? json({ branding: { name: "Mulfu" } })
        : new Response("nope", { status: 404, headers: { "content-type": "text/plain" } }),
    );
    expect((await loadBranding(1500, "https://hub.example.com")).name).toBe("Mulfu");
    stub.restore();
    forgetBranding();
    stub = stubFetch(() => new Response("down", { status: 503, headers: { "content-type": "text/plain" } }));
    expect(await loadBranding(1500, "https://hub.example.com")).toBe(defaultBranding);
    expect(cachedBranding()).toBeNull();
  });

  it("keeps the look of the last visit while the API is down, and follows it once it answers", async () => {
    let answer = () => json({ branding: { name: "Mulfu" } });
    stub = stubFetch((call) => (call.url.endsWith("/api/branding") ? answer() : new Response("nope", { status: 404 })));
    expect(cachedBranding()).toBeNull();
    await loadBranding(1500, "https://hub.example.com");
    expect(cachedBranding()?.name).toBe("Mulfu");

    answer = () => new Response("down", { status: 530, headers: { "content-type": "text/html" } });
    expect((await loadBranding(1500, "https://hub.example.com")).name).toBe("Mulfu");

    answer = () => json({ branding: {} });
    expect(await loadBranding(1500, "https://hub.example.com")).toBe(defaultBranding);
    expect(cachedBranding()).toBe(defaultBranding);
  });

  it("takes only the origin of an http(s) dashboard address", () => {
    const urlOf = (dashboardUrl: unknown) => parseBranding({ dashboardUrl }).dashboardUrl;
    expect(urlOf("https://in.example.com/")).toBe("https://in.example.com");
    expect(urlOf("https://in.example.com/app?x=1")).toBe("https://in.example.com");
    for (const bad of ["/dashboard", "javascript:alert(1)", "in.example.com", 5, null, undefined]) expect(urlOf(bad)).toBeNull();
  });

  it("merges nested groups and only accepts image data URLs", () => {
    expect(mergeBrandingSources({ landing: { headline: "a", enabled: true } }, { landing: { enabled: false } })).toEqual({
      landing: { headline: "a", enabled: false },
    });
    expect(parseBranding({ markUrl: "data:text/html;base64,PGgxPg==" }).markUrl).toBeNull();
    expect(parseBranding({ markUrl: "data:image/svg+xml;base64,PHN2Zz4=" }).markUrl).toBe("data:image/svg+xml;base64,PHN2Zz4=");
  });
});
