import * as p from "@clack/prompts"
import { Command } from "commander"
import pc from "picocolors"
import { createRequire } from "node:module"
import path from "node:path"
import { createInterface } from "node:readline"

import {
  isMultiProject,
  loadReleaseConfig,
  resolveProjects,
  type ProjectConfig,
  type ReleaseConfig,
  type VersionGateConfig,
} from "./config.js"
import {
  aggregateReleaseStatuses,
  formatStatusLine,
  getReleaseStatus,
  isWorkingTreeDirty,
  requireCurrentBranch,
  type ReleaseStatus,
  type ReleaseStatusOptions,
} from "./git.js"
import { runPipeline } from "./pipeline.js"
import {
  isStableReleaseBranch,
  releaseTypeFromChoice,
  type ReleaseBump,
} from "./semver.js"

const require = createRequire(import.meta.url)
const packageJson = require("../package.json") as { version: string }

async function promptBump(yes: boolean): Promise<ReleaseBump> {
  if (yes) {
    return "patch"
  }

  if (process.stdin.isTTY) {
    const choice = await p.select({
      message: "Select release type",
      options: [
        { value: "patch", label: "Patch (x.y.z+1)" },
        { value: "minor", label: "Minor (x.y+1.0)" },
        { value: "major", label: "Major (x+1.0.0)" },
      ],
      initialValue: "patch",
    })
    if (p.isCancel(choice)) {
      p.cancel("Cancelled.")
      process.exit(0)
    }
    return choice as ReleaseBump
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await new Promise<string>((resolve) => {
    rl.question("Choice (1-3) [1]: ", resolve)
  })
  rl.close()
  const bump = releaseTypeFromChoice(answer.trim())
  if (!bump) {
    throw new Error("Invalid choice")
  }
  return bump
}

async function confirmRelease(
  version: string,
  yes: boolean,
): Promise<boolean> {
  if (yes) return true
  if (process.stdin.isTTY) {
    const ok = await p.confirm({
      message: `Confirm release ${version}?`,
      initialValue: true,
    })
    if (p.isCancel(ok)) {
      p.cancel("Cancelled.")
      process.exit(0)
    }
    return Boolean(ok)
  }
  return true
}

function collectDeployFlags(argv: string[]): string[] {
  const flags: string[] = []
  for (const arg of argv) {
    if (arg.startsWith("--") && arg !== "--yes" && arg !== "--help") {
      const name = arg.slice(2)
      if (
        ![
          "config",
          "channel",
          "bump",
          "skip-git",
          "skip-deploy",
          "dry-run",
          "stamp-only",
          "allow-dirty",
          "force-bump",
          "version",
          "cwd",
          "json",
          "yes",
          "increment",
          "write",
          "project",
        ].includes(name) &&
        !name.includes("=")
      ) {
        flags.push(name)
      }
    }
  }
  return flags
}

async function cmdRelease(opts: {
  config?: string
  channel?: string
  bump?: string
  yes?: boolean
  skipGit?: boolean
  skipDeploy?: boolean
  dryRun?: boolean
  allowDirty?: boolean
  forceBump?: boolean
  cwd?: string
  version?: string
}): Promise<void> {
  const cwd = opts.cwd ?? process.cwd()
  const { config, path: configPath } = await loadReleaseConfig(cwd, opts.config)
  const branch = requireCurrentBranch(cwd)

  let channel = opts.channel
  if (!channel) {
    channel = isStableReleaseBranch(branch) ? "prod" : "dev"
  }

  if (isWorkingTreeDirty(cwd) && !opts.allowDirty && !opts.skipGit) {
    console.warn(
      pc.yellow(
        "⚠️  Working tree has uncommitted changes. Release will refuse unless you pass --allow-dirty or --skip-git.",
      ),
    )
  }

  p.intro(pc.bgCyan(pc.black(" release-kit ")))
  if (configPath) {
    console.log(pc.dim(`Config: ${configPath}`))
  } else {
    console.log(
      pc.dim("Config: defaults (no release-kit.config.json / release.config.* found)"),
    )
  }
  console.log(`Branch: ${branch}`)
  console.log(`Channel: ${channel}`)

  // Explicit --version (parent peer/adopt / gate-aware plan) skips the bump prompt.
  const bump: ReleaseBump =
    opts.bump === "patch" || opts.bump === "minor" || opts.bump === "major"
      ? opts.bump
      : opts.version
        ? "patch"
        : await promptBump(Boolean(opts.yes))

  const deployFlags = collectDeployFlags(process.argv.slice(2))

  const { resolveVersionResolution } = await import("./pipeline.js")
  const resolution = resolveVersionResolution({
    cwd,
    config,
    bump,
    channel,
    version: opts.version,
    forceBump: opts.forceBump,
  })

  if (resolution.versionBumped) {
    console.log(`Next version: ${pc.bold(resolution.version)}`)
  } else {
    console.log(
      `Platform version unchanged: ${pc.bold(resolution.version)} (build will increment)`,
    )
  }
  const ok = await confirmRelease(resolution.version, Boolean(opts.yes))
  if (!ok) {
    p.cancel("Release cancelled.")
    process.exit(0)
  }

  const result = await runPipeline({
    cwd,
    config,
    bump,
    channel,
    version: opts.version,
    forceBump: opts.forceBump,
    deployFlags,
    skipGit: opts.skipGit,
    skipDeploy: opts.skipDeploy,
    dryRun: opts.dryRun,
    allowDirty: opts.allowDirty,
  })

  if (result.versionBumped) {
    p.outro(pc.green(`Released ${result.version} (build ${result.build})`))
  } else {
    p.outro(
      pc.green(
        `Build ${result.build} at ${result.version} (no platform tag)`,
      ),
    )
  }
}

async function cmdBuild(opts: {
  config?: string
  cwd?: string
  increment?: boolean
  write?: boolean
  dryRun?: boolean
  json?: boolean
  project?: string
}): Promise<void> {
  const cwd = opts.cwd ?? process.cwd()
  const { config, path: configPath } = await loadReleaseConfig(cwd, opts.config)
  const { hashContentPaths } = await import("./content-hash.js")
  const {
    readBuildInfo,
    resolveBuildInfoPath,
    writeBuildInfo,
    nextBuildInfo,
  } = await import("./build-info.js")
  const { readPackageVersion } = await import("./stamp.js")
  const { getGitHead } = await import("./git.js")
  const { incrementBuildInfo } = await import("./pipeline.js")
  const { resolveProjects, isMultiProject } = await import("./config.js")

  if (opts.increment) {
    const doc = incrementBuildInfo({
      cwd,
      config,
      dryRun: opts.dryRun,
      projectId: opts.project,
    })
    if (opts.json) {
      console.log(JSON.stringify(doc, null, 2))
    }
    return
  }

  const projects = isMultiProject(config) ? resolveProjects(config) : null
  const project = opts.project
    ? projects?.find((entry) => entry.id === opts.project)
    : null
  if (opts.project && !project) {
    throw new Error(`Unknown project id: ${opts.project}`)
  }
  const root = project
    ? path.join(cwd, project.cwd)
    : cwd
  const buildInfoCfg = {
    ...config.buildInfo,
    ...(project?.buildInfo ?? {}),
  }
  const versionGate = {
    ...config.versionGate,
    ...(project?.versionGate ?? {}),
  }
  const packageJsonPath = project ? "package.json" : config.packageJsonPath
  const version = readPackageVersion(root, packageJsonPath)
  const contentHash =
    versionGate.paths.length > 0
      ? hashContentPaths({
        rootDir: root,
        paths: versionGate.paths,
        ignore: versionGate.ignore,
      })
      : ""
  const filePath = resolveBuildInfoPath(root, buildInfoCfg.path)
  const previous = readBuildInfo(filePath, version)
  const head = getGitHead(root)
  const document = nextBuildInfo({
    previous,
    version,
    contentHash: contentHash || previous.contentHash,
    gitSha: head ? head.slice(0, 7) : "",
    incrementBuild: false,
  })

  if (configPath && !opts.json) {
    console.log(pc.dim(`Config: ${configPath}`))
  }
  if (opts.write && !opts.dryRun) {
    if (!buildInfoCfg.enabled) {
      throw new Error("buildInfo.enabled is false; enable it before --write")
    }
    writeBuildInfo(filePath, document)
  }
  if (opts.json) {
    console.log(JSON.stringify(document, null, 2))
  } else {
    console.log(
      `version=${document.version} build=${document.build} hash=${document.contentHash || "(none)"}`,
    )
  }
}

async function cmdSync(opts: {
  config?: string
  cwd?: string
  version?: string
}): Promise<void> {
  const cwd = opts.cwd ?? process.cwd()
  const { config, path: configPath } = await loadReleaseConfig(cwd, opts.config)

  p.intro(pc.bgCyan(pc.black(" release-kit sync ")))
  if (configPath) {
    console.log(pc.dim(`Config: ${configPath}`))
  }

  const result = await runPipeline({
    cwd,
    config,
    bump: "patch",
    channel: "prod",
    stampOnly: true,
    version: opts.version,
    skipGit: true,
    skipDeploy: true,
  })

  p.outro(pc.green(`Stamped ${result.version}`))
}

function statusOptionsFor(
  config: ReleaseConfig,
  project?: ProjectConfig,
): ReleaseStatusOptions {
  const buildInfo = {
    enabled: project?.buildInfo?.enabled ?? config.buildInfo.enabled,
    path: project?.buildInfo?.path ?? config.buildInfo.path,
  }
  const versionGate: VersionGateConfig = {
    paths: project?.versionGate?.paths ?? config.versionGate.paths,
    ignore: project?.versionGate?.ignore ?? config.versionGate.ignore,
  }
  return {
    buildInfoEnabled: buildInfo.enabled,
    buildInfoPath: buildInfo.path,
    versionGate,
  }
}

function projectRootFor(
  configDir: string,
  project: ProjectConfig,
): string {
  return path.isAbsolute(project.cwd)
    ? project.cwd
    : path.join(configDir, project.cwd)
}

async function resolveConfiguredStatus(cwd: string): Promise<ReleaseStatus> {
  try {
    const { config, path: configPath } = await loadReleaseConfig(cwd)
    if (!configPath) {
      // No release-kit config in parents — fall back to commits-since-tag.
      return getReleaseStatus(cwd)
    }
    const configDir = path.dirname(configPath)
    if (isMultiProject(config)) {
      const projects = resolveProjects(config)
      const matched = projects.filter((project) => {
        const root = projectRootFor(configDir, project)
        return cwd === root || cwd.startsWith(`${root}${path.sep}`)
      })
      const targets = matched.length > 0 ? matched : projects
      const statuses = targets.map((project) =>
        getReleaseStatus(
          projectRootFor(configDir, project),
          statusOptionsFor(config, project),
        ),
      )
      return statuses.length === 1
        ? statuses[0]!
        : aggregateReleaseStatuses(statuses)
    }
    return getReleaseStatus(cwd, statusOptionsFor(config))
  } catch {
    return getReleaseStatus(cwd)
  }
}

async function cmdStatus(opts: {
  cwd?: string
  json?: boolean
}): Promise<void> {
  const cwd = path.resolve(opts.cwd ?? process.cwd())
  const status = await resolveConfiguredStatus(cwd)
  if (opts.json) {
    console.log(JSON.stringify(status, null, 2))
    return
  }
  // Single-line for zsh RPROMPT / scripting
  console.log(formatStatusLine(status))
}

const program = new Command()

program
  .name("release-kit")
  .description(
    "Unified local release toolkit: bump, stamp, deploy hooks, git tag/push",
  )
  // Keep toolkit version on -V only so subcommands can own `--version <semver>`.
  .version(packageJson.version, "-V, --release-kit-version")

program
  .command("release")
  .description("Bump version, stamp files, run deploy hooks, commit/tag/push")
  .option("-c, --config <path>", "Path to release.config.*")
  .option("--channel <name>", "Release channel (prod, dev, …)")
  .option("--bump <type>", "patch | minor | major")
  .option("--version <semver>", "Explicit version (skips bump)")
  .option("-y, --yes", "Non-interactive (default patch bump)")
  .option("--skip-git", "Skip commit/tag/push")
  .option("--skip-deploy", "Skip deploy hooks")
  .option("--dry-run", "Print actions without writing")
  .option("--allow-dirty", "Allow release with a dirty worktree")
  .option(
    "--force-bump",
    "Bump platform semver even when versionGate content hash matches",
  )
  .option("--cwd <dir>", "Working directory")
  .allowUnknownOption(true)
  .allowExcessArguments(true)
  .action(async (opts) => {
    try {
      await cmdRelease(opts)
    } catch (err) {
      console.error(err instanceof Error ? err.message : err)
      process.exitCode = 1
    }
  })

program
  .command("sync")
  .description("Stamp version files from current package.json (no bump/git)")
  .option("-c, --config <path>", "Path to release.config.*")
  .option("--version <semver>", "Version to stamp (default: package.json)")
  .option("--cwd <dir>", "Working directory")
  .action(async (opts) => {
    try {
      await cmdSync(opts)
    } catch (err) {
      console.error(err instanceof Error ? err.message : err)
      process.exitCode = 1
    }
  })

program
  .command("build")
  .description(
    "Compute versionGate content hash / print or increment build-info.json",
  )
  .option("-c, --config <path>", "Path to release.config.*")
  .option("--cwd <dir>", "Working directory")
  .option("--project <id>", "Multi-project project id")
  .option("--increment", "Bump build counter (deploy-only footers)")
  .option("--write", "Write build-info.json without incrementing build")
  .option("--dry-run", "Print actions without writing")
  .option("--json", "Emit JSON")
  .action(async (opts) => {
    try {
      await cmdBuild(opts)
    } catch (err) {
      console.error(err instanceof Error ? err.message : err)
      process.exitCode = 1
    }
  })

program
  .command("status")
  .description(
    "Deploy readiness for zsh prompts (commits since build-info stamp, else since tag)",
  )
  .option("--cwd <dir>", "Working directory")
  .option("--json", "Emit JSON instead of a one-line status")
  .action(async (opts) => {
    try {
      await cmdStatus(opts)
    } catch (err) {
      console.error(err instanceof Error ? err.message : err)
      process.exitCode = 1
    }
  })

program.parseAsync(process.argv)
