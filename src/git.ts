/**
 * Git branch, commit, tag, push, rollback, and release-status operations.
 *
 * @module
 */

import { execFileSync, execSync } from "node:child_process"
import path from "node:path"

import { readBuildInfo, resolveBuildInfoPath } from "./build-info.js"
import { hashContentPaths } from "./content-hash.js"
import { deleteGithubRelease } from "./github-release.js"

/** Mutable bookkeeping for a release's local and remote git side effects. */
export type GitReleaseState = {
  branch: string
  version: string
  tagName: string
  commitCreated: boolean
  tagCreated: boolean
  branchPushed: boolean
  tagPushed: boolean
  githubReleaseCreated: boolean
}

/**
 * Create a fresh {@link GitReleaseState} for tracking commit/tag/push side effects.
 */
export function createGitReleaseState(
  branch: string,
  version: string,
  tagName: string,
): GitReleaseState {
  return {
    branch,
    version,
    tagName,
    commitCreated: false,
    tagCreated: false,
    branchPushed: false,
    tagPushed: false,
    githubReleaseCreated: false,
  }
}

/**
 * Run a git subprocess in `cwd`.
 *
 * With `inherit`, streams stdio to the parent (for user-visible commands).
 * Otherwise captures stdout as a UTF-8 string for parsing.
 *
 * @internal
 */
function runGit(
  args: string[],
  cwd: string,
  options?: { inherit?: boolean },
): string {
  if (options?.inherit) {
    execFileSync("git", args, {
      cwd,
      stdio: "inherit",
    })
    return ""
  }

  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).toString()
}

/**
 * Returns the current branch name, or null when HEAD is detached / unavailable.
 */
export function getCurrentBranch(cwd: string): string | null {
  try {
    const name = runGit(["branch", "--show-current"], cwd).trim()
    return name.length > 0 ? name : null
  } catch {
    return null
  }
}

/**
 * Require a non-detached branch name, or throw (releases refuse detached HEAD).
 */
export function requireCurrentBranch(cwd: string): string {
  const branch = getCurrentBranch(cwd)
  if (!branch) {
    throw new Error(
      "Detached HEAD (or missing branch). Check out a branch before releasing.",
    )
  }
  return branch
}

/** Resolve `HEAD` to a full commit SHA, or null if unavailable. */
export function getGitHead(cwd: string): string | null {
  try {
    return runGit(["rev-parse", "HEAD"], cwd).trim() || null
  } catch {
    return null
  }
}

/**
 * True when `git status --porcelain` is non-empty (uncommitted changes).
 * Full releases refuse dirty trees unless `--allow-dirty` / `--skip-git`.
 */
export function isWorkingTreeDirty(cwd: string): boolean {
  try {
    return runGit(["status", "--porcelain"], cwd).trim() !== ""
  } catch {
    return false
  }
}

/** Replace `{version}` placeholders in commit/tag templates. */
export function resolveTemplate(
  template: string,
  version: string,
): string {
  return template.replaceAll("{version}", version)
}

/** `git add --` the given paths (no-op when empty). */
export function stageFiles(paths: string[], cwd: string): void {
  if (paths.length === 0) return
  runGit(["add", "--", ...paths], cwd, { inherit: true })
}

/**
 * True when any of `paths` has staged or unstaged changes (pathspec status).
 */
export function hasStagedOrPathChanges(paths: string[], cwd: string): boolean {
  if (paths.length === 0) return false
  try {
    return (
      runGit(["status", "--porcelain", "--", ...paths], cwd).trim() !== ""
    )
  } catch {
    return false
  }
}

/**
 * Stages and commits only the given paths so unrelated staged files stay out
 * of the release commit.
 */
export function commitRelease(
  message: string,
  paths: string[],
  cwd: string,
  state: GitReleaseState,
): void {
  stageFiles(paths, cwd)
  if (!hasStagedOrPathChanges(paths, cwd)) {
    return
  }
  runGit(["commit", "-m", message, "--", ...paths], cwd, { inherit: true })
  state.commitCreated = true
}

/** True when a local tag with `tagName` already exists. */
export function tagExists(tagName: string, cwd: string): boolean {
  try {
    return runGit(["tag", "-l", tagName], cwd).trim() !== ""
  } catch {
    return false
  }
}

/**
 * True when `tagName` resolves to the same commit as HEAD.
 */
export function tagPointsAtHead(tagName: string, cwd: string): boolean {
  try {
    const tagSha = runGit(["rev-list", "-n", "1", tagName], cwd).trim()
    const head = runGit(["rev-parse", "HEAD"], cwd).trim()
    return tagSha.length > 0 && tagSha === head
  } catch {
    return false
  }
}

/**
 * Creates `tagName` at HEAD. Fails if the tag already exists on another commit.
 * If it already points at HEAD, treats that as success without recreating.
 */
export function createTag(
  tagName: string,
  cwd: string,
  state: GitReleaseState,
): void {
  state.tagName = tagName
  if (tagExists(tagName, cwd)) {
    if (tagPointsAtHead(tagName, cwd)) {
      return
    }
    throw new Error(
      `Tag ${tagName} already exists on a different commit. Delete or retarget it before releasing.`,
    )
  }
  runGit(["tag", tagName], cwd, { inherit: true })
  state.tagCreated = true
}

/**
 * Pushes branch and tag as separate commands so partial success is tracked
 * accurately for remote rollback.
 */
export function pushRelease(
  branch: string,
  tagName: string,
  cwd: string,
  state: GitReleaseState,
  remote = "origin",
): void {
  state.tagName = tagName
  runGit(["push", remote, branch], cwd, { inherit: true })
  state.branchPushed = true
  runGit(["push", remote, tagName], cwd, { inherit: true })
  state.tagPushed = true
}

/**
 * Pushes only the branch (no tag). Used when build-info changes without a
 * platform semver bump.
 */
export function pushBranch(
  branch: string,
  cwd: string,
  state: GitReleaseState,
  remote = "origin",
): void {
  runGit(["push", remote, branch], cwd, { inherit: true })
  state.branchPushed = true
}

/**
 * Local rollback that preserves unrelated worktree edits:
 * deletes the release tag and resets HEAD with --mixed (not --hard).
 */
export function rollbackLocalGit(
  state: GitReleaseState,
  gitHead: string | null,
  cwd: string,
): void {
  const tagName = state.tagName

  if (state.tagCreated) {
    try {
      runGit(["tag", "-d", tagName], cwd)
    } catch {
      /* tag may already be gone */
    }
  }

  if (state.commitCreated && gitHead) {
    try {
      runGit(["reset", "--mixed", gitHead], cwd)
    } catch {
      console.warn(
        "Could not reset the local release commit. Run git reset manually.",
      )
    }
  }
}

/**
 * Best-effort rollback including remote artifacts when already pushed.
 */
export function rollbackGitRelease(
  state: GitReleaseState,
  gitHead: string | null,
  cwd: string,
  remote = "origin",
): void {
  const tagName = state.tagName

  if (state.githubReleaseCreated) {
    deleteGithubRelease(cwd, tagName)
  }

  if (state.tagPushed) {
    try {
      runGit(["push", remote, `:refs/tags/${tagName}`], cwd)
    } catch {
      console.warn(
        `Could not delete remote tag ${tagName}. Remove it manually if needed.`,
      )
    }
  }

  if (state.branchPushed && state.commitCreated) {
    try {
      runGit(["revert", "HEAD", "--no-edit"], cwd)
      runGit(["push", remote, state.branch], cwd)
    } catch {
      console.warn(
        "Could not revert the pushed release commit. Revert it manually on the remote branch.",
      )
    }
  }

  rollbackLocalGit(state, gitHead, cwd)
}

/**
 * How deploy readiness was computed: last build-info stamp commit vs last tag.
 */
export type ReleaseStatusMode = "build-info" | "commits-since-tag"

/** Deploy / release readiness snapshot for prompts, CLI status, and MCP. */
export type ReleaseStatus = {
  lastRef: string | null
  /**
   * Commits since last deploy stamp (`build-info.gitSha`) in `build-info`
   * mode, otherwise commits since the last release tag/ref.
   */
  commitsSince: number
  unpushed: number
  /**
   * True when no deploy/release action is needed.
   *
   * With `buildInfo` enabled, this means HEAD is the last commit that touched
   * `build-info.json` (build-only deploys clear need-rel without a new semver
   * tag). Without build-info, this is zero commits since the last tag.
   */
  inSync: boolean
  /** True when HEAD has moved past the last build-info stamp commit. */
  deployNeeded: boolean
  /** How {@link inSync} / {@link deployNeeded} were decided. */
  mode: ReleaseStatusMode
  /** Live versionGate hash when paths are configured (informational). */
  contentHash?: string
  /** Stored `build-info.contentHash` when paths are configured. */
  storedHash?: string
  /** Multi-project aggregate: how many child projects need a deploy. */
  projectsNeedingDeploy?: number
}

/** Options for {@link getReleaseStatus}. */
export type ReleaseStatusOptions = {
  tagMatch?: string
  commitGreps?: string[]
  /**
   * Informational versionGate paths (included in JSON status). Deploy
   * readiness with build-info enabled uses the last build-info stamp commit,
   * not this hash.
   */
  versionGate?: { paths: readonly string[]; ignore?: readonly string[] }
  buildInfoEnabled?: boolean
  buildInfoPath?: string
}

const DEFAULT_COMMIT_GREPS = ["^chore: release ", "^chore: released "]

/**
 * Find last release tag (v*) or fall back to chore: release(d) commit.
 */
export function findLastReleaseRef(
  cwd: string,
  tagMatch = "v[0-9]*",
  commitGreps: string[] = DEFAULT_COMMIT_GREPS,
): string | null {
  try {
    const tag = runGit(
      ["describe", "--tags", "--abbrev=0", "--match", tagMatch],
      cwd,
    ).trim()
    if (tag) return tag
  } catch {
    /* no matching tags */
  }

  for (const grep of commitGreps) {
    try {
      const hash = runGit(
        ["log", "-1", "--format=%H", `--grep=${grep}`],
        cwd,
      ).trim()
      if (hash) return hash
    } catch {
      /* continue */
    }
  }

  return null
}

/**
 * Commits on HEAD not yet on the upstream tracking branch (`@{u}..HEAD`).
 *
 * @internal
 */
function countUnpushed(cwd: string): number {
  try {
    const unpushed = Number.parseInt(
      runGit(["rev-list", "--count", "@{u}..HEAD"], cwd).trim(),
      10,
    )
    return Number.isFinite(unpushed) ? unpushed : 0
  } catch {
    return 0
  }
}

/**
 * Commit count from `fromRef` (exclusive) to HEAD.
 *
 * @internal
 */
function countCommitsBetween(cwd: string, fromRef: string): number {
  try {
    const count = Number.parseInt(
      runGit(["rev-list", "--count", `${fromRef}..HEAD`], cwd).trim(),
      10,
    )
    return Number.isFinite(count) ? count : 0
  } catch {
    return 0
  }
}

/**
 * Commit that last touched build-info.json.
 *
 * Prefer this over the `gitSha` field inside the file: stamps record HEAD
 * before the release commit is created, so the field is always one commit
 * behind after a successful deploy that commits build-info.
 */
function findBuildInfoStampCommit(
  cwd: string,
  buildInfoFile: string,
): string | null {
  try {
    const rel = path.relative(cwd, buildInfoFile) || buildInfoFile
    const sha = runGit(["log", "-1", "--format=%H", "--", rel], cwd).trim()
    return sha || null
  } catch {
    return null
  }
}

/**
 * Release / deploy readiness for prompts and CI.
 *
 * When `buildInfo` is enabled, compare HEAD to the last commit that touched
 * `build-info.json` so build-only deploys clear `need-rel` without a new
 * platform tag. Otherwise fall back to commits since the last release tag.
 */
export function getReleaseStatus(
  cwd: string,
  options?: ReleaseStatusOptions,
): ReleaseStatus {
  const lastRef = findLastReleaseRef(
    cwd,
    options?.tagMatch,
    options?.commitGreps,
  )
  const unpushed = countUnpushed(cwd)

  let commitsSinceTag = 0
  if (lastRef) {
    commitsSinceTag = countCommitsBetween(cwd, lastRef)
  }

  if (options?.buildInfoEnabled) {
    const buildInfoFile = resolveBuildInfoPath(cwd, options?.buildInfoPath)
    const stored = readBuildInfo(buildInfoFile)
    const stampCommit = findBuildInfoStampCommit(cwd, buildInfoFile)
    const commitsSince = stampCommit
      ? countCommitsBetween(cwd, stampCommit)
      : commitsSinceTag
    const deployNeeded = stampCommit == null || commitsSince > 0

    const gatePaths = options?.versionGate?.paths ?? []
    let contentHash: string | undefined
    let storedHash: string | undefined
    if (gatePaths.length > 0) {
      contentHash = hashContentPaths({
        rootDir: cwd,
        paths: gatePaths,
        ignore: options?.versionGate?.ignore ?? [],
      })
      storedHash = stored.contentHash
    }

    return {
      lastRef,
      commitsSince,
      unpushed,
      inSync: !deployNeeded,
      deployNeeded,
      mode: "build-info",
      contentHash,
      storedHash,
    }
  }

  if (!lastRef) {
    return {
      lastRef: null,
      commitsSince: 0,
      unpushed,
      inSync: true,
      deployNeeded: false,
      mode: "commits-since-tag",
    }
  }

  return {
    lastRef,
    commitsSince: commitsSinceTag,
    unpushed,
    inSync: commitsSinceTag === 0,
    deployNeeded: commitsSinceTag > 0,
    mode: "commits-since-tag",
  }
}

/**
 * Aggregate per-project statuses for a multi-project workspace prompt.
 *
 * @param statuses - Child project statuses.
 * @returns Combined status line inputs.
 */
export function aggregateReleaseStatuses(
  statuses: readonly ReleaseStatus[],
): ReleaseStatus {
  if (statuses.length === 0) {
    return {
      lastRef: null,
      commitsSince: 0,
      unpushed: 0,
      inSync: true,
      deployNeeded: false,
      mode: "build-info",
      projectsNeedingDeploy: 0,
    }
  }
  const mode = statuses.every((status) => status.mode === "build-info")
    ? "build-info"
    : statuses.some((status) => status.mode === "build-info")
      ? "build-info"
      : "commits-since-tag"
  const projectsNeedingDeploy = statuses.filter((status) => status.deployNeeded).length
  const commitsSince = statuses.reduce((sum, status) => sum + status.commitsSince, 0)
  const unpushed = statuses.reduce((sum, status) => sum + status.unpushed, 0)
  const lastRef = statuses.map((status) => status.lastRef).find(Boolean) ?? null
  const deployNeeded = projectsNeedingDeploy > 0
  return {
    lastRef,
    commitsSince,
    unpushed,
    inSync: !deployNeeded,
    deployNeeded,
    mode,
    projectsNeedingDeploy,
  }
}

/** Shell-friendly status line for prompts / scripting. */
export function formatStatusLine(status: ReleaseStatus): string {
  if (status.mode === "build-info") {
    if (!status.deployNeeded) {
      return status.unpushed > 0 ? `in-sync↑${status.unpushed}` : "in-sync"
    }
    // Multi-project aggregate: +N = projects needing deploy.
    if (
      status.projectsNeedingDeploy != null
      && status.projectsNeedingDeploy > 1
    ) {
      const base = `need-rel+${status.projectsNeedingDeploy}`
      return status.unpushed > 0 ? `${base}↑${status.unpushed}` : base
    }
    // Single project: +N = commits since last stamped deploy.
    if (status.commitsSince > 0) {
      const base = `need-rel+${status.commitsSince}`
      return status.unpushed > 0 ? `${base}↑${status.unpushed}` : base
    }
    return status.unpushed > 0 ? `need-rel↑${status.unpushed}` : "need-rel"
  }

  if (!status.lastRef) {
    return "no-release"
  }
  if (status.inSync) {
    return status.unpushed > 0 ? `in-sync↑${status.unpushed}` : "in-sync"
  }
  if (status.unpushed > 0) {
    return `need-rel+${status.commitsSince}↑${status.unpushed}`
  }
  return `need-rel+${status.commitsSince}`
}

/**
 * Run a quality-gate, deploy, or verify shell command with inherited stdio.
 *
 * Uses `/bin/bash` so config commands can use pipes and redirects.
 * Merges `env` over `process.env` (e.g. `RELEASE_VERSION`).
 */
export function runShellCommand(
  command: string,
  cwd: string,
  env?: NodeJS.ProcessEnv,
): void {
  execSync(command, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ...env },
    shell: "/bin/bash",
  })
}
