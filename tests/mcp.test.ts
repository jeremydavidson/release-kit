import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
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
