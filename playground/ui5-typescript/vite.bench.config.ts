import { defineConfig } from "vite";
import ui5 from "vite-plugin-ui5";

// Benchmark config: same as vite.config.ts, but without devtools and the UI5
// resource proxy (the benchmark only requests app files).
export default defineConfig({
  plugins: [ui5({ isESM: true })],
});
