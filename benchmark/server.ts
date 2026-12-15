import { type ChildProcess, spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import type { BenchApp } from "./apps.js";

export type ServerKind = "ui5 serve" | "vite";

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

/** Spawns the dev server and resolves once `/index.html` answers with 200. */
export async function startServer(
  app: BenchApp,
  kind: ServerKind,
  timeoutMs = 60_000,
): Promise<Server> {
  const port = await getFreePort();
  const [bin, args] = commands[kind](app, port);
  const child = spawn(bin, args, {
    cwd: app.dir,
    detached: true, // own process group so the whole tree can be killed
    stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, FORCE_COLOR: "0" },
  });
  const stderr = captureStderr(child);
  const stop = () => stopProcessGroup(child);
  const url = `http://localhost:${port}`;

  try {
    await waitUntilReady(url, child, Date.now() + timeoutMs);
    return { url, stop };
  } catch (error) {
    await stop();
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`[${app.name}: ${kind}] ${reason}:\n${stderr()}`);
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

/** Polls `/index.html` until it answers 200; fails if the process exits or the deadline passes. */
async function waitUntilReady(url: string, child: ChildProcess, deadline: number): Promise<void> {
  while (true) {
    if (child.exitCode !== null) throw new Error(`exited with code ${child.exitCode}`);
    if (Date.now() > deadline) throw new Error("not ready before the deadline");
    if (await isServing(`${url}/index.html`)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function isServing(url: string): Promise<boolean> {
  return fetch(url).then(
    (res) => res.status === 200,
    () => false,
  );
}

/** Collects the child's stderr; the returned function reads what was captured so far. */
function captureStderr(child: ChildProcess): () => string {
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk));
  return () => stderr;
}

/** Sends SIGTERM to the child's process group and waits for the child to exit. */
async function stopProcessGroup(child: ChildProcess): Promise<void> {
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      // already gone
    }
  }
  await exited(child);
}

function exited(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("exit", () => resolve());
  });
}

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
