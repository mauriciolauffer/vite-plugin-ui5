import { describe, test } from "vitest";
import { apps } from "./apps.js";
import { loadApp, type Server, type ServerKind, startServer } from "./server.js";

const kinds: ServerKind[] = ["ui5 serve", "vite"];
const timeout = 10 * 60_000;

// One group per playground app, so each use case can be compared on its own.
// Run a single app with `pnpm bench -t <app name>`.
for (const app of apps) {
  describe(`${app.name} (${app.useCase})`, () => {
    // Cold start: every iteration spawns a fresh server process. The server is
    // stopped in afterEach, so shutdown time is not measured.
    for (const [title, loadFiles] of [
      ["cold start until index.html is served", false],
      ["cold start until app files are served", true],
    ] as const) {
      test(title, { timeout }, async ({ bench }) => {
        let server: Server | undefined;
        const coldStart = (kind: ServerKind) =>
          bench(
            kind,
            {
              afterEach: async () => {
                await server?.stop();
                server = undefined;
              },
            },
            async () => {
              server = await startServer(app, kind);
              if (loadFiles) await loadApp(app, server.url);
            },
          );
        await bench.compare(coldStart("ui5 serve"), coldStart("vite"), {
          iterations: 10,
          warmupIterations: 1,
          time: 0,
          warmupTime: 0,
        });
      });
    }

    // Warm: servers stay up and the app is loaded repeatedly. Both servers run
    // side by side (idle while the other is measured); warmup covers the first load.
    test("warm app file requests", { timeout }, async ({ bench }) => {
      const servers = new Map<ServerKind, Server>();
      try {
        for (const kind of kinds) {
          const server = await startServer(app, kind);
          await loadApp(app, server.url);
          servers.set(kind, server);
        }
        const warm = (kind: ServerKind) => bench(kind, () => loadApp(app, servers.get(kind)!.url));
        await bench.compare(warm("ui5 serve"), warm("vite"), { time: 2000, warmupTime: 500 });
      } finally {
        await Promise.all([...servers.values()].map((server) => server.stop()));
      }
    });
  });
}
