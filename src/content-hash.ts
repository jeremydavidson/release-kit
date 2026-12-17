/**
 * Deterministic content hashing for versionGate path lists.
 *
 * Walks configured include paths, skips default + custom ignore globs, and
 * hashes sorted (posix path + file bytes) into `sha256:<hex>`.
 *
 * @module
 */

import { createHash } from "node:crypto"
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs"
import path from "node:path"

const DEFAULT_IGNORE_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "coverage",
  ".turbo",
  ".yarn",
  "out",
  "lambda-bundle",
  "lambda-dist",
  "__pycache__",
])

export type ContentHashOptions = {
  /** Repo / project root. */
  rootDir: string
  /** Include paths relative to root (files or directories). */
  paths: readonly string[]
  /** Extra ignore globs (minimatch-style `**` / `*` only). */
  ignore?: readonly string[]
}

/**
 * Simple glob match for `*`, `**`, and `?` against posix relative paths.
 *
 * @param pattern - Glob pattern.
 * @param value - Path to test.
 * @returns True when the value matches.
 */
export function matchGlob(pattern: string, value: string): boolean {
  const normalizedPattern = pattern.replace(/\\/g, "/")
  const normalizedValue = value.replace(/\\/g, "/")
  const regexSource = normalizedPattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\0")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\0/g, ".*")
  return new RegExp(`^${regexSource}$`).test(normalizedValue)
}

/**
 * True when a path should be skipped (default dir names, `*.map`, or ignore globs).
 *
 * @internal
 */
function shouldIgnore(
  relativePosix: string,
  baseName: string,
  ignore: readonly string[],
): boolean {
  if (DEFAULT_IGNORE_DIR_NAMES.has(baseName)) {
    return true
  }
  if (baseName.endsWith(".map")) {
    return true
  }
  for (const pattern of ignore) {
    if (matchGlob(pattern, relativePosix) || matchGlob(pattern, baseName)) {
      return true
    }
  }
  return false
}

/**
 * Recursively collect relative posix file paths under `relativeEntry`.
 *
 * @internal
 */
function collectFiles(
  rootDir: string,
  relativeEntry: string,
  ignore: readonly string[],
  out: string[],
): void {
  const absolute = path.join(rootDir, relativeEntry)
  if (!existsSync(absolute)) {
    return
  }
  const relativePosix = relativeEntry.split(path.sep).join("/")
  const baseName = path.basename(absolute)
  if (shouldIgnore(relativePosix, baseName, ignore)) {
    return
  }
  const stats = statSync(absolute)
  if (stats.isFile()) {
    out.push(relativePosix)
    return
  }
  if (!stats.isDirectory()) {
    return
  }
  for (const name of readdirSync(absolute).sort()) {
    collectFiles(rootDir, path.join(relativeEntry, name), ignore, out)
  }
}

/**
 * Hashes the content of configured include paths under `rootDir`.
 *
 * @param options - Root, include paths, and ignore globs.
 * @returns Hash string prefixed with `sha256:`.
 */
export function hashContentPaths(options: ContentHashOptions): string {
  const ignore = options.ignore ?? []
  const files: string[] = []
  for (const entry of options.paths) {
    const relative = entry.replace(/^\.\//, "").replace(/\\/g, "/")
    if (!relative) {
      continue
    }
    collectFiles(options.rootDir, relative, ignore, files)
  }
  const unique = [...new Set(files)].sort()
  const hash = createHash("sha256")
  for (const relativePosix of unique) {
    hash.update(relativePosix)
    hash.update("\0")
    hash.update(readFileSync(path.join(options.rootDir, relativePosix)))
    hash.update("\0")
  }
  return `sha256:${hash.digest("hex")}`
}
