import { describe, it, expect, vi } from "vitest";
import path from "node:path";
import type { Plugin } from "vite";
import ui5Plugin from "../src/index.js";

const fixtureDir = path.resolve(__dirname, "fixtures/app");
const webappDir = path.resolve(fixtureDir, "webapp");
/** Fixture UI5 config without customMiddleware: mounting it is a no-op. */
const fixtureUI5Config = path.join(fixtureDir, "ui5.yaml");

function findIn(plugins: Plugin[], name: string) {
  const plugin = plugins.find((p) => p.name === name);
  if (!plugin) throw new Error(`plugin ${name} not found`);
  return plugin;
}

function findPlugin(opts: Parameters<typeof ui5Plugin>[0], name: string) {
  return findIn(ui5Plugin(opts) as Plugin[], name);
}

function mainPlugin(opts: Parameters<typeof ui5Plugin>[0] = {}) {
  return findPlugin(opts, "vite-plugin-ui5");
}

function resolverPlugin(opts: Parameters<typeof ui5Plugin>[0] = {}) {
  return findPlugin(opts, "vite-plugin-ui5:resolver");
}

describe("plugin — factory", () => {
  it("returns the main, resolver and ESM plugins", () => {
    const plugins = ui5Plugin({ webappPath: webappDir }) as any[];
    expect(plugins.map((p) => p.name)).toEqual([
      "vite-plugin-ui5",
      "vite-plugin-ui5:resolver",
      "vite-plugin-ui5:esm",
    ]);
  });
});

describe("plugin — config() hook", () => {
  it("returns webappDir as root", () => {
    const result = (
      mainPlugin({
        webappPath: webappDir,
      }) as any
    ).config({});
    expect(result.root).toBe(webappDir);
    expect(result.resolve).toBeUndefined();
  });

  it("defaults appType to mpa so unknown paths 404 instead of serving index.html", () => {
    const result = (mainPlugin({ webappPath: webappDir }) as any).config({});
    expect(result.appType).toBe("mpa");
  });

  it("keeps a user-provided appType", () => {
    const result = (mainPlugin({ webappPath: webappDir }) as any).config({ appType: "spa" });
    expect(result.appType).toBe("spa");
  });
});

describe("plugin — configResolved() hook", () => {
  it("keeps the app settings when Vite root matches the suggested root", () => {
    const plugins = ui5Plugin({ webappPath: webappDir }) as Plugin[];
    (findIn(plugins, "vite-plugin-ui5") as any).configResolved({ root: webappDir });
    const resolver = findIn(plugins, "vite-plugin-ui5:resolver") as any;
    expect(resolver.resolveId("test/app/Component")).toBe(path.join(webappDir, "Component.js"));
  });

  it("re-reads the app settings for a user-set Vite root", () => {
    const plugins = ui5Plugin({ webappPath: webappDir }) as Plugin[];
    // fixtureDir has no manifest.json, so the namespace falls back to my.app.
    (findIn(plugins, "vite-plugin-ui5") as any).configResolved({ root: fixtureDir });
    const resolver = findIn(plugins, "vite-plugin-ui5:resolver") as any;
    expect(resolver.resolveId("test/app/Component")).toBeNull();
    expect(resolver.resolveId("my/app/webapp/Component")).toBe(
      path.join(webappDir, "Component.js"),
    );
  });
});

describe("plugin — configureServer() hook", () => {
  it("registers middleware and watches webappDir", async () => {
    const plugin = mainPlugin({
      webappPath: webappDir,
      ui5ConfigPath: fixtureUI5Config,
    });
    const add = vi.fn();
    const use = vi.fn();
    const on = vi.fn();
    await (plugin as any).configureServer({
      middlewares: { use },
      watcher: { add, on },
      config: { logger: { info: vi.fn() } },
    });
    expect(use).toHaveBeenCalled();
    expect(add).toHaveBeenCalledWith(webappDir);
    expect(on).toHaveBeenCalledWith("change", expect.any(Function));
  });
});

describe("plugin — configureServer() restart handling", () => {
  async function start() {
    const plugin = mainPlugin({ webappPath: webappDir, ui5ConfigPath: fixtureUI5Config });
    const on = vi.fn();
    const restart = vi.fn();
    const info = vi.fn();
    await (plugin as any).configureServer({
      middlewares: { use: vi.fn() },
      watcher: { add: vi.fn(), on },
      config: { logger: { info } },
      restart,
    });
    return { handler: on.mock.calls[0][1] as (file: string) => void, restart, info };
  }

  it("restarts the server when ui5.yaml changes", async () => {
    const { handler, restart, info } = await start();
    handler(fixtureUI5Config);
    expect(restart).toHaveBeenCalledOnce();
    expect(info).toHaveBeenCalledWith(expect.stringContaining("ui5.yaml changed"));
  });

  it("ignores changes to other files", async () => {
    const { handler, restart } = await start();
    handler(path.join(webappDir, "Component.js"));
    expect(restart).not.toHaveBeenCalled();
  });
});

describe("plugin — ui5ConfigPath resolution", () => {
  it("resolves ui5ConfigPath against cwd, ignoring the Vite config file location", async () => {
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(fixtureDir);
    const plugin = mainPlugin({ webappPath: webappDir, ui5ConfigPath: "ui5.yaml" });
    cwd.mockRestore();
    (plugin as any).configResolved({
      root: webappDir,
      configFile: path.join(fixtureDir, "config/vite.config.ts"),
    });
    const add = vi.fn();
    const on = vi.fn();
    const restart = vi.fn();
    await (plugin as any).configureServer({
      middlewares: { use: vi.fn() },
      watcher: { add, on },
      config: { logger: { info: vi.fn() } },
      restart,
    });
    expect(add).toHaveBeenCalledWith(fixtureUI5Config);
    on.mock.calls[0][1](fixtureUI5Config);
    expect(restart).toHaveBeenCalledOnce();
  });
});

describe("plugin — configureServer() without ui5ConfigPath", () => {
  async function start(ui5ConfigPath: string | undefined) {
    const plugin = mainPlugin({ webappPath: webappDir, ui5ConfigPath });
    const add = vi.fn();
    const on = vi.fn();
    const info = vi.fn();
    await (plugin as any).configureServer({
      middlewares: { use: vi.fn() },
      watcher: { add, on },
      config: { logger: { info } },
    });
    return { add, on, info };
  }

  it.each([undefined, ""] as const)(
    "does not watch or restart on ui5.yaml when ui5ConfigPath is %j",
    async (value) => {
      const { add, on } = await start(value);
      expect(add).toHaveBeenCalledTimes(1);
      expect(add).toHaveBeenCalledWith(webappDir);
      expect(on).not.toHaveBeenCalled();
    },
  );

  it("logs a hint when ui5ConfigPath is unset", async () => {
    const { info } = await start(undefined);
    expect(info).toHaveBeenCalledOnce();
    expect(info).toHaveBeenCalledWith(expect.stringContaining('ui5ConfigPath: "ui5.yaml"'));
  });

  it("does not log the hint when ui5ConfigPath is set", async () => {
    const { info } = await start(fixtureUI5Config);
    expect(info).not.toHaveBeenCalled();
  });
});

describe("plugin — closeBundle() hook", () => {
  it("disposes custom middleware without throwing", async () => {
    const plugin = mainPlugin({ webappPath: webappDir });
    await expect((plugin as any).closeBundle()).resolves.toBeUndefined();
  });
});

describe("plugin — transform() hook", () => {
  it("transforms .view.xml to ESM string export", async () => {
    const plugin = mainPlugin({ webappPath: webappDir });
    const xmlContent = '<mvc:View xmlns:mvc="sap.ui.core.mvc"></mvc:View>';
    const result = await (plugin as any).transform(xmlContent, "/path/Main.view.xml");
    expect(result.code).toContain("export default");
    expect(result.code).toContain(JSON.stringify(xmlContent));
  });

  it("transforms .fragment.xml to ESM string export", async () => {
    const plugin = mainPlugin({ webappPath: webappDir });
    const result = await (plugin as any).transform(
      "<core:FragmentDefinition/>",
      "/path/Dialog.fragment.xml",
    );
    expect(result.code).toContain("export default");
  });

  it("returns null for non-matching file types", async () => {
    const plugin = mainPlugin({ webappPath: webappDir });
    expect(await (plugin as any).transform("body {}", "/path/styles.css")).toBeNull();
  });

  it("does not add ESM syntax to UI5 resources", async () => {
    const plugin = mainPlugin({ webappPath: webappDir });
    expect(
      await (plugin as any).transform("sap.ui.define([]);", "/resources/sap-ui-core.js"),
    ).toBeNull();
  });
});

describe("plugin — load() hook", () => {
  it("returns null for non-UI5-ESM ids", () => {
    const plugin = mainPlugin({ webappPath: webappDir });
    expect((plugin as any).load("/some/regular/file.js")).toBeNull();
  });

  it("generates sap.ui.require wrapper for UI5 ESM prefix", () => {
    const plugin = mainPlugin({ webappPath: webappDir });
    const result = (plugin as any).load("\0vite-plugin-ui5:ui5-esm:sap/m/Button");
    expect(result).toContain('sap.ui.require(["sap/m/Button"]');
    expect(result).toContain("export default moduleExport");
  });
});

describe("plugin — handleHotUpdate() hook", () => {
  it("triggers full reload for files inside webappDir", () => {
    const plugin = mainPlugin({ webappPath: webappDir });
    const send = vi.fn();
    const result = (plugin as any).handleHotUpdate({
      file: path.join(webappDir, "Component.js"),
      server: { ws: { send } },
    });
    expect(send).toHaveBeenCalledWith({ type: "full-reload", path: "*" });
    expect(result).toEqual([]);
  });

  it("returns undefined for files outside webappDir", () => {
    const plugin = mainPlugin({ webappPath: webappDir });
    const send = vi.fn();
    const result = (plugin as any).handleHotUpdate({
      file: "/some/other/dir/file.js",
      server: { ws: { send } },
    });
    expect(send).not.toHaveBeenCalled();
    expect(result).toBeUndefined();
  });
});

describe("plugin — resolverPlugin.resolveId()", () => {
  it("resolves sap/ modules to virtual ESM prefix", () => {
    const plugin = resolverPlugin({
      webappPath: webappDir,
    });
    expect((plugin as any).resolveId("sap/m/Button")).toBe(
      "\0vite-plugin-ui5:ui5-esm:sap/m/Button",
    );
  });

  it("returns null for unrecognized sources", () => {
    const plugin = resolverPlugin({
      webappPath: webappDir,
    });
    expect((plugin as any).resolveId("lodash")).toBeNull();
  });
});
