import { describe, expect, it } from "vitest"

import {
  channelAllowsBranch,
  channelUsesPrerelease,
  isGitOnlyCompanionProject,
  isNonMainDevRelease,
  isMultiProject,
  parseReleaseConfig,
  resolveProjects,
  selectDeployStatusTargets,
  selectMultiProjectStatusTargets,
} from "../src/config.js"

describe("parseReleaseConfig", () => {
  it("applies defaults for an empty config", () => {
    const config = parseReleaseConfig({})
    expect(config.versionStyle.padPatch).toBe(false)
    expect(config.versionStyle.prerelease).toBe("beta")
    expect(config.stamp).toEqual([
      { type: "packageJson", path: "package.json" },
    ])
    expect(config.git.commitTemplate).toBe("chore: release {version}")
    expect(config.git.tagTemplate).toBe("v{version}")
    expect(config.git.rollbackOnDeployFailure).toBe(true)
    expect(config.githubRelease).toBe(false)
    expect(config.channels.prod?.prerelease).toBe(false)
    expect(config.channels.dev?.prerelease).toBe(true)
    expect(config.prompts.confirmNonMainDev).toBe(true)
    expect(config.prompts.confirmProdReuse).toBe(true)
  })

  it("parses a padded version config", () => {
    const config = parseReleaseConfig({
      versionStyle: { padPatch: true },
      stamp: [
        { type: "packageJson", path: "package.json" },
        {
          type: "tsConst",
          path: "packages/env/src/app-version.ts",
          exportName: "APP_VERSION",
        },
      ],
      deploy: [
        {
          id: "aws",
          command: "yarn deploy:infra:app",
          when: { flag: "aws", channel: "prod" },
        },
      ],
      git: { commitTemplate: "chore: released {version}" },
    })

    expect(config.versionStyle.padPatch).toBe(true)
    expect(config.stamp).toHaveLength(2)
    expect(config.deploy[0]?.id).toBe("aws")
    expect(config.git.commitTemplate).toBe("chore: released {version}")
  })

  it("parses multi-project / stacks mode", () => {
    const config = parseReleaseConfig({
      projects: [
        { id: "core", cwd: "app", stamp: [{ type: "packageJson", path: "package.json" }] },
        {
          id: "enterprise",
          cwd: "app-enterprise",
          deploy: [{ id: "pulumi", command: "yarn deploy:infra" }],
        },
      ],
    })

    expect(isMultiProject(config)).toBe(true)
    expect(resolveProjects(config).map((p) => p.id)).toEqual([
      "core",
      "enterprise",
    ])
  })

  it("accepts stacks as alias for projects", () => {
    const config = parseReleaseConfig({
      stacks: [{ id: "a", cwd: "./a" }],
    })
    expect(resolveProjects(config)).toHaveLength(1)
  })

  it("rejects invalid stamp targets", () => {
    expect(() =>
      parseReleaseConfig({
        stamp: [{ type: "unknown", path: "x" }],
      }),
    ).toThrow()
  })
})

describe("channel helpers", () => {
  it("checks branch policy", () => {
    const config = parseReleaseConfig({
      channels: {
        prod: { branch: ["main", "master"], prerelease: false },
        dev: { prerelease: true },
      },
    })
    expect(channelAllowsBranch(config, "prod", "main")).toBe(true)
    expect(channelAllowsBranch(config, "prod", "feature/x")).toBe(false)
    expect(channelAllowsBranch(config, "dev", "feature/x")).toBe(true)
  })

  it("derives prerelease from channel", () => {
    const config = parseReleaseConfig({})
    expect(channelUsesPrerelease(config, "prod", "main")).toBe(false)
    expect(channelUsesPrerelease(config, "dev", "main")).toBe(false)
    expect(channelUsesPrerelease(config, "dev", "feature/x")).toBe(true)
    expect(channelUsesPrerelease(config, "dev")).toBe(false)
  })

  it("flags non-main non-prod releases", () => {
    expect(isNonMainDevRelease("feature/x", "dev")).toBe(true)
    expect(isNonMainDevRelease("main", "dev")).toBe(false)
    expect(isNonMainDevRelease("feature/x", "prod")).toBe(false)
  })
})

describe("selectMultiProjectStatusTargets", () => {
  const configDir = "/tmp/workspace"
  const projects = parseReleaseConfig({
    projects: [
      { id: "limetry", cwd: "limetry" },
      { id: "limetry-enterprise", cwd: "limetry-enterprise" },
      { id: "limetry-workspace", cwd: "." },
    ],
  }).projects!

  it("aggregates nested projects at the config root", () => {
    expect(
      selectMultiProjectStatusTargets(configDir, configDir, projects).map(
        (project) => project.id,
      ),
    ).toEqual(["limetry", "limetry-enterprise"])
  })

  it("aggregates nested projects from a parent-only subdirectory", () => {
    expect(
      selectMultiProjectStatusTargets(
        configDir,
        `${configDir}/scripts`,
        projects,
      ).map((project) => project.id),
    ).toEqual(["limetry", "limetry-enterprise"])
  })

  it("prefers the deepest child project over the parent checkout", () => {
    expect(
      selectMultiProjectStatusTargets(
        configDir,
        `${configDir}/limetry/packages/sdk`,
        projects,
      ).map((project) => project.id),
    ).toEqual(["limetry"])
  })
})

describe("selectDeployStatusTargets", () => {
  const configDir = "/tmp/workspace"
  const config = parseReleaseConfig({
    projects: [
      {
        id: "limetry",
        cwd: "limetry",
        stamp: [{ type: "packageJson", path: "package.json" }],
        buildInfo: { enabled: true },
      },
      {
        id: "limetry-enterprise",
        cwd: "limetry-enterprise",
        stamp: [{ type: "packageJson", path: "package.json" }],
        buildInfo: { enabled: true },
      },
      {
        id: "limetry-ci",
        cwd: "limetry-ci",
        stamp: [],
        deploy: [],
        buildInfo: { enabled: false },
      },
      {
        id: "limetry-workspace",
        cwd: ".",
        stamp: [],
        deploy: [],
        buildInfo: { enabled: false },
      },
    ],
  })
  const projects = config.projects!

  it("detects git-only companion checkouts", () => {
    expect(isGitOnlyCompanionProject(config, projects[0]!)).toBe(false)
    expect(isGitOnlyCompanionProject(config, projects[2]!)).toBe(true)
  })

  it("drops git-only companions from the workspace-root aggregate", () => {
    expect(
      selectDeployStatusTargets(config, configDir, configDir).map(
        (project) => project.id,
      ),
    ).toEqual(["limetry", "limetry-enterprise"])
  })

  it("still reports a git-only companion when that checkout is cwd", () => {
    expect(
      selectDeployStatusTargets(
        config,
        configDir,
        `${configDir}/limetry-ci`,
      ).map((project) => project.id),
    ).toEqual(["limetry-ci"])
  })
})
