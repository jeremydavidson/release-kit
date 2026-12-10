import { defineConfig } from "tsup"

export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["esm"],
    target: "node18",
    outDir: "dist",
    clean: true,
    sourcemap: true,
    dts: true,
    splitting: false,
    shims: true,
  },
  {
    entry: ["src/cli.ts"],
    format: ["esm"],
    target: "node18",
    outDir: "dist",
    clean: false,
    sourcemap: true,
    dts: false,
    splitting: false,
    banner: {
      js: "#!/usr/bin/env node",
    },
    shims: true,
  },
  {
    entry: ["src/mcp.ts"],
    format: ["esm"],
    target: "node18",
    outDir: "dist",
    clean: false,
    sourcemap: true,
    dts: true,
    splitting: false,
    banner: {
      js: "#!/usr/bin/env node",
    },
    shims: true,
  },
])
