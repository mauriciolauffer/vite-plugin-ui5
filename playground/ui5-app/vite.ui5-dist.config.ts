import { defineConfig } from "vite";
import ui5 from "vite-plugin-ui5";

export default defineConfig({
  devtools: true,
  plugins: [ui5({
    // Serve the `ui5 build` output instead of the sources.
    webappPath: "dist",
    ui5ConfigPath: "ui5-dist.yaml"
  })],
  server: {
    proxy: {
      '/resources/': 'https://ui5.sap.com',
      '/test-resources/': 'https://ui5.sap.com',
    },
  }
});
