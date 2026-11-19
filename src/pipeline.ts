import path from "node:path"

import {
  asStampTargets,
  channelAllowsBranch,
  channelUsesPrerelease,
  isMultiProject,
  resolveProjects,
  type DeployHook,
  type ReleaseConfig,
} from "./config.js"
import {
  commitRelease,
  createGitReleaseState,
  createTag,
  getCurrentBranch,
  getGitHead,
  isWorkingTreeDirty,
  pushRelease,
  requireCurrentBranch,
  resolveTemplate,
  rollbackGitRelease,
  rollbackLocalGit,
  runShellCommand,
  type GitReleaseState,
} from "./git.js"
import {
  computeNextVersion,
  isStableReleaseBranch,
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

export type PipelineOptions = {
  cwd: string
  config: ReleaseConfig
  bump: ReleaseBump
  channel: string
  /** Stamp without bumping (sync / stamp-only). */
  stampOnly?: boolean
  /** Explicit version override (skips bump computation). */
  version?: string
  /** Active CLI deploy flags, e.g. ["aws", "vercel"]. */
  deployFlags?: string[]
  skipGit?: boolean
  skipDeploy?: boolean
  dryRun?: boolean
  /** Allow release with a dirty worktree (still never uses reset --hard). */
  allowDirty?: boolean
  /** Env vars passed to deploy/quality/verify commands (e.g. RELEASE_VERSION). */
  env?: NodeJS.ProcessEnv
}

export type PipelineResult = {
  version: string
  stampedPaths: string[]
  gitState: GitReleaseState | null
}

type CompletedProjectGit = {
  state: GitReleaseState
  head: string | null
  root: string
  remote: string
}

function shouldRunDeploy(
  hook: DeployHook,
  channel: string,
  flags: string[],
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
  return true
}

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

function resolveProjectRoot(workspaceRoot: string, projectCwd: string): string {
  return path.isAbsolute(projectCwd)
    ? projectCwd
    : path.join(workspaceRoot, projectCwd)
}

type ProjectRunPlan = {
  id: string
  root: string
  stamp: StampTarget[]
  deploy: DeployHook[]
  qualityGate?: string
  verify?: string
  git: ReleaseConfig["git"]
}

/**
 * Absolute paths releasekit may mutate for a project and must restore on failure.
 *
 * Includes stamp targets plus `git.extraPaths` (quality gates often rewrite
 * those after stamp — e.g. dependency ranges, lockfiles, compatibility docs).
 */
export function collectRollbackPaths(plan: ProjectRunPlan): string[] {
  const stampPaths = collectStampPaths(plan.stamp, plan.root)
  const extraPaths = (plan.git.extraPaths ?? []).map((relative) =>
    path.isAbsolute(relative) ? relative : path.join(plan.root, relative),
  )
  return [...new Set([...stampPaths, ...extraPaths])]
}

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
  }))
}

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

  const channelCfg = config.channels[channel]
  const requiresStable =
    channelCfg?.prerelease === false ||
    channel === "prod" ||
    channel === "naje"
  if (requiresStable && channelCfg?.branch && !isStableReleaseBranch(branch)) {
    // channelAllowsBranch already checked explicit list; nothing else
  }
}

function versionSourceRoot(
  options: PipelineOptions,
  plans: ProjectRunPlan[],
): string {
  if (isMultiProject(options.config) && plans[0]) {
    return plans[0].root
  }
  return options.cwd
}

export function resolveReleaseVersion(
  options: PipelineOptions,
  plans?: ProjectRunPlan[],
): string {
  if (options.version) {
    parseVersion(options.version)
    return options.version
  }

  const resolvedPlans = plans ?? buildPlans(options.config, options.cwd)
  const sourceRoot = versionSourceRoot(options, resolvedPlans)

  if (options.stampOnly) {
    return readPackageVersion(sourceRoot, options.config.packageJsonPath)
  }

  const current = readPackageVersion(
    sourceRoot,
    options.config.packageJsonPath,
  )
  const prerelease = channelUsesPrerelease(options.config, options.channel)
  return computeNextVersion(current, options.bump, prerelease, {
    padPatch: options.config.versionStyle.padPatch,
  })
}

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

  const version = resolveReleaseVersion(options, plans)
  const flags = options.deployFlags ?? []
  const env: NodeJS.ProcessEnv = {
    ...options.env,
    RELEASE_VERSION: version,
    RELEASE_CHANNEL: channel,
  }

  const allSnapshots: FileSnapshot[] = []
  const stampedPaths: string[] = []
  let gitState: GitReleaseState | null = null
  const completedGit: CompletedProjectGit[] = []
  let rolledBack = false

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
      allSnapshots.push(...snapshotFiles(paths))

      if (options.dryRun) {
        console.log(`[dry-run] stamp ${plan.id} → ${version}`)
        continue
      }

      stampAll(plan.stamp, version, plan.root)
      console.log(`Stamped ${plan.id} → ${version}`)
    }

    if (options.stampOnly) {
      return { version, stampedPaths, gitState: null }
    }

    if (!options.dryRun) {
      for (const plan of plans) {
        if (plan.qualityGate) {
          console.log(`Quality gate (${plan.id}): ${plan.qualityGate}`)
          runShellCommand(plan.qualityGate, plan.root, env)
        }
      }
    }

    if (!options.skipDeploy && !options.dryRun) {
      for (const plan of plans) {
        for (const hook of plan.deploy) {
          if (!shouldRunDeploy(hook, channel, flags)) {
            continue
          }
          const hookCwd = hook.cwd
            ? resolveProjectRoot(plan.root, hook.cwd)
            : plan.root
          console.log(`Deploy ${hook.id}: ${hook.command}`)
          try {
            runShellCommand(hook.command, hookCwd, env)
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
        const commitMsg = resolveTemplate(plan.git.commitTemplate, version)
        const paths = [
          ...collectStampPaths(plan.stamp, plan.root).map((p) =>
            path.relative(cwd, p) || p,
          ),
          ...plan.git.extraPaths,
        ]
        const head = getGitHead(cwd)

        try {
          commitRelease(commitMsg, paths, cwd, gitState)
          createTag(tagName, cwd, gitState)
          pushRelease(branch, tagName, cwd, gitState, plan.git.remote)
        } catch (err) {
          if (plan.git.rollbackOnDeployFailure) {
            if (gitState.branchPushed || gitState.tagPushed) {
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
          const commitMsg = resolveTemplate(plan.git.commitTemplate, version)
          const paths = [
            ...collectStampPaths(plan.stamp, plan.root).map((p) =>
              path.relative(plan.root, p) || path.basename(p),
            ),
            ...plan.git.extraPaths,
          ]
          const head = getGitHead(plan.root)

          try {
            commitRelease(commitMsg, paths, plan.root, state)
            createTag(tagName, plan.root, state)
            pushRelease(
              projectBranch,
              tagName,
              plan.root,
              state,
              plan.git.remote,
            )
            completedGit.push({
              state,
              head,
              root: plan.root,
              remote: plan.git.remote,
            })
          } catch (err) {
            if (plan.git.rollbackOnDeployFailure) {
              if (state.branchPushed || state.tagPushed) {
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

    return { version, stampedPaths, gitState }
  } catch (err) {
    restoreOnFailure()
    throw err
  }
}
