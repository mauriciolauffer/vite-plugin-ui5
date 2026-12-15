import { type ChildProcess, spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const appDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../playground/ui5-typescript",
);

/** App files a browser requests when loading the playground app, in order. */
export const appRequests = [
  "/index.html",
  "/manifest.json",
  "/Component.js",
  "/controller/App.controller.js",
  "/view/App.view.xml",
];

export interface Server {
  url: string;
  stop: () => Promise<void>;
}

/** Same binaries as the playground `start` (ui5 serve) and `dev` (vite) scripts. */
const commands: Record<string, (port: number) => [bin: string, args: string[]]> = {
  "ui5 serve": (port: number) => [
    path.join(appDir, "node_modules/.bin/ui5"),
    ["serve", "--port", String(port), "--config", "ui5-bench.yaml"],
  ],
  vite: (port: number) => [
    path.join(appDir, "node_modules/.bin/vite"),
    ["--config", "vite.bench.config.ts", "--port", String(port), "--strictPort"],
  ],
};

export type ServerKind = "ui5 serve" | "vite";

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

function exited(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("exit", () => resolve());
  });
}

/** Spawns the dev server and resolves once `/index.html` answers with 200. */
export async function startServer(kind: ServerKind, timeoutMs = 60_000): Promise<Server> {
  const port = await getFreePort();
  const [bin, args] = commands[kind]!(port);
  const child = spawn(bin, [...args], {
    cwd: appDir,
    detached: true, // own process group so the whole tree can be killed
    stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, FORCE_COLOR: "0" },
  });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk));

  const stop = async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // already gone
      }
    }
    await exited(child);
  };

  const url = `http://localhost:${port}`;
  const deadline = Date.now() + timeoutMs;
  try {
    while (true) {
      if (child.exitCode !== null) {
        throw new Error(`[${kind}] exited with code ${child.exitCode}:\n${stderr}`);
      }
      if (Date.now() > deadline) {
        throw new Error(`[${kind}] not ready after ${timeoutMs}ms:\n${stderr}`);
      }
      const ready = await fetch(`${url}/index.html`).then(
        (res) => res.status === 200,
        () => false,
      );
      if (ready) return { url, stop };
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Requests every app file sequentially and fails on any non-200 response. */
export async function loadApp(url: string): Promise<void> {
  for (const request of appRequests) {
    const res = await fetch(url + request);
    await res.arrayBuffer();
    if (res.status !== 200) {
      throw new Error(`GET ${request} returned ${res.status}`);
    }
  }
}
