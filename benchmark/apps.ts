import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const playgroundDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../playground");

/** A playground app benchmarked with both `ui5 serve` and Vite. */
export interface BenchApp {
  /** Playground directory name, also used as the benchmark group name. */
  name: string;
  /** What the app exercises, shown in the benchmark group title. */
  useCase: string;
  dir: string;
  /** Config passed to `ui5 serve --config`, relative to `dir`. */
  ui5Config: string;
  /** Config passed to `vite --config`, relative to `dir`. */
  viteConfig: string;
  /** Requests made per app load: every file in `webapp/`, then `extraRequests`. */
  requests: string[];
}

/**
 * Lists every file in `<dir>/webapp` as a request path, with `index.html` first.
 * Skipped: dot-folders (tool output such as `.devtools-oxc`) and `test/` (QUnit
 * and OPA pages, not loaded by the app). `.ts` files are requested as `.js`,
 * as the UI5 loader does.
 */
function webappRequests(dir: string): string[] {
  const webappDir = path.join(dir, "webapp");
  const requests = fs
    .readdirSync(webappDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(webappDir, path.join(entry.parentPath, entry.name)))
    .filter((file) => !file.split(path.sep).some((part) => part.startsWith(".") || part === "test"))
    .map((file) => "/" + file.split(path.sep).join("/").replace(/\.ts$/, ".js"))
    .toSorted();
  return ["/index.html", ...requests.filter((request) => request !== "/index.html")];
}

function defineApp(
  name: string,
  useCase: string,
  options: { ui5Config: string; viteConfig: string; extraRequests?: string[] },
): BenchApp {
  const dir = path.join(playgroundDir, name);
  return {
    name,
    useCase,
    dir,
    ui5Config: options.ui5Config,
    viteConfig: options.viteConfig,
    requests: [...webappRequests(dir), ...(options.extraRequests ?? [])],
  };
}

export const apps: BenchApp[] = [
  defineApp("ui5-app", "classic AMD JavaScript, static files only", {
    ui5Config: "ui5.yaml",
    viteConfig: "vite.bench.config.ts",
  }),
  defineApp("ui5-typescript", "TypeScript converted to AMD", {
    ui5Config: "ui5-bench.yaml",
    viteConfig: "vite.bench.config.ts",
  }),
  defineApp("ui5-custom-plugins", "Fiori elements with the fe-mockserver UI5 middleware", {
    ui5Config: "ui5.yaml",
    viteConfig: "vite.config.ts",
    // OData calls answered by the mockserver middleware, not files in webapp/.
    extraRequests: ["/odata/v4/catalog/$metadata", "/odata/v4/catalog/Books?$count=true&$top=30"],
  }),
];
