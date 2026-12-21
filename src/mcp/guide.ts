/**
 * LLM-facing init checklist text and stage guidance for the MCP `init_guide` tool.
 *
 * @module
 */

/** Ordered onboarding stages returned by {@link getInitGuide}. */
export const INIT_GUIDE_STAGES = [
  "choose_root",
  "stamps",
  "version_gate",
  "deploy",
  "next_steps",
] as const

/** One stage in the MCP init guide. */
export type InitGuideStage = (typeof INIT_GUIDE_STAGES)[number]

const GUIDE: Record<InitGuideStage, { ask: string; nextTools: string[] }> = {
  choose_root: {
    ask: "Confirm which project folder to configure (default: workspace cwd). Call inspect_project on that root before recommending stamps or deploy hooks.",
    nextTools: ["inspect_project"],
  },
  stamps: {
    ask: "Review stampOptions from inspect_project with the user. Prefer detected package.json / version JSON / Expo app.json / src/version.ts. Do not invent stamp paths that were not detected unless the user names a file.",
    nextTools: ["inspect_project", "suggest_config"],
  },
  version_gate: {
    ask: "Ask whether they want build-info.json + content-hash gating. If yes, use versionGatePaths from inspect_project (src, packages, app, lib) and ignore tests/docs.",
    nextTools: ["suggest_config"],
  },
  deploy: {
    ask: "Offer deploy choices: none, npm publish (versionBumped), Pulumi up/destroy when inspect_project.pulumiProjects is non-empty, or a custom command. Pulumi can be combined with npm publish. Destroy hooks are gated on --destroy. Prefer detected Pulumi projects over a generic deploy script. Quality gate can use suggestedQualityGate.",
    nextTools: ["suggest_config", "validate_config"],
  },
  next_steps: {
    ask: "validate_config the proposal, then write_config (dryRun first if unsure; force only with user consent when a config already exists). After writing, suggest release-kit status and a dry-run release.",
    nextTools: ["validate_config", "write_config", "get_release_status"],
  },
}

/**
 * Return LLM instructions for one init stage, or an overview when `stage` is omitted.
 *
 * Used by the MCP `init_guide` tool so an agent can walk a user through
 * inspect → suggest → validate → write without inventing the flow.
 *
 * @param stage - Optional stage id; omit for the ordered overview checklist
 * @returns Stage label, full checklist, human/LLM instruction, and next MCP tools
 */
export function getInitGuide(stage?: InitGuideStage): {
  stage: InitGuideStage | "overview"
  checklist: InitGuideStage[]
  instruction: string
  nextTools: string[]
} {
  if (!stage) {
    return {
      stage: "overview",
      checklist: [...INIT_GUIDE_STAGES],
      instruction: [
        "Walk the user through release-kit onboarding in order:",
        INIT_GUIDE_STAGES.map((s, i) => `${i + 1}. ${s}`).join("\n"),
        "Call init_guide with a stage for detailed prompts. Prefer inspect_project before suggest_config. Never overwrite configs without explicit force consent.",
      ].join("\n"),
      nextTools: ["inspect_project", "init_guide"],
    }
  }

  const entry = GUIDE[stage]
  return {
    stage,
    checklist: [...INIT_GUIDE_STAGES],
    instruction: entry.ask,
    nextTools: entry.nextTools,
  }
}

/**
 * Markdown resource body for `release-kit://init-checklist`.
 * Mirrors the ordered stages in {@link INIT_GUIDE_STAGES}.
 */
export const INIT_CHECKLIST_TEXT = `# release-kit init checklist

1. choose_root — confirm project folder
2. stamps — pick version files to stamp
3. version_gate — optional build-info + content hash paths
4. deploy — none / npm publish / Pulumi up+destroy / custom (+ optional quality gate)
5. next_steps — validate, write releasekit.config.json, status + dry-run release

Use MCP tools: inspect_project → suggest_config → validate_config → write_config.
`

/**
 * Markdown resource body for `release-kit://schema`.
 * Short field map for LLMs (not the full Zod schema).
 */
export const CONFIG_SCHEMA_SUMMARY = `# releasekit.config.json fields

- versionStyle.padPatch / versionStyle.prerelease
- stamp[]: packageJson | tsConst | versionJson | expoAppJson | textReplace
- channels: prod/dev branch + prerelease policy (beta only off main/master)
- prompts.confirmNonMainDev / prompts.confirmProdReuse (default true)
- buildInfo: enabled, path, incrementOn
- versionGate: paths[], ignore[]
- deploy[]: id, command, cwd?, when.flag | when.channel | when.versionBumped
- qualityGate / verify: shell commands
- git: commitTemplate, tagTemplate, rollbackOnDeployFailure, extraPaths, remote
- projects[] / stacks[]: multi-project (advanced; init scaffolds single-project)

Preferred filename: releasekit.config.json (alternate: release-kit.config.json).
`
