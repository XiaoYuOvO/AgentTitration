import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "tests/**/*.test.ts",
      "shared-service/tests/**/*.test.ts",
      "dsh/tests/**/*.test.ts",
    ],
    pool: "threads",
    maxWorkers: 4,
    testTimeout: 10_000,
    restoreMocks: true,
    clearMocks: true,
  },
});
