import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
  buildPulumiDeployHooks,
  detectPulumiProjects,
} from "../src/pulumi.js"

let tempDir: string | undefined

afterEach(() => {
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  tempDir = undefined
})

function makeRoot(): string {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-pulumi-"))
  return tempDir
}

function writePulumiProject(
  root: string,
  relativeDir: string,
  name: string,
  stacks: string[] = [],
): void {
  const dir = path.join(root, relativeDir)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, "Pulumi.yaml"),
    `name: ${name}\nruntime: nodejs\n`,
  )
  for (const stack of stacks) {
    fs.writeFileSync(path.join(dir, `Pulumi.${stack}.yaml`), "config: {}\n")
  }
}

describe("detectPulumiProjects", () => {
  it("finds infra, packages/infra, nested, and extra Pulumi projects", () => {
    const root = makeRoot()
    writePulumiProject(root, "infra", "app-infra", ["dev", "prod"])
    writePulumiProject(root, "packages/infra", "pkg-infra", ["prod"])
    writePulumiProject(root, "packages/infra/projects/core", "core", ["ops"])
    writePulumiProject(root, "cloud", "cloud-infra")
    fs.mkdirSync(path.join(root, "node_modules/hidden"), { recursive: true })
    writePulumiProject(root, "node_modules/hidden", "ignored")
    fs.mkdirSync(path.join(root, "infra/node_modules/dep"), { recursive: true })
    writePulumiProject(root, "infra/node_modules/dep", "also-ignored")

    const projects = detectPulumiProjects(root)
    expect(projects.map((project) => project.dir)).toEqual([
      "cloud",
      "infra",
      "packages/infra",
      "packages/infra/projects/core",
    ])
    expect(projects.find((project) => project.dir === "infra")).toEqual({
      dir: "infra",
      name: "app-infra",
      stacks: ["dev", "prod"],
    })
    expect(
      projects.find((project) => project.dir === "packages/infra/projects/core")
        ?.stacks,
    ).toEqual(["ops"])
    expect(projects.find((project) => project.dir === "cloud")?.stacks).toEqual(
      [],
    )
  })

  it("detects a Pulumi project at the repo root", () => {
    const root = makeRoot()
    writePulumiProject(root, ".", "root-infra", ["prod"])
    expect(detectPulumiProjects(root)).toEqual([
      { dir: ".", name: "root-infra", stacks: ["prod"] },
    ])
  })

  it("returns no projects when the root is missing", () => {
    const missing = path.join(os.tmpdir(), "missing-pulumi-root")
    expect(detectPulumiProjects(missing)).toEqual([])
  })
})

describe("buildPulumiDeployHooks", () => {
  it("emits channel-gated up hooks and flag-gated destroy hooks per stack", () => {
    const hooks = buildPulumiDeployHooks([
      { dir: "infra", name: "app-infra", stacks: ["dev", "prod"] },
    ])
    expect(hooks).toEqual([
      {
        id: "pulumi-up-infra-dev",
        command: "pulumi up --yes --stack dev",
        cwd: "infra",
        when: { channel: "dev" },
      },
      {
        id: "pulumi-destroy-infra-dev",
        command: "pulumi destroy --yes --stack dev",
        cwd: "infra",
        when: { channel: "dev", flag: "destroy" },
      },
      {
        id: "pulumi-up-infra-prod",
        command: "pulumi up --yes --stack prod",
        cwd: "infra",
        when: { channel: "prod" },
      },
      {
        id: "pulumi-destroy-infra-prod",
        command: "pulumi destroy --yes --stack prod",
        cwd: "infra",
        when: { channel: "prod", flag: "destroy" },
      },
    ])
  })

  it("gates unknown stacks behind a matching CLI flag", () => {
    const hooks = buildPulumiDeployHooks([
      {
        dir: "packages/infra/projects/core",
        name: "core",
        stacks: ["ops"],
      },
    ])
    expect(hooks[0]).toMatchObject({
      id: "pulumi-up-packages-infra-projects-core-ops",
      command: "pulumi up --yes --stack ops",
      cwd: "packages/infra/projects/core",
      when: { flag: "ops" },
    })
    expect(hooks[1]).toMatchObject({
      id: "pulumi-destroy-packages-infra-projects-core-ops",
      when: { flag: "destroy" },
    })
  })

  it("omits cwd and stack flags when the project is the repo root with no stacks", () => {
    const hooks = buildPulumiDeployHooks([
      { dir: ".", name: "root-infra", stacks: [] },
    ])
    expect(hooks).toEqual([
      {
        id: "pulumi-up-root",
        command: "pulumi up --yes",
      },
      {
        id: "pulumi-destroy-root",
        command: "pulumi destroy --yes",
        when: { flag: "destroy" },
      },
    ])
  })
})
