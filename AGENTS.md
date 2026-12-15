# AGENTS.md

`vite-plugin-ui5` is a Vite plugin for developing SAPUI5/OpenUI5 apps without `@ui5/cli`. It is published as ESM and requires Node 22 or later.

## Commands

Use `pnpm`.

| Task                                     | Command                                                         |
| ---------------------------------------- | --------------------------------------------------------------- |
| Run tests                                | `pnpm test`                                                     |
| Run tests with coverage                  | `pnpm test:cov`                                                 |
| Typecheck                                | `pnpm typecheck`                                                |
| Lint (format check plus oxlint on `src`) | `pnpm lint`                                                     |
| Format                                   | `pnpm format`                                                   |
| Build to `dist/`                         | `pnpm build`                                                    |
| Benchmark `ui5 serve` vs Vite            | `pnpm build && pnpm bench`                                      |
| Run a playground app                     | `pnpm dev:ui5`, `dev:ui5:esm`, `dev:ui5:ts` or `dev:ui5:plugin` |

CI runs `pnpm test` and `pnpm lint` on Node 22 and 24. Run both before finishing a change.

Coverage thresholds are 90% for statements, branches, functions and lines (`vitest.config.ts`). `pnpm test:cov` fails below that, so add tests with new code.

## Layout

- `src/index.ts`: plugin factory. It returns two Vite plugins: `vite-plugin-ui5` and `vite-plugin-ui5:resolver`.
- `src/config.ts`: reads `manifest.json` and `ui5.yaml` options.
- `src/resolver.ts`: resolves app-namespace and `sap/*` imports.
- `src/middleware.ts`: serves static webapp files.
- `src/ui5-middleware-loader.ts`: mounts UI5 Tooling `server.customMiddleware` entries from `ui5.yaml`. It finds extensions by scanning the dependencies in the project's `package.json`.
- `benchmark/`: Vitest benchmarks comparing `ui5 serve` and Vite on `playground/ui5-typescript` (uses its `ui5-bench.yaml` and `vite.bench.config.ts`). It runs the built `dist/`.
- `test/`: Vitest tests. `test/fixtures/` holds sample apps, including deliberately bad `manifest.json` and YAML files.
- `playground/*`: example apps in the pnpm workspace. They are excluded from formatting and are not part of the package.
- `docs/PRD.md`: product requirements (goals, user stories, non-goals, risks). Read it before changing behavior, and update it when requirements change.

## Conventions

- TypeScript is strict. The config uses `nodenext` modules, so relative imports need the `.js` extension (`import ... from "./config.js"`).
- `erasableSyntaxOnly` is on: no enums, namespaces or parameter properties.
- Error messages are prefixed with `[vite-plugin-ui5]`.
- Formatting is done by `oxfmt`, linting by `oxlint`. There is no ESLint or Prettier.
- Commits use Conventional Commits (`feat:`, `fix:`, `test:`, `chore:`). Releases are automated, so don't edit `CHANGELOG.md` or bump the version by hand.
- Update `README.md` when options or behavior change.

## Gotchas

- `babel-plugin-transform-modules-ui5` is pinned to `~7.10.0`. Versions 7.11.x build dotted identifiers such as `UIComponent.prototype.init.call`, which `@babel/types@8` rejects, and `test/esm-transform.test.ts` fails. Only unpin once a release with the upstream fix is published.
- Middleware loading imports third-party code from `node_modules`. Keep the checks that the middleware path stays inside its package.
- UI5 framework resources (`/resources/*`, `/test-resources/*`) are intentionally not proxied by the plugin. Users configure `server.proxy` themselves.
