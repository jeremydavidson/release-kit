/**
 * MCP tool handlers for inspect, suggest, validate, write, status, and guide.
 *
 * @module
 */

import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

import {
  parseReleaseConfig,
  type ReleaseConfigInput,
} from "../config.js"
import {
  aggregateReleaseStatuses,
  getReleaseStatus,
  isWorkingTreeDirty,
} from "../git.js"
import {
  buildInitConfig,
  defaultStampsFromHints,
  writeReleasekitConfig,
  type InitAnswers,
  type InitDeployChoice,
} from "../init.js"
import { inspectProject, resolveWithinRoot } from "../inspect.js"
import {
  getInitGuide,
  type InitGuideStage,
} from "./guide.js"

/** Optional overrides for the MCP `suggest_config` tool. */
export type SuggestConfigInput = {
  root?: string
  padPatch?: boolean
  enableBuildInfo?: boolean
  qualityGate?: string
  versionGatePaths?: string[]
  stamps?: InitAnswers["stamps"]
  deploy?: InitDeployChoice
}

/**
 * MCP success payload: JSON text content plus structuredContent for clients.
 *
 * @internal
 */
function jsonResult(data: unknown): {
  content: [{ type: "text"; text: string }]
  structuredContent: Record<string, unknown>
} {
  const structuredContent = data as Record<string, unknown>
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent,
  }
}

/**
 * MCP error payload (`isError: true`) with a plain-text message.
 *
 * @internal
 */
function errorResult(err: unknown): {
  content: [{ type: "text"; text: string }]
  isError: true
} {
  const message = err instanceof Error ? err.message : String(err)
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  }
}

/**
 * MCP `inspect_project`: detect stamps, monorepo layout, scripts, package manager.
 */
export function handleInspectProject(input: { root?: string } = {}) {
  try {
    const root = path.resolve(input.root ?? process.cwd())
    const inspection = inspectProject(root)
    return jsonResult(inspection)
  } catch (err) {
    return errorResult(err)
  }
}

/**
 * MCP `suggest_config`: propose a `releasekit.config.json` from inspection + answers.
 */
export function handleSuggestConfig(input: SuggestConfigInput = {}) {
  try {
    const root = path.resolve(input.root ?? process.cwd())
    const inspection = inspectProject(root)
    const deploy: InitDeployChoice =
      input.deploy
      ?? (inspection.suggestedDeployCommand
        ? {
            kind: "custom",
            id: "deploy",
            command: inspection.suggestedDeployCommand,
          }
        : { kind: "none" })

    const answers: InitAnswers = {
      root,
      stamps: input.stamps ?? defaultStampsFromHints(inspection),
      padPatch: input.padPatch ?? false,
      enableBuildInfo: input.enableBuildInfo ?? false,
      deploy,
      qualityGate: input.qualityGate ?? inspection.suggestedQualityGate,
      versionGatePaths:
        input.versionGatePaths ?? inspection.versionGatePaths,
    }

    const config = buildInitConfig(answers)
    const rationale: string[] = [
      `Root: ${root}`,
      `Stamps: ${answers.stamps.map((s) => `${s.type}:${"path" in s ? s.path : "?"}`).join(", ")}`,
      answers.enableBuildInfo
        ? `Build-info gating on: ${(answers.versionGatePaths ?? []).join(", ") || "src"}`
        : "Build-info gating off",
      `Deploy: ${answers.deploy.kind}`,
      answers.qualityGate
        ? `Quality gate: ${answers.qualityGate}`
        : "No quality gate",
      inspection.packageManager
        ? `Package manager: ${inspection.packageManager}`
        : "Package manager unknown",
      inspection.monorepo.kind !== "none"
        ? `Monorepo: ${inspection.monorepo.kind} (${inspection.monorepo.packageDirs.join(", ") || "no package dirs"})`
        : "Single package",
    ]

    return jsonResult({ config, rationale, inspection })
  } catch (err) {
    return errorResult(err)
  }
}

/**
 * MCP `validate_config`: Zod-parse inline JSON or a file under the project root.
 * Returns `{ ok: true, config }` or `{ ok: false, issues }` (not `isError`).
 */
export function handleValidateConfig(input: {
  config?: unknown
  path?: string
  root?: string
}) {
  try {
    let raw: unknown = input.config
    if (raw === undefined) {
      if (!input.path) {
        throw new Error("Provide config JSON or path")
      }
      const root = path.resolve(input.root ?? process.cwd())
      const filePath = resolveWithinRoot(root, input.path)
      if (!existsSync(filePath)) {
        throw new Error(`Config file not found: ${filePath}`)
      }
      raw = JSON.parse(readFileSync(filePath, "utf8"))
    }

    const config = parseReleaseConfig(raw)
    return jsonResult({ ok: true, config })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return jsonResult({
      ok: false,
      issues: [message],
    })
  }
}

/**
 * MCP `write_config`: write `releasekit.config.json` (requires `force` to overwrite).
 * Paths are confined to the project root; does not run release or publish.
 */
export function handleWriteConfig(input: {
  root?: string
  config: unknown
  force?: boolean
  dryRun?: boolean
}) {
  try {
    const root = path.resolve(input.root ?? process.cwd())
    const config = parseReleaseConfig(input.config) as ReleaseConfigInput
    const result = writeReleasekitConfig(root, config, {
      force: Boolean(input.force),
      dryRun: Boolean(input.dryRun),
    })
    return jsonResult(result)
  } catch (err) {
    return errorResult(err)
  }
}

/**
 * MCP `get_release_status`: deploy readiness (`need-rel` / `in-sync`) for the project.
 */
export async function handleGetReleaseStatus(input: { root?: string } = {}) {
  try {
    const root = path.resolve(input.root ?? process.cwd())
    const { loadReleaseConfig, isMultiProject, resolveProjects } =
      await import("../config.js")
    const { formatStatusLine } = await import("../git.js")
    const { config, path: configPath } = await loadReleaseConfig(root)
    if (!configPath) {
      const status = getReleaseStatus(root)
      return jsonResult({
        mode: "no-config",
        configPath: null,
        dirty: isWorkingTreeDirty(root),
        status,
        line: formatStatusLine(status),
      })
    }

    const configDir = path.dirname(configPath)
    if (isMultiProject(config)) {
      const projects = resolveProjects(config)
      const statuses = projects.map((project) => {
        const projectRoot = path.isAbsolute(project.cwd)
          ? project.cwd
          : path.join(configDir, project.cwd)
        return getReleaseStatus(projectRoot, {
          buildInfoEnabled:
            project.buildInfo?.enabled ?? config.buildInfo.enabled,
          buildInfoPath: project.buildInfo?.path ?? config.buildInfo.path,
          versionGate: {
            paths: project.versionGate?.paths ?? config.versionGate.paths,
            ignore: project.versionGate?.ignore ?? config.versionGate.ignore,
          },
        })
      })
      const aggregate = aggregateReleaseStatuses(statuses)
      return jsonResult({
        mode: "multi",
        configPath,
        dirty: isWorkingTreeDirty(root),
        aggregate,
        statuses,
        line: formatStatusLine(aggregate),
      })
    }

    const status = getReleaseStatus(root, {
      buildInfoEnabled: config.buildInfo.enabled,
      buildInfoPath: config.buildInfo.path,
      versionGate: config.versionGate,
    })
    return jsonResult({
      mode: "single",
      configPath,
      dirty: isWorkingTreeDirty(root),
      status,
      line: formatStatusLine(status),
    })
  } catch (err) {
    return errorResult(err)
  }
}

/**
 * MCP `init_guide`: stage-by-stage LLM instructions (see {@link getInitGuide}).
 */
export function handleInitGuide(input: { stage?: InitGuideStage } = {}) {
  try {
    return jsonResult(getInitGuide(input.stage))
  } catch (err) {
    return errorResult(err)
  }
}
