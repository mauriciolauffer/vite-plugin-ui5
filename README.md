# vite-plugin-ui5

> Vite plugin for SAP Fiori/UI5 applications.

## Installation

```bash
npm install vite-plugin-ui5
```

## Configuration

Add the plugin to your `vite.config.js`:

```js
import { defineConfig } from "vite";
import ui5 from "vite-plugin-ui5";

export default defineConfig({
  plugins: [ui5()],
  server: {
    proxy: {
      "/resources/": "https://ui5.sap.com",
      "/test-resources/": "https://ui5.sap.com",
    },
  },
});
```

The plugin reads `manifest.json` from the webapp directory to detect the UI5 application namespace automatically. Relative paths in the options are resolved against the current working directory, so run Vite from the project directory. `loadAppConfig(options)` is exported if you need the same settings (namespace, webapp directory) in your own config; `loadUI5Config` is a deprecated alias. UI5 framework resources (`/resources/*`, `/test-resources/*`) are not proxied by the plugin — configure Vite's `server.proxy` to point them at the CDN of your choice.

### Options

```ts
ui5({
  // Path to webapp directory, relative to cwd.
  // Default: 'webapp'
  webappPath: "webapp",

  // Import aliases: specifier prefix -> path relative to the webapp directory.
  // "@shared/Util" resolves to <webapp>/src/shared/Util.js (or .ts).
  aliases: { "@shared": "./src/shared" },

  // UI5 Tooling configuration file, relative to cwd (like webappPath).
  // Its server.customMiddleware entries are mounted in Vite, and its package.json
  // (same directory) is used to find the middleware dependencies.
  // Default: unset. ui5.yaml is not read unless you set this.
  ui5ConfigPath: "ui5.yaml",

  // Set to true when the app uses ESM syntax (import/export) or TypeScript.
  // The plugin transpiles app files to AMD at serve time
  // using babel-plugin-transform-modules-ui5 so the UI5 loader can handle them.
  // Default: false (classic UI5/AMD -> sap.ui.define)
  isESM: false,
});
```

---

## Writing UI5 apps

### Classic AMD (default)

Regular UI5 apps using `sap.ui.define` work out of the box with no extra configuration:

```js
// Component.js
sap.ui.define(["sap/ui/core/UIComponent"], function (UIComponent) {
  return UIComponent.extend("my.app.Component", {
    metadata: { manifest: "json" },
  });
});
```

### ESM (`isESM: true`)

With `isESM: true`, app files can be written using standard ESM syntax. The plugin transpiles them to AMD at serve time using `babel-plugin-transform-modules-ui5`:

```js
// Component.js
import UIComponent from "sap/ui/core/UIComponent";

export default UIComponent.extend("my.app.Component", {
  metadata: { manifest: "json" },
});
```

### TypeScript (`isESM: true`)

TypeScript files are also supported when `isESM: true`. Type annotations and ES class syntax are stripped and transpiled to AMD:

```ts
// Component.ts
import UIComponent from "sap/ui/core/UIComponent";

export default class Component extends UIComponent {
  public static metadata = { manifest: "json" };
}
```

---

## How it works

### Module resolution

The plugin resolves three categories of imports:

| Import                       | Resolved to                                     |
| :--------------------------- | :---------------------------------------------- |
| `sap/m/Button`               | AMD wrapper: `sap.ui.require(["sap/m/Button"])` |
| `my/app/controller/Main`     | File in `webappDir`                             |
| Custom alias (`@shared/...`) | Configured alias path                           |

### Framework resources

Requests to `/resources/*` and `/test-resources/*` are passed through to Vite's proxy. Configure `server.proxy` in your `vite.config.ts` to forward them to the UI5 CDN of your choice. All other webapp files are served statically, except `.js`/`.ts` files when `isESM: true` which pass through Vite's transform pipeline.

Unknown paths return 404 like `ui5 serve`, not `index.html`, because the plugin sets Vite's `appType` to `"mpa"` unless you set it yourself. UI5 probes backend URLs such as `/sap/bc/lrep/*`, and an HTML response breaks those requests.

### HMR

Any file change inside `webappDir` triggers a full page reload. UI5's AMD loader does not support partial module re-evaluation, so granular HMR is not possible.

### UI5 Tooling middleware in Vite

This is opt-in: set `ui5ConfigPath: "ui5.yaml"` in `ui5()`. Without it the plugin never reads `ui5.yaml` (it logs a one-line hint at startup). When `ui5ConfigPath` is set, `ui5()` reads `server.customMiddleware` from that file, finds each named server-middleware extension in the application's declared dependencies, calls its factory with the YAML configuration, and mounts the returned router in Vite. The `playground/ui5-custom-plugins/` app uses this path for `sap-fe-mockserver`; its Vite config only needs `ui5({ ui5ConfigPath: "ui5.yaml" })` and the UI5 resource proxies.

This automatic bridge supports middleware factories that return Connect-compatible handlers and use the project path context provided by the plugin. It does not create UI5 CLI's full project resource graph, so middleware that requires that graph needs a dedicated adapter. UI5 CLI ordering fields such as `afterMiddleware` are ignored: middleware is mounted in `ui5.yaml` order. The configured middleware package runs in the Vite process, so only use trusted dependencies. Vite restarts automatically when `ui5.yaml` changes. Middleware that exposes a `close()` or `dispose()` method on its handler is cleaned up when the server stops.

---

## Playground

| App            | Directory                        | Script                   | Description                                                |
| :------------- | :------------------------------- | :----------------------- | :--------------------------------------------------------- |
| UI5 App        | `playground/ui5-app/`            | `npm run dev:ui5`        | Classic UI5 app with UI5/AMD modules                       |
| UI5 ESM App    | `playground/ui5-app-esm/`        | `npm run dev:ui5:esm`    | ESM app, transpiled to UI5/AMD by the plugin               |
| UI5 TypeScript | `playground/ui5-typescript/`     | `npm run dev:ui5:ts`     | TypeScript app, transpiled to UI5/AMD by the plugin        |
| Custom Plugins | `playground/ui5-custom-plugins/` | `npm run dev:ui5:plugin` | UI5 Tooling middleware (FE mockserver) mounted inside Vite |

---

## Integration with UI5 CLI

`vite-plugin-ui5` is a development tool only. Production builds should continue to use `@ui5/cli`:

| Task  | Development                         | Production  |
| :---- | :---------------------------------- | :---------- |
| Serve | `vite-plugin-ui5` + Vite dev server | `ui5 serve` |
| Build | —                                   | `ui5 build` |
