/**
 * Local stdio MCP server factory and tool/resource registration.
 *
 * @module
 */

import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"

import {
  handleGetReleaseStatus,
  handleInitGuide,
  handleInspectProject,
  handleSuggestConfig,
  handleValidateConfig,
  handleWriteConfig,
} from "./handlers.js"
import {
  CONFIG_SCHEMA_SUMMARY,
  INIT_CHECKLIST_TEXT,
  INIT_GUIDE_STAGES,
} from "./guide.js"

const require = createRequire(import.meta.url)

/**
 * Resolve this package's version for the MCP server identity (dist or src layout).
 *
 * @internal
 */
function loadPackageJson(): { version: string } {
  const candidates = ["../package.json", "../../package.json"]
  for (const candidate of candidates) {
    try {
      return require(candidate) as { version: string }
    } catch {
      // try next (dist vs src layout)
    }
  }
  return { version: "0.0.0" }
}

const packageJson = loadPackageJson()

const stampTargetSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("packageJson"), path: z.string() }),
  z.object({
    type: z.literal("tsConst"),
    path: z.string(),
    exportName: z.string().optional(),
  }),
  z.object({
    type: z.literal("versionJson"),
    path: z.string(),
    key: z.string().optional(),
  }),
  z.object({
    type: z.literal("expoAppJson"),
    path: z.string(),
    bumpNativeCounters: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("textReplace"),
    path: z.string(),
    pattern: z.string(),
    replacement: z.string(),
    flags: z.string().optional(),
  }),
])

const deployChoiceSchema = z.union([
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("npm") }),
  z.object({ kind: z.literal("pulumi") }),
  z.object({
    kind: z.literal("custom"),
    id: z.string(),
    command: z.string(),
    flag: z.string().optional(),
  }),
])
const deploySelectionSchema = z.union([
  deployChoiceSchema,
  z.array(deployChoiceSchema),
])

/**
 * Body for the `release-kit://example-config` resource.
 *
 * @internal
 */
function exampleConfigText(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    // Bundled entry: dist/mcp.js → ../releasekit.config.example.json
    path.resolve(here, "../releasekit.config.example.json"),
    // Source/test layout: src/mcp/server.ts → ../../releasekit.config.example.json
    path.resolve(here, "../../releasekit.config.example.json"),
  ]
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate, "utf8")
    } catch {
      // try next
    }
  }
  return `${JSON.stringify({ stamp: [{ type: "packageJson", path: "package.json" }] }, null, 2)}\n`
}

/**
 * Build the release-kit MCP server (transport connected by the caller).
 */
export function createReleaseKitMcpServer(): McpServer {
  const server = new McpServer({
    name: "release-kit",
    version: packageJson.version,
  })

  server.registerTool(
    "inspect_project",
    {
      title: "Inspect project",
      description:
        "Introspect a project folder for release-kit stamp targets, monorepo layout, scripts, package manager, and Pulumi projects.",
      inputSchema: {
        root: z.string().optional().describe("Project root (default: cwd)"),
      },
    },
    async (args) => handleInspectProject(args),
  )

  server.registerTool(
    "suggest_config",
    {
      title: "Suggest config",
      description:
        "Propose a releasekit.config.json from inspection and optional onboarding answers.",
      inputSchema: {
        root: z.string().optional(),
        padPatch: z.boolean().optional(),
        enableBuildInfo: z.boolean().optional(),
        qualityGate: z.string().optional(),
        versionGatePaths: z.array(z.string()).optional(),
        stamps: z.array(stampTargetSchema).optional(),
        deploy: deploySelectionSchema.optional(),
      },
    },
    async (args) => handleSuggestConfig(args),
  )

  server.registerTool(
    "validate_config",
    {
      title: "Validate config",
      description:
        "Validate release-kit config JSON (inline or file path under root).",
      inputSchema: {
        root: z.string().optional(),
        path: z.string().optional().describe("Config path relative to root"),
        config: z.unknown().optional().describe("Inline config object"),
      },
    },
    async (args) => handleValidateConfig(args),
  )

  server.registerTool(
    "write_config",
    {
      title: "Write config",
      description:
        "Write releasekit.config.json. Requires force=true to overwrite an existing config.",
      inputSchema: {
        root: z.string().optional(),
        config: z.unknown().describe("Config object to write"),
        force: z.boolean().optional(),
        dryRun: z.boolean().optional(),
      },
    },
    async (args) =>
      handleWriteConfig({
        root: args.root,
        config: args.config,
        force: args.force,
        dryRun: args.dryRun,
      }),
  )

  server.registerTool(
    "get_release_status",
    {
      title: "Get release status",
      description:
        "Return deploy readiness status for a project (build-info or commits-since-tag).",
      inputSchema: {
        root: z.string().optional(),
      },
    },
    async (args) => handleGetReleaseStatus(args),
  )

  server.registerTool(
    "init_guide",
    {
      title: "Init guide",
      description:
        "Return LLM instructions for a release-kit init onboarding stage.",
      inputSchema: {
        stage: z.enum(INIT_GUIDE_STAGES).optional(),
      },
    },
    async (args) => handleInitGuide(args),
  )

  server.registerResource(
    "schema",
    "release-kit://schema",
    {
      title: "Config schema summary",
      description: "Field summary for releasekit.config.json",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: CONFIG_SCHEMA_SUMMARY,
        },
      ],
    }),
  )

  server.registerResource(
    "example-config",
    "release-kit://example-config",
    {
      title: "Example config",
      description: "Full releasekit.config.example.json",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: exampleConfigText(),
        },
      ],
    }),
  )

  server.registerResource(
    "init-checklist",
    "release-kit://init-checklist",
    {
      title: "Init checklist",
      description: "Ordered onboarding steps for release-kit init",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: INIT_CHECKLIST_TEXT,
        },
      ],
    }),
  )

  return server
}
