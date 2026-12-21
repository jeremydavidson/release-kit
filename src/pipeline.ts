/**
 * End-to-end release pipeline: version resolve, stamp, gates, deploy, git.
 *
 * @module
 */

import path from "node:path"

import {
  nextBuildInfo,
  readBuildInfo,
  resolveBuildInfoPath,
  writeBuildInfo,
  type BuildInfoDocument,
} from "./build-info.js"
import {
  asStampTargets,
  channelAllowsBranch,
  channelUsesPrerelease,
  isMultiProject,
  resolveProjects,
  type BuildInfoConfig,
  type DeployHook,
  type GithubReleaseConfigInput,
  type ReleaseConfig,
  type VersionGateConfig,
} from "./config.js"
import { hashContentPaths } from "./content-hash.js"
import {
  createSignedGithubRelease,
  mergeGithubReleaseConfig,
  shouldPublishGithubRelease,
  type GithubReleaseConfig,
} from "./github-release.js"
import {
  commitRelease,
  createGitReleaseState,
  createTag,
  getCurrentBranch,
  getGitHead,
  isWorkingTreeDirty,
  pushBranch,
  pushRelease,
  requireCurrentBranch,
  resolveTemplate,
  rollbackGitRelease,
  rollbackLocalGit,
  runShellCommand,
  tagExists,
  tagPointsAtHead,
  type GitReleaseState,
} from "./git.js"
import {
  ensureNpmAuth,
  isNpmPublishCommand,
  npmIsLoggedIn,
  extractNpmRegistry,
} from "./npm-auth.js"
import {
  computeNextVersion,
  formatVersion,
  parseVersion,
  type ReleaseBump,
} from "./semver.js"
import {
  collectStampPaths,
  readPackageVersion,
  restoreFiles,
  snapshotFiles,
  stampAll,
  type FileSnapshot,
  type StampTarget,
} from "./stamp.js"

/** Inputs for {@link runPipeline} (CLI maps argv into this shape). */
export type PipelineOptions = {
  cwd: string
  config: ReleaseConfig
  bump: ReleaseBump
  channel: string
  /** Stamp without bumping (sync / stamp-only). */
  stampOnly?: boolean
  /** Explicit version override (skips bump computation). */
  version?: string
  /** Force a semver bump even when content hash matches. */
  forceBump?: boolean
  /** Active CLI deploy flags, e.g. ["aws", "vercel"]. */
  deployFlags?: string[]
  skipGit?: boolean
  skipDeploy?: boolean
  dryRun?: boolean
  /** Allow release with a dirty worktree (still never uses reset --hard). */
  allowDirty?: boolean
  /** Env vars passed to deploy/quality/verify commands (e.g. RELEASE_VERSION). */
  env?: NodeJS.ProcessEnv
  /** Current git branch; resolved from cwd when omitted. */
  branch?: string
  /** Override config.githubRelease.enabled for this run. */
  githubRelease?: boolean
}

/** Outcome of a completed (or dry-run) pipeline. */
export type PipelineResult = {
  version: string
  /** True when platform semver advanced (or was forced / explicit). */
  versionBumped: boolean
  contentHash: string
  build: number
  stampedPaths: string[]
  gitState: GitReleaseState | null
}

/**
 * Resolved platform version for this run, including whether semver advanced
 * and the content hash used for versionGate comparisons.
 */
export type VersionResolution = {
  version: string
  versionBumped: boolean
  contentHash: string
  previous: BuildInfoDocument
  reusedReleasedVersion?: boolean
}

/** Git bookkeeping for a project that finished stamp/commit before a later failure. @internal */
type CompletedProjectGit = {
  state: GitReleaseState
  head: string | null
  root: string
  remote: string
}

/**
 * Whether a deploy hook should run for this channel, CLI flags, and bump result.
 *
 * Honors `when.flag`, `when.channel`, and `when.versionBumped` from config.
 *
 * @internal
 */
function shouldRunDeploy(
  hook: DeployHook,
  channel: string,
  flags: string[],
  versionBumped: boolean,
): boolean {
  if (!hook.when) {
    return true
  }
  if (hook.when.flag) {
    if (!flags.includes(hook.when.flag)) {
      return false
    }
  }
  if (hook.when.channel) {
    const allowed = Array.isArray(hook.when.channel)
      ? hook.when.channel
      : [hook.when.channel]
    if (!allowed.includes(channel)) {
      return false
    }
  }
  if (
    hook.when.versionBumped !== undefined
    && hook.when.versionBumped !== versionBumped
  ) {
    return false
  }
  return true
}

/**
 * Merge root git config with a per-project overlay (`extraPaths` concatenated).
 *
 * @internal
 */
function mergeGit(
  base: ReleaseConfig["git"],
  overlay?: Partial<ReleaseConfig["git"]>,
): ReleaseConfig["git"] {
  return {
    ...base,
    ...overlay,
    extraPaths: [
      ...(base.extraPaths ?? []),
      ...(overlay?.extraPaths ?? []),
    ],
  }
}

/** Merge root buildInfo with an optional per-project overlay. @internal */
function mergeBuildInfo(
  base: BuildInfoConfig,
  overlay?: Partial<BuildInfoConfig>,
): BuildInfoConfig {
  return {
    enabled: overlay?.enabled ?? base.enabled,
    path: overlay?.path ?? base.path,
    incrementOn: overlay?.incrementOn ?? base.incrementOn,
  }
}

/** Merge root versionGate with an optional per-project overlay. @internal */
function mergeVersionGate(
  base: VersionGateConfig,
  overlay?: Partial<VersionGateConfig>,
): VersionGateConfig {
  return {
    paths: overlay?.paths ?? base.paths,
    ignore: overlay?.ignore ?? base.ignore,
  }
}

/** Absolute project root from workspace root + relative or absolute `cwd`. @internal */
function resolveProjectRoot(workspaceRoot: string, projectCwd: string): string {
  return path.isAbsolute(projectCwd)
    ? projectCwd
    : path.join(workspaceRoot, projectCwd)
}

/** Per-project execution plan built from root config + optional `projects[]`. @internal */
type ProjectRunPlan = {
  id: string
  root: string
  stamp: StampTarget[]
  deploy: DeployHook[]
  qualityGate?: string
  verify?: string
  git: ReleaseConfig["git"]
  githubRelease: GithubReleaseConfig
  buildInfo: BuildInfoConfig
  versionGate: VersionGateConfig
  packageJsonPath: string
}

/**
 * Absolute paths release-kit may mutate for a project and must restore on failure.
 *
 * Includes stamp targets plus `git.extraPaths` (quality gates often rewrite
 * those after stamp — e.g. dependency ranges, lockfiles, compatibility docs).
 */
export function collectRollbackPaths(plan: ProjectRunPlan): string[] {
  const stampPaths = collectStampPaths(plan.stamp, plan.root)
  const extraPaths = (plan.git.extraPaths ?? []).map((relative) =>
    path.isAbsolute(relative) ? relative : path.join(plan.root, relative),
  )
  const buildInfoPath = plan.buildInfo.enabled
    ? [resolveBuildInfoPath(plan.root, plan.buildInfo.path)]
    : []
  return [...new Set([...stampPaths, ...extraPaths, ...buildInfoPath])]
}

/**
 * Expand root config (and optional `projects[]`) into per-project run plans.
 *
 * @internal
 */
function buildPlans(
  config: ReleaseConfig,
  workspaceRoot: string,
): ProjectRunPlan[] {
  if (!isMultiProject(config)) {
    return [
      {
        id: "default",
        root: workspaceRoot,
        stamp: asStampTargets(config.stamp),
        deploy: config.deploy,
        qualityGate: config.qualityGate,
        verify: config.verify,
        git: config.git,
        githubRelease: mergeGithubReleaseConfig(config.githubRelease),
        buildInfo: config.buildInfo,
        versionGate: config.versionGate,
        packageJsonPath: config.packageJsonPath,
      },
    ]
  }

  return resolveProjects(config).map((project) => ({
    id: project.id,
    root: resolveProjectRoot(workspaceRoot, project.cwd),
    stamp: asStampTargets(project.stamp ?? config.stamp),
    deploy: project.deploy ?? config.deploy,
    qualityGate: project.qualityGate ?? config.qualityGate,
    verify: project.verify ?? config.verify,
    git: mergeGit(config.git, project.git),
    githubRelease: mergeGithubReleaseConfig(
      config.githubRelease,
      project.githubRelease as GithubReleaseConfigInput | undefined,
    ),
    buildInfo: mergeBuildInfo(config.buildInfo, project.buildInfo),
    versionGate: mergeVersionGate(config.versionGate, project.versionGate),
    packageJsonPath: config.packageJsonPath.startsWith(project.cwd)
      ? path.relative(project.cwd, config.packageJsonPath) || "package.json"
      : "package.json",
  }))
}

/**
 * Throw when the current git branch is not allowed for `channel`
 * (see `channels` in config).
 */
export function assertChannelBranch(
  config: ReleaseConfig,
  channel: string,
  branch: string,
): void {
  if (!channelAllowsBranch(config, channel, branch)) {
    throw new Error(
      `Channel "${channel}" does not allow branch "${branch}".`,
    )
  }

}

/**
 * Project whose package.json / build-info drive platform version resolution
 * (first plan in multi-project workspaces).
 *
 * @internal
 */
function versionSourcePlan(
  options: PipelineOptions,
  plans: ProjectRunPlan[],
): ProjectRunPlan {
  if (isMultiProject(options.config) && plans[0]) {
    return plans[0]
  }
  return plans[0]!
}

/**
 * Resolves the platform version, applying content-hash gating when configured.
 */
export function resolveVersionResolution(
  options: PipelineOptions,
  plans?: ProjectRunPlan[],
): VersionResolution {
  const resolvedPlans = plans ?? buildPlans(options.config, options.cwd)
  const source = versionSourcePlan(options, resolvedPlans)
  const current = readPackageVersion(source.root, source.packageJsonPath)
  const buildInfoPath = resolveBuildInfoPath(source.root, source.buildInfo.path)
  const previous = readBuildInfo(buildInfoPath, current)

  const gateActive = source.versionGate.paths.length > 0
  const contentHash = gateActive
    ? hashContentPaths({
      rootDir: source.root,
      paths: source.versionGate.paths,
      ignore: source.versionGate.ignore,
    })
    : previous.contentHash || ""
  const branch = options.branch ?? getCurrentBranch(options.cwd)
  const prerelease = channelUsesPrerelease(
    options.config,
    options.channel,
    branch,
  )
  const parsedCurrent = parseVersion(current)
  const padPatch = options.config.versionStyle.padPatch
  const promotePrerelease = !prerelease && parsedCurrent.prerelease != null
  const promoted = promotePrerelease
    ? formatVersion(
      { ...parsedCurrent, beta: null, prerelease: null },
      false,
      { padPatch },
    )
    : current

  if (options.version) {
    parseVersion(options.version)
    return {
      version: options.version,
      versionBumped: options.version !== current,
      contentHash: contentHash || previous.contentHash,
      previous,
    }
  }

  if (options.stampOnly) {
    return {
      version: current,
      versionBumped: false,
      contentHash: contentHash || previous.contentHash,
      previous,
    }
  }

  const hashUnchanged =
    gateActive
    && previous.contentHash.length > 0
    && previous.contentHash === contentHash

  const currentTag = resolveTemplate(options.config.git.tagTemplate, current)
  const alreadyTaggedAtHead =
    tagExists(currentTag, options.cwd)
    && tagPointsAtHead(currentTag, options.cwd)
  const reuseReleasedStable =
    !prerelease
    && parsedCurrent.prerelease == null
    && options.channel === "prod"
    && alreadyTaggedAtHead

  if ((hashUnchanged || reuseReleasedStable) && !options.forceBump) {
    if (promotePrerelease) {
      return {
        version: promoted,
        versionBumped: promoted !== current,
        contentHash,
        previous,
      }
    }
    return {
      version: current,
      versionBumped: false,
      contentHash,
      previous,
      reusedReleasedVersion: reuseReleasedStable,
    }
  }

  if (promotePrerelease && !options.forceBump) {
    return {
      version: promoted,
      versionBumped: promoted !== current,
      contentHash,
      previous,
    }
  }

  return {
    version: computeNextVersion(current, options.bump, prerelease, {
      padPatch,
    }),
    versionBumped: true,
    contentHash,
    previous,
  }
}

/**
 * @deprecated Prefer {@link resolveVersionResolution}.
 */
export function resolveReleaseVersion(
  options: PipelineOptions,
  plans?: ProjectRunPlan[],
): string {
  return resolveVersionResolution(options, plans).version
}

/** First 7 chars of HEAD, or empty when git is unavailable. @internal */
function shortGitSha(cwd: string): string {
  const head = getGitHead(cwd)
  return head ? head.slice(0, 7) : ""
}

function publishGithubReleaseIfNeeded(input: {
  plan: ProjectRunPlan
  options: PipelineOptions
  version: string
  versionBumped: boolean
  tagName: string
  state: GitReleaseState
}): void {
  const enabled =
    input.options.githubRelease ?? input.plan.githubRelease.enabled
  if (
    !shouldPublishGithubRelease({
      enabled,
      prerelease: channelUsesPrerelease(input.options.config, input.options.channel),
      versionBumped: input.versionBumped,
    })
  ) {
    return
  }
  if (input.options.dryRun) {
    console.log(
      `[dry-run] github release ${input.plan.id} → ${input.tagName}`,
    )
    return
  }
  createSignedGithubRelease({
    cwd: input.plan.root,
    tagName: input.tagName,
    version: input.version,
    signed: input.plan.githubRelease.signed,
    generateNotes: input.plan.githubRelease.generateNotes,
  })
  input.state.githubReleaseCreated = true
}

/**
 * Write (or dry-run) `build-info.json` for one project plan.
 *
 * Computes the next build document via {@link nextBuildInfo}, optionally
 * bumping the integer `build` counter, and stamps `gitSha` from HEAD.
 * No-op when `plan.buildInfo.enabled` is false.
 *
 * @param plan - Per-project plan from {@link buildPlans}
 * @param version - Platform version to record
 * @param contentHash - versionGate hash (or empty to recompute / reuse)
 * @param incrementBuild - When true, advance `build` (release or deploy-only)
 * @param dryRun - Log the would-be document without writing
 * @returns Next document, or null when build-info is disabled
 * @internal
 */
function stampBuildInfoForPlan(
  plan: ProjectRunPlan,
  version: string,
  contentHash: string,
  incrementBuild: boolean,
  dryRun: boolean,
): BuildInfoDocument | null {
  if (!plan.buildInfo.enabled) {
    return null
  }
  const filePath = resolveBuildInfoPath(plan.root, plan.buildInfo.path)
  const previous = readBuildInfo(filePath, version)
  const hash =
    contentHash
    || (plan.versionGate.paths.length > 0
      ? hashContentPaths({
        rootDir: plan.root,
        paths: plan.versionGate.paths,
        ignore: plan.versionGate.ignore,
      })
      : previous.contentHash)
  const next = nextBuildInfo({
    previous,
    version,
    contentHash: hash,
    gitSha: shortGitSha(plan.root),
    incrementBuild,
  })
  if (dryRun) {
    console.log(
      `[dry-run] build-info ${plan.id} → version=${next.version} build=${next.build}`,
    )
    return next
  }
  writeBuildInfo(filePath, next)
  return next
}

/**
 * Best-effort undo after a mid-pipeline failure: reverse git per completed
 * project, then restore file snapshots. Never uses `reset --hard`.
 *
 * @internal
 */
function rollbackCompletedProjects(
  completed: CompletedProjectGit[],
  snapshots: FileSnapshot[],
): void {
  for (let i = completed.length - 1; i >= 0; i -= 1) {
    const entry = completed[i]!
    try {
      if (entry.state.branchPushed || entry.state.tagPushed) {
        rollbackGitRelease(
          entry.state,
          entry.head,
          entry.root,
          entry.remote,
        )
      } else {
        rollbackLocalGit(entry.state, entry.head, entry.root)
      }
    } catch {
      console.warn(
        `Could not fully roll back project at ${entry.root}. Clean up manually.`,
      )
    }
  }
  restoreFiles(snapshots)
}

/**
 * Increment build-info only (deploy-only footers, no semver bump / no tag).
 */
export function incrementBuildInfo(input: {
  cwd: string
  config: ReleaseConfig
  dryRun?: boolean
  projectId?: string
}): BuildInfoDocument {
  const plans = buildPlans(input.config, input.cwd)
  const plan = input.projectId
    ? plans.find((entry) => entry.id === input.projectId)
    : plans[0]
  if (!plan) {
    throw new Error(
      input.projectId
        ? `Unknown project id: ${input.projectId}`
        : "No release-kit projects configured",
    )
  }
  if (!plan.buildInfo.enabled) {
    throw new Error(
      `buildInfo.enabled is false for project ${plan.id}; enable it in release-kit config`,
    )
  }
  if (!plan.buildInfo.incrementOn.includes("deploy")) {
    throw new Error(
      `buildInfo.incrementOn for ${plan.id} does not include "deploy"`,
    )
  }
  const version = readPackageVersion(plan.root, plan.packageJsonPath)
  const contentHash =
    plan.versionGate.paths.length > 0
      ? hashContentPaths({
        rootDir: plan.root,
        paths: plan.versionGate.paths,
        ignore: plan.versionGate.ignore,
      })
      : ""
  const next = stampBuildInfoForPlan(
    plan,
    version,
    contentHash,
    true,
    Boolean(input.dryRun),
  )
  if (!next) {
    throw new Error(`Failed to write build-info for ${plan.id}`)
  }
  console.log(
    `Build ${plan.id}: ${next.version} · ${next.build} (${next.contentHash.slice(0, 16)}…)`,
  )
  return next
}

/**
 * Ordered phases: bump → stamp → qualityGate? → deploy[] → verify? → git
 */
export async function runPipeline(
  options: PipelineOptions,
): Promise<PipelineResult> {
  const { cwd, config, channel } = options
  const plans = buildPlans(config, cwd)

  if (!options.stampOnly) {
    if (!options.skipGit) {
      const branch = requireCurrentBranch(cwd)
      assertChannelBranch(config, channel, branch)

      if (
        !options.dryRun &&
        isWorkingTreeDirty(cwd) &&
        !options.allowDirty
      ) {
        throw new Error(
          "Working tree is dirty. Commit or stash first, or pass --allow-dirty / --skip-git.",
        )
      }
    } else {
      const branch = getCurrentBranch(cwd)
      if (branch) {
        assertChannelBranch(config, channel, branch)
      }
    }
  }

  const resolution = resolveVersionResolution(options, plans)
  const { version, versionBumped, contentHash } = resolution
  if (
    !options.stampOnly
    && !versionBumped
    && plans.some((plan) => plan.versionGate.paths.length > 0)
  ) {
    console.log(
      `Platform version unchanged (content hash match); keeping ${version}`,
    )
  }

  const flags = options.deployFlags ?? []
  const env: NodeJS.ProcessEnv = {
    ...options.env,
    RELEASE_VERSION: version,
    RELEASE_CHANNEL: channel,
    RELEASE_VERSION_BUMPED: versionBumped ? "1" : "0",
  }

  const allSnapshots: FileSnapshot[] = []
  const stampedPaths: string[] = []
  let gitState: GitReleaseState | null = null
  const completedGit: CompletedProjectGit[] = []
  let rolledBack = false
  let lastBuild = resolution.previous.build

  const restoreOnFailure = (): void => {
    if (rolledBack) return
    rolledBack = true
    if (config.git.rollbackOnDeployFailure && allSnapshots.length > 0) {
      restoreFiles(allSnapshots)
    }
  }

  try {
    for (const plan of plans) {
      const paths = collectRollbackPaths(plan)
      stampedPaths.push(...collectStampPaths(plan.stamp, plan.root))
      if (plan.buildInfo.enabled) {
        stampedPaths.push(resolveBuildInfoPath(plan.root, plan.buildInfo.path))
      }
      allSnapshots.push(...snapshotFiles(paths))

      if (options.dryRun) {
        console.log(`[dry-run] stamp ${plan.id} → ${version}`)
        stampBuildInfoForPlan(
          plan,
          version,
          contentHash,
          plan.buildInfo.enabled
            && plan.buildInfo.incrementOn.includes("release")
            && !options.stampOnly,
          true,
        )
        continue
      }

      stampAll(plan.stamp, version, plan.root)
      const incrementBuild =
        plan.buildInfo.enabled
        && plan.buildInfo.incrementOn.includes("release")
        && !options.stampOnly
      const buildDoc = stampBuildInfoForPlan(
        plan,
        version,
        // Prefer per-project hash when that project has its own gate paths.
        plan.versionGate.paths.length > 0
          ? hashContentPaths({
            rootDir: plan.root,
            paths: plan.versionGate.paths,
            ignore: plan.versionGate.ignore,
          })
          : contentHash,
        incrementBuild,
        false,
      )
      if (buildDoc) {
        lastBuild = buildDoc.build
        console.log(
          `Stamped ${plan.id} → ${version} (build ${buildDoc.build})`,
        )
      } else {
        console.log(`Stamped ${plan.id} → ${version}`)
      }
    }

    if (options.stampOnly) {
      return {
        version,
        versionBumped: false,
        contentHash,
        build: lastBuild,
        stampedPaths,
        gitState: null,
      }
    }

    if (!options.dryRun) {
      for (const plan of plans) {
        if (plan.qualityGate) {
          console.log(`Quality gate (${plan.id}): ${plan.qualityGate}`)
          runShellCommand(plan.qualityGate, plan.root, env)
        }
      }
    }

    if (!options.skipDeploy) {
      for (const plan of plans) {
        for (const hook of plan.deploy) {
          if (!shouldRunDeploy(hook, channel, flags, versionBumped)) {
            continue
          }
          const hookCwd = hook.cwd
            ? resolveProjectRoot(plan.root, hook.cwd)
            : plan.root
          if (options.dryRun) {
            console.log(`[dry-run] deploy ${hook.id}: ${hook.command}`)
            continue
          }
          console.log(`Deploy ${hook.id}: ${hook.command}`)
          try {
            ensureNpmAuth({ cwd: hookCwd, command: hook.command, env })
            try {
              runShellCommand(hook.command, hookCwd, env)
            } catch (publishErr) {
              if (
                isNpmPublishCommand(hook.command)
                && !npmIsLoggedIn(
                  hookCwd,
                  extractNpmRegistry(hook.command),
                  env,
                )
              ) {
                ensureNpmAuth({ cwd: hookCwd, command: hook.command, env })
                runShellCommand(hook.command, hookCwd, env)
              } else {
                throw publishErr
              }
            }
          } catch (err) {
            if (plan.git.rollbackOnDeployFailure) {
              restoreOnFailure()
              console.error(
                "Restored stamp and git.extraPaths files after deploy failure.",
              )
            }
            throw err
          }
        }
      }
    }

    if (!options.dryRun) {
      for (const plan of plans) {
        if (plan.verify) {
          console.log(`Verify (${plan.id}): ${plan.verify}`)
          runShellCommand(plan.verify, plan.root, env)
        }
      }
    }

    if (!options.skipGit && !options.dryRun) {
      if (!isMultiProject(config)) {
        const plan = plans[0]!
        const branch = requireCurrentBranch(cwd)
        const tagName = resolveTemplate(plan.git.tagTemplate, version)
        gitState = createGitReleaseState(branch, version, tagName)
        const commitMsg = versionBumped
          ? resolveTemplate(plan.git.commitTemplate, version)
          : `chore: build ${lastBuild} (${version})`
        const paths = [
          ...collectStampPaths(plan.stamp, plan.root).map((p) =>
            path.relative(cwd, p) || p,
          ),
          ...plan.git.extraPaths,
          ...(plan.buildInfo.enabled ? [plan.buildInfo.path] : []),
        ]
        const head = getGitHead(cwd)

        try {
          commitRelease(commitMsg, paths, cwd, gitState)
          if (versionBumped) {
            createTag(tagName, cwd, gitState)
            pushRelease(branch, tagName, cwd, gitState, plan.git.remote)
            publishGithubReleaseIfNeeded({
              plan,
              options,
              version,
              versionBumped,
              tagName,
              state: gitState,
            })
          } else if (gitState.commitCreated) {
            pushBranch(branch, cwd, gitState, plan.git.remote)
          }
        } catch (err) {
          if (plan.git.rollbackOnDeployFailure) {
            if (
              gitState.branchPushed
              || gitState.tagPushed
              || gitState.githubReleaseCreated
            ) {
              rollbackGitRelease(gitState, head, cwd, plan.git.remote)
            } else {
              rollbackLocalGit(gitState, head, cwd)
            }
            restoreOnFailure()
          }
          throw err
        }
      } else {
        for (const plan of plans) {
          const projectBranch = requireCurrentBranch(plan.root)
          const tagName = resolveTemplate(plan.git.tagTemplate, version)
          const state = createGitReleaseState(
            projectBranch,
            version,
            tagName,
          )
          gitState = state
          const commitMsg = versionBumped
            ? resolveTemplate(plan.git.commitTemplate, version)
            : `chore: build ${lastBuild} (${version})`
          const paths = [
            ...collectStampPaths(plan.stamp, plan.root).map((p) =>
              path.relative(plan.root, p) || path.basename(p),
            ),
            ...plan.git.extraPaths,
            ...(plan.buildInfo.enabled ? [plan.buildInfo.path] : []),
          ]
          const head = getGitHead(plan.root)

          try {
            commitRelease(commitMsg, paths, plan.root, state)
            if (versionBumped) {
              createTag(tagName, plan.root, state)
              pushRelease(
                projectBranch,
                tagName,
                plan.root,
                state,
                plan.git.remote,
              )
              publishGithubReleaseIfNeeded({
                plan,
                options,
                version,
                versionBumped,
                tagName,
                state,
              })
            } else if (state.commitCreated) {
              pushBranch(projectBranch, plan.root, state, plan.git.remote)
            }
            completedGit.push({
              state,
              head,
              root: plan.root,
              remote: plan.git.remote,
            })
          } catch (err) {
            if (plan.git.rollbackOnDeployFailure) {
              if (
                state.branchPushed
                || state.tagPushed
                || state.githubReleaseCreated
              ) {
                rollbackGitRelease(state, head, plan.root, plan.git.remote)
              } else {
                rollbackLocalGit(state, head, plan.root)
              }
              rollbackCompletedProjects(completedGit, allSnapshots)
              rolledBack = true
            }
            throw err
          }
        }
      }
    }

    return {
      version,
      versionBumped,
      contentHash,
      build: lastBuild,
      stampedPaths,
      gitState,
    }
  } catch (err) {
    restoreOnFailure()
    throw err
  }
}
