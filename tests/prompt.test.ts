import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"

import {
  detectPromptShell,
  formatPromptStatus,
  installPrompt,
  promptSnippet,
  PROMPT_MARKERS,
} from "../src/prompt.js"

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
