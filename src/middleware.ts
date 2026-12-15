import type { ViteDevServer } from "vite";
import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { isInsideDir } from "./paths.js";

/** Options for {@link createUI5Middleware}. */
export interface UI5MiddlewareOptions {
  webappDir: string;
  isESM: boolean;
}

/**
 * Creates a Vite dev-server middleware that serves static files from `webappDir`
 * for non-resource requests. `/resources/*` and `/test-resources/*` are not
 * handled here — configure a Vite proxy in your `vite.config.ts` to forward
 * those to the UI5 CDN of your choice.
 */
export function createUI5Middleware(options: UI5MiddlewareOptions) {
  const serveStaticFile = createStaticFileHandler(path.resolve(options.webappDir), options.isESM);
  return (server: ViteDevServer) => {
    server.middlewares.use(serveStaticFile);
  };
}

type Next = (err?: unknown) => void;

/**
 * Serves files from `webappDir` directly. Everything else goes to `next()`:
 * framework resources (for the user's proxy), HTML and, with `isESM`, scripts
 * and styles (for Vite's transform pipeline), and paths outside `webappDir`.
 */
function createStaticFileHandler(webappDir: string, isESM: boolean) {
  return async (req: IncomingMessage, res: ServerResponse, next: Next): Promise<void> => {
    const pathname = decodePathname(req.url || "");
    if (pathname === null || isHandledByVite(pathname, isESM)) return next();

    const localPath = path.resolve(webappDir, "." + path.normalize(pathname));
    if (!isInsideDir(webappDir, localPath)) return next();

    const stat = await fs.stat(localPath).catch(() => null);
    if (!stat?.isFile()) return next();

    const content = await fs.readFile(localPath);
    const contentType = contentTypes[path.extname(localPath).toLowerCase()];
    if (contentType) res.setHeader("Content-Type", contentType);
    res.end(content);
  };
}

function isHandledByVite(pathname: string, isESM: boolean): boolean {
  if (pathname.startsWith("/resources/") || pathname.startsWith("/test-resources/")) return true;
  // HTML goes through Vite's transform pipeline (HMR client injection etc.).
  if (pathname === "/" || pathname.endsWith(".html")) return true;
  // With isESM, .js/.css are ES module sources that Vite transforms.
  return isESM && (pathname.endsWith(".js") || pathname.endsWith(".css"));
}

/** Content types for files served from webappDir. Other files are sent without one. */
const contentTypes: Record<string, string> = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json",
  ".xml": "application/xml",
  ".css": "text/css; charset=utf-8",
  ".properties": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

/** Returns the URL's decoded pathname, or null when it contains invalid percent-encoding. */
function decodePathname(url: string): string | null {
  try {
    return decodeURIComponent(new URL(url, "http://localhost").pathname);
  } catch {
    return null;
  }
}
