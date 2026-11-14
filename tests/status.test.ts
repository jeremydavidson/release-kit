import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
  findLastReleaseRef,
  formatStatusLine,
  getReleaseStatus,
} from "../src/git.js"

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
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "releasekit-status-"))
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
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "releasekit-status-"))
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
})
