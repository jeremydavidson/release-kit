import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"

import {
  detectPromptShell,
  formatPromptStatus,
  installPrompt,
  promptSnippet,
  resolvePromptStatus,
  PROMPT_MARKERS,
} from "../src/prompt.js"
import { formatStatusLine } from "../src/git.js"

const inSync = {
  lastRef: "v1.0.0",
  commitsSince: 0,
  unpushed: 0,
  inSync: true,
  deployNeeded: false,
  mode: "commits-since-tag" as const,
}

const needsRelease = {
  ...inSync,
  commitsSince: 2,
  inSync: false,
  deployNeeded: true,
}

describe("prompt formatting", () => {
  it("formats plain, zsh, and ansi badges", () => {
    expect(formatPromptStatus(needsRelease, "plain")).toBe("[need-rel+2]")
    expect(formatPromptStatus(inSync, "zsh")).toBe("%F{108}[in-sync]%f")
    expect(formatPromptStatus(needsRelease, "ansi")).toContain("[need-rel+2]")
    expect(formatPromptStatus(needsRelease, "ansi")).toContain("\u001b[33m")
  })

  it("formats no-release as empty and detects common shells", () => {
    expect(
      formatPromptStatus(
        { ...inSync, lastRef: null, inSync: true },
        "plain",
      ),
    ).toBe("")
    expect(detectPromptShell("/bin/zsh", false)).toBe("zsh")
    expect(detectPromptShell("/bin/fish", false)).toBe("fish")
    expect(detectPromptShell("/bin/sh", false)).toBe("bash")
    expect(detectPromptShell(undefined, true)).toBe("powershell")
  })
})

describe("prompt installation", () => {
  it("installs an idempotent zsh block and replaces it with force", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-prompt-"))
    const rcPath = path.join(home, ".zshrc")
    fs.writeFileSync(rcPath, "export EXISTING=1\n")

    const first = installPrompt({ shell: "zsh" }, home)
    expect(first.installed).toBe(true)
    const contents = fs.readFileSync(rcPath, "utf8")
    expect(contents).toContain(PROMPT_MARKERS.start)
    expect(contents).toContain("RPROMPT=")

    const second = installPrompt({ shell: "zsh" }, home)
    expect(second.installed).toBe(false)
    expect(fs.readFileSync(rcPath, "utf8")).toBe(contents)

    const forced = installPrompt({ shell: "zsh", force: true }, home)
    expect(forced.installed).toBe(true)
    expect(fs.readFileSync(rcPath, "utf8")).toBe(contents)
  })

  it("generates hooks for bash, fish, csh, and PowerShell", () => {
    expect(promptSnippet("bash")).toContain("PROMPT_COMMAND")
    expect(promptSnippet("fish")).toContain("fish_right_prompt")
    expect(promptSnippet("csh")).toContain("set prompt")
    expect(promptSnippet("powershell")).toContain("function prompt")
  })
})

describe("resolvePromptStatus", () => {
  it("aggregates nested projects at an untagged workspace root", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-ws-"))
    const child = path.join(root, "app")
    fs.mkdirSync(child)
    const git = (cwd: string, args: string[]): void => {
      execFileSync("git", args, { cwd, stdio: "pipe" })
    }
    git(root, ["init"])
    git(root, ["config", "user.email", "test@example.com"])
    git(root, ["config", "user.name", "Test"])
    fs.writeFileSync(path.join(root, "README.md"), "# parent\n")
    git(root, ["add", "README.md"])
    git(root, ["commit", "-m", "chore: parent"])

    git(child, ["init"])
    git(child, ["config", "user.email", "test@example.com"])
    git(child, ["config", "user.name", "Test"])
    fs.writeFileSync(path.join(child, "package.json"), "{\"version\":\"1.0.0\"}\n")
    git(child, ["add", "package.json"])
    git(child, ["commit", "-m", "chore: released 1.0.0"])
    git(child, ["tag", "v1.0.0"])

    fs.writeFileSync(
      path.join(root, "release.config.json"),
      JSON.stringify({
        projects: [
          { id: "app", cwd: "app" },
          { id: "workspace", cwd: "." },
        ],
      }),
    )

    try {
      const status = await resolvePromptStatus(root)
      expect(formatStatusLine(status)).toBe("in-sync")
      expect(formatPromptStatus(status, "plain")).toBe("[in-sync]")
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it("ignores git-only companions after a product build-info deploy", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-ws-gitonly-"))
    const product = path.join(root, "app")
    const companion = path.join(root, "action")
    const git = (cwd: string, args: string[]): void => {
      execFileSync("git", args, { cwd, stdio: "pipe" })
    }
    const initRepo = (cwd: string): void => {
      fs.mkdirSync(cwd, { recursive: true })
      git(cwd, ["init"])
      git(cwd, ["config", "user.email", "test@example.com"])
      git(cwd, ["config", "user.name", "Test"])
    }

    initRepo(root)
    fs.writeFileSync(path.join(root, "README.md"), "# parent\n")
    git(root, ["add", "README.md"])
    git(root, ["commit", "-m", "chore: parent"])

    initRepo(product)
    fs.writeFileSync(path.join(product, "package.json"), "{\"version\":\"1.0.0\"}\n")
    fs.writeFileSync(
      path.join(product, "build-info.json"),
      `${JSON.stringify({
        version: "1.0.0",
        build: 2,
        builtAt: "2026-12-21T00:00:00.000Z",
        contentHash: "sha256:abc",
        gitSha: "pending",
      })}\n`,
    )
    git(product, ["add", "package.json", "build-info.json"])
    git(product, ["commit", "-m", "chore: build 2 (1.0.0)"])
    git(product, ["tag", "v1.0.0"])

    initRepo(companion)
    fs.writeFileSync(path.join(companion, "README.md"), "# action\n")
    git(companion, ["add", "README.md"])
    git(companion, ["commit", "-m", "feat: marketplace action"])
    git(companion, ["tag", "v1"])
    fs.writeFileSync(path.join(companion, "README.md"), "# action updated\n")
    git(companion, ["add", "README.md"])
    git(companion, ["commit", "-m", "docs: readme"])

    fs.writeFileSync(
      path.join(root, "release.config.json"),
      JSON.stringify({
        projects: [
          {
            id: "app",
            cwd: "app",
            stamp: [{ type: "packageJson", path: "package.json" }],
            buildInfo: { enabled: true, path: "build-info.json" },
          },
          {
            id: "action",
            cwd: "action",
            stamp: [],
            deploy: [],
            buildInfo: { enabled: false },
          },
          {
            id: "workspace",
            cwd: ".",
            stamp: [],
            deploy: [],
            buildInfo: { enabled: false },
          },
        ],
      }),
    )

    try {
      const rootStatus = await resolvePromptStatus(root)
      expect(formatStatusLine(rootStatus)).toBe("in-sync")
      expect(formatPromptStatus(rootStatus, "plain")).toBe("[in-sync]")

      const companionStatus = await resolvePromptStatus(companion)
      expect(formatStatusLine(companionStatus)).toBe("need-rel+1")
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
