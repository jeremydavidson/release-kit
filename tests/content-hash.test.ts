import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { hashContentPaths, matchGlob } from "../src/content-hash.js"

const temps: string[] = []

afterEach(() => {
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rk-hash-"))
  temps.push(dir)
  return dir
}

describe("matchGlob", () => {
  it("matches * and ** patterns", () => {
    expect(matchGlob("**/*.md", "packages/sdk/README.md")).toBe(true)
    expect(matchGlob("**/*.test.ts", "packages/sdk/src/foo.test.ts")).toBe(true)
    expect(matchGlob("packages/sdk/**", "packages/cli/src/x.ts")).toBe(false)
  })
})

describe("hashContentPaths", () => {
  it("is stable for the same tree and changes when a file changes", () => {
    const root = tempRoot()
    fs.mkdirSync(path.join(root, "packages/sdk/src"), { recursive: true })
    fs.writeFileSync(path.join(root, "packages/sdk/src/a.ts"), "export const a = 1\n")
    fs.writeFileSync(path.join(root, "packages/sdk/README.md"), "# sdk\n")
    fs.mkdirSync(path.join(root, "packages/sdk/node_modules/x"), { recursive: true })
    fs.writeFileSync(path.join(root, "packages/sdk/node_modules/x/index.js"), "ignored\n")

    const first = hashContentPaths({
      rootDir: root,
      paths: ["packages/sdk"],
      ignore: ["**/*.md"],
    })
    const second = hashContentPaths({
      rootDir: root,
      paths: ["packages/sdk"],
      ignore: ["**/*.md"],
    })
    expect(first).toBe(second)
    expect(first.startsWith("sha256:")).toBe(true)

    fs.writeFileSync(path.join(root, "packages/sdk/src/a.ts"), "export const a = 2\n")
    const third = hashContentPaths({
      rootDir: root,
      paths: ["packages/sdk"],
      ignore: ["**/*.md"],
    })
    expect(third).not.toBe(first)
  })

  it("skips __pycache__ directories by default", () => {
    const root = tempRoot()
    fs.mkdirSync(path.join(root, "packages/sdk/src"), { recursive: true })
    fs.writeFileSync(path.join(root, "packages/sdk/src/a.ts"), "export const a = 1\n")
    fs.mkdirSync(path.join(root, "packages/sdk/src/__pycache__"), { recursive: true })
    fs.writeFileSync(
      path.join(root, "packages/sdk/src/__pycache__/a.cpython-311.pyc"),
      "bytecode-v1",
    )

    const first = hashContentPaths({
      rootDir: root,
      paths: ["packages/sdk"],
    })
    fs.writeFileSync(
      path.join(root, "packages/sdk/src/__pycache__/a.cpython-311.pyc"),
      "bytecode-v2",
    )
    const second = hashContentPaths({
      rootDir: root,
      paths: ["packages/sdk"],
    })
    expect(second).toBe(first)
  })
})
