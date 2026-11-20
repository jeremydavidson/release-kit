import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { readBuildInfo } from "../src/build-info.js"
import { parseReleaseConfig } from "../src/config.js"
import { hashContentPaths } from "../src/content-hash.js"
import {
  resolveReleaseVersion,
  resolveVersionResolution,
  runPipeline,
} from "../src/pipeline.js"
import { readPackageVersion } from "../src/stamp.js"

let tempDir: string | undefined

afterEach(() => {
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  tempDir = undefined
})

function makeProject(): string {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "releasekit-pipe-"))
  fs.writeFileSync(
    path.join(tempDir, "package.json"),
    JSON.stringify({ name: "demo", version: "1.0.018" }, null, 2) + "\n",
  )
  return tempDir
}

describe("resolveReleaseVersion", () => {
  it("computes padded next version for prod patch", () => {
    const cwd = makeProject()
    const config = parseReleaseConfig({ versionStyle: { padPatch: true } })
    expect(
      resolveReleaseVersion({
        cwd,
        config,
        bump: "patch",
        channel: "prod",
      }),
    ).toBe("1.0.019")
  })

  it("computes beta for dev channel", () => {
    const cwd = makeProject()
    const config = parseReleaseConfig({ versionStyle: { padPatch: true } })
    expect(
      resolveReleaseVersion({
        cwd,
        config,
        bump: "patch",
        channel: "dev",
      }),
    ).toBe("1.0.019-beta.0")
  })

  it("rejects an invalid explicit version override", () => {
    const cwd = makeProject()
    const config = parseReleaseConfig({})
    expect(() =>
      resolveReleaseVersion({
        cwd,
        config,
        bump: "patch",
        channel: "prod",
        version: "not-a-semver\"; process.exit(1)//",
      }),
    ).toThrow(/Unsupported version format/)
  })

  it("reads multi-project version from the first child package", () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "releasekit-multi-"))
    const child = path.join(tempDir, "limetry")
    fs.mkdirSync(child, { recursive: true })
    fs.writeFileSync(
      path.join(child, "package.json"),
      JSON.stringify({ name: "limetry", version: "2.1.0" }, null, 2) + "\n",
    )
    const config = parseReleaseConfig({
      projects: [
        {
          id: "core",
          cwd: "limetry",
          stamp: [{ type: "packageJson", path: "package.json" }],
        },
      ],
    })
    expect(
      resolveReleaseVersion({
        cwd: tempDir,
        config,
        bump: "patch",
        channel: "prod",
      }),
    ).toBe("2.1.1")
  })
})

describe("runPipeline stampOnly", () => {
  it("re-stamps without bumping", async () => {
    const cwd = makeProject()
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true })
    fs.writeFileSync(
      path.join(cwd, "src/app-version.ts"),
      `export const APP_VERSION = "0.0.0"\n`,
    )
    const config = parseReleaseConfig({
      stamp: [
        { type: "packageJson", path: "package.json" },
        { type: "tsConst", path: "src/app-version.ts" },
      ],
    })

    const result = await runPipeline({
      cwd,
      config,
      bump: "patch",
      channel: "prod",
      stampOnly: true,
      skipGit: true,
      skipDeploy: true,
    })

    expect(result.version).toBe("1.0.018")
    expect(readPackageVersion(cwd)).toBe("1.0.018")
    expect(
      fs.readFileSync(path.join(cwd, "src/app-version.ts"), "utf8"),
    ).toContain("1.0.018")
  })

  it("skips branch gates on stamp-only sync", async () => {
    const cwd = makeProject()
    const config = parseReleaseConfig({
      channels: {
        prod: { branch: ["main", "master"], prerelease: false },
      },
    })

    const result = await runPipeline({
      cwd,
      config,
      bump: "patch",
      channel: "prod",
      stampOnly: true,
      skipGit: true,
      skipDeploy: true,
    })

    expect(result.version).toBe("1.0.018")
  })

  it("dry-run does not write", async () => {
    const cwd = makeProject()
    const config = parseReleaseConfig({ versionStyle: { padPatch: true } })
    await runPipeline({
      cwd,
      config,
      bump: "patch",
      channel: "prod",
      dryRun: true,
      skipGit: true,
      skipDeploy: true,
    })
    expect(readPackageVersion(cwd)).toBe("1.0.018")
  })

  it("restores stamped files when a quality gate fails", async () => {
    const cwd = makeProject()
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true })
    const versionPath = path.join(cwd, "src/app-version.ts")
    fs.writeFileSync(versionPath, `export const APP_VERSION = "0.0.0"\n`)
    const config = parseReleaseConfig({
      versionStyle: { padPatch: true },
      stamp: [
        { type: "packageJson", path: "package.json" },
        { type: "tsConst", path: "src/app-version.ts" },
      ],
      qualityGate: "false",
      git: { rollbackOnDeployFailure: true },
    })

    await expect(
      runPipeline({
        cwd,
        config,
        bump: "patch",
        channel: "dev",
        skipGit: true,
        skipDeploy: true,
        allowDirty: true,
      }),
    ).rejects.toThrow()

    expect(readPackageVersion(cwd)).toBe("1.0.018")
    expect(fs.readFileSync(versionPath, "utf8")).toContain("0.0.0")
  })

  it("restores git.extraPaths rewritten by the quality gate on failure", async () => {
    const cwd = makeProject()
    const lockfile = path.join(cwd, "yarn.lock")
    fs.writeFileSync(lockfile, "BEFORE\n")
    const config = parseReleaseConfig({
      versionStyle: { padPatch: true },
      stamp: [{ type: "packageJson", path: "package.json" }],
      // Quality gate mutates an extraPath after stamp (align/lockfile pattern).
      qualityGate: `node -e "require('fs').writeFileSync('yarn.lock','AFTER\\n'); process.exit(1)"`,
      git: {
        rollbackOnDeployFailure: true,
        extraPaths: ["yarn.lock"],
      },
    })

    await expect(
      runPipeline({
        cwd,
        config,
        bump: "patch",
        channel: "prod",
        skipGit: true,
        skipDeploy: true,
        allowDirty: true,
      }),
    ).rejects.toThrow()

    expect(readPackageVersion(cwd)).toBe("1.0.018")
    expect(fs.readFileSync(lockfile, "utf8")).toBe("BEFORE\n")
  })

  it("skips semver bump when versionGate hash matches and increments build", async () => {
    const cwd = makeProject()
    fs.mkdirSync(path.join(cwd, "packages/sdk"), { recursive: true })
    fs.writeFileSync(path.join(cwd, "packages/sdk/index.ts"), "export {}\n")
    const hash = hashContentPaths({
      rootDir: cwd,
      paths: ["packages/sdk"],
    })
    fs.writeFileSync(
      path.join(cwd, "build-info.json"),
      JSON.stringify({
        version: "1.0.018",
        build: 10,
        builtAt: "2026-01-01T00:00:00.000Z",
        contentHash: hash,
        gitSha: "abc",
      }, null, 2) + "\n",
    )
    const config = parseReleaseConfig({
      versionStyle: { padPatch: true },
      buildInfo: { enabled: true },
      versionGate: { paths: ["packages/sdk"] },
      stamp: [{ type: "packageJson", path: "package.json" }],
    })

    const resolution = resolveVersionResolution({
      cwd,
      config,
      bump: "patch",
      channel: "prod",
    })
    expect(resolution.versionBumped).toBe(false)
    expect(resolution.version).toBe("1.0.018")

    const result = await runPipeline({
      cwd,
      config,
      bump: "patch",
      channel: "prod",
      skipGit: true,
      skipDeploy: true,
      allowDirty: true,
    })
    expect(result.versionBumped).toBe(false)
    expect(readPackageVersion(cwd)).toBe("1.0.018")
    expect(readBuildInfo(path.join(cwd, "build-info.json")).build).toBe(11)
  })
})
