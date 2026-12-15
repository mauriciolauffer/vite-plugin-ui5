import { defineConfig } from "vite";
import ui5 from "vite-plugin-ui5";

export default defineConfig({
  plugins: [ui5({ ui5ConfigPath: "ui5.yaml" })],
  server: {
    proxy: {
      "/resources/": "https://ui5.sap.com",
      "/test-resources/": "https://ui5.sap.com",
    },
  },
});
