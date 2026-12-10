import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

// Real workerd + SQLite integration tests. Test-only tokens live in
// ./test-config/wrangler.test.toml; see the comment there for why it is in
// a subdirectory.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./test-config/wrangler.test.toml" },
    }),
  ],
  test: {
    pool: "@cloudflare/vitest-plugin",
    include: ["tests/integration.test.mjs"],
    testTimeout: 60000,
  },
});
