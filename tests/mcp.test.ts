import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
  handleGetReleaseStatus,
  handleInitGuide,
  handleInspectProject,
  handleSuggestConfig,
  handleValidateConfig,
  handleWriteConfig,
} from "../src/mcp/handlers.js"
import { createReleaseKitMcpServer } from "../src/mcp/server.js"

let tempDir: string | undefined

afterEach(() => {
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  tempDir = undefined
})

function makeRoot(): string {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-mcp-"))
  return tempDir
}

describe("MCP handlers", () => {
  it("inspects and suggests a valid config", () => {
    const root = makeRoot()
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "demo",
        version: "0.1.0",
        scripts: { test: "vitest" },
      }),
    )
    fs.writeFileSync(path.join(root, "package-lock.json"), "{}")
    fs.mkdirSync(path.join(root, "public"), { recursive: true })
    fs.writeFileSync(
      path.join(root, "public/version.json"),
      JSON.stringify({ version: "0.1.0" }),
    )

    const inspected = handleInspectProject({ root })
    expect(inspected.isError).toBeUndefined()
    const inspection = JSON.parse(inspected.content[0]!.text) as {
      packageManager: string
      stampOptions: unknown[]
    }
    expect(inspection.packageManager).toBe("npm")
    expect(inspection.stampOptions.length).toBeGreaterThan(0)

    const suggested = handleSuggestConfig({
      root,
      enableBuildInfo: true,
      deploy: { kind: "npm" },
    })
    expect(suggested.isError).toBeUndefined()
    const body = JSON.parse(suggested.content[0]!.text) as {
      config: { stamp: unknown[]; deploy: unknown[]; buildInfo?: { enabled: boolean } }
      rationale: string[]
    }
    expect(body.config.stamp.length).toBeGreaterThan(0)
    expect(body.config.deploy[0]).toMatchObject({ id: "npm" })
    expect(body.config.buildInfo?.enabled).toBe(true)
    expect(body.rationale.length).toBeGreaterThan(0)

    const validated = handleValidateConfig({ config: body.config })
    const validation = JSON.parse(validated.content[0]!.text) as { ok: boolean }
    expect(validation.ok).toBe(true)
  })

  it("suggests Pulumi deploy hooks when a project is detected", () => {
    const root = makeRoot()
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "demo", version: "0.1.0" }),
    )
    fs.mkdirSync(path.join(root, "infra"), { recursive: true })
    fs.writeFileSync(
      path.join(root, "infra/Pulumi.yaml"),
      "name: demo-infra\nruntime: nodejs\n",
    )
    fs.writeFileSync(path.join(root, "infra/Pulumi.dev.yaml"), "config: {}\n")

    const suggested = handleSuggestConfig({ root })
    expect(suggested.isError).toBeUndefined()
    const body = JSON.parse(suggested.content[0]!.text) as {
      config: { deploy: Array<{ id: string }> }
      inspection: { pulumiProjects: Array<{ dir: string }> }
    }
    expect(body.inspection.pulumiProjects).toEqual([
      { dir: "infra", name: "demo-infra", stacks: ["dev"] },
    ])
    expect(body.config.deploy.map((hook) => hook.id)).toEqual([
      "pulumi-up-infra-dev",
      "pulumi-destroy-infra-dev",
    ])
  })

  it("writes config and refuses overwrite without force", () => {
    const root = makeRoot()
    const config = {
      stamp: [{ type: "packageJson", path: "package.json" }],
    }
    const first = handleWriteConfig({ root, config })
    expect(first.isError).toBeUndefined()
    expect(fs.existsSync(path.join(root, "releasekit.config.json"))).toBe(true)

    const blocked = handleWriteConfig({ root, config })
    expect(blocked.isError).toBe(true)

    const forced = handleWriteConfig({ root, config, force: true, dryRun: true })
    expect(forced.isError).toBeUndefined()
    const dry = JSON.parse(forced.content[0]!.text) as { written: boolean }
    expect(dry.written).toBe(false)
  })

  it("returns init guide stages", () => {
    const overview = handleInitGuide({})
    const body = JSON.parse(overview.content[0]!.text) as {
      stage: string
      checklist: string[]
    }
    expect(body.stage).toBe("overview")
    expect(body.checklist).toContain("stamps")

    const stamps = handleInitGuide({ stage: "stamps" })
    const stampsBody = JSON.parse(stamps.content[0]!.text) as {
      nextTools: string[]
    }
    expect(stampsBody.nextTools).toContain("inspect_project")
  })

  it("validates config from a file path and reports missing input", () => {
    const root = makeRoot()
    const configPath = path.join(root, "releasekit.config.json")
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        stamp: [{ type: "packageJson", path: "package.json" }],
      }),
    )

    const fromPath = handleValidateConfig({
      root,
      path: "releasekit.config.json",
    })
    const okBody = JSON.parse(fromPath.content[0]!.text) as { ok: boolean }
    expect(okBody.ok).toBe(true)

    const missing = handleValidateConfig({})
    const missingBody = JSON.parse(missing.content[0]!.text) as {
      ok: boolean
      issues: string[]
    }
    expect(missingBody.ok).toBe(false)
    expect(missingBody.issues[0]).toMatch(/Provide config JSON or path/)

    const notFound = handleValidateConfig({
      root,
      path: "does-not-exist.json",
    })
    const notFoundBody = JSON.parse(notFound.content[0]!.text) as {
      ok: boolean
    }
    expect(notFoundBody.ok).toBe(false)
  })

  it("reports release status without and with a config", async () => {
    const root = makeRoot()
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "demo", version: "1.0.0" }),
    )

    const bare = await handleGetReleaseStatus({ root })
    expect(bare.isError).toBeUndefined()
    const bareBody = JSON.parse(bare.content[0]!.text) as {
      mode: string
      line: string
      configPath: string | null
    }
    expect(bareBody.mode).toBe("no-config")
    expect(bareBody.configPath).toBeNull()
    expect(bareBody.line.length).toBeGreaterThan(0)

    fs.writeFileSync(
      path.join(root, "releasekit.config.json"),
      JSON.stringify({
        stamp: [{ type: "packageJson", path: "package.json" }],
        buildInfo: { enabled: true, path: "build-info.json" },
      }),
    )
    const withConfig = await handleGetReleaseStatus({ root })
    expect(withConfig.isError).toBeUndefined()
    const configured = JSON.parse(withConfig.content[0]!.text) as {
      mode: string
      configPath: string
      line: string
    }
    expect(configured.mode).toBe("single")
    expect(configured.configPath).toContain("releasekit.config.json")
    expect(configured.line.length).toBeGreaterThan(0)
  })

  it("aggregates release status for multi-project configs", async () => {
    const root = makeRoot()
    for (const id of ["a", "b"]) {
      const projectRoot = path.join(root, "packages", id)
      fs.mkdirSync(projectRoot, { recursive: true })
      fs.writeFileSync(
        path.join(projectRoot, "package.json"),
        JSON.stringify({ name: id, version: "1.0.0" }),
      )
    }
    fs.writeFileSync(
      path.join(root, "releasekit.config.json"),
      JSON.stringify({
        stamp: [{ type: "packageJson", path: "package.json" }],
        projects: [
          { id: "a", cwd: "packages/a" },
          { id: "b", cwd: "packages/b" },
        ],
      }),
    )

    const result = await handleGetReleaseStatus({ root })
    expect(result.isError).toBeUndefined()
    const body = JSON.parse(result.content[0]!.text) as {
      mode: string
      statuses: unknown[]
      line: string
    }
    expect(body.mode).toBe("multi")
    expect(body.statuses).toHaveLength(2)
    expect(body.line.length).toBeGreaterThan(0)
  })
})

describe("createReleaseKitMcpServer", () => {
  it("lists tools over an in-memory transport", async () => {
    const { Client } = await import(
      "@modelcontextprotocol/sdk/client/index.js"
    )
    const { InMemoryTransport } = await import(
      "@modelcontextprotocol/sdk/inMemory.js"
    )

    const server = createReleaseKitMcpServer()
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair()
    const client = new Client({ name: "test", version: "0.0.0" })
    await server.connect(serverTransport)
    await client.connect(clientTransport)

    const listed = await client.listTools()
    const names = listed.tools.map((tool) => tool.name).sort()
    expect(names).toEqual([
      "get_release_status",
      "init_guide",
      "inspect_project",
      "suggest_config",
      "validate_config",
      "write_config",
    ])

    const resources = await client.listResources()
    const uris = resources.resources.map((resource) => resource.uri).sort()
    expect(uris).toEqual([
      "release-kit://example-config",
      "release-kit://init-checklist",
      "release-kit://schema",
    ])

    await client.close()
    await server.close()
  })
})
