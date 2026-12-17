import { defineConfig } from "vitest/config";

export default defineConfig({
  // The tsconfig's paths, e.g. document-models/*, which tests import.
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    projects: [
      {
        extends: true,
        test: {
          name: "billing-api",
          include: [
            "subgraphs/billing-api/tests/**/*.{test,spec}.?(c|m)[jt]s?(x)",
          ],
          testTimeout: 20000,
        },
      },
      {
        extends: true,
        test: {
          name: "default",
          include: ["**/*.{test,spec}.?(c|m)[jt]s?(x)"],
          exclude: [
            "**/node_modules/**",
            "**/.agent-tmp/**",
            "**/.git/**",
            "subgraphs/billing-api/tests/**",
          ],
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: [
        "document-models/**/src/reducers/**",
        "document-models/**/v*/modules/**",
        "processors/billing-index/**/*.ts",
      ],
      exclude: ["**/*.test.ts", "processors/billing-index/test-signers.ts"],
      thresholds: {
        lines: 95,
        branches: 95,
        functions: 95,
        statements: 95,
      },
    },
  },
});
