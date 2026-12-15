# PRD: vite-plugin-ui5

|            |                                                                                                                       |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| Status     | Draft, written retrospectively from the repo at v0.2.1 plus the unreleased custom-middleware work on branch `plugins` |
| Owner      | Mauricio Lauffer                                                                                                      |
| Convention | Numeric targets are **proposed** and have not been measured. Anything not visible in the repo is marked `TBD`.        |

---

## 1. Executive Summary

**Problem statement.** UI5 and Fiori developers depend on `@ui5/cli` for local development. Its dev server has no Vite-style transforms or native TypeScript and ESM authoring. As a result, UI5 apps cannot use modern frontend tooling during development.

**Proposed solution.** A Vite 8 plugin that serves a UI5 webapp from the Vite dev server. It resolves `sap/*` and app-namespace imports, transpiles ESM and TypeScript sources to UI5 AMD (`sap.ui.define`) at serve time, and mounts UI5 Tooling `server.customMiddleware` (for example the Fiori elements mockserver) from `ui5.yaml` when the user opts in with `ui5ConfigPath`. `@ui5/cli` stays the production build tool.

**Success criteria** (dev experience and compatibility; baselines are `TBD` until measured):

| #   | KPI                                                                        | Proposed target                                                                                                              |
| --- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1   | Cold start (`vite` command to first page response) on `playground/ui5-app` | At most 50% of `ui5 serve` on the same machine. Baseline `TBD`.                                                              |
| 2   | Reload time after a file change in `webappDir`                             | At most 50% of the `ui5 serve` reload. Baseline `TBD`.                                                                       |
| 3   | App types working unchanged with only `ui5()` and a resource proxy         | 4 of 4 in the playground (classic AMD, ESM, TypeScript, Fiori elements with the mockserver), checked in CI                   |
| 4   | `server.customMiddleware` entries mounted without custom adapters          | 100% of middleware that returns a Connect-compatible handler. Unsupported cases fail with a clear `[vite-plugin-ui5]` error. |

---

## 2. User Experience & Functionality

### Personas

- **UI5 application developer** (freestyle or Fiori elements). Uses `@ui5/cli` today and wants faster feedback and modern authoring.
- **UI5 TypeScript or ESM adopter.** Wants `import`/`export` and `.ts` files without a separate `ui5-tooling-transpile` setup.
- **Library or tooling maintainer.** Wants to embed UI5 development in an existing Vite monorepo or toolchain.

### User stories and acceptance criteria

**US-1. Zero-config serving.** As a UI5 developer, I want to add `ui5()` to `vite.config` and run `vite` so that my app is served without `@ui5/cli`.

- `webappPath` defaults to `webapp`; the Vite root is set to it.
- `sap.app.id` from `manifest.json` is used as the app namespace, falling back to `my.app`. An unparsable manifest logs a warning and does not crash.
- Static files from `webappDir` are served with correct content types. Requests outside `webappDir` (path traversal) are not served.
- `.html` requests and `/` go through Vite's transform pipeline.

**US-2. Module resolution.** As a developer, I want `sap/*`, app-namespace, and aliased imports to resolve so that I can write normal imports.

- `sap/m/Button` resolves to a virtual module that loads the module through `sap.ui.require`.
- `<namespace>/controller/Main` resolves to a file in `webappDir`, trying `""`, `.js`, `.ts`, `.controller.js` and `.controller.ts`.
- Missing files under the app namespace return `null`, so Vite shows a clear error and does not fall through to the framework resolver.
- Custom `aliases` take precedence over the namespace and framework rules.

**US-3. ESM authoring.** As a developer, I want to write standard ES modules (`import`/`export`) so that the plugin converts them to AMD at serve time.

- With `isESM: true`, `.js` files inside `webappDir` are transformed with `babel-plugin-transform-modules-ui5`. Source maps are emitted.
- Files outside `webappDir`, and UI5 framework resources, are not transformed.
- With `isESM: false` (the default), classic `sap.ui.define` files are served unchanged.
- `.view.xml` and `.fragment.xml` files are exported as ES string modules.

**US-4. TypeScript authoring.** As a developer, I want to write UI5 code in TypeScript so that I get type checking and modern class syntax without a separate build step.

- With `isESM: true`, `.ts` files inside `webappDir` have their types stripped by Vite's built-in TypeScript transform, then `babel-plugin-transform-modules-ui5` converts the result to AMD. Babel never parses TypeScript, which keeps the per-file transform cheap. Source maps are emitted.
- Imports of `.ts` files resolve through the app namespace and aliases (the resolver tries `.ts` and `.controller.ts`).
- Type checking is not done by the plugin. Use `tsc` for that.

**US-5. UI5 Tooling middleware.** As a Fiori elements developer, I want `server.customMiddleware` from `ui5.yaml` to run inside Vite so that I can use the mockserver without `ui5 serve`.

- Opt-in: the plugin reads no UI5 config unless `ui5ConfigPath` is set (unset and `""` both mean off). Like `webappPath`, it is resolved against cwd. Vite's `config` hook runs before the config file location is known, so the webapp root cannot depend on it, and both options use the same base. Apps without UI5 middleware therefore pay no file I/O or YAML parsing, and a `ui5.yaml` meant for `ui5 serve` cannot break Vite startup.
- When `ui5ConfigPath` is unset, the plugin logs one hint at startup, without touching the file system.
- Middleware is looked up in the project's `package.json` dependencies (`dependencies`, `devDependencies`, `optionalDependencies`). Packages are found by walking up `node_modules`, so hoisted and ESM-only packages work.
- Middleware is mounted in `ui5.yaml` order at its `mountPath` (default `/`). `afterMiddleware` and `beforeMiddleware` are ignored.
- Invalid config produces specific errors: non-array `customMiddleware`, missing name, bad `mountPath`, unresolved or ambiguous middleware, and a middleware path that escapes its package.
- Middleware handlers that expose `close()` or `dispose()` are cleaned up when the server stops.
- Editing the configured UI5 config file restarts the dev server.

**US-6. Predictable reloads.** As a developer, I want a change in `webappDir` to reload the page so that I always see current code.

- Any change inside `webappDir` sends a full reload (UI5's AMD loader cannot partially re-evaluate modules). Changes outside `webappDir` do not.

### Non-goals

- Production builds. `ui5 build` and `@ui5/cli` remain the build path.
- Serving or proxying UI5 framework resources. Users configure `server.proxy` for `/resources/*` and `/test-resources/*`.
- Granular HMR.
- The full UI5 CLI project resource graph. Middleware that needs it needs a dedicated adapter.
- Support for Vite versions before 8, or for Babel 7.

---

## 3. AI System Requirements

Not applicable. The plugin has no AI components.

---

## 4. Technical Specifications

### Architecture overview

```
vite.config ── ui5(options) ──┬─ vite-plugin-ui5 (enforce: pre)
                              │    config()            sets root = webappDir
                              │    configResolved()    re-resolves config and ui5.yaml path
                              │    configureServer()   static middleware, watcher, custom middleware
                              │    transform()         XML to ESM
                              │    load()              virtual sap.ui.require wrappers
                              │    handleHotUpdate()   full reload
                              │    closeBundle()       dispose custom middleware
                              ├─ vite-plugin-ui5:resolver (enforce: pre)
                              │    resolveId()         aliases, app namespace, sap/*
                              └─ vite-plugin-ui5:esm (normal order, after Vite's TS transform)
                                   transform()         ESM to AMD via Babel (lazy-loaded)
```

| Module                         | Responsibility                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------- |
| `src/config.ts`                | Options and `manifest.json` namespace detection                                   |
| `src/resolver.ts`              | Import resolution, contained to `webappDir` and each alias target                 |
| `src/middleware.ts`            | Static serving for `webappDir`                                                    |
| `src/ui5-middleware-loader.ts` | Reads `ui5.yaml`, discovers extensions, initializes factories, and mounts routers |

### Security and privacy

- Configured middleware packages run inside the Vite process with full privileges, so only trusted dependencies should be listed. This is documented in the README.
- Middleware paths are resolved with `realpath` and rejected if they leave the package root. Static serving rejects paths outside `webappDir`.
- Extension discovery only considers dependencies declared in `package.json`, and only valid npm package names.
- The plugin collects no data and makes no network calls. Dependency scanning and CodeQL are set up in the repo's CI workflows.

---

## 5. Risks

### Technical risks

| Risk                                                                                                                                     | Impact                                           | Mitigation                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------- |
| `babel-plugin-transform-modules-ui5` 7.11.x builds dotted identifiers that `@babel/types@8` rejects (`test/esm-transform.test.ts` fails) | ESM and TypeScript transpiling breaks on upgrade | Pinned to `~7.10.0`. Upstream fix is tracked in PR #174. Unpin when released. |
| Dependence on a single third-party Babel plugin for ESM and TypeScript                                                                   | Upstream releases can break the plugin           | Pin, keep `esm-transform` tests, and watch upstream                           |
| Middleware that needs the full UI5 CLI project graph                                                                                     | Some `ui5.yaml` setups cannot run in Vite        | Fail with a clear error, document the limit, and add adapters later           |
| Full-page reload only                                                                                                                    | Slower inner loop on large apps                  | Accepted because of the AMD loader's limits. Measure with KPI 2.              |
| UI5 framework resources need a user-configured proxy                                                                                     | Extra setup step for new users                   | Keep the README example prominent                                             |
| Vite 8 and Babel 8 are peer-only requirements                                                                                            | Older toolchains are excluded                    | State this in the README. Support for older Vite versions is `TBD`.           |
| Third-party middleware is trusted code                                                                                                   | Supply-chain exposure in the dev server          | Document it. Keep the path-containment checks.                                |

### Open questions

1. What are the real cold-start and reload baselines against `ui5 serve`?
2. Which UI5 versions are officially supported (`TBD`; no version is stated in the repo)?
