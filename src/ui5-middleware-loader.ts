import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parse, parseAllDocuments } from "yaml";
import type { Connect, ViteDevServer } from "vite";
import { isInsideDir } from "./paths.js";

interface CustomMiddlewareDefinition {
  name: string;
  mountPath?: string;
  configuration?: unknown;
}

interface UI5ProjectConfig {
  server?: {
    customMiddleware?: CustomMiddlewareDefinition[];
  };
}

interface UI5ExtensionDescriptor {
  kind?: string;
  type?: string;
  metadata?: { name?: string };
  middleware?: { path?: string };
}

interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

interface UI5MiddlewareParameters {
  options: { configuration?: unknown };
  middlewareUtil: {
    getProject: () => { getSourcePath: () => string };
  };
}

type UI5MiddlewareFactory = (parameters: UI5MiddlewareParameters) => unknown | Promise<unknown>;

interface ResolvedMiddlewareExtension {
  name: string;
  /** Real path (symlinks resolved) of the package directory. */
  packageRoot: string;
  middlewareRelativePath: string;
}

const npmPackageNamePattern = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;

/** Mounts compatible UI5 Tooling middleware declared in the project's ui5.yaml. */
export async function mountUI5CustomMiddleware({
  server,
  configPath,
  projectRoot,
  sourcePath,
}: {
  server: ViteDevServer;
  configPath: string;
  projectRoot: string;
  sourcePath: string;
}): Promise<() => Promise<void>> {
  const definitions = await readCustomMiddleware(configPath);
  if (definitions.length === 0) return async () => {};

  const extensions = await discoverMiddlewareExtensions(projectRoot);

  const routers: Connect.HandleFunction[] = [];
  // Mount sequentially in ui5.yaml order: factory initialization can have side effects.
  for (const definition of definitions) {
    const extension = resolveMiddlewareExtension(definition.name, extensions);
    // eslint-disable-next-line no-await-in-loop -- Sequential by design, see above.
    const extensionPath = await resolveMiddlewarePath(extension);
    // eslint-disable-next-line no-await-in-loop -- Sequential by design, see above.
    const router = await createMiddlewareRouter({ definition, extensionPath, sourcePath });
    server.middlewares.use(definition.mountPath ?? "/", router);
    routers.push(router);
  }

  return () => disposeRouters(routers);
}

/** Releases resources (watchers, handles) held by middleware that expose `close()` or `dispose()`. */
async function disposeRouters(routers: Connect.HandleFunction[]): Promise<void> {
  await Promise.all(
    routers.map(async (router) => {
      const target = router as { close?: unknown; dispose?: unknown };
      const cleanup = typeof target.close === "function" ? target.close : target.dispose;
      if (typeof cleanup === "function") await cleanup.call(router);
    }),
  );
}

async function readCustomMiddleware(configPath: string): Promise<CustomMiddlewareDefinition[]> {
  let source: string;
  try {
    source = await fs.readFile(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  const config = parse(source) as UI5ProjectConfig | null;
  const definitions = config?.server?.customMiddleware ?? [];
  if (!Array.isArray(definitions)) {
    throw new TypeError(
      `[vite-plugin-ui5] server.customMiddleware in ${configPath} must be an array`,
    );
  }

  for (const [index, definition] of definitions.entries()) {
    validateMiddlewareDefinition(definition, index, configPath);
  }

  return definitions;
}

function validateMiddlewareDefinition(
  definition: CustomMiddlewareDefinition | null,
  index: number,
  configPath: string,
): void {
  if (!definition || typeof definition.name !== "string" || !definition.name.trim()) {
    throw new TypeError(
      `[vite-plugin-ui5] Middleware entry ${index} in ${configPath} must have a name`,
    );
  }
  const { mountPath } = definition;
  if (mountPath === undefined) return;
  if (typeof mountPath !== "string") {
    throw new TypeError(
      `[vite-plugin-ui5] mountPath for middleware "${definition.name}" must be a string`,
    );
  }
  if (!mountPath.startsWith("/")) {
    throw new TypeError(
      `[vite-plugin-ui5] mountPath for middleware "${definition.name}" must start with /`,
    );
  }
}

async function discoverMiddlewareExtensions(
  projectRoot: string,
): Promise<ResolvedMiddlewareExtension[]> {
  const packageJsonPath = path.join(projectRoot, "package.json");
  let packageJson: PackageJson;
  try {
    packageJson = JSON.parse(await fs.readFile(packageJsonPath, "utf8")) as PackageJson;
  } catch (cause) {
    throw new Error(
      `[vite-plugin-ui5] Could not read ${packageJsonPath}. It is required to find the UI5 middleware declared in ui5.yaml`,
      { cause },
    );
  }

  const dependencies = new Set([
    ...Object.keys(packageJson.dependencies ?? {}),
    ...Object.keys(packageJson.devDependencies ?? {}),
    ...Object.keys(packageJson.optionalDependencies ?? {}),
  ]);
  const extensions = await Promise.all(
    [...dependencies]
      .filter((name) => npmPackageNamePattern.test(name))
      .map((name) => findMiddlewareExtensions(name, projectRoot)),
  );

  return extensions.flat();
}

/**
 * Returns the server-middleware extensions a package declares in its `ui5.yaml`.
 * The file may hold several YAML documents (e.g. a task and a middleware).
 */
async function findMiddlewareExtensions(
  packageName: string,
  projectRoot: string,
): Promise<ResolvedMiddlewareExtension[]> {
  const installed = await findInstalledPackage(packageName, projectRoot);
  // Most dependencies are not UI5 extensions: skip YAML parsing and realpath for them.
  if (!installed?.descriptorSource?.includes("server-middleware")) return [];

  const middlewareDescriptors = parseAllDocuments(installed.descriptorSource)
    .filter((document) => document.errors.length === 0)
    .map((document) => document.toJS() as UI5ExtensionDescriptor | null)
    .filter(isServerMiddlewareDescriptor);
  if (middlewareDescriptors.length === 0) return [];

  const packageRoot = await fs.realpath(installed.directory);
  return middlewareDescriptors.map((descriptor) => ({
    name: descriptor.metadata.name,
    packageRoot,
    middlewareRelativePath: descriptor.middleware.path,
  }));
}

type ServerMiddlewareDescriptor = UI5ExtensionDescriptor & {
  metadata: { name: string };
  middleware: { path: string };
};

function isServerMiddlewareDescriptor(
  descriptor: UI5ExtensionDescriptor | null,
): descriptor is ServerMiddlewareDescriptor {
  return (
    descriptor?.kind === "extension" &&
    descriptor.type === "server-middleware" &&
    isNonEmptyString(descriptor.metadata?.name) &&
    isNonEmptyString(descriptor.middleware?.path)
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * Locates the nearest installation of a package by walking up `node_modules`
 * directories and reads its `ui5.yaml` in the same step (one read per package).
 * Unlike `require.resolve`, this works for ESM-only packages and packages whose
 * `exports` map does not expose `package.json`.
 */
async function findInstalledPackage(
  packageName: string,
  startDir: string,
): Promise<{ directory: string; descriptorSource: string | null } | null> {
  let directory = path.resolve(startDir);
  for (;;) {
    const candidate = path.join(directory, "node_modules", packageName);
    try {
      // eslint-disable-next-line no-await-in-loop -- Must stop at the nearest installation.
      const descriptorSource = await fs.readFile(path.join(candidate, "ui5.yaml"), "utf8");
      return { directory: candidate, descriptorSource };
    } catch {
      // No ui5.yaml here; check whether the package is installed at this level.
    }
    try {
      // eslint-disable-next-line no-await-in-loop -- Same as above.
      await fs.access(path.join(candidate, "package.json"));
      return { directory: candidate, descriptorSource: null };
    } catch {
      // Not installed at this level; keep walking up.
    }
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

function resolveMiddlewareExtension(
  middlewareName: string,
  extensions: ResolvedMiddlewareExtension[],
): ResolvedMiddlewareExtension {
  const matchingExtensions = extensions.filter((extension) => extension.name === middlewareName);
  const uniquePackages = new Map(
    matchingExtensions.map((extension) => [extension.packageRoot, extension]),
  );

  const [onlyMatch] = uniquePackages.values();
  if (uniquePackages.size === 1 && onlyMatch) return onlyMatch;
  if (uniquePackages.size > 1) {
    throw new Error(
      `[vite-plugin-ui5] Multiple installed packages provide UI5 middleware "${middlewareName}"`,
    );
  }

  throw new Error(
    `[vite-plugin-ui5] Could not resolve UI5 middleware "${middlewareName}" from the application's dependencies`,
  );
}

async function resolveMiddlewarePath(extension: ResolvedMiddlewareExtension): Promise<string> {
  const { packageRoot } = extension;
  let middlewarePath: string;
  try {
    middlewarePath = await fs.realpath(path.resolve(packageRoot, extension.middlewareRelativePath));
  } catch (cause) {
    throw new Error(
      `[vite-plugin-ui5] Could not resolve the middleware file for extension "${extension.name}"`,
      { cause },
    );
  }
  if (!isInsideDir(packageRoot, middlewarePath)) {
    throw new Error(
      `[vite-plugin-ui5] Middleware path for extension "${extension.name}" must stay inside its package`,
    );
  }
  return middlewarePath;
}

async function createMiddlewareRouter({
  definition,
  extensionPath,
  sourcePath,
}: {
  definition: CustomMiddlewareDefinition;
  extensionPath: string;
  sourcePath: string;
}): Promise<Connect.HandleFunction> {
  const factory = await loadMiddlewareFactory(definition.name, extensionPath);

  let router: unknown;
  try {
    router = await factory({
      options: { configuration: definition.configuration },
      middlewareUtil: { getProject: () => ({ getSourcePath: () => sourcePath }) },
    });
  } catch (cause) {
    throw new Error(`[vite-plugin-ui5] Failed to initialize middleware "${definition.name}"`, {
      cause,
    });
  }

  if (typeof router !== "function") {
    throw new TypeError(
      `[vite-plugin-ui5] UI5 middleware "${definition.name}" did not return a request handler`,
    );
  }
  return router as Connect.HandleFunction;
}

/** Imports the middleware module and returns its factory (default export, or the CommonJS export). */
async function loadMiddlewareFactory(
  name: string,
  extensionPath: string,
): Promise<UI5MiddlewareFactory> {
  let middlewareModule: { default?: unknown };
  try {
    middlewareModule = await import(pathToFileURL(extensionPath).href);
  } catch (cause) {
    throw new Error(`[vite-plugin-ui5] Failed to load middleware "${name}"`, { cause });
  }

  const factory = middlewareModule.default ?? middlewareModule;
  if (typeof factory !== "function") {
    throw new TypeError(
      `[vite-plugin-ui5] UI5 middleware "${name}" does not export a factory function`,
    );
  }
  return factory as UI5MiddlewareFactory;
}
