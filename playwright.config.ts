import { defineConfig, devices } from "@playwright/test";

/** Playground apps: folder name in `playground/`, dev port, and text visible once UI5 has rendered. */
const apps = [
  { name: "ui5-app", port: 5181, expectedText: "Clear completed" },
  { name: "ui5-app-esm", port: 5182, expectedText: "Clear completed" },
  { name: "ui5-typescript", port: 5183, expectedText: "Say Hello" },
  { name: "ui5-custom-plugins", port: 5184, expectedText: "The Hobbit" },
];

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.e2e.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    ...devices["Desktop Chrome"],
    trace: "retain-on-failure",
  },
  projects: apps.map((app) => ({
    name: app.name,
    metadata: { expectedText: app.expectedText },
    use: { baseURL: `http://localhost:${app.port}/` },
  })),
  webServer: apps.map((app) => ({
    command: `pnpm dev --port ${app.port} --strictPort`,
    cwd: `playground/${app.name}`,
    url: `http://localhost:${app.port}/`,
    reuseExistingServer: !process.env.CI,
  })),
});
