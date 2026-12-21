import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { readBuildInfo } from "../src/build-info.js"
import { parseReleaseConfig } from "../src/config.js"
import { hashContentPaths } from "../src/content-hash.js"
import {
  assertChannelBranch,
  incrementBuildInfo,
  resolveReleaseVersion,
  resolveVersionResolution,
  runPipeline,
} from "../src/pipeline.js"
import { readPackageVersion } from "../src/stamp.js"

let tempDir: string | undefined
let remoteDir: string | undefined

afterEach(() => {
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  if (remoteDir && fs.existsSync(remoteDir)) {
    fs.rmSync(remoteDir, { recursive: true, force: true })
  }
  tempDir = undefined
  remoteDir = undefined
})

function makeProject(): string {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-pipe-"))
  fs.writeFileSync(
    path.join(tempDir, "package.json"),
    JSON.stringify({ name: "demo", version: "1.0.018" }, null, 2) + "\n",
  )
  return tempDir
}

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "pipe" })
}

function initRepo(cwd: string, branch = "main"): void {
  git(cwd, ["init", "-b", branch])
  git(cwd, ["config", "user.email", "test@example.com"])
  git(cwd, ["config", "user.name", "Test"])
  git(cwd, ["add", "package.json"])
  git(cwd, ["commit", "-m", "init"])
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

  it("computes beta for dev channel on a non-main branch", () => {
    const cwd = makeProject()
    initRepo(cwd, "feature/preview")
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

  it("stamps a stable increment for a dev channel on main", () => {
    const cwd = makeProject()
    initRepo(cwd, "main")
    const config = parseReleaseConfig({ versionStyle: { padPatch: true } })
    expect(
      resolveReleaseVersion({
        cwd,
        config,
        bump: "patch",
        channel: "dev",
      }),
    ).toBe("1.0.019")
  })

  it("reuses an already tagged stable version for a prod release", () => {
    const cwd = makeProject()
    initRepo(cwd, "main")
    git(cwd, ["tag", "v1.0.018"])
    const config = parseReleaseConfig({ versionStyle: { padPatch: true } })
    const resolution = resolveVersionResolution({
      cwd,
      config,
      bump: "patch",
      channel: "prod",
    })
    expect(resolution.version).toBe("1.0.018")
    expect(resolution.versionBumped).toBe(false)
    expect(resolution.reusedReleasedVersion).toBe(true)
  })

  it("promotes an existing beta to production without another patch bump", () => {
    const cwd = makeProject()
    fs.writeFileSync(
      path.join(cwd, "package.json"),
      JSON.stringify({ name: "demo", version: "1.0.3-beta.0" }, null, 2) + "\n",
    )
    const config = parseReleaseConfig({})
    expect(
      resolveReleaseVersion({
        cwd,
        config,
        bump: "patch",
        channel: "prod",
      }),
    ).toBe("1.0.3")
  })

  it("promotes a beta to production when the versionGate hash is unchanged", () => {
    const cwd = makeProject()
    fs.writeFileSync(
      path.join(cwd, "package.json"),
      JSON.stringify({ name: "demo", version: "1.0.3-beta.0" }, null, 2) + "\n",
    )
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true })
    fs.writeFileSync(path.join(cwd, "src/index.ts"), "export {}\n")
    const hash = hashContentPaths({
      rootDir: cwd,
      paths: ["src"],
    })
    fs.writeFileSync(
      path.join(cwd, "build-info.json"),
      JSON.stringify({
        version: "1.0.3-beta.0",
        build: 2,
        builtAt: "2026-01-01T00:00:00.000Z",
        contentHash: hash,
        gitSha: "abc",
      }, null, 2) + "\n",
    )
    const config = parseReleaseConfig({
      buildInfo: { enabled: true },
      versionGate: { paths: ["src"] },
    })
    const resolution = resolveVersionResolution({
      cwd,
      config,
      bump: "patch",
      channel: "prod",
    })
    expect(resolution.version).toBe("1.0.3")
    expect(resolution.versionBumped).toBe(true)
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
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-multi-"))
  const child = path.join(tempDir, "app")
    fs.mkdirSync(child, { recursive: true })
    fs.writeFileSync(
      path.join(child, "package.json"),
    JSON.stringify({ name: "app", version: "2.1.0" }, null, 2) + "\n",
    )
    const config = parseReleaseConfig({
      projects: [
        {
          id: "core",
      cwd: "app",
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
        branch: "feature/preview",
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

  it("runs matching deploy and verify hooks with release environment", async () => {
    const cwd = makeProject()
    const outputPath = path.join(cwd, "release-env.json")
    const config = parseReleaseConfig({
      stamp: [{ type: "packageJson", path: "package.json" }],
      deploy: [
        {
          id: "preview",
          command: `node -e "require('fs').writeFileSync('release-env.json', JSON.stringify(process.env))"`,
          when: { flag: "preview", channel: "dev" },
        },
        {
          id: "ignored",
          command: `node -e "require('fs').writeFileSync('ignored', 'bad')"`,
          when: { flag: "production" },
        },
      ],
      verify: "test -f release-env.json",
    })

    await runPipeline({
      cwd,
      config,
      bump: "patch",
      channel: "dev",
      deployFlags: ["preview"],
      skipGit: true,
    })

    const env = JSON.parse(fs.readFileSync(outputPath, "utf8")) as Record<string, string>
    expect(env.RELEASE_CHANNEL).toBe("dev")
    expect(env.RELEASE_VERSION_BUMPED).toBe("1")
    expect(fs.existsSync(path.join(cwd, "ignored"))).toBe(false)
  })

  it("prints matching deploy hooks during dry-run without executing them", async () => {
    const cwd = makeProject()
    const config = parseReleaseConfig({
      stamp: [{ type: "packageJson", path: "package.json" }],
      deploy: [
        {
          id: "aws",
          command: `node -e "require('fs').writeFileSync('deployed', 'yes')"`,
          when: { flag: "aws", channel: "prod" },
        },
      ],
    })
    const lines: string[] = []
    const originalLog = console.log
    console.log = (...args: unknown[]) => {
      lines.push(args.map(String).join(" "))
    }

    try {
      await runPipeline({
        cwd,
        config,
        bump: "patch",
        channel: "prod",
        deployFlags: ["aws"],
        skipGit: true,
        dryRun: true,
      })
    } finally {
      console.log = originalLog
    }

    expect(lines.some((line) => line.includes("[dry-run] deploy aws:"))).toBe(true)
    expect(fs.existsSync(path.join(cwd, "deployed"))).toBe(false)
  })

  it("skips deploy hooks gated on versionBumped when the hash matches", async () => {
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
      deploy: [
        {
          id: "npm",
          command: `node -e "require('fs').writeFileSync('published', 'yes')"`,
          when: { versionBumped: true },
        },
      ],
    })

    const result = await runPipeline({
      cwd,
      config,
      bump: "patch",
      channel: "prod",
      skipGit: true,
      allowDirty: true,
    })

    expect(result.versionBumped).toBe(false)
    expect(fs.existsSync(path.join(cwd, "published"))).toBe(false)
  })

  it("runs versionBumped deploy hooks when platform semver changes", async () => {
    const cwd = makeProject()
    const config = parseReleaseConfig({
      stamp: [{ type: "packageJson", path: "package.json" }],
      deploy: [
        {
          id: "npm",
          command: `node -e "require('fs').writeFileSync('published', 'yes')"`,
          when: { versionBumped: true },
        },
      ],
    })

    const result = await runPipeline({
      cwd,
      config,
      bump: "patch",
      channel: "prod",
      skipGit: true,
      allowDirty: true,
    })

    expect(result.versionBumped).toBe(true)
    expect(fs.readFileSync(path.join(cwd, "published"), "utf8")).toBe("yes")
  })

  it("logs in and retries npm publish when the session expired", async () => {
    const cwd = makeProject()
    const bin = path.join(cwd, "bin")
    fs.mkdirSync(bin)
    fs.writeFileSync(
      path.join(bin, "npm"),
      `#!/bin/sh
state="${cwd}/logged-in"
if [ "$1" = "whoami" ]; then
  if [ -f "$state" ]; then
    echo tester
    exit 0
  fi
  echo "npm error code ENEEDAUTH" >&2
  exit 1
fi
if [ "$1" = "login" ]; then
  touch "$state"
  exit 0
fi
if [ "$1" = "publish" ]; then
  echo published > "${cwd}/published"
  exit 0
fi
exit 1
`,
    )
    fs.chmodSync(path.join(bin, "npm"), 0o755)
    const originalPath = process.env.PATH
    const originalTty = process.stdin.isTTY
    process.env.PATH = `${bin}${path.delimiter}${originalPath ?? ""}`
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    })
    const config = parseReleaseConfig({
      stamp: [{ type: "packageJson", path: "package.json" }],
      deploy: [
        {
          id: "npm",
          command: "npm publish --registry https://registry.npmjs.org/",
          when: { versionBumped: true },
        },
      ],
    })

    try {
      await runPipeline({
        cwd,
        config,
        bump: "patch",
        channel: "prod",
        skipGit: true,
        allowDirty: true,
      })
    } finally {
      process.env.PATH = originalPath
      Object.defineProperty(process.stdin, "isTTY", {
        value: originalTty,
        configurable: true,
      })
    }

    expect(fs.readFileSync(path.join(cwd, "published"), "utf8").trim()).toBe(
      "published",
    )
  })

  it("restores stamps when a deploy hook fails", async () => {
    const cwd = makeProject()
    const config = parseReleaseConfig({
      stamp: [{ type: "packageJson", path: "package.json" }],
      deploy: [{ id: "broken", command: "false" }],
      git: { rollbackOnDeployFailure: true },
    })

    await expect(
      runPipeline({
        cwd,
        config,
        bump: "patch",
        channel: "dev",
        skipGit: true,
        allowDirty: true,
      }),
    ).rejects.toThrow()

    expect(readPackageVersion(cwd)).toBe("1.0.018")
  })

  it("rejects a release on a channel's disallowed branch", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-branch-"))
    execFileSync("git", ["init", "-b", "feature"], { cwd: tempDir })
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: tempDir })
    execFileSync("git", ["config", "user.name", "Test"], { cwd: tempDir })
    fs.writeFileSync(
      path.join(tempDir, "package.json"),
      '{"name":"demo","version":"1.0.0"}\n',
    )
    execFileSync("git", ["add", "package.json"], { cwd: tempDir })
    execFileSync("git", ["commit", "-m", "init"], { cwd: tempDir })
    const config = parseReleaseConfig({
      channels: { prod: { branch: ["main"], prerelease: false } },
    })

    await expect(
      runPipeline({
        cwd: tempDir,
        config,
        bump: "patch",
        channel: "prod",
        skipGit: false,
      }),
    ).rejects.toThrow(/does not allow branch/)
  })

  it("commits, tags, and pushes a single-project release", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-full-"))
    execFileSync("git", ["init", "-b", "main"], { cwd: tempDir })
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: tempDir })
    execFileSync("git", ["config", "user.name", "Test"], { cwd: tempDir })
    fs.writeFileSync(
      path.join(tempDir, "package.json"),
      '{"name":"demo","version":"1.0.018"}\n',
    )
    execFileSync("git", ["add", "package.json"], { cwd: tempDir })
    execFileSync("git", ["commit", "-m", "init"], { cwd: tempDir })
    remoteDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-remote-"))
    execFileSync("git", ["init", "--bare", remoteDir], { cwd: tempDir })
    execFileSync("git", ["remote", "add", "origin", remoteDir], { cwd: tempDir })
    execFileSync("git", ["push", "-u", "origin", "main"], { cwd: tempDir })
    const config = parseReleaseConfig({
      stamp: [{ type: "packageJson", path: "package.json" }],
      channels: { prod: { branch: ["main"], prerelease: false } },
      git: {
        commitTemplate: "chore: release {version}",
        tagTemplate: "v{version}",
        remote: "origin",
      },
    })

    const result = await runPipeline({
      cwd: tempDir,
      config,
      bump: "patch",
      channel: "prod",
      skipDeploy: true,
    })

    expect(result.version).toBe("1.0.19")
    expect(result.gitState?.commitCreated).toBe(true)
    expect(result.gitState?.tagCreated).toBe(true)
    expect(execFileSync("git", ["tag", "--list", "v1.0.19"], { cwd: tempDir, encoding: "utf8" })).toContain(
      "v1.0.19",
    )
  })

  it("supports explicit and forced version resolution", () => {
    const cwd = makeProject()
    const config = parseReleaseConfig({ versionStyle: { padPatch: true } })

    expect(
      resolveVersionResolution({
        cwd,
        config,
        bump: "patch",
        channel: "prod",
        version: "3.2.1",
      }).version,
    ).toBe("3.2.1")
    expect(
      resolveVersionResolution({
        cwd,
        config,
        bump: "patch",
        channel: "prod",
        forceBump: true,
      }).version,
    ).toBe("1.0.019")
  })

  it("enforces configured channel branches", () => {
    const config = parseReleaseConfig({
      channels: { prod: { branch: ["main"], prerelease: false } },
    })

    expect(() => assertChannelBranch(config, "prod", "main")).not.toThrow()
    expect(() => assertChannelBranch(config, "prod", "feature")).toThrow(
      /does not allow branch/,
    )
  })

  it("increments deploy build info without changing the platform version", () => {
    const cwd = makeProject()
    const config = parseReleaseConfig({
      buildInfo: { enabled: true, incrementOn: ["deploy"] },
      stamp: [{ type: "packageJson", path: "package.json" }],
    })

    const first = incrementBuildInfo({ cwd, config })
    const second = incrementBuildInfo({ cwd, config, dryRun: true })

    expect(first.build).toBe(1)
    expect(second.build).toBe(2)
    expect(readPackageVersion(cwd)).toBe("1.0.018")
  })
})
