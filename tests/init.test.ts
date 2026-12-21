import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { parseReleaseConfig } from "../src/config.js"
import {
  buildDefaultInitAnswers,
  buildInitConfig,
  defaultDeployFromInspection,
  detectInitHints,
  writeReleasekitConfig,
} from "../src/init.js"
import { inspectProject } from "../src/inspect.js"

let tempDir: string | undefined

afterEach(() => {
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  tempDir = undefined
})

function makeRoot(): string {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-init-"))
  return tempDir
}

describe("detectInitHints", () => {
  it("detects package.json, version JSON, Expo app.json, and gate dirs", () => {
    const root = makeRoot()
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "demo", version: "1.0.0" }),
    )
    fs.mkdirSync(path.join(root, "public"), { recursive: true })
    fs.writeFileSync(
      path.join(root, "public/version.json"),
      JSON.stringify({ version: "1.0.0" }),
    )
    fs.writeFileSync(
      path.join(root, "app.json"),
      JSON.stringify({ expo: { name: "Demo", version: "1.0.0" } }),
    )
    fs.mkdirSync(path.join(root, "src"), { recursive: true })
    fs.mkdirSync(path.join(root, "packages"), { recursive: true })

    const hints = detectInitHints(root)
    expect(hints.hasPackageJson).toBe(true)
    expect(hints.stampOptions.map((o) => o.stamp.type).sort()).toEqual([
      "expoAppJson",
      "packageJson",
      "versionJson",
    ])
    expect(hints.versionGatePaths).toEqual(["src", "packages"])
    expect(hints.existingConfigPath).toBeNull()
    expect(hints.pulumiProjects).toEqual([])
  })

  it("reports an existing releasekit.config.json", () => {
    const root = makeRoot()
    const configPath = path.join(root, "releasekit.config.json")
    fs.writeFileSync(configPath, "{}\n")
    expect(detectInitHints(root).existingConfigPath).toBe(configPath)
  })
})

describe("buildInitConfig", () => {
  it("builds a minimal valid config from defaults", () => {
    const root = makeRoot()
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "demo", version: "0.1.0" }),
    )
    const answers = buildDefaultInitAnswers(detectInitHints(root))
    const config = buildInitConfig(answers)
    expect(() => parseReleaseConfig(config)).not.toThrow()
    expect(config.stamp).toEqual([
      { type: "packageJson", path: "package.json" },
    ])
    expect(config.deploy).toBeUndefined()
    expect(config.buildInfo).toBeUndefined()
  })

  it("includes npm deploy and build-info when requested", () => {
    const config = buildInitConfig({
      root: "/tmp/demo",
      stamps: [{ type: "packageJson", path: "package.json" }],
      padPatch: true,
      enableBuildInfo: true,
      versionGatePaths: ["src", "packages"],
      deploy: { kind: "npm" },
      qualityGate: "yarn test",
    })

    expect(config.versionStyle?.padPatch).toBe(true)
    expect(config.buildInfo).toMatchObject({ enabled: true })
    expect(config.versionGate?.paths).toEqual(["src", "packages"])
    expect(config.deploy).toEqual([
      {
        id: "npm",
        command: "npm publish --registry https://registry.npmjs.org/",
        when: { versionBumped: true },
      },
    ])
    expect(config.qualityGate).toBe("yarn test")
    expect(() => parseReleaseConfig(config)).not.toThrow()
  })

  it("adds Pulumi hooks alongside npm publish", () => {
    const root = makeRoot()
    fs.mkdirSync(path.join(root, "infra"), { recursive: true })
    fs.writeFileSync(
      path.join(root, "infra/Pulumi.yaml"),
      "name: demo-infra\nruntime: nodejs\n",
    )
    fs.writeFileSync(path.join(root, "infra/Pulumi.prod.yaml"), "config: {}\n")
    const config = buildInitConfig({
      root,
      stamps: [{ type: "packageJson", path: "package.json" }],
      padPatch: false,
      enableBuildInfo: false,
      deploy: [{ kind: "npm" }, { kind: "pulumi" }],
    })
    expect(config.deploy?.map((hook) => hook.id)).toEqual([
      "npm",
      "pulumi-up-infra-prod",
      "pulumi-destroy-infra-prod",
    ])
    expect(config.deploy?.[1]).toMatchObject({
      command: "pulumi up --yes --stack prod",
      cwd: "infra",
      when: { channel: "prod" },
    })
    expect(() => parseReleaseConfig(config)).not.toThrow()
  })
})

describe("init defaults from inspection", () => {
  it("seeds quality gate and deploy from package scripts", () => {
    const root = makeRoot()
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "demo",
        version: "1.0.0",
        scripts: { test: "vitest", deploy: "echo deploy" },
      }),
    )
    fs.writeFileSync(path.join(root, "yarn.lock"), "")
    const inspection = inspectProject(root)
    expect(inspection.suggestedQualityGate).toBe("yarn test")
    expect(inspection.suggestedDeployCommand).toBe("yarn deploy")
    expect(inspection.pulumiProjects).toEqual([])

    const answers = {
      ...buildDefaultInitAnswers(inspection),
      qualityGate: inspection.suggestedQualityGate,
      deploy: {
        kind: "custom" as const,
        id: "deploy",
        command: inspection.suggestedDeployCommand!,
      },
    }
    const config = buildInitConfig(answers)
    expect(config.qualityGate).toBe("yarn test")
    expect(config.deploy).toEqual([
      { id: "deploy", command: "yarn deploy" },
    ])
  })

  it("prefers detected Pulumi projects over a package deploy script", () => {
    expect(
      defaultDeployFromInspection({
        pulumiProjects: [{ dir: "infra", name: "demo", stacks: ["prod"] }],
        suggestedDeployCommand: "yarn deploy",
      }),
    ).toEqual({ kind: "pulumi" })
  })
})

describe("writeReleasekitConfig", () => {
  it("writes releasekit.config.json and refuses overwrite without force", () => {
    const root = makeRoot()
    const config = buildInitConfig({
      root,
      stamps: [{ type: "packageJson", path: "package.json" }],
      padPatch: false,
      enableBuildInfo: false,
      deploy: { kind: "none" },
    })

    const first = writeReleasekitConfig(root, config)
    expect(first.written).toBe(true)
    expect(fs.existsSync(first.path)).toBe(true)
    expect(path.basename(first.path)).toBe("releasekit.config.json")

    expect(() => writeReleasekitConfig(root, config)).toThrow(/already exists/)

    const second = writeReleasekitConfig(root, config, { force: true })
    expect(second.written).toBe(true)

    const dry = writeReleasekitConfig(root, config, {
      force: true,
      dryRun: true,
    })
    expect(dry.written).toBe(false)
    expect(dry.contents).toContain('"stamp"')
  })
})
