/**
 * Interactive and non-interactive `release-kit init` helpers.
 *
 * @module
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

import {
  CONFIG_FILENAMES,
  parseReleaseConfig,
  type DeployHook,
  type ReleaseConfigInput,
} from "./config.js"
import {
  buildPulumiDeployHooks,
  detectPulumiProjects,
  type DetectedPulumiProject,
} from "./pulumi.js"
import type { StampTarget } from "./stamp.js"

/** Preferred on-disk config filename written by init. */
export const INIT_CONFIG_FILENAME = "releasekit.config.json"

const VERSION_JSON_CANDIDATES = [
  "public/version.json",
  "version.json",
  "config/version.json",
] as const

const EXPO_APP_CANDIDATES = ["app.json", "app.config.json"] as const

const VERSION_GATE_DIR_CANDIDATES = ["src", "packages", "app", "lib"] as const

const VERSION_TS_CANDIDATES = ["src/version.ts", "src/lib/version.ts"] as const

/** One detected stamp candidate offered during init / MCP suggest. */
export type DetectedStampOption = {
  id: string
  label: string
  stamp: StampTarget
  selectedByDefault: boolean
}

/** Filesystem hints from {@link detectInitHints} (stamps + versionGate paths). */
export type InitHints = {
  root: string
  existingConfigPath: string | null
  stampOptions: DetectedStampOption[]
  versionGatePaths: string[]
  hasPackageJson: boolean
  pulumiProjects: DetectedPulumiProject[]
}

/** Deploy hook choice collected by init or MCP `suggest_config`. */
export type InitDeployChoice =
  | { kind: "none" }
  | { kind: "npm" }
  | { kind: "pulumi" }
  | {
      kind: "custom"
      id: string
      command: string
      flag?: string
    }

/** One deploy choice or a combination such as npm publish plus Pulumi. */
export type InitDeploySelection = InitDeployChoice | InitDeployChoice[]

/** Answers that {@link buildInitConfig} turns into a config object. */
export type InitAnswers = {
  root: string
  stamps: StampTarget[]
  padPatch: boolean
  enableBuildInfo: boolean
  deploy: InitDeploySelection
  qualityGate?: string
  versionGatePaths?: string[]
}

/** Options for {@link writeReleasekitConfig}. */
export type WriteInitConfigOptions = {
  force?: boolean
  dryRun?: boolean
}

/** True when JSON has a top-level `expo` key (Expo app.json). @internal */
function looksLikeExpoAppJson(filePath: string): boolean {
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as {
      expo?: unknown
    }
    return Boolean(raw && typeof raw === "object" && "expo" in raw)
  } catch {
    return false
  }
}

/** First matching config filename under `root`, or null. @internal */
function findExistingConfig(root: string): string | null {
  for (const name of CONFIG_FILENAMES) {
    const candidate = path.join(root, name)
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return null
}

/**
 * Scan a project folder for common stamp targets and versionGate paths.
 */
export function detectInitHints(rootDir: string): InitHints {
  const root = path.resolve(rootDir)
  if (!existsSync(root)) {
    throw new Error(`Project folder does not exist: ${root}`)
  }

  const stampOptions: DetectedStampOption[] = []
  const hasPackageJson = existsSync(path.join(root, "package.json"))

  if (hasPackageJson) {
    stampOptions.push({
      id: "packageJson:package.json",
      label: "package.json (npm version)",
      stamp: { type: "packageJson", path: "package.json" },
      selectedByDefault: true,
    })
  }

  for (const relative of VERSION_JSON_CANDIDATES) {
    if (!existsSync(path.join(root, relative))) {
      continue
    }
    stampOptions.push({
      id: `versionJson:${relative}`,
      label: `${relative} (version JSON)`,
      stamp: { type: "versionJson", path: relative, key: "version" },
      selectedByDefault: true,
    })
  }

  for (const relative of EXPO_APP_CANDIDATES) {
    const absolute = path.join(root, relative)
    if (!existsSync(absolute) || !looksLikeExpoAppJson(absolute)) {
      continue
    }
    stampOptions.push({
      id: `expoAppJson:${relative}`,
      label: `${relative} (Expo app version)`,
      stamp: { type: "expoAppJson", path: relative },
      selectedByDefault: true,
    })
  }

  for (const relative of VERSION_TS_CANDIDATES) {
    if (!existsSync(path.join(root, relative))) {
      continue
    }
    stampOptions.push({
      id: `tsConst:${relative}`,
      label: `${relative} (TypeScript VERSION const)`,
      stamp: { type: "tsConst", path: relative, exportName: "VERSION" },
      selectedByDefault: true,
    })
  }

  const versionGatePaths = VERSION_GATE_DIR_CANDIDATES.filter((dir) =>
    existsSync(path.join(root, dir)),
  )

  return {
    root,
    existingConfigPath: findExistingConfig(root),
    stampOptions,
    versionGatePaths,
    hasPackageJson,
    pulumiProjects: detectPulumiProjects(root),
  }
}

/** Flatten init deploy answers to a list of non-none choices. */
export function normalizeDeployChoices(
  deploy: InitDeploySelection,
): InitDeployChoice[] {
  const choices = Array.isArray(deploy) ? deploy : [deploy]
  return choices.filter((choice) => choice.kind !== "none")
}

/**
 * Default deploy selection from inspection: Pulumi when detected, otherwise a
 * package deploy script, otherwise none. npm publish stays opt-in.
 */
export function defaultDeployFromInspection(input: {
  pulumiProjects: readonly DetectedPulumiProject[]
  suggestedDeployCommand?: string
}): InitDeploySelection {
  const choices: InitDeployChoice[] = []
  if (input.pulumiProjects.length > 0) {
    choices.push({ kind: "pulumi" })
  } else if (input.suggestedDeployCommand) {
    choices.push({
      kind: "custom",
      id: "deploy",
      command: input.suggestedDeployCommand,
    })
  }
  if (choices.length === 0) {
    return { kind: "none" }
  }
  return choices.length === 1 ? choices[0]! : choices
}

/**
 * Default stamp list: options marked `selectedByDefault`, else package.json.
 */
export function defaultStampsFromHints(hints: InitHints): StampTarget[] {
  const selected = hints.stampOptions
    .filter((option) => option.selectedByDefault)
    .map((option) => option.stamp)
  if (selected.length > 0) {
    return selected
  }
  return [{ type: "packageJson", path: "package.json" }]
}

/**
 * Build a plain config object suitable for writing to releasekit.config.json.
 */
export function buildInitConfig(answers: InitAnswers): ReleaseConfigInput {
  const stamps =
    answers.stamps.length > 0
      ? answers.stamps
      : [{ type: "packageJson" as const, path: "package.json" }]

  const config: ReleaseConfigInput = {
    versionStyle: {
      padPatch: answers.padPatch,
      prerelease: "beta",
    },
    stamp: stamps,
    channels: {
      prod: {
        branch: ["main", "master"],
        prerelease: false,
      },
      dev: {
        prerelease: true,
      },
    },
    git: {
      commitTemplate: "chore: release {version}",
      tagTemplate: "v{version}",
      rollbackOnDeployFailure: true,
      extraPaths: [],
      remote: "origin",
    },
  }

  if (answers.enableBuildInfo) {
    const paths =
      answers.versionGatePaths && answers.versionGatePaths.length > 0
        ? answers.versionGatePaths
        : ["src"]
    config.buildInfo = {
      enabled: true,
      path: "build-info.json",
      incrementOn: ["release"],
    }
    config.versionGate = {
      paths,
      ignore: ["**/*.test.*", "**/*.md", "**/*.mdx", "docs/**"],
    }
  }

  const deploy: DeployHook[] = []
  for (const choice of normalizeDeployChoices(answers.deploy)) {
    if (choice.kind === "npm") {
      deploy.push({
        id: "npm",
        command: "npm publish --registry https://registry.npmjs.org/",
        when: { versionBumped: true },
      })
    } else if (choice.kind === "pulumi") {
      deploy.push(...buildPulumiDeployHooks(detectPulumiProjects(answers.root)))
    } else if (choice.kind === "custom") {
      deploy.push({
        id: choice.id,
        command: choice.command,
        ...(choice.flag ? { when: { flag: choice.flag } } : {}),
      })
    }
  }
  if (deploy.length > 0) {
    config.deploy = deploy
  }

  const qualityGate = answers.qualityGate?.trim()
  if (qualityGate) {
    config.qualityGate = qualityGate
  }

  // Validate before callers write the file.
  parseReleaseConfig(config)
  return config
}

/** Pretty-print config JSON with a trailing newline. */
export function formatInitConfig(config: ReleaseConfigInput): string {
  return `${JSON.stringify(config, null, 2)}\n`
}

/** Absolute path to `releasekit.config.json` under `rootDir`. */
export function resolveInitConfigPath(rootDir: string): string {
  return path.join(path.resolve(rootDir), INIT_CONFIG_FILENAME)
}

/**
 * Write releasekit.config.json. Refuses to overwrite unless force is set.
 */
export function writeReleasekitConfig(
  rootDir: string,
  config: ReleaseConfigInput,
  options: WriteInitConfigOptions = {},
): { path: string; written: boolean; contents: string } {
  const root = path.resolve(rootDir)
  const configPath = resolveInitConfigPath(root)
  const contents = formatInitConfig(config)
  const existing = findExistingConfig(root)

  if (existing && !options.force) {
    throw new Error(
      `Config already exists at ${existing}. Re-run with --force to overwrite.`,
    )
  }

  if (options.dryRun) {
    return { path: configPath, written: false, contents }
  }

  mkdirSync(root, { recursive: true })
  writeFileSync(configPath, contents, "utf8")
  return { path: configPath, written: true, contents }
}

/**
 * Conservative defaults for non-interactive init (`--yes` / MCP without answers).
 */
export function buildDefaultInitAnswers(hints: InitHints): InitAnswers {
  return {
    root: hints.root,
    stamps: defaultStampsFromHints(hints),
    padPatch: false,
    enableBuildInfo: false,
    deploy: { kind: "none" },
  }
}
