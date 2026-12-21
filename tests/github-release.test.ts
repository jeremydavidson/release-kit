import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { parseReleaseConfig } from "../src/config.js"
import {
  createSignedGithubRelease,
  resolveGithubReleaseConfig,
  shouldPublishGithubRelease,
  type CommandRunner,
} from "../src/github-release.js"

let tempDir: string | undefined

afterEach(() => {
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  tempDir = undefined
})

function makeRepo(): string {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "releasekit-ghr-"))
  fs.writeFileSync(path.join(tempDir, "package.json"), "{\"name\":\"demo\",\"version\":\"1.2.3\"}\n")
  return tempDir
}

describe("resolveGithubReleaseConfig", () => {
  it("defaults to disabled so existing consumers stay unchanged", () => {
    expect(resolveGithubReleaseConfig(parseReleaseConfig({}).githubRelease)).toEqual({
      enabled: false,
      signed: true,
      generateNotes: true,
    })
  })

  it("treats true as enabled and signed", () => {
    expect(resolveGithubReleaseConfig(true)).toEqual({
      enabled: true,
      signed: true,
      generateNotes: true,
    })
  })

  it("lets an object override signed and notes", () => {
    expect(
      resolveGithubReleaseConfig({
        enabled: true,
        signed: false,
        generateNotes: false,
      }),
    ).toEqual({
      enabled: true,
      signed: false,
      generateNotes: false,
    })
  })
})

describe("shouldPublishGithubRelease", () => {
  it("publishes only enabled production version bumps", () => {
    expect(
      shouldPublishGithubRelease({
        enabled: true,
        prerelease: false,
        versionBumped: true,
      }),
    ).toBe(true)
    expect(
      shouldPublishGithubRelease({
        enabled: true,
        prerelease: true,
        versionBumped: true,
      }),
    ).toBe(false)
    expect(
      shouldPublishGithubRelease({
        enabled: true,
        prerelease: false,
        versionBumped: false,
      }),
    ).toBe(false)
    expect(
      shouldPublishGithubRelease({
        enabled: false,
        prerelease: false,
        versionBumped: true,
      }),
    ).toBe(false)
  })
})

describe("createSignedGithubRelease", () => {
  it("archives, signs, and creates a GitHub release with the signature asset", () => {
    const cwd = makeRepo()
    const calls: Array<{ file: string, args: string[] }> = []
    const run: CommandRunner = (file, args, options) => {
      calls.push({ file, args })
      if (file === "git" && args[0] === "remote") {
        return "git@github.com:limetry/limetry.git\n"
      }
      if (file === "git" && args[0] === "archive") {
        const outIndex = args.indexOf("-o")
        fs.writeFileSync(args[outIndex + 1]!, "archive")
        return ""
      }
      if (file === "gpg" && args.includes("--list-secret-keys")) {
        return "sec:u:255:1:ABCDEF:0::::::\n"
      }
      if (file === "gpg" && args.includes("--detach-sign")) {
        const outIndex = args.indexOf("--output")
        fs.writeFileSync(args[outIndex + 1]!, "signature")
        return ""
      }
      if (file === "gh" && args[0] === "release" && args[1] === "view") {
        throw new Error("release not found")
      }
      if (file === "gh" && args[0] === "release" && args[1] === "create") {
        return "https://github.com/limetry/limetry/releases/tag/v1.2.3\n"
      }
      throw new Error(`unexpected command ${file} ${args.join(" ")} in ${options.cwd}`)
    }

    createSignedGithubRelease({
      cwd,
      tagName: "v1.2.3",
      version: "1.2.3",
      signed: true,
      generateNotes: true,
      run,
    })

    expect(calls.some((call) => call.file === "gpg" && call.args.includes("--detach-sign"))).toBe(
      true,
    )
    const create = calls.find(
      (call) => call.file === "gh" && call.args[0] === "release" && call.args[1] === "create",
    )
    expect(create?.args).toEqual(
      expect.arrayContaining(["v1.2.3", "--verify-tag", "--generate-notes"]),
    )
    expect(create?.args.some((arg) => arg.endsWith(".tar.gz"))).toBe(true)
    expect(create?.args.some((arg) => arg.endsWith(".tar.gz.asc"))).toBe(true)
  })

  it("refuses to publish when signing is required and no GPG secret key exists", () => {
    const cwd = makeRepo()
    const run: CommandRunner = (file, args) => {
      if (file === "git" && args[0] === "remote") {
        return "https://github.com/limetry/limetry.git\n"
      }
      if (file === "gpg" && args.includes("--list-secret-keys")) {
        return ""
      }
      throw new Error(`unexpected command ${file} ${args.join(" ")}`)
    }

    expect(() =>
      createSignedGithubRelease({
        cwd,
        tagName: "v1.2.3",
        version: "1.2.3",
        signed: true,
        generateNotes: true,
        run,
      }),
    ).toThrow(/GPG secret key/)
  })

  it("uploads assets onto an existing release instead of recreating it", () => {
    const cwd = makeRepo()
    const calls: Array<{ file: string, args: string[] }> = []
    const run: CommandRunner = (file, args) => {
      calls.push({ file, args })
      if (file === "git" && args[0] === "remote") {
        return "https://github.com/limetry/limetry.git\n"
      }
      if (file === "git" && args[0] === "archive") {
        const outIndex = args.indexOf("-o")
        fs.writeFileSync(args[outIndex + 1]!, "archive")
        return ""
      }
      if (file === "gpg" && args.includes("--list-secret-keys")) {
        return "sec:u:255:1:ABCDEF:0::::::\n"
      }
      if (file === "gpg" && args.includes("--detach-sign")) {
        const outIndex = args.indexOf("--output")
        fs.writeFileSync(args[outIndex + 1]!, "signature")
        return ""
      }
      if (file === "gh" && args[0] === "release" && args[1] === "view") {
        return "v1.2.3\n"
      }
      if (file === "gh" && args[0] === "release" && args[1] === "upload") {
        return ""
      }
      throw new Error(`unexpected command ${file} ${args.join(" ")}`)
    }

    createSignedGithubRelease({
      cwd,
      tagName: "v1.2.3",
      version: "1.2.3",
      signed: true,
      generateNotes: true,
      run,
    })

    expect(
      calls.some(
        (call) => call.file === "gh" && call.args[0] === "release" && call.args[1] === "upload",
      ),
    ).toBe(true)
    expect(
      calls.some(
        (call) => call.file === "gh" && call.args[0] === "release" && call.args[1] === "create",
      ),
    ).toBe(false)
  })
})
