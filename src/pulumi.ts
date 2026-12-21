/**
 * Detect Pulumi projects in a repo and build release deploy hooks.
 *
 * @module
 */

import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs"
import path from "node:path"

import type { DeployHook } from "./config.js"

const SKIP_DIR_NAMES = new Set([
  ".git",
  ".hg",
  ".next",
  ".pulumi",
  ".svn",
  ".yarn",
  "coverage",
  "dist",
  "node_modules",
  "vendor",
])

const STACK_FILE_RE = /^Pulumi\.(.+)\.yaml$/

const CHANNEL_STACKS: Record<string, string> = {
  prod: "prod",
  production: "prod",
  dev: "dev",
  development: "dev",
}

/** One Pulumi program discovered under a release-kit project root. */
export type DetectedPulumiProject = {
  /** Repo-relative directory, or `.` when `Pulumi.yaml` is at the root. */
  dir: string
  /** `name` from `Pulumi.yaml`, or the directory basename. */
  name: string
  /** Stack names from `Pulumi.<stack>.yaml` files, sorted. */
  stacks: string[]
}

/** Read `name:` from Pulumi.yaml, falling back to the folder name. @internal */
function readPulumiProjectName(pulumiYaml: string, dir: string): string {
  try {
    const raw = readFileSync(pulumiYaml, "utf8")
    const match = raw.match(/^name:\s*["']?([^\s"']+)["']?\s*$/m)
    if (match?.[1]) {
      return match[1]
    }
  } catch {
    /* fall through */
  }
  return dir === "." ? "root" : path.basename(dir)
}

/** Collect `Pulumi.<stack>.yaml` stack names in a project directory. @internal */
function readPulumiStacks(projectDir: string): string[] {
  if (!existsSync(projectDir) || !statSync(projectDir).isDirectory()) {
    return []
  }
  return readdirSync(projectDir)
    .map((entry) => entry.match(STACK_FILE_RE)?.[1])
    .filter((stack): stack is string => Boolean(stack))
    .sort()
}

/** True when `candidate` stays inside `root` after resolving symlinks. @internal */
function isInsideRoot(root: string, candidate: string): boolean {
  try {
    const resolvedRoot = realpathSync(root)
    const resolved = realpathSync(candidate)
    const rel = path.relative(resolvedRoot, resolved)
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
  } catch {
    return false
  }
}

/**
 * Walk `rootDir` for `Pulumi.yaml` files, skipping dependency and VCS folders.
 */
export function detectPulumiProjects(rootDir: string): DetectedPulumiProject[] {
  const root = path.resolve(rootDir)
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return []
  }

  const found: DetectedPulumiProject[] = []

  const visit = (absoluteDir: string): void => {
    if (!isInsideRoot(root, absoluteDir)) {
      return
    }
    const pulumiYaml = path.join(absoluteDir, "Pulumi.yaml")
    const relative = path.relative(root, absoluteDir)
    const dir = relative === "" ? "." : relative.split(path.sep).join("/")
    if (existsSync(pulumiYaml) && statSync(pulumiYaml).isFile()) {
      found.push({
        dir,
        name: readPulumiProjectName(pulumiYaml, dir),
        stacks: readPulumiStacks(absoluteDir),
      })
    }

    let entries
    try {
      entries = readdirSync(absoluteDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP_DIR_NAMES.has(entry.name)) {
        continue
      }
      if (entry.name.startsWith(".")) {
        continue
      }
      visit(path.join(absoluteDir, entry.name))
    }
  }

  visit(root)
  return found.sort((left, right) => left.dir.localeCompare(right.dir))
}

/** Stable hook-id fragment for a Pulumi project directory. @internal */
function pulumiIdFragment(dir: string): string {
  return dir === "." ? "root" : dir.replace(/[^A-Za-z0-9]+/g, "-")
}

/** Channel or flag gating for a Pulumi stack name. @internal */
function whenForStack(
  stack: string,
  action: "up" | "destroy",
): DeployHook["when"] {
  const channel = CHANNEL_STACKS[stack]
  if (action === "destroy") {
    return channel ? { channel, flag: "destroy" } : { flag: "destroy" }
  }
  if (channel) {
    return { channel }
  }
  return { flag: stack }
}

function hookCwd(dir: string): Pick<DeployHook, "cwd"> | Record<string, never> {
  return dir === "." ? {} : { cwd: dir }
}

/**
 * Build `pulumi up` / `pulumi destroy` deploy hooks for detected projects.
 *
 * Destroy hooks are gated on `--destroy` so a normal release cannot tear
 * stacks down. Known stack names (`prod`, `dev`, …) also gate on channel.
 */
export function buildPulumiDeployHooks(
  projects: readonly DetectedPulumiProject[],
): DeployHook[] {
  const hooks: DeployHook[] = []
  for (const project of projects) {
    const fragment = pulumiIdFragment(project.dir)
    const stacks = project.stacks.length > 0 ? project.stacks : [undefined]
    for (const stack of stacks) {
      const stackSuffix = stack ? `-${stack}` : ""
      const stackArg = stack ? ` --stack ${stack}` : ""
      hooks.push({
        id: `pulumi-up-${fragment}${stackSuffix}`,
        command: `pulumi up --yes${stackArg}`,
        ...hookCwd(project.dir),
        ...(stack ? { when: whenForStack(stack, "up") } : {}),
      })
      hooks.push({
        id: `pulumi-destroy-${fragment}${stackSuffix}`,
        command: `pulumi destroy --yes${stackArg}`,
        ...hookCwd(project.dir),
        when: stack ? whenForStack(stack, "destroy") : { flag: "destroy" },
      })
    }
  }
  return hooks
}
