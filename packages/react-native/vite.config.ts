import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import type { ViteUserConfig } from "vitest/config";

const { version } = JSON.parse(
  readFileSync(resolve(__dirname, "package.json"), "utf8"),
) as { version: string };

/**
 * `--mode conformance` builds `dist-conformance/` for the playground's device test only (never
 * published): SDK Core's conformance script takes the bundled copy's place, and logging is at
 * debug, because the script reports through log lines.
 */
const conformanceCopy = (): Plugin => ({
  name: "formbricks-conformance-copy",
  enforce: "pre",
  resolveId: (source) =>
    source.endsWith("/mobile.umd.cjs?raw") ? "\0conformance-copy" : null,
  load: (id) =>
    id === "\0conformance-copy"
      ? `export default ${JSON.stringify(
          readFileSync(
            resolve(__dirname, "assets/sdk-core/conformance.umd.cjs"),
            "utf8",
          ),
        )};`
      : null,
});

const config = ({ mode }: { mode: string }): ViteUserConfig => {
  const conformance = mode === "conformance";
  return defineConfig({
    define: {
      __FORMBRICKS_SDK_VERSION__: JSON.stringify(version),
      ...(conformance ? { __DEV__: "true" } : {}),
    },
    plugins: conformance ? [conformanceCopy()] : [],
    resolve: {
      alias: {
        "@": resolve(__dirname, "src"),
      },
    },
    optimizeDeps: {
      exclude: ["react-native"],
    },
    build: {
      emptyOutDir: false,
      outDir: conformance ? "dist-conformance" : "dist",
      rollupOptions: {
        external: [
          "react",
          "react-native",
          "react-dom",
          "react-native-webview",
          "@react-native-async-storage/async-storage",
        ],
        output: {
          exports: "named",
        },
      },
      lib: {
        entry: resolve(__dirname, "src/index.ts"),
        name: "formbricksReactNative",
        formats: conformance ? ["es"] : ["es", "cjs"],
        fileName: "index",
      },
    },
    test: {
      setupFiles: ["./vitest.setup.ts"],
      coverage: {
        provider: "v8",
        reporter: ["text", "json", "html", "lcov"],
        include: ["src/**/*.ts"],
        exclude: ["src/types/**/*.ts", "src/**/*.d.ts"],
      },
    },
  });
};

export default config;
