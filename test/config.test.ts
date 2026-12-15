import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadAppConfig, loadUI5Config } from "../src/config.js";

const fixtureDir = path.resolve(__dirname, "fixtures/app");

describe("loadAppConfig", () => {
  let tmpWebapp: string;

  beforeEach(() => {
    tmpWebapp = fs.mkdtempSync(path.join(os.tmpdir(), "ui5-config-"));
  });

  afterEach(() => {
    fs.rmSync(tmpWebapp, { recursive: true, force: true });
  });

  it("reads appNamespace from manifest.json", () => {
    const config = loadAppConfig({ webappPath: path.resolve(fixtureDir, "webapp") });
    expect(config.appNamespace).toBe("test.app");
  });

  it("defaults appNamespace to 'my.app' when manifest.json is missing", () => {
    const config = loadAppConfig({ webappPath: path.resolve(fixtureDir, "nonexistent-webapp") });
    expect(config.appNamespace).toBe("my.app");
  });

  it("defaults appNamespace to 'my.app' when manifest.json has no sap.app.id", () => {
    fs.writeFileSync(path.join(tmpWebapp, "manifest.json"), JSON.stringify({ "sap.app": {} }));
    expect(loadAppConfig({ webappPath: tmpWebapp }).appNamespace).toBe("my.app");
  });

  it("resolves webappPath against cwd and defaults it to 'webapp'", () => {
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(fixtureDir);
    try {
      expect(loadAppConfig().webappDir).toBe(path.join(fixtureDir, "webapp"));
      expect(loadAppConfig().appNamespace).toBe("test.app");
    } finally {
      cwd.mockRestore();
    }
  });

  it("isESM defaults to false and can be set to true", () => {
    expect(loadAppConfig({ webappPath: path.resolve(fixtureDir, "webapp") }).isESM).toBe(false);
    expect(
      loadAppConfig({ webappPath: path.resolve(fixtureDir, "webapp"), isESM: true }).isESM,
    ).toBe(true);
  });

  it("warns and continues on malformed manifest.json", () => {
    const badFixtureDir = path.resolve(__dirname, "fixtures/bad-manifest");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const config = loadAppConfig({ webappPath: path.resolve(badFixtureDir, "webapp") });
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("Failed to parse"));
      expect(config.appNamespace).toBe("my.app");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("keeps loadUI5Config as a deprecated alias", () => {
    expect(loadUI5Config).toBe(loadAppConfig);
  });
});
