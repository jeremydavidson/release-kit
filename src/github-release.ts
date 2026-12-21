/**
 * Signed GitHub Release publishing after a production tag.
 *
 * @module
 */

import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

/** Raw `githubRelease` config: boolean shorthand or option object. */
export type GithubReleaseConfigInput =
  | boolean
  | {
    enabled?: boolean
    signed?: boolean
    generateNotes?: boolean
  }
  | undefined

/** Resolved GitHub Release settings. */
export type GithubReleaseConfig = {
  enabled: boolean
  signed: boolean
  generateNotes: boolean
}

/** Injectable command runner used by tests. */
export type CommandRunner = (
  file: string,
  args: string[],
  options: { cwd: string },
) => string

/** Inputs for {@link createSignedGithubRelease}. */
export type CreateSignedGithubReleaseInput = {
  cwd: string
  tagName: string
  version: string
  signed: boolean
  generateNotes: boolean
  gpgKey?: string
  run?: CommandRunner
}

const DEFAULT_GITHUB_RELEASE: GithubReleaseConfig = {
  enabled: false,
  signed: true,
  generateNotes: true,
}

/**
 * Normalizes `githubRelease: true | false | { ... }` into a full config.
 *
 * @param input - Raw config value.
 * @returns Resolved GitHub Release settings.
 */
export function resolveGithubReleaseConfig(
  input: GithubReleaseConfigInput,
): GithubReleaseConfig {
  if (input === true) {
    return { enabled: true, signed: true, generateNotes: true }
  }
  if (input === false || input == null) {
    return { ...DEFAULT_GITHUB_RELEASE }
  }
  return {
    enabled: input.enabled ?? true,
    signed: input.signed ?? true,
    generateNotes: input.generateNotes ?? true,
  }
}

/**
 * Merges workspace and project GitHub Release settings.
 *
 * @param base - Workspace-level value.
 * @param overlay - Project-level override.
 * @returns Resolved settings.
 */
export function mergeGithubReleaseConfig(
  base: GithubReleaseConfigInput,
  overlay?: GithubReleaseConfigInput,
): GithubReleaseConfig {
  const resolvedBase = resolveGithubReleaseConfig(base)
  if (overlay == null) {
    return resolvedBase
  }
  if (typeof overlay === "boolean") {
    return resolveGithubReleaseConfig(overlay)
  }
  return {
    enabled: overlay.enabled ?? resolvedBase.enabled,
    signed: overlay.signed ?? resolvedBase.signed,
    generateNotes: overlay.generateNotes ?? resolvedBase.generateNotes,
  }
}

/**
 * GitHub Releases are published only for enabled production version bumps.
 *
 * @param input - Enablement, channel, and bump state.
 * @returns Whether a GitHub Release should be created.
 */
export function shouldPublishGithubRelease(input: {
  enabled: boolean
  prerelease: boolean
  versionBumped: boolean
}): boolean {
  return input.enabled && !input.prerelease && input.versionBumped
}

function defaultRunner(
  file: string,
  args: string[],
  options: { cwd: string },
): string {
  return execFileSync(file, args, {
    cwd: options.cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).toString()
}

function isGithubRemote(url: string): boolean {
  return /github\.com[:/]/i.test(url)
}

function archiveBaseName(cwd: string, version: string): string {
  const repo = path.basename(cwd).replace(/[^A-Za-z0-9._-]+/g, "-")
  return `${repo}-${version}`
}

function hasGpgSecretKey(
  run: CommandRunner,
  cwd: string,
  gpgKey?: string,
): boolean {
  const args = ["--list-secret-keys", "--with-colons"]
  if (gpgKey) {
    args.push(gpgKey)
  }
  try {
    return run("gpg", args, { cwd }).trim().length > 0
  } catch {
    return false
  }
}

function releaseExists(
  run: CommandRunner,
  cwd: string,
  tagName: string,
): boolean {
  try {
    run("gh", ["release", "view", tagName], { cwd })
    return true
  } catch {
    return false
  }
}

/**
 * Creates or updates a GitHub Release for `tagName` and uploads a source
 * archive. When `signed` is true, also uploads a detached GPG signature.
 *
 * Refuses to publish an unsigned artifact release when signing is required.
 *
 * @param input - Repo cwd, tag, and signing options.
 */
export function createSignedGithubRelease(
  input: CreateSignedGithubReleaseInput,
): void {
  const run = input.run ?? defaultRunner
  const remote = run("git", ["remote", "get-url", "origin"], {
    cwd: input.cwd,
  }).trim()
  if (!isGithubRemote(remote)) {
    throw new Error(
      `GitHub Release requires a github.com origin remote (got ${remote || "none"}).`,
    )
  }

  const gpgKey =
    input.gpgKey
    ?? process.env.RELEASEKIT_GPG_KEY
    ?? process.env.GPG_KEY
    ?? undefined

  if (input.signed && !hasGpgSecretKey(run, input.cwd, gpgKey)) {
    throw new Error(
      "No GPG secret key found. Create one with `gpg --full-generate-key`, set RELEASEKIT_GPG_KEY if needed, or pass --no-github-release.",
    )
  }

  const workDir = mkdtempSync(path.join(tmpdir(), "releasekit-gh-"))
  const archiveName = `${archiveBaseName(input.cwd, input.version)}.tar.gz`
  const archivePath = path.join(workDir, archiveName)
  const signaturePath = `${archivePath}.asc`

  try {
    run(
      "git",
      [
        "archive",
        "--format=tar.gz",
        `--prefix=${archiveBaseName(input.cwd, input.version)}/`,
        "-o",
        archivePath,
        input.tagName,
      ],
      { cwd: input.cwd },
    )

    const assets = [archivePath]
    if (input.signed) {
      const signArgs = ["--detach-sign", "--armor", "--output", signaturePath]
      if (gpgKey) {
        signArgs.push("--local-user", gpgKey)
      }
      signArgs.push(archivePath)
      run("gpg", signArgs, { cwd: input.cwd })
      assets.push(signaturePath)
    } else {
      console.warn(
        "Publishing an unsigned GitHub Release. Downstream signature checks will treat this release as unsigned.",
      )
    }

    if (releaseExists(run, input.cwd, input.tagName)) {
      run("gh", ["release", "upload", input.tagName, ...assets, "--clobber"], {
        cwd: input.cwd,
      })
      console.log(`Updated GitHub Release ${input.tagName}`)
      return
    }

    const createArgs = [
      "release",
      "create",
      input.tagName,
      ...assets,
      "--verify-tag",
      "--title",
      input.tagName,
    ]
    if (input.generateNotes) {
      createArgs.push("--generate-notes")
    } else {
      createArgs.push("--notes", input.tagName)
    }
    run("gh", createArgs, { cwd: input.cwd })
    console.log(`Created GitHub Release ${input.tagName}`)
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

/**
 * Deletes a GitHub Release created during a failed pipeline, leaving the tag
 * for the existing git rollback path.
 *
 * @param cwd - Project checkout.
 * @param tagName - Release tag.
 * @param run - Optional command runner.
 */
export function deleteGithubRelease(
  cwd: string,
  tagName: string,
  run: CommandRunner = defaultRunner,
): void {
  try {
    run("gh", ["release", "delete", tagName, "--yes"], { cwd })
  } catch {
    console.warn(
      `Could not delete GitHub Release ${tagName}. Remove it manually if needed.`,
    )
  }
}
