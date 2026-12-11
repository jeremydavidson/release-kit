---
name: release-kit MCP onboarding
overview: Ship a local stdio MCP server inside `@crossingcontour/release-kit` so LLMs can introspect a user's repo and drive init/config generation. Do not deploy a remote MCP on AWS for this use case; local filesystem access is the product.
todos:
  - id: enrich-inspect
    content: Enrich shared project introspection used by CLI init and MCP
    status: completed
  - id: mcp-server
    content: Add stdio MCP server, tools/resources, release-kit mcp + release-kit-mcp bins
    status: completed
  - id: mcp-tests
    content: Unit-test handlers and smoke list-tools
    status: completed
  - id: mcp-docs
    content: Add docs/mcp.mdx, README/quickstart Cursor snippet
    status: completed
  - id: mcp-commit
    content: Verify and feature-commit; ready for next npm publish
    status: completed
isProject: false
---

# Local MCP for release-kit init and introspection

## Decision: embed in the npm package (stdio), not an AWS server

**Choose a local MCP binary shipped with `@crossingcontour/release-kit`.**

- Introspect end-user project trees: local FS access is native; a remote server needs upload/agent/tunnel and is a weak fit.
- Drive init / write `releasekit.config.json`: reuse [`src/init.ts`](src/init.ts) in-process.
- Matches the product model (global PATH CLI) with zero always-on ops cost.

A hosted MCP on AWS (API Gateway + Lambda or ECS, Pulumi) only pays off for shared concerns (docs RAG, multi-tenant telemetry, paid advice). That is a later optional companion, not required for project introspection. **No Pulumi/AWS work in this plan.**

```mermaid
flowchart LR
  llm[Cursor_or_Claude]
  mcp[release_kit_mcp_stdio]
  fs[User_repo_filesystem]
  core[init_config_status_APIs]

  llm -->|MCP_tools_resources| mcp
  mcp --> core
  core --> fs
```

## Shape inside the package

Add a second bin entry next to the CLI:

```json
"bin": {
  "release-kit": "dist/cli.js",
  "releasekit": "dist/cli.js",
  "release-kit-mcp": "dist/mcp.js"
}
```

Also expose `release-kit mcp` as a thin Commander subcommand that runs the same server (discoverable via `--help`).

Stack:

- `@modelcontextprotocol/sdk` (stdio transport)
- Zod already present for tool input schemas
- New entry [`src/mcp.ts`](src/mcp.ts) + [`src/mcp/server.ts`](src/mcp/server.ts) + tool modules
- Build via existing tsup (add `mcp` entry alongside `cli` / `index`)

Cursor install (docs):

```json
{
  "mcpServers": {
    "release-kit": {
      "command": "npx",
      "args": ["-y", "@crossingcontour/release-kit", "mcp"]
    }
  }
}
```

(Equivalent: `release-kit-mcp` after global install.)

## Tools the LLM will use

Keep tools small, idempotent where possible, and rooted in existing library code.

1. **`inspect_project`**
   - Input: `{ root?: string }` (default cwd)
   - Output: structured hints from `detectInitHints` plus light extras (workspaces/`packages/*`, existing scripts named `release`/`sync-version`, lockfile / package-manager guess)
2. **`suggest_config`**
   - Input: inspect output and/or explicit answers (`padPatch`, `enableBuildInfo`, deploy kind, qualityGate)
   - Output: proposed `ReleaseConfigInput` via `buildInitConfig` + short rationale bullets
3. **`validate_config`**
   - Input: raw JSON or path
   - Output: Zod parse via `parseReleaseConfig` (errors as structured issues)
4. **`write_config`**
   - Input: root, config, `{ force?: boolean, dryRun?: boolean }`
   - Output: path + written flag via `writeReleasekitConfig`
   - Require explicit `force` when a config already exists (same as CLI)
5. **`get_release_status`**
   - Input: `{ root?: string }`
   - Output: `getReleaseStatus` / aggregate multi-project status for post-setup checks
6. **`init_guide`**
   - Input: optional stage enum (`choose_root`, `stamps`, `version_gate`, `deploy`, `next_steps`)
   - Output: short instruction text for the LLM (what to ask the human, what to call next). This is the "instruct an LLM through init" surface without replacing interactive CLI prompts.

### Resources (read-only)

- `release-kit://schema` — summarized config field reference
- `release-kit://example-config` — contents of [`releasekit.config.example.json`](releasekit.config.example.json)
- `release-kit://init-checklist` — ordered onboarding steps mirroring CLI init

## Introspection depth (v1)

Extend detection beyond today’s init scan in a shared module used by both CLI and MCP (refactor [`src/init.ts`](src/init.ts) helpers rather than duplicating):

- Existing: `package.json`, version JSON paths, Expo `app.json`, `src/version.ts`, gate dirs
- Add: monorepo markers (`pnpm-workspace.yaml`, `workspaces` in package.json, `packages/*` children)
- Add: script sniffing (`release`, `deploy`, `sync-version`) to suggest deploy/qualityGate defaults
- Add: package manager guess from lockfiles for command spelling (`yarn` vs `npm` vs `pnpm`)

Do not recursively dump source trees to the LLM; return structured summaries only.

## Safety

- Tools only read/write under the resolved project root (reject path escape)
- `write_config` never overwrites without `force: true`
- Treat tool args as untrusted; validate with Zod
- No network calls from MCP tools in v1 (publish stays a human/CLI deploy hook)

## Tests and docs

- Unit-test tool handlers with temp dirs (reuse patterns from [`tests/init.test.ts`](tests/init.test.ts))
- Smoke: start server, list tools (SDK in-process test or script)
- Docs: new [`docs/mcp.mdx`](docs/mcp.mdx), link from quickstart/index; Cursor config snippet; note `npx … mcp`
- README short "MCP" subsection under Install

## Out of scope

- AWS / Pulumi / hosted MCP endpoint
- OAuth / multi-tenant sessions
- Auto-running `release-kit release` or `npm publish` via MCP
- Generating thin wrapper TypeScript files (can be a later tool)

## Implementation order

1. Extract/enrich shared introspection used by CLI init + MCP
2. Implement MCP server + tools/resources + `release-kit mcp` / `release-kit-mcp` bins
3. Tests + docs + Cursor snippet
4. Feature commits; publish with next release so `npx` works for consumers
