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

const projectSchema = z.object({
  id: z.string().min(1),
  cwd: z.string().min(1),
  stamp: z.array(stampTargetSchema).optional(),
  deploy: z.array(deployHookSchema).optional(),
  qualityGate: z.string().optional(),
  verify: z.string().optional(),
  git: gitConfigSchema.partial().optional(),
  buildInfo: buildInfoSchema.partial().optional(),
  versionGate: versionGateSchema.partial().optional(),
})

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
  buildInfo: buildInfoSchema.default({
    enabled: false,
    path: "build-info.json",
    incrementOn: ["release", "deploy"],
  }),
  versionGate: versionGateSchema.default({
    paths: [],
    ignore: [],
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

export type ReleaseConfigInput = z.input<typeof releaseConfigSchema>
export type ReleaseConfig = z.output<typeof releaseConfigSchema>
export type DeployHook = z.output<typeof deployHookSchema>
export type ChannelConfig = z.output<typeof channelSchema>
export type ProjectConfig = z.output<typeof projectSchema>
export type BuildInfoConfig = z.output<typeof buildInfoSchema>
export type VersionGateConfig = z.output<typeof versionGateSchema>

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

function unwrapDefault(mod: unknown): unknown {
  if (mod && typeof mod === "object" && "default" in mod) {
    return (mod as { default: unknown }).default
  }
  return mod
}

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

export function parseReleaseConfig(input: unknown): ReleaseConfig {
  return releaseConfigSchema.parse(input)
}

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

export function resolveProjects(config: ReleaseConfig): ProjectConfig[] {
  const list = config.projects ?? config.stacks
  if (list && list.length > 0) {
    return list
  }
  return []
}

export function isMultiProject(config: ReleaseConfig): boolean {
  return resolveProjects(config).length > 0
}

export function channelUsesPrerelease(
  config: ReleaseConfig,
  channelName: string,
): boolean {
  const channel = config.channels[channelName]
  if (channel?.prerelease != null) {
    return channel.prerelease
  }
  if (config.versionStyle.prerelease === "none") {
    return false
  }
  return channelName === "dev" || channelName === "beta" || channelName === "test"
}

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

export function asStampTargets(
  targets: ReleaseConfig["stamp"],
): StampTarget[] {
  return targets as StampTarget[]
}
