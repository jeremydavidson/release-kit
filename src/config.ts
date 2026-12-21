/**
 * Configuration discovery, Zod schema, and project resolution.
 *
 * @module
 */

import { existsSync } from "node:fs"
import { pathToFileURL } from "node:url"
import path from "node:path"
import { createRequire } from "node:module"
import { z } from "zod"

import { isStableReleaseBranch } from "./semver.js"
import type { StampTarget } from "./stamp.js"

const stampTargetSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("packageJson"),
    path: z.string().min(1),
  }),
  z.object({
    type: z.literal("tsConst"),
    path: z.string().min(1),
    exportName: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("versionJson"),
    path: z.string().min(1),
    key: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("expoAppJson"),
    path: z.string().min(1),
    bumpNativeCounters: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("textReplace"),
    path: z.string().min(1),
    pattern: z.string().min(1),
    replacement: z.string().min(1),
    flags: z.string().optional(),
  }),
])

const deployWhenSchema = z
  .object({
    flag: z.string().optional(),
    channel: z.union([z.string(), z.array(z.string())]).optional(),
    /** When true, only run if platform semver bumped; when false, only if not. */
    versionBumped: z.boolean().optional(),
  })
  .optional()

const deployHookSchema = z.object({
  id: z.string().min(1),
  command: z.string().min(1),
  cwd: z.string().optional(),
  when: deployWhenSchema,
})

const channelSchema = z.object({
  branch: z.union([z.string(), z.array(z.string())]).optional(),
  prerelease: z.boolean().optional(),
})

const versionStyleSchema = z.object({
  padPatch: z.boolean().default(false),
  prerelease: z.enum(["none", "beta"]).default("beta"),
})

const gitConfigSchema = z.object({
  commitTemplate: z.string().default("chore: release {version}"),
  tagTemplate: z.string().default("v{version}"),
  rollbackOnDeployFailure: z.boolean().default(true),
  extraPaths: z.array(z.string()).default([]),
  remote: z.string().default("origin"),
})

const githubReleaseObjectSchema = z.object({
  enabled: z.boolean().optional(),
  signed: z.boolean().optional(),
  generateNotes: z.boolean().optional(),
})

const githubReleaseSchema = z.union([z.boolean(), githubReleaseObjectSchema])

const buildInfoSchema = z.object({
  /** When false, skip build-info.json entirely (default). */
  enabled: z.boolean().default(false),
  /** Repo-relative path to build-info.json. */
  path: z.string().default("build-info.json"),
  /** When to bump the monotonic build counter. */
  incrementOn: z
    .array(z.enum(["release", "deploy"]))
    .default(["release", "deploy"]),
})

const versionGateSchema = z.object({
  /**
   * Include paths (files/dirs). Platform semver bumps only when the content
   * hash of these paths changes vs build-info.contentHash.
   */
  paths: z.array(z.string()).default([]),
  /** Extra ignore globs applied while hashing. */
  ignore: z.array(z.string()).default([]),
})

const promptsSchema = z.object({
  /** Confirm a `dev`/`test` release when not on `main`/`master`. */
  confirmNonMainDev: z.boolean().default(true),
  /** Confirm promoting an already released version to prod without bumping. */
  confirmProdReuse: z.boolean().default(true),
})

const projectSchema = z.object({
  id: z.string().min(1),
  cwd: z.string().min(1),
  stamp: z.array(stampTargetSchema).optional(),
  deploy: z.array(deployHookSchema).optional(),
  qualityGate: z.string().optional(),
  verify: z.string().optional(),
  git: gitConfigSchema.partial().optional(),
  githubRelease: githubReleaseSchema.optional(),
  buildInfo: buildInfoSchema.partial().optional(),
  versionGate: versionGateSchema.partial().optional(),
})

/** Zod schema for `releasekit.config.json` (and legacy filenames). */
export const releaseConfigSchema = z.object({
  versionStyle: versionStyleSchema.default({
    padPatch: false,
    prerelease: "beta",
  }),
  stamp: z
    .array(stampTargetSchema)
    .default([{ type: "packageJson", path: "package.json" }]),
  channels: z
    .record(z.string(), channelSchema)
    .default({
      prod: { branch: ["main", "master"], prerelease: false },
      dev: { prerelease: true },
    }),
  qualityGate: z.string().optional(),
  deploy: z.array(deployHookSchema).default([]),
  verify: z.string().optional(),
  git: gitConfigSchema.default({
    commitTemplate: "chore: release {version}",
    tagTemplate: "v{version}",
    rollbackOnDeployFailure: true,
    extraPaths: [],
    remote: "origin",
  }),
  /**
   * Publish a GitHub Release after a production tag. Default false so existing
   * consumers keep tag-only releases. `true` enables signed releases.
   */
  githubRelease: githubReleaseSchema.default(false),
  buildInfo: buildInfoSchema.default({
    enabled: false,
    path: "build-info.json",
    incrementOn: ["release", "deploy"],
  }),
  versionGate: versionGateSchema.default({
    paths: [],
    ignore: [],
  }),
  prompts: promptsSchema.default({
    confirmNonMainDev: true,
    confirmProdReuse: true,
  }),
  /**
   * Multi-project / workspace mode for coordinating child checkouts.
   * When set, pipeline runs stamp/deploy/git per child cwd.
   */
  projects: z.array(projectSchema).optional(),
  /** Alias for projects[] */
  stacks: z.array(projectSchema).optional(),
  packageJsonPath: z.string().default("package.json"),
})

/** Pre-default input shape accepted by {@link parseReleaseConfig}. */
export type ReleaseConfigInput = z.input<typeof releaseConfigSchema>
/** Fully defaulted config after Zod parse. */
export type ReleaseConfig = z.output<typeof releaseConfigSchema>
/** One deploy hook (`command` + optional `when`). */
export type DeployHook = z.output<typeof deployHookSchema>
/** Per-channel branch / prerelease policy. */
export type ChannelConfig = z.output<typeof channelSchema>
/** One entry in `projects[]` (multi-package workspace). */
export type ProjectConfig = z.output<typeof projectSchema>
/** `buildInfo` block (path, enabled, incrementOn). */
export type BuildInfoConfig = z.output<typeof buildInfoSchema>
/** Content-hash include/ignore paths that gate platform bumps. */
export type VersionGateConfig = z.output<typeof versionGateSchema>
/** Raw `githubRelease` config value. */
export type GithubReleaseConfigInput = z.output<typeof githubReleaseSchema>
/** Interactive confirmation toggles for non-main and prod-reuse releases. */
export type PromptsConfig = z.output<typeof promptsSchema>

/**
 * Filenames searched by {@link findConfigPath}, preferred name first.
 * Prefer `releasekit.config.json`; hyphenated and legacy `release.config.*` still work.
 */
export const CONFIG_FILENAMES = [
  "releasekit.config.json",
  // Alternate hyphenated name
  "release-kit.config.json",
  // Legacy release.config.* names
  "release.config.json",
  "release.config.ts",
  "release.config.mts",
  "release.config.js",
  "release.config.mjs",
  "release.config.cjs",
] as const

/**
 * Resolve releasekit.config.json (or release-kit.config.json / legacy
 * release.config.*) from `startDir`, walking parents up to the filesystem root.
 */
export function findConfigPath(startDir: string): string | null {
  let dir = path.resolve(startDir)
  const { root } = path.parse(dir)

  while (true) {
    for (const name of CONFIG_FILENAMES) {
      const candidate = path.join(dir, name)
      if (existsSync(candidate)) {
        return candidate
      }
    }
    if (dir === root) {
      break
    }
    const parent = path.dirname(dir)
    if (parent === dir) {
      break
    }
    dir = parent
  }

  return null
}

/** Prefer ESM/CJS `default` export when present. @internal */
function unwrapDefault(mod: unknown): unknown {
  if (mod && typeof mod === "object" && "default" in mod) {
    return (mod as { default: unknown }).default
  }
  return mod
}

/**
 * Load a config file as JSON, CJS, TS (via jiti), or ESM.
 * Does not Zod-parse; use {@link parseReleaseConfig} or {@link loadReleaseConfig}.
 */
export async function loadConfigFile(configPath: string): Promise<unknown> {
  const ext = path.extname(configPath).toLowerCase()

  if (ext === ".json") {
    const require = createRequire(import.meta.url)
    return require(configPath)
  }

  if (ext === ".cjs") {
    const require = createRequire(import.meta.url)
    return unwrapDefault(require(configPath))
  }

  if (ext === ".ts" || ext === ".mts" || ext === ".cts") {
    const require = createRequire(import.meta.url)
    const { createJiti } = require("jiti") as typeof import("jiti")
    const jiti = createJiti(import.meta.url, {
      interopDefault: true,
    })
    return unwrapDefault(await jiti.import(configPath))
  }

  const url = pathToFileURL(configPath).href
  const mod = await import(url)
  return unwrapDefault(mod)
}

/** Zod-parse unknown JSON into a fully defaulted {@link ReleaseConfig}. */
export function parseReleaseConfig(input: unknown): ReleaseConfig {
  return releaseConfigSchema.parse(input)
}

/**
 * Find and load config from `cwd` (or `explicitPath`), applying schema defaults.
 * When no file exists, returns a default config with `path: null`.
 */
export async function loadReleaseConfig(
  cwd: string,
  explicitPath?: string,
): Promise<{ config: ReleaseConfig; path: string | null }> {
  const configPath = explicitPath
    ? path.isAbsolute(explicitPath)
      ? explicitPath
      : path.join(cwd, explicitPath)
    : findConfigPath(cwd)

  if (!configPath) {
    return {
      config: parseReleaseConfig({}),
      path: null,
    }
  }

  if (!existsSync(configPath)) {
    throw new Error(`Release config not found: ${configPath}`)
  }

  const raw = await loadConfigFile(configPath)
  return {
    config: parseReleaseConfig(raw),
    path: configPath,
  }
}

/**
 * Multi-project list from `projects` (or deprecated `stacks`), else empty.
 */
export function resolveProjects(config: ReleaseConfig): ProjectConfig[] {
  const list = config.projects ?? config.stacks
  if (list && list.length > 0) {
    return list
  }
  return []
}

/** True when `projects` / `stacks` is non-empty. */
export function isMultiProject(config: ReleaseConfig): boolean {
  return resolveProjects(config).length > 0
}

/**
 * Absolute checkout path for a multi-project entry.
 *
 * @param configDir - Directory that contains the release config.
 * @param project - Multi-project entry.
 */
export function projectRootFor(
  configDir: string,
  project: ProjectConfig,
): string {
  return path.isAbsolute(project.cwd)
    ? project.cwd
    : path.join(configDir, project.cwd)
}

/**
 * Projects whose status should drive CLI / prompt output for `cwd`.
 *
 * A parent `cwd: "."` matches every path under the workspace. Prefer the
 * deepest child checkout; when only the parent matches, aggregate nested
 * projects so an untagged orchestration repo does not hide product status.
 *
 * @param configDir - Directory that contains the release config.
 * @param cwd - Current working directory.
 * @param projects - Multi-project entries.
 */
export function selectMultiProjectStatusTargets(
  configDir: string,
  cwd: string,
  projects: ProjectConfig[],
): ProjectConfig[] {
  const resolvedCwd = path.resolve(cwd)
  const configRoot = path.resolve(configDir)
  const resolved = projects.map((project) => ({
    project,
    root: path.resolve(projectRootFor(configDir, project)),
  }))
  const matched = resolved.filter(({ root }) =>
    resolvedCwd === root || resolvedCwd.startsWith(`${root}${path.sep}`),
  )
  if (matched.length === 0) {
    return projects
  }
  const deepest = Math.max(...matched.map(({ root }) => root.length))
  const specific = matched.filter(({ root }) => root.length === deepest)
  if (specific.length === 1 && specific[0]!.root === configRoot) {
    const nested = resolved
      .filter(({ root }) => root !== configRoot)
      .map(({ project }) => project)
    if (nested.length > 0) {
      return nested
    }
  }
  return specific.map(({ project }) => project)
}

/**
 * Git-only companions stamp nothing and skip deploy/build-info. Workspace
 * releases still commit those checkouts, but their commits-since-tag state
 * must not keep the parent prompt on `need-rel` after a product deploy.
 *
 * @param config - Fully defaulted release config.
 * @param project - Multi-project entry.
 */
export function isGitOnlyCompanionProject(
  config: ReleaseConfig,
  project: ProjectConfig,
): boolean {
  const stamp = project.stamp ?? config.stamp
  const deploy = project.deploy ?? config.deploy
  const buildInfoEnabled =
    project.buildInfo?.enabled ?? config.buildInfo.enabled
  return stamp.length === 0 && deploy.length === 0 && !buildInfoEnabled
}

/**
 * Status targets for `cwd`, dropping git-only companions from a parent
 * aggregate. A cwd inside a companion checkout still reports that project.
 *
 * @param config - Fully defaulted release config.
 * @param configDir - Directory that contains the release config.
 * @param cwd - Current working directory.
 */
export function selectDeployStatusTargets(
  config: ReleaseConfig,
  configDir: string,
  cwd: string,
): ProjectConfig[] {
  const targets = selectMultiProjectStatusTargets(
    configDir,
    cwd,
    resolveProjects(config),
  )
  if (targets.length <= 1) {
    return targets
  }
  const deployTargets = targets.filter(
    (project) => !isGitOnlyCompanionProject(config, project),
  )
  return deployTargets.length > 0 ? deployTargets : targets
}

/**
 * Whether this channel should stamp prerelease (`x.y.z-beta.N`) versions.
 *
 * Prerelease ids are only stamped on a known non-stable branch. `main` /
 * `master` always use a stable version, even for `dev` / `test` channels.
 * Channel `prerelease` wins on feature branches; otherwise defaults apply.
 *
 * @param branch - Current git branch. Missing or stable branches never stamp
 *   a prerelease id.
 */
export function channelUsesPrerelease(
  config: ReleaseConfig,
  channelName: string,
  branch?: string | null,
): boolean {
  if (!branch || isStableReleaseBranch(branch)) {
    return false
  }
  const channel = config.channels[channelName]
  if (channel?.prerelease != null) {
    return channel.prerelease
  }
  if (config.versionStyle.prerelease === "none") {
    return false
  }
  return channelName === "dev" || channelName === "beta" || channelName === "test"
}

/**
 * True when a non-stable branch is running a non-prod channel release.
 */
export function isNonMainDevRelease(
  branch: string,
  channel: string,
): boolean {
  return !isStableReleaseBranch(branch) && channel !== "prod"
}

/**
 * True when `channel.branch` is unset, or `branch` is in the allowed list.
 */
export function channelAllowsBranch(
  config: ReleaseConfig,
  channelName: string,
  branch: string,
): boolean {
  const channel = config.channels[channelName]
  if (!channel?.branch) {
    return true
  }
  const allowed = Array.isArray(channel.branch)
    ? channel.branch
    : [channel.branch]
  return allowed.includes(branch)
}

/**
 * Narrow Zod-inferred stamp config to the {@link StampTarget} discriminated union.
 */
export function asStampTargets(
  targets: ReleaseConfig["stamp"],
): StampTarget[] {
  return targets as StampTarget[]
}
