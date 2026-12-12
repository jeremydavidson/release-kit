/**
 * Cross-shell prompt formatting and rc-file installation.
 *
 * @module
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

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
  type ReleaseStatus,
  type ReleaseStatusOptions,
} from "./git.js"

export type PromptFormat = "auto" | "ansi" | "zsh" | "plain"
export type PromptShell = "zsh" | "bash" | "fish" | "tcsh" | "csh" | "powershell"

export type PromptInstallOptions = {
  shell?: PromptShell
  path?: string
  force?: boolean
}

export type PromptInstallResult = {
  path: string
  shell: PromptShell
  installed: boolean
  snippet: string
}

const START_MARKER = "# >>> release-kit prompt >>>"
const END_MARKER = "# <<< release-kit prompt <<<"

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

function projectRootFor(configDir: string, project: ProjectConfig): string {
  return path.isAbsolute(project.cwd)
    ? project.cwd
    : path.join(configDir, project.cwd)
}

/**
 * Resolve prompt status using the same single- and multi-project rules as CLI status.
 */
export async function resolvePromptStatus(cwd: string): Promise<ReleaseStatus> {
  try {
    const { config, path: configPath } = await loadReleaseConfig(cwd)
    if (!configPath) {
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
        getReleaseStatus(projectRootFor(configDir, project), statusOptionsFor(config, project)),
      )
      return statuses.length === 1 ? statuses[0]! : aggregateReleaseStatuses(statuses)
    }
    return getReleaseStatus(cwd, statusOptionsFor(config))
  } catch {
    return getReleaseStatus(cwd)
  }
}

/** Format a release status as a prompt badge, or an empty string when irrelevant. */
export function formatPromptStatus(
  status: ReleaseStatus,
  format: PromptFormat = "auto",
  shell = process.env.SHELL,
): string {
  const line = formatStatusLine(status)
  if (line === "no-release") {
    return ""
  }
  const resolved =
    format === "auto"
      ? shell?.endsWith("zsh")
        ? "zsh"
        : "ansi"
      : format
  const badge = `[${line}]`
  if (resolved === "plain") {
    return badge
  }
  if (resolved === "zsh") {
    return line.startsWith("need-rel")
      ? `%F{214}${badge}%f`
      : `%F{108}${badge}%f`
  }
  const color = line.startsWith("need-rel") ? "\u001b[33m" : "\u001b[92m"
  return `${color}${badge}\u001b[0m`
}

/** Return the shell rc path used by `prompt install`. */
export function promptRcPath(
  shell: PromptShell,
  home = os.homedir(),
): string {
  switch (shell) {
    case "zsh":
      return path.join(home, ".zshrc")
    case "bash":
      return path.join(home, ".bashrc")
    case "fish":
      return path.join(home, ".config", "fish", "config.fish")
    case "tcsh":
      return path.join(home, ".tcshrc")
    case "csh":
      return path.join(home, ".cshrc")
    case "powershell":
      return process.env.PSModulePath
        ? path.join(home, "Documents", "PowerShell", "Microsoft.PowerShell_profile.ps1")
        : path.join(home, ".config", "powershell", "Microsoft.PowerShell_profile.ps1")
  }
}

/** Infer the interactive shell from `$SHELL` or PowerShell environment markers. */
export function detectPromptShell(
  shell = process.env.SHELL,
  powershell = Boolean(process.env.PSModulePath),
): PromptShell {
  if (powershell) {
    return "powershell"
  }
  const name = path.basename(shell ?? "sh")
  if (name === "zsh") return "zsh"
  if (name === "bash") return "bash"
  if (name === "fish") return "fish"
  if (name === "tcsh") return "tcsh"
  if (name === "csh") return "csh"
  return "bash"
}

function promptSnippetBody(shell: PromptShell): string {
  switch (shell) {
    case "zsh":
      return [
        "setopt prompt_subst",
        "RPROMPT='$(release-kit prompt --format zsh 2>/dev/null)'",
      ].join("\n")
    case "bash":
      return [
        "_release_kit_prompt() { local b; b=$(release-kit prompt --format ansi 2>/dev/null); PS1=\"${b:+$b }${_release_kit_base_ps1}\"; }",
        "_release_kit_base_ps1=${PS1-}",
        "PROMPT_COMMAND=\"_release_kit_prompt${PROMPT_COMMAND:+;${PROMPT_COMMAND}}\"",
      ].join("\n")
    case "fish":
      return "function fish_right_prompt; release-kit prompt --format ansi 2>/dev/null; end"
    case "tcsh":
    case "csh":
      return 'set prompt = "%~ [`release-kit prompt --format ansi`]%# "'
    case "powershell":
      return [
        "function prompt {",
        "  $b = & release-kit prompt --format ansi 2>$null",
        "  if ($b) { Write-Host -NoNewline \"$b \" }",
        "  \"PS $($executionContext.SessionState.Path.CurrentLocation)> \"",
        "}",
      ].join("\n")
  }
}

/** Return the managed rc-file block for a shell. */
export function promptSnippet(shell: PromptShell): string {
  return `${START_MARKER}\n${promptSnippetBody(shell)}\n${END_MARKER}\n`
}

/** Install or replace the managed prompt block in a shell rc file. */
export function installPrompt(
  options: PromptInstallOptions = {},
  home = os.homedir(),
): PromptInstallResult {
  const shell = options.shell ?? detectPromptShell()
  const rcPath = path.resolve(options.path ?? promptRcPath(shell, home))
  const snippet = promptSnippet(shell)
  const existing = existsSync(rcPath) ? readFileSync(rcPath, "utf8") : ""
  const block = new RegExp(
    `${START_MARKER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${END_MARKER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n?`,
  )
  if (block.test(existing) && !options.force) {
    return { path: rcPath, shell, installed: false, snippet }
  }
  const next = block.test(existing)
    ? existing.replace(block, snippet)
    : `${existing.replace(/\s*$/, "")}\n\n${snippet}`
  mkdirSync(path.dirname(rcPath), { recursive: true })
  writeFileSync(rcPath, next, "utf8")
  return { path: rcPath, shell, installed: true, snippet }
}

/** Marker names exported for tests and integrations that inspect managed blocks. */
export const PROMPT_MARKERS = {
  start: START_MARKER,
  end: END_MARKER,
} as const
