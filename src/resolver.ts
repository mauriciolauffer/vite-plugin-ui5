import fs from "node:fs";
import path from "node:path";
import { isInsideDir } from "./paths.js";

/** Options for {@link createUI5Resolver}. */
export interface UI5ResolverOptions {
  appNamespace: string;
  webappDir: string;
  aliases?: Record<string, string>;
}

/** Virtual module prefix used to wrap UI5 AMD modules as Vite ESM imports. */
export const UI5_ESM_MODULE_PREFIX = "\0vite-plugin-ui5:ui5-esm:";

/**
 * Creates a module resolver that maps UI5-style import specifiers to their
 * actual files or virtual modules:
 *
 * 1. **Custom aliases** — user-defined mappings (e.g. `"@utils"` → `"./webapp/utils"`).
 * 2. **App namespace** — dot-separated namespace converted to a path under
 *    `webappDir` (e.g. `"my/app/controller/Main"` → `<webappDir>/controller/Main.js`).
 * 3. **SAP framework modules** — `sap/*` imports are wrapped in a virtual ESM
 *    module that loads the AMD module via `sap.ui.require` at runtime.
 *
 * File lookups are not cached, so files created or deleted while the dev
 * server runs resolve correctly on the next import.
 */
export function createUI5Resolver(options: UI5ResolverOptions) {
  const { appNamespace, webappDir, aliases = {} } = options;
  const namespacePrefix = appNamespace.replace(/\./g, "/") + "/";

  function resolveAlias(source: string): string | null {
    for (const [aliasKey, aliasPath] of Object.entries(aliases)) {
      if (source !== aliasKey && !source.startsWith(aliasKey + "/")) continue;
      const aliasDir = path.resolve(webappDir, aliasPath);
      const target = path.resolve(aliasDir, "." + source.slice(aliasKey.length));
      // The sub-path must not climb out of the alias target (e.g. "@utils/../../x").
      if (target !== aliasDir && !isInsideDir(aliasDir, target)) continue;
      const file = findFirstFile([target, target + ".js", target + ".ts"]);
      if (file) return file;
    }
    return null;
  }

  function resolveNamespace(source: string): string | null {
    const target = path.resolve(webappDir, source.slice(namespacePrefix.length));
    if (!isInsideDir(webappDir, target)) return null;
    return findFirstFile(
      ["", ".js", ".ts", ".controller.js", ".controller.ts"].map((ext) => target + ext),
    );
  }

  return {
    resolveId(source: string): string | null {
      const aliased = resolveAlias(source);
      if (aliased) return aliased;

      // A miss inside the app namespace does not fall through to the framework
      // resolver: returning null lets Vite surface a clear error.
      if (source.startsWith(namespacePrefix)) return resolveNamespace(source);

      if (source.startsWith("sap/")) return resolveFrameworkModule(source);

      return null;
    },
  };
}

/**
 * Loads a UI5 framework module (e.g. `sap/m/Button`) through a virtual ESM
 * wrapper that calls `sap.ui.require` at runtime.
 */
function resolveFrameworkModule(source: string): string {
  return `${UI5_ESM_MODULE_PREFIX}${source.replace(/\.js$/, "")}`;
}

/** Returns the first candidate that is an existing file, or null. */
function findFirstFile(candidates: string[]): string | null {
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // not found — try next
    }
  }
  return null;
}
