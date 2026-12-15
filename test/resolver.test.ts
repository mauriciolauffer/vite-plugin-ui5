import { afterEach, beforeEach, describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createUI5Resolver } from "../src/resolver.js";

const fixtureDir = path.resolve(__dirname, "fixtures/app");
const webappDir = path.resolve(fixtureDir, "webapp");

describe("resolver.ts", () => {
  it("resolves app namespace paths", () => {
    const resolver = createUI5Resolver({ appNamespace: "test.app", webappDir });

    expect(resolver.resolveId("test/app/controller/Main.controller")).toBe(
      path.resolve(webappDir, "controller/Main.controller.js"),
    );
    expect(resolver.resolveId("test/app/Component")).toBe(path.resolve(webappDir, "Component.js"));
  });

  it("resolves sap/ framework modules to virtual ESM prefix", () => {
    const resolver = createUI5Resolver({ appNamespace: "test.app", webappDir });

    expect(resolver.resolveId("sap/m/Button")).toBe("\0vite-plugin-ui5:ui5-esm:sap/m/Button");
    expect(resolver.resolveId("sap/ui/core/mvc/Controller")).toBe(
      "\0vite-plugin-ui5:ui5-esm:sap/ui/core/mvc/Controller",
    );
  });

  it("strips .js extension from sap/ module IDs", () => {
    const resolver = createUI5Resolver({ appNamespace: "test.app", webappDir });
    expect(resolver.resolveId("sap/m/Button.js")).toBe("\0vite-plugin-ui5:ui5-esm:sap/m/Button");
  });

  it("returns null for unrecognized imports", () => {
    const resolver = createUI5Resolver({ appNamespace: "test.app", webappDir });
    expect(resolver.resolveId("lodash")).toBeNull();
    expect(resolver.resolveId("./relative/path")).toBeNull();
  });

  it("returns null for app namespace path when file does not exist", () => {
    const resolver = createUI5Resolver({ appNamespace: "test.app", webappDir });
    expect(resolver.resolveId("test/app/nonexistent/File")).toBeNull();
  });

  it("resolves custom alias to file", () => {
    const resolver = createUI5Resolver({
      appNamespace: "test.app",
      webappDir,
      aliases: { "@ctrl": "controller" },
    });
    expect(resolver.resolveId("@ctrl/Main.controller.js")).toBe(
      path.resolve(webappDir, "controller", "Main.controller.js"),
    );
  });

  it("falls through alias when resolved file does not exist", () => {
    const resolver = createUI5Resolver({
      appNamespace: "test.app",
      webappDir,
      aliases: { "@ctrl": "controller" },
    });
    expect(resolver.resolveId("@ctrl/Nonexistent")).toBeNull();
  });
});

describe("resolver.ts — file system changes and containment", () => {
  let tmpWebapp: string;

  beforeEach(() => {
    tmpWebapp = fs.mkdtempSync(path.join(os.tmpdir(), "ui5-resolver-"));
  });

  afterEach(() => {
    fs.rmSync(tmpWebapp, { recursive: true, force: true });
  });

  it("resolves a file created after a failed lookup", () => {
    const resolver = createUI5Resolver({ appNamespace: "test.app", webappDir: tmpWebapp });
    expect(resolver.resolveId("test/app/util/Later")).toBeNull();
    fs.mkdirSync(path.join(tmpWebapp, "util"));
    fs.writeFileSync(path.join(tmpWebapp, "util/Later.js"), "");
    expect(resolver.resolveId("test/app/util/Later")).toBe(path.join(tmpWebapp, "util/Later.js"));
  });

  it("stops resolving a file after it is deleted", () => {
    const file = path.join(tmpWebapp, "Gone.js");
    fs.writeFileSync(file, "");
    const resolver = createUI5Resolver({ appNamespace: "test.app", webappDir: tmpWebapp });
    expect(resolver.resolveId("test/app/Gone")).toBe(file);
    fs.unlinkSync(file);
    expect(resolver.resolveId("test/app/Gone")).toBeNull();
  });

  it("does not resolve namespace imports outside webappDir", () => {
    fs.writeFileSync(path.join(path.dirname(tmpWebapp), "outside-ns.js"), "");
    try {
      const resolver = createUI5Resolver({ appNamespace: "test.app", webappDir: tmpWebapp });
      expect(resolver.resolveId("test/app/../outside-ns")).toBeNull();
    } finally {
      fs.unlinkSync(path.join(path.dirname(tmpWebapp), "outside-ns.js"));
    }
  });

  it("does not let an alias sub-path climb out of the alias target", () => {
    fs.mkdirSync(path.join(tmpWebapp, "shared"));
    fs.writeFileSync(path.join(tmpWebapp, "secret.js"), "");
    fs.writeFileSync(path.join(tmpWebapp, "shared/Util.js"), "");
    const resolver = createUI5Resolver({
      appNamespace: "test.app",
      webappDir: tmpWebapp,
      aliases: { "@shared": "shared" },
    });
    expect(resolver.resolveId("@shared/Util")).toBe(path.join(tmpWebapp, "shared/Util.js"));
    expect(resolver.resolveId("@shared/../secret")).toBeNull();
  });

  it("allows an alias that points outside webappDir", () => {
    const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), "ui5-shared-"));
    try {
      fs.writeFileSync(path.join(sharedDir, "Util.ts"), "");
      const resolver = createUI5Resolver({
        appNamespace: "test.app",
        webappDir: tmpWebapp,
        aliases: { "@ext": sharedDir },
      });
      expect(resolver.resolveId("@ext/Util")).toBe(path.join(sharedDir, "Util.ts"));
    } finally {
      fs.rmSync(sharedDir, { recursive: true, force: true });
    }
  });
});
