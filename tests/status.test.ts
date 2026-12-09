import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
  aggregateReleaseStatuses,
  findLastReleaseRef,
  formatStatusLine,
  getGitHead,
  getReleaseStatus,
} from "../src/git.js"
import { writeBuildInfo } from "../src/build-info.js"

let tempDir: string | undefined

afterEach(() => {
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  tempDir = undefined
})

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "pipe" })
}

function makeRepo(): string {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-status-"))
  git(tempDir, ["init"])
  git(tempDir, ["config", "user.email", "test@example.com"])
  git(tempDir, ["config", "user.name", "Test"])
  fs.writeFileSync(path.join(tempDir, "README.md"), "# demo\n")
  git(tempDir, ["add", "README.md"])
  git(tempDir, ["commit", "-m", "chore: release 1.0.0"])
  git(tempDir, ["tag", "v1.0.0"])
  return tempDir
}

describe("getReleaseStatus", () => {
  it("reports in-sync at the release tag", () => {
    const root = makeRepo()
    const status = getReleaseStatus(root)
    expect(status.lastRef).toBe("v1.0.0")
    expect(status.commitsSince).toBe(0)
    expect(status.inSync).toBe(true)
    expect(status.mode).toBe("commits-since-tag")
    expect(formatStatusLine(status)).toBe("in-sync")
  })

  it("counts commits since last tag", () => {
    const root = makeRepo()
    fs.writeFileSync(path.join(root, "a.txt"), "a\n")
    git(root, ["add", "a.txt"])
    git(root, ["commit", "-m", "feat: something"])
    fs.writeFileSync(path.join(root, "b.txt"), "b\n")
    git(root, ["add", "b.txt"])
    git(root, ["commit", "-m", "fix: more"])

    const status = getReleaseStatus(root)
    expect(status.commitsSince).toBe(2)
    expect(status.inSync).toBe(false)
    expect(formatStatusLine(status)).toBe("need-rel+2")
  })

  it("falls back to chore: released commit messages", () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-status-"))
    const root = tempDir
    git(root, ["init"])
    git(root, ["config", "user.email", "test@example.com"])
    git(root, ["config", "user.name", "Test"])
    fs.writeFileSync(path.join(root, "README.md"), "# demo\n")
    git(root, ["add", "README.md"])
    git(root, ["commit", "-m", "chore: released 2.0.0"])

    const ref = findLastReleaseRef(root)
    expect(ref).toBeTruthy()
    expect(getReleaseStatus(root).inSync).toBe(true)
  })

  it("stays in-sync after a build-info deploy commit (even with post-tag history)", () => {
    const root = makeRepo()
    fs.writeFileSync(path.join(root, "a.txt"), "a\n")
    git(root, ["add", "a.txt"])
    git(root, ["commit", "-m", "feat: after tag"])

    // Simulate release-kit stamp+commit: gitSha field is the parent (pre-commit HEAD).
    const parent = getGitHead(root)!
    writeBuildInfo(path.join(root, "build-info.json"), {
      version: "1.0.0",
      build: 2,
      builtAt: new Date().toISOString(),
      contentHash: "sha256:abc",
      gitSha: parent.slice(0, 7),
    })
    git(root, ["add", "build-info.json"])
    git(root, ["commit", "-m", "chore: build 2"])

    const status = getReleaseStatus(root, { buildInfoEnabled: true })
    expect(status.mode).toBe("build-info")
    expect(status.deployNeeded).toBe(false)
    expect(status.inSync).toBe(true)
    expect(status.commitsSince).toBe(0)
    expect(formatStatusLine(status)).toBe("in-sync")
  })

  it("flags need-rel when commits land after the build-info stamp commit", () => {
    const root = makeRepo()
    const headAtTag = getGitHead(root)!
    writeBuildInfo(path.join(root, "build-info.json"), {
      version: "1.0.0",
      build: 1,
      builtAt: new Date().toISOString(),
      contentHash: "sha256:abc",
      gitSha: headAtTag.slice(0, 7),
    })
    git(root, ["add", "build-info.json"])
    git(root, ["commit", "-m", "chore: build 1"])

    fs.writeFileSync(path.join(root, "a.txt"), "a\n")
    git(root, ["add", "a.txt"])
    git(root, ["commit", "-m", "feat: undeployed"])
    fs.writeFileSync(path.join(root, "b.txt"), "b\n")
    git(root, ["add", "b.txt"])
    git(root, ["commit", "-m", "fix: more undeployed"])

    const status = getReleaseStatus(root, { buildInfoEnabled: true })
    expect(status.deployNeeded).toBe(true)
    expect(status.commitsSince).toBe(2)
    expect(formatStatusLine(status)).toBe("need-rel+2")
  })
})

describe("aggregateReleaseStatuses", () => {
  it("aggregates multi-project deploy need", () => {
    const combined = aggregateReleaseStatuses([
      {
        lastRef: "v1",
        commitsSince: 0,
        unpushed: 0,
        inSync: true,
        deployNeeded: false,
        mode: "build-info",
      },
      {
        lastRef: "v1",
        commitsSince: 3,
        unpushed: 0,
        inSync: false,
        deployNeeded: true,
        mode: "build-info",
      },
    ])
    expect(combined.deployNeeded).toBe(true)
    expect(combined.projectsNeedingDeploy).toBe(1)
    expect(formatStatusLine(combined)).toBe("need-rel+3")
  })

  it("uses project count when multiple projects need deploy", () => {
    const combined = aggregateReleaseStatuses([
      {
        lastRef: "v1",
        commitsSince: 1,
        unpushed: 0,
        inSync: false,
        deployNeeded: true,
        mode: "build-info",
      },
      {
        lastRef: "v1",
        commitsSince: 2,
        unpushed: 0,
        inSync: false,
        deployNeeded: true,
        mode: "build-info",
      },
    ])
    expect(combined.projectsNeedingDeploy).toBe(2)
    expect(formatStatusLine(combined)).toBe("need-rel+2")
  })
})
