/**
 * Read / write `build-info.json` for platform version + deploy build counters.
 *
 * @module
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

/**
 * On-disk `build-info.json` shape: platform version, deploy build counter,
 * content hash, and the HEAD sha recorded at stamp time.
 */
export type BuildInfoDocument = {
  version: string
  build: number
  builtAt: string
  contentHash: string
  gitSha: string
}

/** Default relative path when `buildInfo.path` is omitted. */
export const DEFAULT_BUILD_INFO_PATH = "build-info.json"

/**
 * Resolves the build-info path under a project root.
 *
 * @param rootDir - Project root.
 * @param relativePath - Configured relative path.
 * @returns Absolute path.
 */
export function resolveBuildInfoPath(
  rootDir: string,
  relativePath = DEFAULT_BUILD_INFO_PATH,
): string {
  return path.isAbsolute(relativePath)
    ? relativePath
    : path.join(rootDir, relativePath)
}

/**
 * Reads build-info.json, or returns defaults when missing.
 *
 * @param filePath - Absolute path.
 * @param fallbackVersion - Version used when the file is absent.
 * @returns Parsed document.
 */
export function readBuildInfo(
  filePath: string,
  fallbackVersion = "0.0.0",
): BuildInfoDocument {
  if (!existsSync(filePath)) {
    return {
      version: fallbackVersion,
      build: 0,
      builtAt: "",
      contentHash: "",
      gitSha: "",
    }
  }
  const raw = JSON.parse(readFileSync(filePath, "utf8")) as Partial<BuildInfoDocument>
  return {
    version: typeof raw.version === "string" ? raw.version : fallbackVersion,
    build: typeof raw.build === "number" && Number.isFinite(raw.build) ? raw.build : 0,
    builtAt: typeof raw.builtAt === "string" ? raw.builtAt : "",
    contentHash: typeof raw.contentHash === "string" ? raw.contentHash : "",
    gitSha: typeof raw.gitSha === "string" ? raw.gitSha : "",
  }
}

/**
 * Writes build-info.json (pretty-printed, trailing newline).
 *
 * @param filePath - Absolute path.
 * @param document - Document to write.
 */
export function writeBuildInfo(
  filePath: string,
  document: BuildInfoDocument,
): void {
  const dir = path.dirname(filePath)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(filePath, `${JSON.stringify(document, null, 2)}\n`)
}

/**
 * Builds the next build-info document.
 *
 * Build counters are per platform version: when `version` changes and
 * `incrementBuild` is true, build resets to `1`. Same-version increments
 * continue from `previous.build + 1`.
 *
 * @param input - Prior doc, next version/hash, whether to increment build.
 * @returns Next document.
 */
export function nextBuildInfo(input: {
  previous: BuildInfoDocument
  version: string
  contentHash: string
  gitSha: string
  incrementBuild: boolean
  builtAt?: string
}): BuildInfoDocument {
  let build = input.previous.build
  if (input.incrementBuild) {
    build =
      input.version !== input.previous.version
        ? 1
        : input.previous.build + 1
  }
  return {
    version: input.version,
    build,
    builtAt: input.builtAt ?? new Date().toISOString(),
    contentHash: input.contentHash,
    gitSha: input.gitSha,
  }
}
