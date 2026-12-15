import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer, type Plugin } from "vite";
import ui5Plugin from "../src/index.js";

const fixtureDir = path.resolve(__dirname, "fixtures/app");
const webappDir = path.resolve(fixtureDir, "webapp");

function esmPlugin(opts: Parameters<typeof ui5Plugin>[0] = {}) {
  const plugin = (ui5Plugin(opts) as Plugin[]).find((p) => p.name === "vite-plugin-ui5:esm");
  if (!plugin) throw new Error("plugin vite-plugin-ui5:esm not found");
  return plugin;
}

describe("isESM babel transform", () => {
  it("does not transform files outside webappDir", async () => {
    const plugin = esmPlugin({ webappPath: webappDir, isESM: true });
    const result = await (plugin as any).transform(
      'import UIComponent from "sap/ui/core/UIComponent";',
      "/some/other/dir/Component.js",
    );
    expect(result).toBeNull();
  });

  it("does not transform when isESM=false", async () => {
    const plugin = esmPlugin({ webappPath: webappDir, isESM: false });
    const result = await (plugin as any).transform(
      "sap.ui.define([], function() {});",
      path.join(webappDir, "Component.js"),
    );
    expect(result).toBeNull();
  });

  it("does not transform non-script files", async () => {
    const plugin = esmPlugin({ webappPath: webappDir, isESM: true });
    const result = await (plugin as any).transform("body {}", path.join(webappDir, "style.css"));
    expect(result).toBeNull();
  });

  it("transpiles ESM to AMD for app .js files when isESM=true", async () => {
    const plugin = esmPlugin({ webappPath: webappDir, isESM: true });
    const result = await (plugin as any).transform(
      'import UIComponent from "sap/ui/core/UIComponent";\nexport default UIComponent.extend("test.app.Component", {});',
      path.join(webappDir, "Component.js"),
    );
    expect(result).not.toBeNull();
    expect(result.code).toContain("sap.ui.define");
    expect(result.code).not.toContain("import ");
  });

  it("transpiles ESM to AMD for app .ts files once Vite has stripped the types", async () => {
    const plugin = esmPlugin({ webappPath: webappDir, isESM: true });
    const result = await (plugin as any).transform(
      'import UIComponent from "sap/ui/core/UIComponent";\nexport default class Component extends UIComponent { init() { super.init(); } }',
      path.join(webappDir, "Component.ts"),
    );
    expect(result).not.toBeNull();
    expect(result.code).toContain("sap.ui.define");
    expect(result.code).not.toContain("import ");
  });
});

describe("isESM transform in a Vite dev server", () => {
  it("strips TypeScript with Vite and converts the result to AMD", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vite-plugin-ui5-esm-"));
    const webapp = path.join(root, "webapp");
    fs.mkdirSync(webapp);
    fs.writeFileSync(
      path.join(webapp, "manifest.json"),
      JSON.stringify({ "sap.app": { id: "test.app" } }),
    );
    fs.writeFileSync(
      path.join(webapp, "Component.ts"),
      [
        'import UIComponent from "sap/ui/core/UIComponent";',
        'import type { Metadata } from "./types";',
        "export default class Component extends UIComponent {",
        "  private count: number = 0;",
        "  public init(): void {",
        "    super.init();",
        "  }",
        "}",
      ].join("\n"),
    );

    const server = await createServer({
      configFile: false,
      logLevel: "silent",
      server: { middlewareMode: true, ws: false },
      optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [ui5Plugin({ webappPath: webapp, isESM: true })],
    });
    try {
      const result = await server.transformRequest("/Component.ts");
      expect(result).not.toBeNull();
      expect(result!.code).toContain("sap.ui.define");
      expect(result!.code).not.toContain(": void");
      expect(result!.code).not.toContain("./types");
      expect(result!.map).toBeTruthy();
    } finally {
      await server.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
