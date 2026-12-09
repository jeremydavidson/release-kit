---
name: release-kit init flow
overview: Add an interactive `release-kit init` command that prompts for a project folder and a small set of setup choices, auto-detects common stamp targets, and writes `releasekit.config.json` (usable via global install or `npx @crossingcontour/release-kit init`).
todos:
  - id: init-module
    content: Add src/init.ts with detect/build/write helpers
    status: completed
  - id: cli-command
    content: Wire release-kit init command + flags in src/cli.ts
    status: completed
  - id: tests
    content: Add tests/init.test.ts for detection, config shape, overwrite
    status: completed
  - id: docs
    content: Document init in cli.mdx, quickstart.mdx, README
    status: completed
  - id: verify-commit
    content: Run lint/tests and commit feature-sized chunks
    status: in_progress
isProject: false
---

# Add `release-kit init` onboarding

## Goal

Ship `release-kit init` (works the same under `npx @crossingcontour/release-kit init` once published) that:

1. Asks which project folder to configure (default: cwd)
2. Asks a few high-leverage setup questions
3. Writes `releasekit.config.json` into that folder

Scope is **single-project** configs. Multi-project / `projects[]` workspace scaffolding is out of scope for this pass.

## Prompt flow

```mermaid
flowchart TD
  startNode[init]
  folder[Project folder default cwd]
  existing{"Config already exists"}
  overwrite[Confirm overwrite or force]
  detect[Scan folder for stamp candidates]
  stamps[Confirm stamp targets]
  style[versionStyle padPatch and prerelease]
  buildInfo[Enable build-info and versionGate]
  deploy[Deploy none npm or custom]
  gate[Optional qualityGate command]
  writeNode[Write releasekit.config.json]
  nextSteps[Print next steps status dry-run]

  startNode --> folder
  folder --> existing
  existing -->|yes| overwrite
  existing -->|no| detect
  overwrite --> detect
  detect --> stamps
  stamps --> style
  style --> buildInfo
  buildInfo --> deploy
  deploy --> gate
  gate --> writeNode
  writeNode --> nextSteps
```

Concrete prompts (clack, matching existing CLI style in [`src/cli.ts`](src/cli.ts)):

1. **Project folder** text input, default `.` / cwd; resolve absolute path; must exist
2. **Overwrite** if `releasekit.config.json` or `release-kit.config.json` already exists (abort unless confirmed / `--force`)
3. **Stamp targets** multi-select seeded from filesystem detection:
   - always offer `packageJson` when `package.json` exists
   - offer `versionJson` for common paths (`public/version.json`, `version.json`, `config/version.json`)
   - offer `expoAppJson` for `app.json` / `app.config.json` with Expo markers
   - offer `tsConst` only if user selects a known file later is too heavy; skip free-form tsConst in v1 unless a simple `src/version.ts` exists
   - if nothing detected, default to `[{ type: "packageJson", path: "package.json" }]`
4. **Pad patch versions?** confirm (default false)
5. **Enable build-info + content versionGate?** confirm (default false). If yes, set `buildInfo.enabled: true` and seed `versionGate.paths` from detected dirs (`src`, `packages`, `app`, `lib`) with sensible ignores (`**/*.test.*`, `**/*.md`, `docs/**`)
6. **Deploy hook** select: `None` | `npm publish` (with `when.versionBumped: true` + npmjs registry) | `Custom command` (id + command text; optional `--flag` gate)
7. **Quality gate** optional text (empty = omit), e.g. `yarn test`

Flags:

- `--cwd <dir>` / positional folder skip the folder prompt
- `-y, --yes` accept detected defaults, no prompts (still refuses overwrite without `--force`)
- `--force` overwrite existing config
- `--dry-run` print JSON, do not write

## Implementation

New module [`src/init.ts`](src/init.ts):

- `detectInitHints(root): InitHints` (pure; filesystem only)
- `buildInitConfig(answers): ReleaseConfigInput` (pure; returns plain JSON-ready object without Zod defaults noise)
- `writeReleasekitConfig(root, config, { force })` writes pretty JSON + trailing newline to `releasekit.config.json` only (preferred name)
- Reuse `parseReleaseConfig` / schema validation before write so invalid custom commands fail fast

Wire command in [`src/cli.ts`](src/cli.ts):

```ts
program
  .command("init")
  .description("Create releasekit.config.json via interactive onboarding")
  .argument("[dir]", "Project folder to configure", ".")
  .option("-y, --yes", "Non-interactive defaults")
  .option("--force", "Overwrite existing config")
  .option("--dry-run", "Print config without writing")
  .action(...)
```

Keep prompting helpers local to init (or small shared cancel helpers) using `@clack/prompts` like `promptBump`.

Export pure helpers from [`src/index.ts`](src/index.ts) only if useful for tests; otherwise test via `src/init.ts` imports.

## Tests

Add [`tests/init.test.ts`](tests/init.test.ts):

- detects `package.json`, `public/version.json`, Expo `app.json`
- `buildInitConfig` produces valid config accepted by `parseReleaseConfig`
- write path creates `releasekit.config.json` and refuses overwrite without force
- `--yes` defaults are stable and minimal

## Docs

- [`docs/cli.mdx`](docs/cli.mdx): document `init`
- [`docs/quickstart.mdx`](docs/quickstart.mdx): lead with `npx @crossingcontour/release-kit init` (or global `release-kit init`)
- Brief README mention under install / first-time setup

## Out of scope

- Generating thin wrapper scripts or package.json script entries
- Multi-project `projects[]` scaffolding
- Editing existing configs in place (overwrite only)
- Mintlify / docs generation during init
