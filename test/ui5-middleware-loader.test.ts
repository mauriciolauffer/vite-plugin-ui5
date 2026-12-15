import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mountUI5CustomMiddleware } from "../src/ui5-middleware-loader.js";

let root: string;

async function write(file: string, content: string) {
  const full = path.join(root, file);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content);
}

async function installExtension(
  pkg: string,
  {
    name = pkg,
    middlewarePath = "./mw.mjs",
    source = "export default () => { const h = (req, res, next) => next(); h.close = () => { globalThis.__closed = true; }; return h; };",
  } = {},
) {
  const dir = `node_modules/${pkg}`;
  await write(`${dir}/package.json`, JSON.stringify({ name: pkg, type: "module" }));
  await write(
    `${dir}/ui5.yaml`,
    `specVersion: "4.0"\nkind: extension\ntype: server-middleware\nmetadata:\n  name: ${name}\nmiddleware:\n  path: ${middlewarePath}\n`,
  );
  await write(`${dir}/mw.mjs`, source);
}

async function setup(customMiddleware: string, deps: string[]) {
  await write(
    "package.json",
    JSON.stringify({ devDependencies: Object.fromEntries(deps.map((d) => [d, "*"])) }),
  );
  await write("ui5.yaml", `specVersion: "4.0"\nserver:\n  customMiddleware:\n${customMiddleware}`);
}

function fakeServer() {
  const used: Array<[string, unknown]> = [];
  const server = { middlewares: { use: (p: string, h: unknown) => used.push([p, h]) } };
  return { server: server as any, used };
}

const run = (server: any) =>
  mountUI5CustomMiddleware({
    server,
    configPath: path.join(root, "ui5.yaml"),
    projectRoot: root,
    sourcePath: path.join(root, "webapp"),
  });

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "ui5-mw-"));
  delete (globalThis as any).__closed;
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("mountUI5CustomMiddleware", () => {
  it("does nothing without a ui5.yaml", async () => {
    const { server, used } = fakeServer();
    await run(server);
    expect(used).toHaveLength(0);
  });

  it("mounts a middleware, including ESM-only packages, and disposes it", async () => {
    await installExtension("esm-mw", { name: "my-mw" });
    await setup("    - name: my-mw\n      mountPath: /api\n", ["esm-mw"]);
    const { server, used } = fakeServer();
    const dispose = await run(server);
    expect(used).toHaveLength(1);
    expect(used[0][0]).toBe("/api");
    await dispose();
    expect((globalThis as any).__closed).toBe(true);
  });

  it("throws a clear error when package.json is missing", async () => {
    await write("ui5.yaml", 'specVersion: "4.0"\nserver:\n  customMiddleware:\n    - name: x\n');
    await expect(run(fakeServer().server)).rejects.toThrow(/Could not read .*package\.json/);
  });

  it("rejects an invalid mountPath", async () => {
    await setup("    - name: x\n      mountPath: api\n", []);
    await expect(run(fakeServer().server)).rejects.toThrow(/must start with \//);
  });

  it("fails when no dependency provides the middleware", async () => {
    await setup("    - name: missing\n", []);
    await expect(run(fakeServer().server)).rejects.toThrow(/Could not resolve UI5 middleware/);
  });

  it("fails when two packages provide the same middleware", async () => {
    await installExtension("a-mw", { name: "dup" });
    await installExtension("b-mw", { name: "dup" });
    await setup("    - name: dup\n", ["a-mw", "b-mw"]);
    await expect(run(fakeServer().server)).rejects.toThrow(/Multiple installed packages/);
  });

  it("rejects a middleware path escaping its package", async () => {
    await installExtension("evil-mw", { middlewarePath: "../../outside.mjs" });
    await write("outside.mjs", "export default () => () => {};");
    await setup("    - name: evil-mw\n", ["evil-mw"]);
    await expect(run(fakeServer().server)).rejects.toThrow(/must stay inside its package/);
  });

  it("rejects a factory that does not return a handler", async () => {
    await installExtension("bad-mw", { source: "export default () => 42;" });
    await setup("    - name: bad-mw\n", ["bad-mw"]);
    await expect(run(fakeServer().server)).rejects.toThrow(/did not return a request handler/);
  });
});

describe("mountUI5CustomMiddleware — config validation", () => {
  const configWith = (yaml: string) => write("ui5.yaml", `specVersion: "4.0"\n${yaml}`);

  it("returns a no-op disposer when no middleware is declared", async () => {
    await configWith("");
    const { server, used } = fakeServer();
    const dispose = await run(server);
    await expect(dispose()).resolves.toBeUndefined();
    expect(used).toHaveLength(0);
  });

  it("rethrows read errors other than ENOENT", async () => {
    await expect(
      mountUI5CustomMiddleware({
        server: fakeServer().server,
        configPath: root,
        projectRoot: root,
        sourcePath: root,
      }),
    ).rejects.toThrow(/EISDIR/);
  });

  it("rejects a non-array customMiddleware", async () => {
    await configWith("server:\n  customMiddleware: nope\n");
    await expect(run(fakeServer().server)).rejects.toThrow(/must be an array/);
  });

  it("rejects an entry without a name", async () => {
    await setup("    - mountPath: /x\n", []);
    await expect(run(fakeServer().server)).rejects.toThrow(
      /Middleware entry 0 .* must have a name/,
    );
  });

  it("rejects a blank name", async () => {
    await setup('    - name: "  "\n', []);
    await expect(run(fakeServer().server)).rejects.toThrow(/must have a name/);
  });

  it("rejects a non-string mountPath", async () => {
    await setup("    - name: x\n      mountPath: 5\n", []);
    await expect(run(fakeServer().server)).rejects.toThrow(/mountPath .* must be a string/);
  });

  it("rejects an empty mountPath", async () => {
    await setup('    - name: x\n      mountPath: ""\n', []);
    await expect(run(fakeServer().server)).rejects.toThrow(/must start with \//);
  });
});

describe("mountUI5CustomMiddleware — extension discovery", () => {
  async function installRaw(pkg: string, descriptor: string | null) {
    await write(`node_modules/${pkg}/package.json`, JSON.stringify({ name: pkg, type: "module" }));
    if (descriptor !== null) await write(`node_modules/${pkg}/ui5.yaml`, descriptor);
  }

  it("ignores invalid descriptors, non-extensions and missing packages", async () => {
    await installRaw("bad-yaml", "server-middleware: [unclosed");
    await installRaw(
      "a-library",
      "kind: library\ntype: server-middleware\nmetadata:\n  name: lib\n",
    );
    await installRaw(
      "no-name",
      "kind: extension\ntype: server-middleware\nmiddleware:\n  path: ./mw.mjs\n",
    );
    await installRaw("plain", null);
    await write(
      "package.json",
      JSON.stringify({
        dependencies: { "bad-yaml": "*", "a-library": "*", "no-name": "*", plain: "*" },
        devDependencies: { "not-installed": "*", "Invalid Name": "*" },
      }),
    );
    await write("ui5.yaml", 'specVersion: "4.0"\nserver:\n  customMiddleware:\n    - name: lib\n');
    await expect(run(fakeServer().server)).rejects.toThrow(
      /Could not resolve UI5 middleware "lib"/,
    );
  });

  it("reads dependencies and optionalDependencies and mounts at / by default", async () => {
    await installExtension("dep-mw", { name: "one" });
    await installExtension("opt-mw", { name: "two" });
    await write(
      "package.json",
      JSON.stringify({ dependencies: { "dep-mw": "*" }, optionalDependencies: { "opt-mw": "*" } }),
    );
    await write(
      "ui5.yaml",
      'specVersion: "4.0"\nserver:\n  customMiddleware:\n    - name: one\n    - name: two\n      mountPath: /two\n',
    );
    const { server, used } = fakeServer();
    await run(server);
    expect(used.map(([mount]) => mount)).toEqual(["/", "/two"]);
  });

  it("finds middleware in a multi-document ui5.yaml", async () => {
    await installExtension("multi-mw", { name: "unused" });
    await write(
      "node_modules/multi-mw/ui5.yaml",
      [
        'specVersion: "3.0"\nkind: extension\ntype: task\nmetadata:\n  name: multi-task\ntask:\n  path: task.js\n',
        'specVersion: "3.0"\nkind: extension\ntype: server-middleware\nmetadata:\n  name: multi-middleware\nmiddleware:\n  path: mw.mjs\n',
      ].join("---\n"),
    );
    await setup("    - name: multi-middleware\n", ["multi-mw"]);
    const { server, used } = fakeServer();
    await run(server);
    expect(used).toHaveLength(1);
  });

  it("finds packages hoisted into a parent node_modules", async () => {
    await installExtension("hoisted-mw", { name: "hoisted" });
    await write("app/package.json", JSON.stringify({ dependencies: { "hoisted-mw": "*" } }));
    await write(
      "app/ui5.yaml",
      'specVersion: "4.0"\nserver:\n  customMiddleware:\n    - name: hoisted\n',
    );
    const { server, used } = fakeServer();
    await mountUI5CustomMiddleware({
      server,
      configPath: path.join(root, "app/ui5.yaml"),
      projectRoot: path.join(root, "app"),
      sourcePath: path.join(root, "app/webapp"),
    });
    expect(used).toHaveLength(1);
  });
});

describe("mountUI5CustomMiddleware — loading and lifecycle", () => {
  const mount = async (pkg: string) => {
    await setup(`    - name: ${pkg}\n`, [pkg]);
    return run(fakeServer().server);
  };

  it("fails when the middleware file does not exist", async () => {
    await installExtension("missing-file", { middlewarePath: "./nope.mjs" });
    await expect(mount("missing-file")).rejects.toThrow(/Could not resolve the middleware file/);
  });

  it.each([".", ".."])("rejects middleware path %s", async (middlewarePath) => {
    await installExtension("dir-mw", { middlewarePath });
    await expect(mount("dir-mw")).rejects.toThrow(/must stay inside its package/);
  });

  it("fails when the module does not export a factory", async () => {
    await installExtension("no-factory", { source: "export default 42;" });
    await expect(mount("no-factory")).rejects.toThrow(/does not export a factory function/);
  });

  it("fails when the module cannot be evaluated", async () => {
    await installExtension("syntax-mw", { source: "export default (" });
    await expect(mount("syntax-mw")).rejects.toThrow(/Failed to load middleware/);
  });

  it("fails when the factory throws", async () => {
    await installExtension("throwing-mw", {
      source: "export default () => { throw new Error('boom'); };",
    });
    await expect(mount("throwing-mw")).rejects.toThrow(/Failed to initialize middleware/);
  });

  it("supports CommonJS-style factories without a default export", async () => {
    await installExtension("cjs-mw", {
      middlewarePath: "./mw.cjs",
    });
    await write("node_modules/cjs-mw/mw.cjs", "module.exports = () => (req, res, next) => next();");
    await expect(mount("cjs-mw")).resolves.toBeTypeOf("function");
  });

  it("disposes middleware through dispose() and tolerates handlers without cleanup", async () => {
    await installExtension("dispose-mw", {
      name: "d",
      source:
        "export default () => { const h = (q, r, n) => n(); h.dispose = () => { globalThis.__closed = 'dispose'; }; return h; };",
    });
    await installExtension("plain-mw", {
      name: "p",
      source: "export default () => (q, r, n) => n();",
    });
    await setup("    - name: d\n    - name: p\n", ["dispose-mw", "plain-mw"]);
    const dispose = await run(fakeServer().server);
    await dispose();
    expect((globalThis as any).__closed).toBe("dispose");
  });
});
