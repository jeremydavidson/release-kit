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
  it("loads release.config.ts via jiti", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "releasekit-cfg-"))
    fs.writeFileSync(
      path.join(tempDir, "release.config.ts"),
      `export default {
  versionStyle: { padPatch: true },
  git: { commitTemplate: "chore: released {version}" },
}\n`,
    )

    const { config, path: configPath } = await loadReleaseConfig(tempDir)
    expect(configPath).toContain("release.config.ts")
    expect(config.versionStyle.padPatch).toBe(true)
    expect(config.git.commitTemplate).toBe("chore: released {version}")
  })

  it("loads release.config.json", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "releasekit-cfg-"))
    fs.writeFileSync(
      path.join(tempDir, "release.config.json"),
      JSON.stringify({
        versionStyle: { padPatch: false },
        stamp: [{ type: "packageJson", path: "pkg.json" }],
      }),
    )

    const { config } = await loadReleaseConfig(tempDir)
    expect(config.stamp[0]).toEqual({
      type: "packageJson",
      path: "pkg.json",
    })
  })

  it("walks parent directories for release.config.*", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "releasekit-cfg-"))
    fs.writeFileSync(
      path.join(tempDir, "release.config.json"),
      JSON.stringify({
        versionStyle: { padPatch: true },
      }),
    )
    const nested = path.join(tempDir, "packages", "app")
    fs.mkdirSync(nested, { recursive: true })

    const { config, path: configPath } = await loadReleaseConfig(nested)
    expect(configPath).toBe(path.join(tempDir, "release.config.json"))
    expect(config.versionStyle.padPatch).toBe(true)
  })
})
