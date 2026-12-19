import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "workers",
          include: ["src/**/*.test.ts"],
          exclude: ["src/__tests__/versification.test.ts", "src/__tests__/word-data.test.ts", "src/__tests__/sources-lock.test.ts"],
        },
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.toml" },
          }),
        ],
      },
      {
        extends: true,
        test: {
          name: "node",
          // The anchor and word suites share the same freshly seeded SQLite file.
          fileParallelism: false,
          include: ["src/__tests__/versification.test.ts", "src/__tests__/word-data.test.ts", "src/__tests__/sources-lock.test.ts"],
          environment: "node",
          execArgv: ["--experimental-sqlite"],
        },
      },
    ],
  },
});