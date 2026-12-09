import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
  aggregateReleaseStatuses,
  commitRelease,
  createGitReleaseState,
  createTag,
  formatStatusLine,
  getCurrentBranch,
  requireCurrentBranch,
  resolveTemplate,
  rollbackLocalGit,
  type ReleaseStatus,
} from "../src/git.js"

let tempDir: string | undefined

afterEach(() => {
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  tempDir = undefined
})

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).toString()
}

function makeRepo(): string {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-git-"))
  git(tempDir, ["init"])
  git(tempDir, ["checkout", "-b", "main"])
  git(tempDir, ["config", "user.email", "test@example.com"])
  git(tempDir, ["config", "user.name", "Test"])
  fs.writeFileSync(path.join(tempDir, "package.json"), '{"version":"1.0.0"}\n')
  git(tempDir, ["add", "package.json"])
  git(tempDir, ["commit", "-m", "init"])
  return tempDir
}

describe("branch detection", () => {
  it("returns the current branch name", () => {
    const root = makeRepo()
    expect(getCurrentBranch(root)).toBe("main")
    expect(requireCurrentBranch(root)).toBe("main")
  })

  it("refuses detached HEAD", () => {
    const root = makeRepo()
    const head = git(root, ["rev-parse", "HEAD"]).trim()
    git(root, ["checkout", "--detach", head])
    expect(getCurrentBranch(root)).toBeNull()
    expect(() => requireCurrentBranch(root)).toThrow(/Detached HEAD/)
  })
})

describe("commitRelease pathspec", () => {
  it("commits only release paths and leaves unrelated staged files", () => {
    const root = makeRepo()
    fs.writeFileSync(path.join(root, "package.json"), '{"version":"1.0.1"}\n')
    fs.writeFileSync(path.join(root, "notes.txt"), "wip\n")
    git(root, ["add", "notes.txt"])

    const state = createGitReleaseState("main", "1.0.1", "v1.0.1")
    commitRelease("chore: release 1.0.1", ["package.json"], root, state)

    expect(state.commitCreated).toBe(true)
    const show = git(root, ["show", "--name-only", "--pretty=format:", "HEAD"])
    expect(show).toContain("package.json")
    expect(show).not.toContain("notes.txt")
    const staged = git(root, ["diff", "--cached", "--name-only"]).trim()
    expect(staged).toContain("notes.txt")
  })
})

describe("createTag conflicts", () => {
  it("fails when the tag points at a different commit", () => {
    const root = makeRepo()
    git(root, ["tag", "v1.0.1"])
    fs.writeFileSync(path.join(root, "package.json"), '{"version":"1.0.1"}\n')
    git(root, ["add", "package.json"])
    git(root, ["commit", "-m", "bump"])

    const state = createGitReleaseState("main", "1.0.1", "v1.0.1")
    expect(() => createTag("v1.0.1", root, state)).toThrow(/already exists/)
  })

  it("accepts an existing tag that already points at HEAD", () => {
    const root = makeRepo()
    git(root, ["tag", "v1.0.0"])
    const state = createGitReleaseState("main", "1.0.0", "v1.0.0")
    createTag("v1.0.0", root, state)
    expect(state.tagCreated).toBe(false)
  })
})

describe("rollbackLocalGit tagTemplate", () => {
  it("deletes the configured tag name, not a hardcoded v-prefix", () => {
    const root = makeRepo()
    fs.writeFileSync(path.join(root, "package.json"), '{"version":"2.0.0"}\n')
    const head = git(root, ["rev-parse", "HEAD"]).trim()
    const tagName = resolveTemplate("release-{version}", "2.0.0")
    const state = createGitReleaseState("main", "2.0.0", tagName)
    commitRelease("chore: release 2.0.0", ["package.json"], root, state)
    createTag(tagName, root, state)
    expect(git(root, ["tag", "-l", tagName]).trim()).toBe(tagName)

    rollbackLocalGit(state, head, root)
    expect(git(root, ["tag", "-l", tagName]).trim()).toBe("")
    expect(git(root, ["rev-parse", "HEAD"]).trim()).toBe(head)
  })

  it("preserves unrelated dirty worktree files (mixed reset, not hard)", () => {
    const root = makeRepo()
    fs.writeFileSync(path.join(root, "package.json"), '{"version":"2.0.0"}\n')
    fs.writeFileSync(path.join(root, "scratch.txt"), "keep-me\n")
    const head = git(root, ["rev-parse", "HEAD"]).trim()
    const state = createGitReleaseState("main", "2.0.0", "v2.0.0")
    commitRelease("chore: release 2.0.0", ["package.json"], root, state)
    createTag("v2.0.0", root, state)

    rollbackLocalGit(state, head, root)
    expect(fs.readFileSync(path.join(root, "scratch.txt"), "utf8")).toBe(
      "keep-me\n",
    )
    expect(git(root, ["rev-parse", "HEAD"]).trim()).toBe(head)
  })
})

describe("formatStatusLine", () => {
  const status = (overrides: Partial<ReleaseStatus>): ReleaseStatus => ({
    mode: "tag",
    lastRef: "v1.0.0",
    commitsSince: 2,
    unpushed: 0,
    inSync: false,
    deployNeeded: true,
    projectsNeedingDeploy: null,
    ...overrides,
  })

  it("formats tag and build-info statuses", () => {
    expect(formatStatusLine(status({}))).toBe("need-rel+2")
    expect(formatStatusLine(status({ unpushed: 1 }))).toBe("need-rel+2↑1")
    expect(formatStatusLine(status({ inSync: true }))).toBe("in-sync")
    expect(formatStatusLine(status({ lastRef: null }))).toBe("no-release")
    expect(
      formatStatusLine(
        status({
          mode: "build-info",
          commitsSince: 0,
          deployNeeded: false,
          unpushed: 2,
        }),
      ),
    ).toBe("in-sync↑2")
    expect(
      formatStatusLine(
        status({
          mode: "build-info",
          commitsSince: 3,
          projectsNeedingDeploy: 2,
          deployNeeded: true,
        }),
      ),
    ).toBe("need-rel+2")
  })
})

describe("aggregateReleaseStatuses", () => {
  it("handles empty and mixed project status lists", () => {
    expect(aggregateReleaseStatuses([]).inSync).toBe(true)
    const tagStatus: ReleaseStatus = {
      mode: "commits-since-tag",
      lastRef: "v1.0.0",
      commitsSince: 1,
      unpushed: 1,
      inSync: false,
      deployNeeded: true,
      projectsNeedingDeploy: null,
    }
    const buildStatus: ReleaseStatus = {
      mode: "build-info",
      lastRef: null,
      commitsSince: 0,
      unpushed: 0,
      inSync: true,
      deployNeeded: false,
      projectsNeedingDeploy: 0,
    }
    const aggregate = aggregateReleaseStatuses([tagStatus, buildStatus])
    expect(aggregate.mode).toBe("build-info")
    expect(aggregate.projectsNeedingDeploy).toBe(1)
    expect(aggregate.unpushed).toBe(1)
  })
})
