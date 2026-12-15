import type { Plugin, PluginOption, ResolvedConfig, Rollup, ViteDevServer } from "vite";
import type * as Babel from "@babel/core";
import { loadUI5Config, type UI5PluginOptions } from "./config.js";
import { createUI5Resolver, UI5_ESM_MODULE_PREFIX } from "./resolver.js";
import { createUI5Middleware } from "./middleware.js";
import { mountUI5CustomMiddleware } from "./ui5-middleware-loader.js";
import { isInsideDir } from "./paths.js";
import path from "node:path";

/**
 * Vite plugin for developing and building UI5 applications without `@ui5/cli`.
 *
 * Registers three Vite plugins:
 * - **`vite-plugin-ui5`** — sets Vite's root to the webapp directory, serves
 *   static webapp files and transforms `.view.xml` / `.fragment.xml` to ESM
 *   string exports.
 *   UI5 framework resources (`/resources/*`, `/test-resources/*`) are not proxied
 *   by this plugin — configure a Vite `server.proxy` in your `vite.config.ts`
 *   to forward those to the UI5 CDN of your choice.
 *   When `ui5ConfigPath` is set, UI5 Tooling `server.customMiddleware` entries
 *   are loaded from that file when their extensions return Connect-compatible
 *   handlers. Without it, `ui5.yaml` is not read.
 * - **`vite-plugin-ui5:resolver`** — resolves app-namespace and `sap/*`
 *   imports to their local files or virtual ESM wrappers.
 * - **`vite-plugin-ui5:esm`** — when `isESM: true`, transpiles app ESM source
 *   to AMD via `babel-plugin-transform-modules-ui5`. It runs after Vite's
 *   built-in TypeScript transform, so Babel never sees type annotations.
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
  const state = createPluginState(options);
  return [createMainPlugin(state), createResolverPlugin(state), createEsmPlugin(state)];
}

export default ui5;
export { loadUI5Config } from "./config.js";
export { createUI5Resolver } from "./resolver.js";
export { createUI5Middleware } from "./middleware.js";

type UI5Config = ReturnType<typeof loadUI5Config>;

/** State shared by the three plugins. Fields are replaced once Vite's config is resolved. */
interface PluginState {
  readonly options: UI5PluginOptions;
  /** Config loaded from cwd. Only used to suggest Vite's root in `config()`. */
  readonly initial: UI5Config;
  /** Config for Vite's final root. Differs from `initial` when the user sets `root`. */
  config: UI5Config;
  serveWebapp: ReturnType<typeof createUI5Middleware>;
  resolver: ReturnType<typeof createUI5Resolver>;
  /** Absolute path of the UI5 Tooling config, or undefined when none is loaded. */
  ui5ConfigPath: string | undefined;
  disposeCustomMiddleware: () => Promise<void>;
}

const noopDispose = async (): Promise<void> => {};

function createPluginState(options: UI5PluginOptions): PluginState {
  const initial = loadUI5Config(options);
  return {
    options,
    initial,
    config: initial,
    serveWebapp: createWebappMiddleware(initial),
    resolver: createResolver(initial, options),
    ui5ConfigPath: resolveUI5ConfigPath(options.ui5ConfigPath, process.cwd()),
    disposeCustomMiddleware: noopDispose,
  };
}

function createMainPlugin(state: PluginState): Plugin {
  return {
    name: "vite-plugin-ui5",
    enforce: "pre",

    config(userConfig) {
      return {
        root: state.initial.webappDir,
        // "mpa" disables Vite's SPA fallback. Unknown paths then return 404,
        // as with `ui5 serve`, instead of index.html. For example, UI5 flex
        // requests /sap/bc/lrep/* and cannot parse an HTML response.
        appType: userConfig.appType ?? "mpa",
      };
    },

    configResolved(viteConfig) {
      applyResolvedViteConfig(state, viteConfig);
    },

    async configureServer(server) {
      state.serveWebapp(server);
      // Vite only watches files it resolves as modules. Since the middleware
      // intercepts all files in webappDir before Vite registers them, we add
      // webappDir explicitly so the watcher fires on any change there.
      server.watcher.add(state.config.webappDir);
      await mountUI5ConfigMiddleware(state, server);
    },

    // Called when the dev server closes (including restarts).
    async closeBundle() {
      await state.disposeCustomMiddleware();
      state.disposeCustomMiddleware = noopDispose;
    },

    transform(code, id) {
      if (id.endsWith(".view.xml") || id.endsWith(".fragment.xml")) {
        return { code: `export default ${JSON.stringify(code)};`, map: null };
      }
      return null;
    },

    load(id) {
      if (!id.startsWith(UI5_ESM_MODULE_PREFIX)) return null;
      return createUI5ModuleWrapper(id.slice(UI5_ESM_MODULE_PREFIX.length));
    },

    handleHotUpdate({ file, server }) {
      if (!isInsideDir(state.config.webappDir, file)) return undefined;
      server.ws.send({ type: "full-reload", path: "*" });
      return [];
    },
  };
}

function createResolverPlugin(state: PluginState): Plugin {
  return {
    name: "vite-plugin-ui5:resolver",
    enforce: "pre",
    resolveId(source) {
      return state.resolver.resolveId(source);
    },
  };
}

/**
 * Has no `enforce`: normal-order plugins run after Vite's built-in TypeScript
 * transform, so `.ts` files arrive as plain JS and Babel only converts ESM to
 * AMD (`sap.ui.define`) for the UI5 loader.
 */
function createEsmPlugin(state: PluginState): Plugin {
  return {
    name: "vite-plugin-ui5:esm",

    async transform(code, id) {
      if (!isAppScript(state.config, id)) return null;

      const babel = await loadBabel();
      const result = await babel.transformAsync(code, {
        filename: id,
        plugins: [["babel-plugin-transform-modules-ui5", { noWrapBeforeImport: true }]],
        sourceMaps: true,
        configFile: false,
        babelrc: false,
      });

      if (result?.code == null) return null;
      return { code: result.code, map: (result.map as Rollup.SourceMapInput | null) ?? null };
    },
  };
}

/**
 * Re-resolves paths once Vite's config is final: `ui5ConfigPath` is relative to
 * the Vite config file, and a user-set `root` replaces the suggested webapp dir.
 */
function applyResolvedViteConfig(state: PluginState, viteConfig: ResolvedConfig): void {
  const configDir = viteConfig.configFile ? path.dirname(viteConfig.configFile) : process.cwd();
  state.ui5ConfigPath = resolveUI5ConfigPath(state.options.ui5ConfigPath, configDir);

  if (viteConfig.root !== state.initial.webappDir) {
    // Re-run with the user's root so appNamespace and manifest stay consistent.
    state.config = loadUI5Config({ ...state.options, webappPath: viteConfig.root });
    state.serveWebapp = createWebappMiddleware(state.config);
    state.resolver = createResolver(state.config, state.options);
  }
}

/** Mounts `server.customMiddleware` from the UI5 config and restarts Vite when that file changes. */
async function mountUI5ConfigMiddleware(state: PluginState, server: ViteDevServer): Promise<void> {
  const configPath = state.ui5ConfigPath;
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
  state.disposeCustomMiddleware = await mountUI5CustomMiddleware({
    server,
    configPath,
    projectRoot: path.dirname(configPath),
    sourcePath: state.config.webappDir,
  });
}

/** Tells users that UI5 Tooling middleware is only mounted when `ui5ConfigPath` is set. */
function hintAboutIgnoredUI5Config(server: ViteDevServer): void {
  server.config.logger.info(
    '[vite-plugin-ui5] ui5.yaml is not loaded. If required, set ui5ConfigPath: "ui5.yaml" to mount its UI5 Tooling server.customMiddleware.',
  );
}

/** Resolves `ui5ConfigPath` against `baseDir`. A falsy value means "do not load a UI5 config". */
function resolveUI5ConfigPath(option: string | undefined, baseDir: string): string | undefined {
  return option ? path.resolve(baseDir, option) : undefined;
}

/** True for `.js`/`.ts` files inside webappDir when the app is written as ESM. */
function isAppScript(config: UI5Config, id: string): boolean {
  return (
    config.isESM && (id.endsWith(".js") || id.endsWith(".ts")) && isInsideDir(config.webappDir, id)
  );
}

function createWebappMiddleware(config: UI5Config) {
  return createUI5Middleware({ webappDir: config.webappDir, isESM: config.isESM });
}

function createResolver(config: UI5Config, options: UI5PluginOptions) {
  return createUI5Resolver({
    appNamespace: config.appNamespace,
    webappDir: config.webappDir,
    aliases: options.aliases,
  });
}

/** ESM module whose default export is the UI5 AMD module, loaded via `sap.ui.require`. */
function createUI5ModuleWrapper(moduleName: string): string {
  return `
const moduleExport = await new Promise((resolve, reject) => {
  sap.ui.require([${JSON.stringify(moduleName)}], resolve, reject);
});

export default moduleExport;
`;
}

let babelModule: Promise<typeof Babel> | undefined;

/** Loads `@babel/core` on first use, so servers that never transform ESM don't pay its import cost. */
function loadBabel(): Promise<typeof Babel> {
  babelModule ??= import("@babel/core");
  return babelModule;
}
