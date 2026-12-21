import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
  detectPackageManager,
  inspectProject,
  resolveWithinRoot,
} from "../src/inspect.js"

let tempDir: string | undefined

afterEach(() => {
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  tempDir = undefined
})

function makeRoot(): string {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-inspect-"))
  return tempDir
}

describe("inspectProject", () => {
  it("detects yarn lockfile, scripts, and packages workspace children", () => {
    const root = makeRoot()
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
        scripts: {
          test: "vitest",
          deploy: "echo deploy",
          release: "release-kit release",
          "sync-version": "release-kit sync",
        },
      }),
    )
    fs.writeFileSync(path.join(root, "yarn.lock"), "")
    fs.mkdirSync(path.join(root, "packages/app"), { recursive: true })
    fs.writeFileSync(
      path.join(root, "packages/app/package.json"),
      JSON.stringify({ name: "app", version: "1.0.0" }),
    )
    fs.mkdirSync(path.join(root, "src"), { recursive: true })

    const inspection = inspectProject(root)
    expect(inspection.packageManager).toBe("yarn")
    expect(inspection.scripts.test).toBe("vitest")
    expect(inspection.scripts.deploy).toBe("echo deploy")
    expect(inspection.scripts.syncVersion).toBe("release-kit sync")
    expect(inspection.monorepo.kind).toBe("npm-workspaces")
    expect(inspection.monorepo.packageDirs).toEqual(["packages/app"])
    expect(inspection.suggestedQualityGate).toBe("yarn test")
    expect(inspection.suggestedDeployCommand).toBe("yarn deploy")
    expect(inspection.versionGatePaths).toContain("src")
    expect(inspection.versionGatePaths).toContain("packages")
    expect(inspection.pulumiProjects).toEqual([])
  })

  it("detects nested Pulumi projects for init deploy defaults", () => {
    const root = makeRoot()
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "x" }))
    fs.mkdirSync(path.join(root, "packages/infra"), { recursive: true })
    fs.writeFileSync(
      path.join(root, "packages/infra/Pulumi.yaml"),
      "name: nested-infra\nruntime: nodejs\n",
    )
    fs.writeFileSync(
      path.join(root, "packages/infra/Pulumi.dev.yaml"),
      "config: {}\n",
    )
    expect(inspectProject(root).pulumiProjects).toEqual([
      { dir: "packages/infra", name: "nested-infra", stacks: ["dev"] },
    ])
  })

  it("prefers pnpm when pnpm-lock and workspace file exist", () => {
    const root = makeRoot()
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "x" }))
    fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), "")
    fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n")
    expect(detectPackageManager(root)).toBe("pnpm")
    expect(inspectProject(root).monorepo.kind).toBe("pnpm")
  })
})

describe("resolveWithinRoot", () => {
  it("allows nested paths and rejects escape", () => {
    const root = makeRoot()
    expect(resolveWithinRoot(root, "a/b")).toBe(path.join(root, "a/b"))
    expect(() => resolveWithinRoot(root, "../outside")).toThrow(/escapes/)
  })
})
