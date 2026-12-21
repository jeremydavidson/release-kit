/**
 * Project introspection for CLI init and the MCP `inspect_project` tool.
 *
 * @module
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"

import { detectInitHints, type InitHints } from "./init.js"
import type { DetectedPulumiProject } from "./pulumi.js"

/** Detected Node package manager for a project root. */
export type PackageManager = "npm" | "yarn" | "pnpm" | "bun"

/** Selected `package.json` scripts plus the full sorted name list. */
export type ProjectScripts = {
  release?: string
  deploy?: string
  syncVersion?: string
  test?: string
  build?: string
  names: string[]
}

/** Detected workspace layout under the project root. */
export type MonorepoInfo = {
  kind: "none" | "npm-workspaces" | "pnpm" | "packages-dir"
  packageDirs: string[]
}

/**
 * Full introspection payload for CLI init and MCP `inspect_project`.
 * Extends {@link InitHints} with package manager, scripts, and suggestions.
 */
export type ProjectInspection = InitHints & {
  packageManager: PackageManager | null
  scripts: ProjectScripts
  monorepo: MonorepoInfo
  suggestedQualityGate?: string
  suggestedDeployCommand?: string
  pulumiProjects: DetectedPulumiProject[]
}

/** Read root `package.json`, or null if missing / invalid. @internal */
function readPackageJson(root: string): {
  scripts?: Record<string, string>
  workspaces?: string[] | { packages?: string[] }
} | null {
  const filePath = path.join(root, "package.json")
  if (!existsSync(filePath)) {
    return null
  }
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as {
      scripts?: Record<string, string>
      workspaces?: string[] | { packages?: string[] }
    }
  } catch {
    return null
  }
}

/**
 * Infer the package manager from lockfiles (`pnpm` / `yarn` / `bun` / `npm`).
 */
export function detectPackageManager(root: string): PackageManager | null {
  if (existsSync(path.join(root, "pnpm-lock.yaml"))) {
    return "pnpm"
  }
  if (existsSync(path.join(root, "yarn.lock"))) {
    return "yarn"
  }
  if (existsSync(path.join(root, "bun.lockb")) || existsSync(path.join(root, "bun.lock"))) {
    return "bun"
  }
  if (existsSync(path.join(root, "package-lock.json"))) {
    return "npm"
  }
  return null
}

/** CLI prefix for running scripts (`yarn`, `pnpm`, `bun run`, or `npm run`). @internal */
function runPrefix(manager: PackageManager | null): string {
  switch (manager) {
    case "yarn":
      return "yarn"
    case "pnpm":
      return "pnpm"
    case "bun":
      return "bun run"
    default:
      return "npm run"
  }
}

/** Pick common script names from package.json for suggestions. @internal */
function collectScripts(
  pkg: ReturnType<typeof readPackageJson>,
): ProjectScripts {
  const scripts = pkg?.scripts ?? {}
  const names = Object.keys(scripts).sort()
  return {
    release: scripts.release,
    deploy: scripts.deploy,
    syncVersion: scripts["sync-version"] ?? scripts.syncVersion,
    test: scripts.test,
    build: scripts.build,
    names,
  }
}

/**
 * Immediate child dirs under `relativeDir` that contain a `package.json`.
 *
 * @internal
 */
function listChildPackageDirs(root: string, relativeDir: string): string[] {
  const absolute = path.join(root, relativeDir)
  if (!existsSync(absolute) || !statSync(absolute).isDirectory()) {
    return []
  }
  return readdirSync(absolute, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .filter((entry) =>
      existsSync(path.join(absolute, entry.name, "package.json")),
    )
    .map((entry) => path.join(relativeDir, entry.name))
    .sort()
}

/**
 * Detect pnpm / npm workspaces / a bare `packages/` directory layout.
 */
export function detectMonorepo(
  root: string,
  pkg: ReturnType<typeof readPackageJson>,
): MonorepoInfo {
  if (existsSync(path.join(root, "pnpm-workspace.yaml"))) {
    return {
      kind: "pnpm",
      packageDirs: listChildPackageDirs(root, "packages"),
    }
  }

  const workspaces = pkg?.workspaces
  const patterns = Array.isArray(workspaces)
    ? workspaces
    : workspaces?.packages ?? []
  if (patterns.length > 0) {
    return {
      kind: "npm-workspaces",
      packageDirs: listChildPackageDirs(root, "packages"),
    }
  }

  const packageDirs = listChildPackageDirs(root, "packages")
  if (packageDirs.length > 0) {
    return { kind: "packages-dir", packageDirs }
  }

  return { kind: "none", packageDirs: [] }
}

/**
 * Resolve `candidate` under `root`, rejecting path escape outside the root.
 */
export function resolveWithinRoot(rootDir: string, candidate?: string): string {
  const root = path.resolve(rootDir)
  const target = path.resolve(root, candidate ?? ".")
  const rel = path.relative(root, target)
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path escapes project root: ${candidate}`)
  }
  return target
}

/**
 * Structured project introspection for CLI init and MCP tools.
 */
export function inspectProject(rootDir: string): ProjectInspection {
  const hints = detectInitHints(rootDir)
  const pkg = readPackageJson(hints.root)
  const packageManager = detectPackageManager(hints.root)
  const scripts = collectScripts(pkg)
  const monorepo = detectMonorepo(hints.root, pkg)
  const prefix = runPrefix(packageManager)

  const suggestedQualityGate = scripts.test
    ? `${prefix} test`
    : scripts.build
      ? `${prefix} build`
      : undefined

  const suggestedDeployCommand = scripts.deploy
    ? `${prefix} deploy`
    : undefined

  return {
    ...hints,
    packageManager,
    scripts,
    monorepo,
    suggestedQualityGate,
    suggestedDeployCommand,
    pulumiProjects: hints.pulumiProjects,
  }
}
