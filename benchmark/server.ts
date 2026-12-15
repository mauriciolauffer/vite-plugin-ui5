import { type ChildProcess, spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import type { BenchApp } from "./apps.js";

export interface Server {
  url: string;
  stop: () => Promise<void>;
}

/** Same binaries as the playground `start` (ui5 serve) and `dev` (vite) scripts. */
const commands: Record<ServerKind, (app: BenchApp, port: number) => [bin: string, args: string[]]> =
  {
    "ui5 serve": (app, port) => [
      path.join(app.dir, "node_modules/.bin/ui5"),
      ["serve", "--port", String(port), "--config", app.ui5Config],
    ],
    vite: (app, port) => [
      path.join(app.dir, "node_modules/.bin/vite"),
      ["--config", app.viteConfig, "--port", String(port), "--strictPort"],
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
export async function startServer(
  app: BenchApp,
  kind: ServerKind,
  timeoutMs = 60_000,
): Promise<Server> {
  const port = await getFreePort();
  const [bin, args] = commands[kind](app, port);
  const child = spawn(bin, [...args], {
    cwd: app.dir,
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
        throw new Error(`[${app.name}: ${kind}] exited with code ${child.exitCode}:\n${stderr}`);
      }
      if (Date.now() > deadline) {
        throw new Error(`[${app.name}: ${kind}] not ready after ${timeoutMs}ms:\n${stderr}`);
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
export async function loadApp(app: BenchApp, url: string): Promise<void> {
  for (const request of app.requests) {
    const res = await fetch(url + request);
    await res.arrayBuffer();
    if (res.status !== 200) {
      throw new Error(`[${app.name}] GET ${request} returned ${res.status}`);
    }
  }
}
