import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
  ensureNpmAuth,
  extractNpmRegistry,
  isNpmAuthError,
  isNpmPublishCommand,
  npmIsLoggedIn,
} from "../src/npm-auth.js"

let tempDir: string | undefined
const originalPath = process.env.PATH

afterEach(() => {
  process.env.PATH = originalPath
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  tempDir = undefined
})

function makeFakeNpm(script: string): string {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-npm-"))
  const bin = path.join(tempDir, "bin")
  fs.mkdirSync(bin)
  const npmPath = path.join(bin, "npm")
  fs.writeFileSync(npmPath, script)
  fs.chmodSync(npmPath, 0o755)
  process.env.PATH = `${bin}${path.delimiter}${originalPath ?? ""}`
  return tempDir
}

describe("npm publish auth helpers", () => {
  it("detects npm publish commands and registries", () => {
    expect(
      isNpmPublishCommand("npm publish --registry https://registry.npmjs.org/"),
    ).toBe(true)
    expect(isNpmPublishCommand("yarn deploy")).toBe(false)
    expect(
      extractNpmRegistry("npm publish --registry https://registry.npmjs.org/"),
    ).toBe("https://registry.npmjs.org/")
    expect(
      extractNpmRegistry("npm publish --registry=https://registry.npmjs.org/"),
    ).toBe("https://registry.npmjs.org/")
  })

  it("recognizes missing or expired npm auth errors", () => {
    expect(isNpmAuthError("npm error code ENEEDAUTH")).toBe(true)
    expect(isNpmAuthError("npm error code E401")).toBe(true)
    expect(isNpmAuthError("npm error 401 Unauthorized")).toBe(true)
    expect(isNpmAuthError("network timeout")).toBe(false)
  })
})

describe("ensureNpmAuth", () => {
  it("does nothing when npm whoami succeeds", () => {
    const root = makeFakeNpm(`#!/bin/sh
if [ "$1" = "whoami" ]; then
  echo tester
  exit 0
fi
exit 1
`)
    expect(npmIsLoggedIn(root)).toBe(true)
    expect(() =>
      ensureNpmAuth({
        cwd: root,
        command: "npm publish --registry https://registry.npmjs.org/",
        isTTY: false,
      }),
    ).not.toThrow()
  })

  it("prompts for npm login on a TTY when the session expired", () => {
    const root = makeFakeNpm(`#!/bin/sh
state="$(dirname "$0")/../logged-in"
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
exit 1
`)
    let loggedIn = false
    ensureNpmAuth({
      cwd: root,
      command: "npm publish --registry https://registry.npmjs.org/",
      isTTY: true,
      runLogin: () => {
        loggedIn = true
        execFileSync("npm", ["login"], { cwd: root, stdio: "pipe" })
      },
    })
    expect(loggedIn).toBe(true)
    expect(npmIsLoggedIn(root)).toBe(true)
  })

  it("fails with a login hint when auth expired and stdin is not a TTY", () => {
    const root = makeFakeNpm(`#!/bin/sh
echo "npm error code ENEEDAUTH" >&2
exit 1
`)
    expect(() =>
      ensureNpmAuth({
        cwd: root,
        command: "npm publish",
        isTTY: false,
      }),
    ).toThrow(/npm login/)
  })

  it("treats an expired npm token (E401) as logged out", () => {
    const root = makeFakeNpm(`#!/bin/sh
echo "npm error code E401" >&2
echo "npm error 401 Unauthorized - GET https://registry.npmjs.org/-/whoami" >&2
exit 1
`)
    expect(npmIsLoggedIn(root)).toBe(false)
    expect(() =>
      ensureNpmAuth({
        cwd: root,
        command: "npm publish --registry https://registry.npmjs.org/",
        isTTY: false,
      }),
    ).toThrow(/npm login/)
  })
})
