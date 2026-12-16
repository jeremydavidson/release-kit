/**
 * Semver parsing, formatting, and bump helpers used by the release pipeline.
 *
 * @module
 */

/** Supported CLI / pipeline bump kinds. */
export type ReleaseBump = "patch" | "minor" | "major"

/** Branch names treated as stable (prod) release channels. */
export const STABLE_BRANCHES = new Set(["main", "master"])

/** Parsed `x.y.z` or `x.y.z-prerelease` version components. */
export interface ParsedVersion {
  major: number
  minor: number
  patch: number
  beta: number | null
  prerelease?: string | null
}

/** Options for {@link formatVersion}. */
export interface FormatVersionOptions {
  /** When true, pad the patch with zeroes to three digits. Default false. */
  padPatch?: boolean
}

const VERSION_RE =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

/** Parse a release-kit version string into numeric components. */
export function parseVersion(version: string): ParsedVersion {
  const match = version.trim().match(VERSION_RE)
  if (!match) {
    throw new Error(`Unsupported version format: ${version}`)
  }

  return {
    major: Number.parseInt(match[1]!, 10),
    minor: Number.parseInt(match[2]!, 10),
    patch: Number.parseInt(match[3]!, 10),
    beta: match[4] && /^beta\.\d+$/.test(match[4])
      ? Number.parseInt(match[4].slice("beta.".length), 10)
      : null,
    prerelease: match[4] ?? null,
  }
}

/**
 * Format components as `x.y.z` or `x.y.z-beta.N` (optional zero-padded patch).
 */
export function formatVersion(
  version: ParsedVersion,
  prerelease: boolean,
  options: FormatVersionOptions = {},
): string {
  const padPatch = options.padPatch ?? false
  const patch = padPatch
    ? version.patch.toString().padStart(3, "0")
    : String(version.patch)
  const base = `${version.major}.${version.minor}.${patch}`

  if (!prerelease) {
    return base
  }

  return `${base}-beta.${version.beta ?? 0}`
}

/** True for `main` / `master` (prod-style stable channels). */
export function isStableReleaseBranch(branch: string): boolean {
  return STABLE_BRANCHES.has(branch.trim())
}

/**
 * Computes the next semver for release pipelines.
 * Dev releases use npm-style prerelease ids: x.y.z-beta.N.
 * A production release promotes an existing prerelease to its base version
 * without applying another bump.
 */
export function computeNextVersion(
  currentVersion: string,
  releaseType: ReleaseBump,
  prerelease: boolean,
  options: FormatVersionOptions = {},
): string {
  const parsed = parseVersion(currentVersion)

  if (prerelease) {
    if (releaseType === "patch") {
      if (parsed.beta != null) {
        return formatVersion({ ...parsed, beta: parsed.beta + 1 }, true, options)
      }

      return formatVersion(
        { ...parsed, patch: parsed.patch + 1, beta: 0 },
        true,
        options,
      )
    }

    if (releaseType === "minor") {
      return formatVersion(
        {
          major: parsed.major,
          minor: parsed.minor + 1,
          patch: 0,
          beta: 0,
        },
        true,
        options,
      )
    }

    return formatVersion(
      {
        major: parsed.major + 1,
        minor: 0,
        patch: 0,
        beta: 0,
      },
      true,
      options,
    )
  }

  if (parsed.prerelease != null) {
    return formatVersion(
      { ...parsed, beta: null, prerelease: null },
      false,
      options,
    )
  }

  if (releaseType === "patch") {
    return formatVersion({ ...parsed, patch: parsed.patch + 1, beta: null }, false, options)
  }

  if (releaseType === "minor") {
    return formatVersion(
      {
        major: parsed.major,
        minor: parsed.minor + 1,
        patch: 0,
        beta: null,
      },
      false,
      options,
    )
  }

  return formatVersion(
    {
      major: parsed.major + 1,
      minor: 0,
      patch: 0,
      beta: null,
    },
    false,
    options,
  )
}

/**
 * Map interactive prompt choice (`1`/`2`/`3` or empty→patch) to a bump kind.
 */
export function releaseTypeFromChoice(choice: string): ReleaseBump | null {
  if (choice === "1" || choice === "") {
    return "patch"
  }

  if (choice === "2") {
    return "minor"
  }

  if (choice === "3") {
    return "major"
  }

  return null
}
