import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createUI5Middleware } from "../src/middleware.js";

const fixtureDir = path.resolve(__dirname, "fixtures/app");
const webappDir = path.resolve(fixtureDir, "webapp");

function makeReqRes(url: string) {
  const req = { url, headers: { "user-agent": "test" } } as unknown as IncomingMessage;
  const chunks: Buffer[] = [];
  let statusCode = 200;
  const headers: Record<string, string> = {};
  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(v: number) {
      statusCode = v;
    },
    setHeader: (k: string, v: string) => {
      headers[k] = v;
    },
    end: vi.fn((data?: Buffer | string) => {
      if (data) chunks.push(Buffer.from(data));
    }),
    pipe: vi.fn(),
  } as unknown as ServerResponse;
  return { req, res, headers, chunks };
}

function setup(opts: Partial<Parameters<typeof createUI5Middleware>[0]> = {}) {
  const middleware = createUI5Middleware({
    webappDir,
    isESM: false,
    ...opts,
  });
  let handler!: (...args: unknown[]) => Promise<void>;
  middleware({
    middlewares: {
      use: (fn: (...args: unknown[]) => Promise<void>) => {
        handler = fn;
      },
    },
  } as any);
  return handler;
}

describe("middleware.ts — static file serving", () => {
  it("serves .xml with application/xml content-type", async () => {
    const handler = setup();
    const { req, res, headers } = makeReqRes("/view/Main.view.xml");
    await handler(req, res, vi.fn());
    expect(headers["Content-Type"]).toBe("application/xml");
    expect(res.end).toHaveBeenCalled();
  });

  it("serves .json with application/json content-type", async () => {
    const handler = setup();
    const { req, res, headers } = makeReqRes("/manifest.json");
    await handler(req, res, vi.fn());
    expect(headers["Content-Type"]).toBe("application/json");
    expect(res.end).toHaveBeenCalled();
  });

  it("serves .js in classic mode (isESM=false)", async () => {
    const handler = setup({ isESM: false });
    const { req, res } = makeReqRes("/Component.js");
    const next = vi.fn();
    await handler(req, res, next);
    expect(res.end).toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it("passes .js to Vite in ESM mode (isESM=true)", async () => {
    const handler = setup({ isESM: true });
    const { req, res } = makeReqRes("/Component.js");
    const next = vi.fn();
    await handler(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(res.end).not.toHaveBeenCalled();
  });

  it("strips query string when resolving path", async () => {
    const handler = setup();
    const { req, res } = makeReqRes("/manifest.json?v=123");
    await handler(req, res, vi.fn());
    expect(res.end).toHaveBeenCalled();
  });

  it("strips hash fragment when resolving path", async () => {
    const handler = setup();
    const { req, res } = makeReqRes("/manifest.json#section");
    await handler(req, res, vi.fn());
    expect(res.end).toHaveBeenCalled();
  });

  it("calls next() for non-existent file", async () => {
    const handler = setup();
    const { req, res } = makeReqRes("/nonexistent.js");
    const next = vi.fn();
    await handler(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it("calls next() for path traversal", async () => {
    const handler = setup();
    const { req, res } = makeReqRes("/../../../etc/passwd");
    const next = vi.fn();
    await handler(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it("calls next() for directory path (not a file)", async () => {
    const handler = setup();
    const { req, res } = makeReqRes("/controller");
    const next = vi.fn();
    await handler(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it("calls next() when req.url is undefined", async () => {
    const handler = setup();
    const req = { url: undefined, headers: {} } as unknown as IncomingMessage;
    const { res } = makeReqRes("/");
    const next = vi.fn();
    await handler(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it("calls next() for .html files so Vite's transform pipeline runs", async () => {
    const handler = setup();
    const { req, res } = makeReqRes("/index.html");
    const next = vi.fn();
    await handler(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(res.end).not.toHaveBeenCalled();
  });
});

describe("middleware.ts — proxy pass-through", () => {
  it("calls next() for /resources/* requests", async () => {
    const handler = setup();
    const { req, res } = makeReqRes("/resources/sap-ui-core.js");
    const next = vi.fn();
    await handler(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(res.end).not.toHaveBeenCalled();
  });

  it("calls next() for /test-resources/* requests", async () => {
    const handler = setup();
    const { req, res } = makeReqRes("/test-resources/sap/ui/qunit/QUnitUtils.js");
    const next = vi.fn();
    await handler(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(res.end).not.toHaveBeenCalled();
  });
});

describe("middleware.ts — content types and URL decoding", () => {
  let tmpWebapp: string;

  beforeEach(() => {
    tmpWebapp = fs.mkdtempSync(path.join(os.tmpdir(), "ui5-middleware-"));
  });

  afterEach(() => {
    fs.rmSync(tmpWebapp, { recursive: true, force: true });
  });

  it.each([
    ["i18n.properties", "text/plain; charset=utf-8"],
    ["style.css", "text/css; charset=utf-8"],
    ["logo.svg", "image/svg+xml"],
    ["logo.PNG", "image/png"],
    ["font.woff2", "font/woff2"],
  ])("serves %s as %s in classic mode", async (file, contentType) => {
    fs.writeFileSync(path.join(tmpWebapp, file), "x");
    const handler = setup({ webappDir: tmpWebapp });
    const { req, res, headers } = makeReqRes(`/${file}`);
    await handler(req, res, vi.fn());
    expect(headers["Content-Type"]).toBe(contentType);
  });

  it("serves unknown file types without a content type", async () => {
    fs.writeFileSync(path.join(tmpWebapp, "data.bin"), "x");
    const handler = setup({ webappDir: tmpWebapp });
    const { req, res, headers } = makeReqRes("/data.bin");
    await handler(req, res, vi.fn());
    expect(res.end).toHaveBeenCalled();
    expect(headers["Content-Type"]).toBeUndefined();
  });

  it("decodes percent-encoded paths", async () => {
    fs.mkdirSync(path.join(tmpWebapp, "i18n"));
    fs.writeFileSync(path.join(tmpWebapp, "i18n/my file ü.properties"), "key=value");
    const handler = setup({ webappDir: tmpWebapp });
    const { req, res, chunks } = makeReqRes("/i18n/my%20file%20%C3%BC.properties");
    await handler(req, res, vi.fn());
    expect(Buffer.concat(chunks).toString()).toBe("key=value");
  });

  it("calls next() for invalid percent-encoding", async () => {
    const handler = setup({ webappDir: tmpWebapp });
    const { req, res } = makeReqRes("/bad%E0%A4%A.json");
    const next = vi.fn();
    await handler(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(res.end).not.toHaveBeenCalled();
  });

  it("calls next() for encoded path traversal", async () => {
    const handler = setup({ webappDir: tmpWebapp });
    const { req, res } = makeReqRes("/..%2f..%2fetc%2fpasswd");
    const next = vi.fn();
    await handler(req, res, next);
    expect(next).toHaveBeenCalled();
    expect(res.end).not.toHaveBeenCalled();
  });
});
