import fs from "node:fs";
import path from "node:path";
import { createLogger } from "vite";

/** Options accepted by the `ui5()` Vite plugin factory. Relative paths are resolved against cwd. */
export interface UI5PluginOptions {
  /**
   * Path to the webapp directory, relative to cwd. Defaults to `"webapp"`.
   */
  webappPath?: string;
  /**
   * Path to the UI5 Tooling configuration file (usually `ui5.yaml`), relative to cwd.
   * Its `server.customMiddleware` entries are mounted in Vite.
   * When unset or empty, no UI5 configuration file is read.
   */
  ui5ConfigPath?: string;
  /**
   * Import aliases, mapping a specifier prefix to a path relative to the webapp
   * directory (e.g. `{ "@shared": "./shared" }` resolves `@shared/Util` to
   * `<webappDir>/shared/Util.js`). An alias may point outside the webapp directory.
   */
  aliases?: Record<string, string>;
  /**
   * Set to true when the app uses native ES module syntax (import/export, ES classes).
   * The plugin will use babel-plugin-transform-modules-ui5 to transpile app files to
   * AMD (sap.ui.define) at dev/build time so the UI5 loader can handle them at runtime.
   * Defaults to false (app already written in classic AMD style).
   */
  isESM?: boolean;
}

/** App settings derived from the plugin options and `manifest.json`. */
export interface AppConfig {
  appNamespace: string;
  webappDir: string;
  isESM: boolean;
}

const DEFAULT_APP_NAMESPACE = "my.app";

/**
 * Resolves the app settings from the plugin `options` and `manifest.json`.
 *
 * - `appNamespace` is taken from `manifest.json`'s `sap.app.id`, falling back
 *   to `"my.app"`.
 */
export function loadAppConfig(options: UI5PluginOptions = {}): AppConfig {
  const webappDir = path.resolve(options.webappPath || "webapp");
  return {
    appNamespace: readAppNamespace(path.join(webappDir, "manifest.json")),
    webappDir,
    isESM: options.isESM ?? false,
  };
}

/** @deprecated Use {@link loadAppConfig}. It only reads `manifest.json`, not a UI5 Tooling config. */
export const loadUI5Config = loadAppConfig;

function readAppNamespace(manifestPath: string): string {
  let source: string;
  try {
    source = fs.readFileSync(manifestPath, "utf8");
  } catch {
    return DEFAULT_APP_NAMESPACE;
  }

  try {
    const manifest = JSON.parse(source) as { "sap.app"?: { id?: unknown } };
    const id = manifest["sap.app"]?.id;
    return typeof id === "string" && id ? id : DEFAULT_APP_NAMESPACE;
  } catch (error) {
    createLogger().warn(
      `[vite-plugin-ui5] Failed to parse ${manifestPath}: ${(error as Error).message}`,
    );
    return DEFAULT_APP_NAMESPACE;
  }
}
