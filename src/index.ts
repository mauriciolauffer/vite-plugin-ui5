import type { PluginOption, Plugin, ViteDevServer } from "vite";
import { loadUI5Config, type UI5PluginOptions } from "./config.js";
import { createUI5Resolver, UI5_ESM_MODULE_PREFIX } from "./resolver.js";
import { createUI5Middleware } from "./middleware.js";
import { mountUI5CustomMiddleware } from "./ui5-middleware-loader.js";
import path from "node:path";
import * as babel from "@babel/core";

const noopDispose = async (): Promise<void> => {};

/** Resolves `ui5ConfigPath` against `baseDir`. A falsy value means "do not load a UI5 config". */
function resolveUI5ConfigPath(option: string | undefined, baseDir: string) {
  return option ? path.resolve(baseDir, option) : undefined;
}

/** Tells users that UI5 Tooling middleware is only mounted when `ui5ConfigPath` is set. */
function hintAboutIgnoredUI5Config(server: ViteDevServer) {
  server.config.logger.info(
    '[vite-plugin-ui5] ui5.yaml is not loaded. If required, set ui5ConfigPath: "ui5.yaml" to mount its UI5 Tooling server.customMiddleware.',
  );
}

/**
 * Vite plugin for developing and building UI5 applications without `@ui5/cli`.
 *
 * Registers two Vite plugins:
 * - **`vite-plugin-ui5`** — sets Vite's root to the webapp directory, serves
 *   static webapp files, transforms `.view.xml` / `.fragment.xml` to ESM string
 *   exports, and optionally transpiles app ESM source to AMD via
 *   `babel-plugin-transform-modules-ui5` when `isESM: true`.
 *   UI5 framework resources (`/resources/*`, `/test-resources/*`) are not proxied
 *   by this plugin — configure a Vite `server.proxy` in your `vite.config.ts`
 *   to forward those to the UI5 CDN of your choice.
 *   When `ui5ConfigPath` is set, UI5 Tooling `server.customMiddleware` entries
 *   are loaded from that file when their extensions return Connect-compatible
 *   handlers. Without it, `ui5.yaml` is not read.
 * - **`vite-plugin-ui5:resolver`** — resolves app-namespace and `sap/*`
 *   imports to their local files or virtual ESM wrappers.
 *
 * @example
 * ```ts
 * // vite.config.ts
 * import { defineConfig } from "vite";
 * import { ui5 } from "vite-plugin-ui5";
 *
 * export default defineConfig({ plugins: [ui5()] });
 * ```
 */
export function ui5(options: UI5PluginOptions = {}): PluginOption[] {
  // Initial load using cwd — used only to suggest root in config().
  const initial = loadUI5Config(options);
  // Re-resolved in configResolved: relative paths are based on the Vite config file directory.
  let ui5ConfigPath = resolveUI5ConfigPath(options.ui5ConfigPath, process.cwd());
  let disposeCustomMiddleware = noopDispose;

  // Re-resolved in configResolved once Vite's final root is known.
  // If the user set root explicitly, their value wins over the plugin suggestion.
  let resolved = initial;
  let middleware = createUI5Middleware({
    webappDir: initial.webappDir,
    isESM: initial.isESM,
  });
  let resolver = createUI5Resolver({
    appNamespace: initial.appNamespace,
    webappDir: initial.webappDir,
    aliases: options.aliases,
  });

  const mainPlugin: Plugin = {
    name: "vite-plugin-ui5",
    enforce: "pre",

    config() {
      return {
        root: initial.webappDir,
      };
    },

    configResolved(config) {
      ui5ConfigPath = resolveUI5ConfigPath(
        options.ui5ConfigPath,
        config.configFile ? path.dirname(config.configFile) : process.cwd(),
      );
      // If the user set root explicitly it differs from what the plugin suggested.
      // Re-run loadUI5Config with webappPath overridden to the user's root so all
      // derived values (appNamespace, manifest) stay consistent.
      if (config.root !== initial.webappDir) {
        resolved = loadUI5Config({ ...options, webappPath: config.root });
        middleware = createUI5Middleware({
          webappDir: resolved.webappDir,
          isESM: resolved.isESM,
        });
        resolver = createUI5Resolver({
          appNamespace: resolved.appNamespace,
          webappDir: resolved.webappDir,
          aliases: options.aliases,
        });
      }
    },

    async configureServer(server) {
      middleware(server);
      // Vite only watches files it resolves as modules. Since the middleware
      // intercepts all files in webappDir before Vite registers them, we add
      // webappDir explicitly so the watcher fires on any change there.
      server.watcher.add(resolved.webappDir);
      const configPath = ui5ConfigPath;
      if (!configPath) {
        hintAboutIgnoredUI5Config(server);
        return;
      }
      server.watcher.add(configPath);
      server.watcher.on("change", (file) => {
        if (path.resolve(file) === configPath) {
          server.config.logger.info("[vite-plugin-ui5] ui5.yaml changed, restarting server");
          void server.restart();
        }
      });
      disposeCustomMiddleware = await mountUI5CustomMiddleware({
        server,
        configPath,
        projectRoot: path.dirname(configPath),
        sourcePath: resolved.webappDir,
      });
    },

    // Called when the dev server closes (including restarts).
    async closeBundle() {
      await disposeCustomMiddleware();
      disposeCustomMiddleware = noopDispose;
    },

    async transform(code, id) {
      if (id.endsWith(".view.xml") || id.endsWith(".fragment.xml")) {
        const escapedCode = JSON.stringify(code);
        return { code: `export default ${escapedCode};`, map: null };
      }

      // When isESM is true, transpile app files from ESM to AMD using
      // babel-plugin-transform-modules-ui5 so the UI5 loader can handle them.
      if (resolved.isESM && (id.endsWith(".js") || id.endsWith(".ts"))) {
        const rel = path.relative(resolved.webappDir, id);
        const isInWebappDir = rel && !rel.startsWith("..") && !path.isAbsolute(rel);
        if (!isInWebappDir) return null;

        const result = await babel.transformAsync(code, {
          filename: id,
          plugins: [["babel-plugin-transform-modules-ui5", { noWrapBeforeImport: true }]],
          presets: id.endsWith(".ts") ? ["@babel/preset-typescript"] : [],
          sourceMaps: true,
          configFile: false,
          babelrc: false,
        });

        if (result?.code == null) return null;
        return { code: result.code, map: (result.map as any) ?? null };
      }

      return null;
    },

    load(id) {
      if (!id.startsWith(UI5_ESM_MODULE_PREFIX)) {
        return null;
      }

      const moduleName = id.slice(UI5_ESM_MODULE_PREFIX.length);

      return `
const moduleExport = await new Promise((resolve, reject) => {
  sap.ui.require([${JSON.stringify(moduleName)}], resolve, reject);
});

export default moduleExport;
`;
    },

    handleHotUpdate({ file, server }) {
      const rel = path.relative(resolved.webappDir, file);
      const isInWebappDir = rel && !rel.startsWith("..") && !path.isAbsolute(rel);

      if (isInWebappDir) {
        server.ws.send({ type: "full-reload", path: "*" });
        return [];
      }
      return undefined;
    },
  };

  const resolverPlugin: Plugin = {
    name: "vite-plugin-ui5:resolver",
    enforce: "pre",
    resolveId(source) {
      return resolver.resolveId(source);
    },
  };

  return [mainPlugin, resolverPlugin];
}

export default ui5;
export { loadUI5Config } from "./config.js";
export { createUI5Resolver } from "./resolver.js";
export { createUI5Middleware } from "./middleware.js";
