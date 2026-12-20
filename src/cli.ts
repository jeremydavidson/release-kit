/**
 * Commander CLI entry for `release-kit` (`release`, `sync`, `build`, `status`, `init`, `mcp`).
 *
 * @module
 */

import * as p from "@clack/prompts"
import { Command } from "commander"
import pc from "picocolors"
import { existsSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { createInterface } from "node:readline"

import {
  isMultiProject,
  loadReleaseConfig,
  projectRootFor,
  resolveProjects,
  selectMultiProjectStatusTargets,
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
import {
  buildDefaultInitAnswers,
  buildInitConfig,
  writeReleasekitConfig,
  type InitAnswers,
  type InitDeployChoice,
} from "./init.js"
import { inspectProject, type ProjectInspection } from "./inspect.js"
import { runPipeline } from "./pipeline.js"
import {
  detectPromptShell,
  formatPromptStatus,
  installPrompt,
  promptSnippet,
  resolvePromptStatus,
  type PromptFormat,
  type PromptShell,
} from "./prompt.js"
import {
  isStableReleaseBranch,
  releaseTypeFromChoice,
  type ReleaseBump,
} from "./semver.js"
import type { StampTarget } from "./stamp.js"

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

async function confirmPrompt(
  message: string,
  yes: boolean,
  enabled: boolean,
): Promise<boolean> {
  if (yes || !enabled) return true
  if (process.stdin.isTTY) {
    const ok = await p.confirm({
      message,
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

/**
 * Collect unknown `--flag` names from argv for deploy `when.flag` matching.
 *
 * @internal
 */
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
      pc.dim("Config: defaults (no releasekit.config.json / release.config.* found)"),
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
  const { isNonMainDevRelease } = await import("./config.js")
  const resolution = resolveVersionResolution({
    cwd,
    config,
    bump,
    channel,
    version: opts.version,
    forceBump: opts.forceBump,
    branch,
  })

  if (isNonMainDevRelease(branch, channel)) {
    const proceed = await confirmPrompt(
      `Confirm ${channel} release ${resolution.version} on branch ${branch}?`,
      Boolean(opts.yes),
      config.prompts.confirmNonMainDev,
    )
    if (!proceed) {
      p.cancel("Release cancelled.")
      process.exit(0)
    }
  }

  if (resolution.versionBumped) {
    console.log(`Next version: ${pc.bold(resolution.version)}`)
  } else {
    console.log(
      `Platform version unchanged: ${pc.bold(resolution.version)} (build will increment)`,
    )
  }

  if (channel === "prod" && !resolution.versionBumped && !opts.version) {
    const proceed = await confirmPrompt(
      `Version ${resolution.version} was already released. Deploy it to prod without incrementing?`,
      Boolean(opts.yes),
      config.prompts.confirmProdReuse,
    )
    if (!proceed) {
      p.cancel("Release cancelled.")
      process.exit(0)
    }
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
    branch,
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

/**
 * Map config (and optional project overlay) to {@link getReleaseStatus} options.
 *
 * @internal
 */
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

/**
 * Status for prompts/CLI: multi-project aware when a config is found.
 *
 * @internal
 */
async function resolveConfiguredStatus(cwd: string): Promise<ReleaseStatus> {
  try {
    const { config, path: configPath } = await loadReleaseConfig(cwd)
    if (!configPath) {
      // No release-kit config in parents — fall back to commits-since-tag.
      return getReleaseStatus(cwd)
    }
    const configDir = path.dirname(configPath)
    if (isMultiProject(config)) {
      const targets = selectMultiProjectStatusTargets(
        configDir,
        cwd,
        resolveProjects(config),
      )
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

async function cmdPrompt(opts: {
  action?: string
  cwd?: string
  format?: PromptFormat
  shell?: PromptShell
  path?: string
  force?: boolean
}): Promise<void> {
  const action = opts.action ?? "show"
  const shell = opts.shell ?? detectPromptShell()
  if (action === "snippet") {
    process.stdout.write(promptSnippet(shell))
    return
  }
  if (action === "install") {
    const result = installPrompt({
      shell,
      path: opts.path,
      force: opts.force,
    })
    console.log(
      result.installed
        ? `Installed ${result.shell} prompt in ${result.path}`
        : `Prompt already installed in ${result.path}`,
    )
    return
  }
  if (action !== "show") {
    throw new Error(`Unknown prompt action: ${action}`)
  }
  try {
    const status = await resolvePromptStatus(path.resolve(opts.cwd ?? process.cwd()))
    process.stdout.write(
      formatPromptStatus(status, opts.format ?? "auto", process.env.SHELL),
    )
  } catch {
    // Prompt substitution must never break an interactive shell.
  }
}

/** Exit cleanly when the user cancels a Clack prompt. @internal */
function cancelIfNeeded(value: unknown): asserts value is NonNullable<typeof value> {
  if (p.isCancel(value)) {
    p.cancel("Cancelled.")
    process.exit(0)
  }
}

/**
 * Seed interactive init answers from {@link inspectProject} suggestions.
 *
 * @internal
 */
function answersFromInspection(inspection: ProjectInspection): InitAnswers {
  const base = buildDefaultInitAnswers(inspection)
  return {
    ...base,
    qualityGate: inspection.suggestedQualityGate,
    deploy: inspection.suggestedDeployCommand
      ? {
          kind: "custom",
          id: "deploy",
          command: inspection.suggestedDeployCommand,
        }
      : { kind: "none" },
  }
}

async function promptInitAnswers(
  inspection: ProjectInspection,
  yes: boolean,
): Promise<InitAnswers> {
  if (yes) {
    return answersFromInspection(inspection)
  }

  const stampOptions =
    inspection.stampOptions.length > 0
      ? inspection.stampOptions
      : [
          {
            id: "packageJson:package.json",
            label: "package.json (npm version)",
            stamp: { type: "packageJson", path: "package.json" } as StampTarget,
            selectedByDefault: true,
          },
        ]

  const stampValues = await p.multiselect({
    message: "Which version files should release-kit stamp?",
    options: stampOptions.map((option) => ({
      value: option.id,
      label: option.label,
    })),
    initialValues: stampOptions
      .filter((option) => option.selectedByDefault)
      .map((option) => option.id),
    required: true,
  })
  cancelIfNeeded(stampValues)

  const stampById = new Map(
    stampOptions.map((option) => [option.id, option.stamp] as const),
  )
  const stamps = (stampValues as string[])
    .map((id) => stampById.get(id))
    .filter((stamp): stamp is StampTarget => Boolean(stamp))

  const padPatch = await p.confirm({
    message: "Pad patch versions (1.0.001 style)?",
    initialValue: false,
  })
  cancelIfNeeded(padPatch)

  const enableBuildInfo = await p.confirm({
    message: "Enable build-info.json and content-hash version gating?",
    initialValue: false,
  })
  cancelIfNeeded(enableBuildInfo)

  let versionGatePaths = inspection.versionGatePaths
  if (enableBuildInfo && inspection.versionGatePaths.length > 1) {
    const gateValues = await p.multiselect({
      message: "Which paths should gate platform semver bumps?",
      options: inspection.versionGatePaths.map((dir) => ({
        value: dir,
        label: dir,
      })),
      initialValues: inspection.versionGatePaths,
      required: true,
    })
    cancelIfNeeded(gateValues)
    versionGatePaths = gateValues as string[]
  }

  const deployKind = await p.select({
    message: "Add a deploy hook?",
    options: [
      { value: "none", label: "None" },
      {
        value: "npm",
        label: "npm publish (only when version bumps)",
      },
      { value: "custom", label: "Custom command" },
    ],
    initialValue: inspection.suggestedDeployCommand ? "custom" : "none",
  })
  cancelIfNeeded(deployKind)

  let deploy: InitDeployChoice = { kind: "none" }
  if (deployKind === "npm") {
    deploy = { kind: "npm" }
  } else if (deployKind === "custom") {
    const id = await p.text({
      message: "Deploy hook id",
      placeholder: "deploy",
      defaultValue: "deploy",
    })
    cancelIfNeeded(id)
    const command = await p.text({
      message: "Deploy command",
      placeholder: inspection.suggestedDeployCommand ?? "yarn deploy",
      defaultValue: inspection.suggestedDeployCommand ?? undefined,
      validate: (value) =>
        value.trim().length > 0 ? undefined : "Command is required",
    })
    cancelIfNeeded(command)
    const flag = await p.text({
      message: "Optional CLI flag gate (empty = always)",
      placeholder: "aws",
    })
    cancelIfNeeded(flag)
    deploy = {
      kind: "custom",
      id: String(id).trim() || "deploy",
      command: String(command).trim(),
      ...(String(flag).trim() ? { flag: String(flag).trim() } : {}),
    }
  }

  const qualityGate = await p.text({
    message: "Optional quality gate command (empty = skip)",
    placeholder: inspection.suggestedQualityGate ?? "yarn test",
    defaultValue: inspection.suggestedQualityGate ?? undefined,
  })
  cancelIfNeeded(qualityGate)

  return {
    root: inspection.root,
    stamps,
    padPatch: Boolean(padPatch),
    enableBuildInfo: Boolean(enableBuildInfo),
    deploy,
    qualityGate: String(qualityGate).trim() || undefined,
    versionGatePaths,
  }
}

async function cmdInit(opts: {
  dir?: string
  yes?: boolean
  force?: boolean
  dryRun?: boolean
}): Promise<void> {
  p.intro(pc.bgCyan(pc.black(" release-kit init ")))

  let root = path.resolve(opts.dir ?? process.cwd())
  if (!opts.yes) {
    const folder = await p.text({
      message: "Project folder to configure",
      placeholder: root,
      defaultValue: root,
      validate: (value) => {
        const resolved = path.resolve(value.trim() || root)
        return existsSync(resolved) && statSync(resolved).isDirectory()
          ? undefined
          : "Folder must exist"
      },
    })
    cancelIfNeeded(folder)
    root = path.resolve(String(folder).trim() || root)
  }

  const inspection = inspectProject(root)
  console.log(pc.dim(`Scanning ${inspection.root}`))
  if (inspection.packageManager) {
    console.log(pc.dim(`Package manager: ${inspection.packageManager}`))
  }
  if (inspection.monorepo.kind !== "none") {
    console.log(
      pc.dim(
        `Monorepo: ${inspection.monorepo.kind}` +
          (inspection.monorepo.packageDirs.length > 0
            ? ` (${inspection.monorepo.packageDirs.join(", ")})`
            : ""),
      ),
    )
  }

  if (inspection.existingConfigPath && !opts.force) {
    if (opts.yes) {
      throw new Error(
        `Config already exists at ${inspection.existingConfigPath}. Re-run with --force to overwrite.`,
      )
    }
    const overwrite = await p.confirm({
      message: `Overwrite existing ${path.basename(inspection.existingConfigPath)}?`,
      initialValue: false,
    })
    cancelIfNeeded(overwrite)
    if (!overwrite) {
      p.cancel("Kept existing config.")
      process.exit(0)
    }
  }

  const answers = await promptInitAnswers(inspection, Boolean(opts.yes))
  const config = buildInitConfig(answers)
  const result = writeReleasekitConfig(inspection.root, config, {
    force: Boolean(opts.force) || Boolean(inspection.existingConfigPath),
    dryRun: Boolean(opts.dryRun),
  })

  if (opts.dryRun) {
    p.log.info("Dry run — config not written")
    console.log(result.contents.trimEnd())
  } else {
    p.log.success(`Wrote ${result.path}`)
  }

  p.note(
    [
      "Next steps:",
      "  release-kit status",
      "  release-kit release --channel dev --bump patch -y --dry-run",
    ].join("\n"),
    "Ready",
  )
  p.outro("Init complete")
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

program
  .command("prompt")
  .description("Print or install a cross-shell release status prompt")
  .argument("[action]", "show | install | snippet", "show")
  .option("--cwd <dir>", "Working directory")
  .option("--format <format>", "auto | ansi | zsh | plain", "auto")
  .option("--shell <shell>", "zsh | bash | fish | tcsh | csh | powershell")
  .option("--path <file>", "Shell rc/profile path for install")
  .option("--force", "Replace an existing managed prompt block")
  .action(async (action: string, opts) => {
    try {
      await cmdPrompt({ ...opts, action })
    } catch (err) {
      console.error(err instanceof Error ? err.message : err)
      process.exitCode = 1
    }
  })

program
  .command("init")
  .description("Create releasekit.config.json via interactive onboarding")
  .argument("[dir]", "Project folder to configure", ".")
  .option("-y, --yes", "Non-interactive defaults from detected files")
  .option("--force", "Overwrite an existing release config")
  .option("--dry-run", "Print the config without writing")
  .action(async (dir: string, opts) => {
    try {
      await cmdInit({
        dir,
        yes: opts.yes,
        force: opts.force,
        dryRun: opts.dryRun,
      })
    } catch (err) {
      console.error(err instanceof Error ? err.message : err)
      process.exitCode = 1
    }
  })

program
  .command("mcp")
  .description("Run the local stdio MCP server for LLM-assisted setup")
  .action(async () => {
    try {
      const { StdioServerTransport } = await import(
        "@modelcontextprotocol/sdk/server/stdio.js"
      )
      const { createReleaseKitMcpServer } = await import("./mcp/server.js")
      const server = createReleaseKitMcpServer()
      const transport = new StdioServerTransport()
      await server.connect(transport)
    } catch (err) {
      console.error(err instanceof Error ? err.message : err)
      process.exitCode = 1
    }
  })

program.parseAsync(process.argv)
