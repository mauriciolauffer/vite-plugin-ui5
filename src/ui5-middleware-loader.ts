import { createRequire } from "node:module";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";
import type { Connect, ViteDevServer } from "vite";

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
}): Promise<void> {
  const definitions = await readCustomMiddleware(configPath);
  if (definitions.length === 0) return;

  const extensions = await discoverMiddlewareExtensions(projectRoot);

  // Factory initialization can have side effects, so preserve the order from ui5.yaml.
  for (const definition of definitions) {
    const extension = resolveMiddlewareExtension(definition.name, extensions);
    // eslint-disable-next-line no-await-in-loop -- Middleware factories can share state.
    const extensionPath = await resolveMiddlewarePath(extension);
    // eslint-disable-next-line no-await-in-loop -- Keep initialization in UI5 config order.
    const router = await createMiddlewareRouter({
      definition,
      extensionPath,
      sourcePath,
    });
    server.middlewares.use(definition.mountPath ?? "/", router);
  }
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
    if (!definition || typeof definition.name !== "string" || !definition.name.trim()) {
      throw new TypeError(
        `[vite-plugin-ui5] Middleware entry ${index} in ${configPath} must have a name`,
      );
    }
    if (definition.mountPath !== undefined && typeof definition.mountPath !== "string") {
      throw new TypeError(
        `[vite-plugin-ui5] mountPath for middleware "${definition.name}" must be a string`,
      );
    }
    if (
      definition.mountPath !== undefined &&
      (!definition.mountPath || !definition.mountPath.startsWith("/"))
    ) {
      throw new TypeError(
        `[vite-plugin-ui5] mountPath for middleware "${definition.name}" must start with /`,
      );
    }
  }

  return definitions;
}

async function discoverMiddlewareExtensions(
  projectRoot: string,
): Promise<ResolvedMiddlewareExtension[]> {
  const packageJsonPath = path.join(projectRoot, "package.json");
  const packageJson = JSON.parse(await fs.readFile(packageJsonPath, "utf8")) as PackageJson;
  const dependencies = new Set([
    ...Object.keys(packageJson.dependencies ?? {}),
    ...Object.keys(packageJson.devDependencies ?? {}),
    ...Object.keys(packageJson.optionalDependencies ?? {}),
  ]);
  const requireFromProject = createRequire(packageJsonPath);
  const extensions = await Promise.all(
    [...dependencies]
      .filter((name) => npmPackageNamePattern.test(name))
      .map((name) => findMiddlewareExtension(name, requireFromProject)),
  );

  return extensions.filter(
    (extension): extension is ResolvedMiddlewareExtension => extension !== null,
  );
}

async function findMiddlewareExtension(
  packageName: string,
  requireFromProject: NodeRequire,
): Promise<ResolvedMiddlewareExtension | null> {
  let entryPath: string;
  try {
    entryPath = requireFromProject.resolve(packageName);
  } catch {
    return null;
  }

  const packageRoot = await findPackageRoot(entryPath);
  if (!packageRoot) return null;

  let descriptor: UI5ExtensionDescriptor | null;
  try {
    descriptor = parse(
      await fs.readFile(path.join(packageRoot, "ui5.yaml"), "utf8"),
    ) as UI5ExtensionDescriptor | null;
  } catch {
    return null;
  }

  if (
    descriptor?.kind !== "extension" ||
    descriptor.type !== "server-middleware" ||
    typeof descriptor.metadata?.name !== "string" ||
    !descriptor.metadata.name ||
    typeof descriptor.middleware?.path !== "string" ||
    !descriptor.middleware.path
  ) {
    return null;
  }

  return {
    name: descriptor.metadata.name,
    packageRoot,
    middlewareRelativePath: descriptor.middleware.path,
  };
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
  let packageRoot: string;
  let middlewarePath: string;
  try {
    packageRoot = await fs.realpath(extension.packageRoot);
    middlewarePath = await fs.realpath(path.resolve(packageRoot, extension.middlewareRelativePath));
  } catch (cause) {
    throw new Error(
      `[vite-plugin-ui5] Could not resolve the middleware file for extension "${extension.name}"`,
      { cause },
    );
  }
  if (!isPathInside(packageRoot, middlewarePath) || middlewarePath === packageRoot) {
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
  let factory: UI5MiddlewareFactory;
  try {
    const middlewareModule = await import(pathToFileURL(extensionPath).href);
    const factoryCandidate: unknown = middlewareModule.default ?? middlewareModule;
    if (typeof factoryCandidate !== "function") {
      throw new TypeError(
        `[vite-plugin-ui5] UI5 middleware "${definition.name}" does not export a factory function`,
      );
    }
    factory = factoryCandidate as UI5MiddlewareFactory;
  } catch (cause) {
    throw new Error(`[vite-plugin-ui5] Failed to load middleware "${definition.name}"`, { cause });
  }

  const parameters: UI5MiddlewareParameters = {
    options: { configuration: definition.configuration },
    middlewareUtil: {
      getProject: () => ({ getSourcePath: () => sourcePath }),
    },
  };

  let router: unknown;
  try {
    router = await factory(parameters);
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

async function findPackageRoot(entryPath: string): Promise<string | null> {
  const directory = path.dirname(entryPath);
  if (path.dirname(directory) === directory) return null;

  try {
    const packageJson = JSON.parse(
      await fs.readFile(path.join(directory, "package.json"), "utf8"),
    ) as { name?: string };
    if (packageJson.name) return directory;
  } catch {
    // Keep walking up the resolved entry path to find its owning package.
  }

  return findPackageRoot(directory);
}

function isPathInside(parent: string, candidate: string): boolean {
  const relativePath = path.relative(parent, candidate);
  return (
    relativePath !== ".." &&
    !relativePath.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativePath)
  );
}
