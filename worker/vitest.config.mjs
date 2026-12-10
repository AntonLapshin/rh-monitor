import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/store.test.mjs", "tests/rh-do.test.mjs", "tests/index.test.mjs"],
    testTimeout: 30000,
  },
});
