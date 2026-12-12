/**
 * Test environment for the dashboard: a browser-like DOM (happy-dom),
 * Testing Library cleanup between tests, and the few browser APIs
 * happy-dom does not provide.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost:5173/" });

const { afterEach } = await import("bun:test");
const { cleanup } = await import("@testing-library/react");

afterEach(() => {
  cleanup();
  // Some tests move the page to another address; put it back so the next
  // file (in any order) starts at the same origin.
  if (window.location.href !== "http://localhost:5173/" && !window.location.href.startsWith("http://localhost:5173/#")) {
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("http://localhost:5173/");
  }
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.location.hash = "";
});

// Rinci UI's Modal switches to a drawer below 768px; default to a desktop width.
if (!window.matchMedia || !("addEventListener" in window.matchMedia("(min-width: 0px)"))) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }),
  });
}

if (!("ResizeObserver" in globalThis)) {
  class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: ResizeObserver });
}

// Vite's `?raw` imports (the docs pages read Markdown that way).
const { plugin } = await import("bun");
plugin({
  name: "raw-text",
  setup(build) {
    build.onLoad({ filter: /\.md$/ }, async (args) => ({
      contents: `export default ${JSON.stringify(await Bun.file(args.path.replace(/\?raw$/, "")).text())};`,
      loader: "js",
    }));
    build.onResolve({ filter: /\?raw$/ }, (args) => ({
      path: Bun.resolveSync(args.path.replace(/\?raw$/, ""), args.importer.replace(/[\\/][^\\/]+$/, "")),
    }));
  },
});
