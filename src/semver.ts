export type ReleaseBump = "patch" | "minor" | "major"

export const STABLE_BRANCHES = new Set(["main", "master"])

export interface ParsedVersion {
  major: number
  minor: number
  patch: number
  beta: number | null
}

export interface FormatVersionOptions {
  /** When true, pad patch with padStart(3, "0") (Sprig family). Default false. */
  padPatch?: boolean
}

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/

export function parseVersion(version: string): ParsedVersion {
  const match = version.trim().match(VERSION_RE)
  if (!match) {
    throw new Error(`Unsupported version format: ${version}`)
  }

  return {
    major: Number.parseInt(match[1]!, 10),
    minor: Number.parseInt(match[2]!, 10),
    patch: Number.parseInt(match[3]!, 10),
    beta: match[4] != null ? Number.parseInt(match[4], 10) : null,
  }
}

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

export function isStableReleaseBranch(branch: string): boolean {
  return STABLE_BRANCHES.has(branch.trim())
}

/**
 * Computes the next semver for release pipelines.
 * Dev releases use npm-style prerelease ids: x.y.z-beta.N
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
