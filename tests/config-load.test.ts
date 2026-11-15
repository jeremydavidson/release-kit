import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { loadReleaseConfig } from "../src/config.js"

let tempDir: string | undefined

afterEach(() => {
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  tempDir = undefined
})

describe("loadReleaseConfig", () => {
  it("loads releasekit.config.json", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "releasekit-cfg-"))
    fs.writeFileSync(
      path.join(tempDir, "releasekit.config.json"),
      JSON.stringify({
        versionStyle: { padPatch: true },
        git: { commitTemplate: "chore: released {version}" },
      }),
    )

    const { config, path: configPath } = await loadReleaseConfig(tempDir)
    expect(configPath).toContain("releasekit.config.json")
    expect(config.versionStyle.padPatch).toBe(true)
    expect(config.git.commitTemplate).toBe("chore: released {version}")
  })

  it("prefers releasekit.config.json over legacy release.config.ts", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "releasekit-cfg-"))
    fs.writeFileSync(
      path.join(tempDir, "releasekit.config.json"),
      JSON.stringify({ versionStyle: { padPatch: true } }),
    )
    fs.writeFileSync(
      path.join(tempDir, "release.config.ts"),
      `export default { versionStyle: { padPatch: false } }\n`,
    )

    const { config, path: configPath } = await loadReleaseConfig(tempDir)
    expect(configPath).toContain("releasekit.config.json")
    expect(config.versionStyle.padPatch).toBe(true)
  })

  it("walks parent directories for releasekit.config.json", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "releasekit-cfg-"))
    fs.writeFileSync(
      path.join(tempDir, "releasekit.config.json"),
      JSON.stringify({
        versionStyle: { padPatch: true },
      }),
    )
    const nested = path.join(tempDir, "packages", "app")
    fs.mkdirSync(nested, { recursive: true })

    const { config, path: configPath } = await loadReleaseConfig(nested)
    expect(configPath).toBe(path.join(tempDir, "releasekit.config.json"))
    expect(config.versionStyle.padPatch).toBe(true)
  })
})
