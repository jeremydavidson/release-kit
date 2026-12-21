# release-kit

[![CI](https://github.com/jeremydavidson/release-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/jeremydavidson/release-kit/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@crossingcontour/release-kit)](https://www.npmjs.com/package/@crossingcontour/release-kit)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

Unified **local** release toolkit: bump semver, stamp version files, run deploy hooks, then commit / tag / push.

Config-driven local releases for applications, services, and multi-project
workspaces. release-kit is MIT licensed and designed as a **global PATH CLI**:
consumer repositories ship `releasekit.config.json` plus thin wrappers, not a
runtime dependency.

[Documentation](./docs/index.mdx) ·
[API reference](https://jeremydavidson.github.io/release-kit/) ·
[npm](https://www.npmjs.com/package/@crossingcontour/release-kit) ·
[Architecture](./ARCHITECTURE.md)

## Install

```bash
npm install --global @crossingcontour/release-kit
release-kit --help
```

First-time setup in a product repo:

```bash
npx @crossingcontour/release-kit init
# or, after a global install:
release-kit init
```

`init` prompts for the project folder (default cwd), detects common version
files and Pulumi projects, and writes `releasekit.config.json`. When Pulumi
projects are found, init defaults to `pulumi up` / `pulumi destroy` deploy
hooks, which can be combined with npm publish.

### MCP (LLM-assisted setup)

A local stdio MCP server introspects the repo and helps generate config:

```json
{
  "mcpServers": {
    "release-kit": {
      "command": "npx",
      "args": ["-y", "@crossingcontour/release-kit", "mcp"]
    }
  }
}
```

Bins: `release-kit mcp` or `release-kit-mcp`. See [`docs/mcp.mdx`](./docs/mcp.mdx).

### Local development

Build from a checkout, then put the `release-kit` bin on PATH with `npm link`:

```bash
cd release-kit
yarn
yarn build
npm link
# optional Yarn registration for other workflows:
yarn link
release-kit --help
```

`npm link` symlinks `release-kit` into the npm global bin directory (ensure that
directory is on your `PATH`). `yarn release` rebuilds `dist` and runs this
checkout's CLI, so a linked or global binary cannot hide unreleased pipeline
fixes.

Clones of product repos **do not** need this package installed. Sync/status wrappers should soft-skip when the binary is missing; `release` should fail with a clear install hint.

## Product repo layout

Keep only:

1. **`releasekit.config.json`** at the repo root (or a parent — the CLI walks upward).
2. **Thin scripts** that call `release-kit` on PATH (see [`docs/thin-wrapper.example.ts`](./docs/thin-wrapper.example.ts)).
3. **package.json scripts** such as `"release": "tsx scripts/sync-version.ts"` / `"sync-version": "…"`.

Do **not** add `@crossingcontour/release-kit` to `dependencies` / `devDependencies`, and do not vendor tarballs.

```json
{
  "scripts": {
    "release": "tsx scripts/sync-version.ts",
    "sync-version": "tsx scripts/run-release-kit.ts sync --soft",
    "release-kit:status": "tsx scripts/run-release-kit.ts status --soft"
  }
}
```

## CLI

```bash
release-kit release              # bump? → stamp → gate? → deploy[] → verify? → git
release-kit release --channel dev --bump patch -y
release-kit release --force-bump # bump semver even when versionGate hash matches
# `dev`/`test` stamp `-beta.N` only on a non-main branch; on main they increment
# a stable version. A later `prod` release reuses that version when it is
# already tagged at HEAD, after a default-yes confirmation.
release-kit release --aws --vercel   # unknown --flags become deploy `when.flag` matches
release-kit sync                 # stamp-only from current package.json (no bump/git)
release-kit build                # print versionGate hash / build-info fields
release-kit build --increment    # bump build counter only (deploy footers, no tag)
release-kit status               # one-line: in-sync | need-rel+N | need-rel+N↑M
release-kit status --json
```

Config discovery: look for `releasekit.config.json` (or `release-kit.config.json`) in the cwd, then each parent directory up to the filesystem root. TypeScript configs load via **jiti** (bundled with the CLI).

### Security

`qualityGate`, `deploy`, and `verify` commands are shell commands from the
release configuration. They can read files, modify the repository, and access
the network with the current user's permissions. Only run releases from
trusted repositories and review configuration changes before executing them.

## Config schema

Plain JSON at the repo root (preferred name **`releasekit.config.json`**):

```json
{
  "versionStyle": {
    "padPatch": false,
    "prerelease": "beta"
  },
  "stamp": [
    { "type": "packageJson", "path": "package.json" },
    { "type": "tsConst", "path": "packages/env/src/app-version.ts", "exportName": "APP_VERSION" },
    { "type": "versionJson", "path": "frontend/public/version.json" },
    { "type": "expoAppJson", "path": "app.json", "bumpNativeCounters": false }
  ],
  "channels": {
    "prod": { "branch": ["main", "master"], "prerelease": false },
    "dev": { "prerelease": true }
  },
  "prompts": {
    "confirmNonMainDev": true,
    "confirmProdReuse": true
  },
  "qualityGate": "yarn lint",
  "deploy": [
    { "id": "aws", "command": "yarn deploy:infra:app", "when": { "flag": "aws", "channel": "prod" } },
    { "id": "shopify", "command": "yarn shopify:deploy" }
  ],
  "verify": "curl -sf https://example.com/version",
  "git": {
    "commitTemplate": "chore: release {version}",
    "tagTemplate": "v{version}",
    "rollbackOnDeployFailure": true,
    "extraPaths": [],
    "remote": "origin"
  },
  "githubRelease": {
    "enabled": true,
    "signed": true,
    "generateNotes": true
  }
}
```

`githubRelease` defaults to `false` (tag/push only). Set it to `true` or `{ "enabled": true }` to publish a GitHub Release after each production tag. Signed mode (default) uploads a `git archive` tarball plus a detached GPG `.asc`. Prerelease channels skip GitHub Releases. Override with `--github-release` / `--no-github-release`. Signed publishing fails if no GPG secret key is available.

See `releasekit.config.example.json` in this package. Alternate `release-kit.config.json` and legacy `release.config.*` filenames are still discovered as a fallback.

### Stamp targets

| type | writes |
| ------ | -------- |
| `packageJson` | `version` field |
| `tsConst` | `export const APP_VERSION = "…"` (or `exportName`) |
| `versionJson` | JSON key (default `version`) |
| `expoAppJson` | `expo.version`; optional iOS/Android counter bump |
| `textReplace` | Regex replace in any text file (`pattern`, `replacement` with `{version}`, optional `flags`) |

### build-info + versionGate (optional)

When `buildInfo.enabled` is true, release-kit maintains a committed `build-info.json`:

```json
{
  "version": "1.2.94",
  "build": 1847,
  "builtAt": "2026-11-19T20:00:00.000Z",
  "contentHash": "sha256:…",
  "gitSha": "abc1234"
}
```

| Field | Role |
| -------- | ------ |
| `version` | Platform semver (mirrors root `package.json`) |
| `build` | Per-version counter for site/app footers (no git tag required); resets to `1` whenever `version` changes |
| `contentHash` | Hash of `versionGate.paths` at last write |

`versionGate.paths` is an **include** list. On `release`, platform semver bumps **only** when that hash differs from `build-info.contentHash` (or `--force-bump` / explicit `--version`). Build still increments on the same version, or resets to `1` on a version bump. Git **tags** only when semver actually bumped; build-only commits push the branch without a new `v*` tag.

**Ignore stamp/align outputs** in `versionGate.ignore` (compatibility modules, embedded `build-info` files, version label helpers). If those stay inside the hash, every release rewrites them and the next release always looks like a content change — endless patch bumps and publishes. After changing `paths` / `ignore`, re-baseline `build-info.contentHash` (or expect one transitional bump).

```json
{
  "buildInfo": {
    "enabled": true,
    "path": "build-info.json",
    "incrementOn": ["release", "deploy"]
  },
  "versionGate": {
    "paths": ["packages/sdk", "packages/cli", "packages/server"],
    "ignore": ["**/*.test.ts", "**/*.md", "**/fixtures/**"]
  }
}
```

Hashing is content-based (sorted relative paths + file bytes), skips `node_modules` / `dist` / `.git` / etc., and is CI-safe without relying on `git ls-tree`.

### Pipeline phases

`resolve version (hash gate) → stamp (+ build-info) → qualityGate? → deploy[] → verify? → git (tag iff bumped)`

Deploy hooks with `when.flag` only run when that CLI flag is present (`--aws`, `--vercel`, …). Hooks with `when.channel` only run for matching channels. Use `when.versionBumped: true` to run only when platform semver changed (for example `npm publish` after a `versionGate` content change). If `npm publish` fails because the npm session expired, an interactive release prompts for `npm login` and retries.

On deploy failure with `rollbackOnDeployFailure: true`, stamped files (including `git.extraPaths` and build-info) are restored from snapshots.

## Multi-project / workspace mode

For a workspace repository that orchestrates child checkouts:

```ts
export default {
  versionStyle: { padPatch: false, prerelease: "beta" },
  projects: [
    {
      id: "core",
      cwd: "app",
      stamp: [
        { type: "packageJson", path: "package.json" },
        { type: "tsConst", path: "packages/sdk/src/app-version.ts" },
      ],
    },
    {
      id: "enterprise",
      cwd: "app-enterprise",
      stamp: [{ type: "packageJson", path: "package.json" }],
      deploy: [{ id: "pulumi", command: "yarn deploy:infra", when: { flag: "aws" } }],
    },
  ],
  git: {
    commitTemplate: "chore: release {version}",
    tagTemplate: "v{version}",
  },
  githubRelease: {
    enabled: true,
    signed: true,
    generateNotes: true,
  },
}
```

`stacks` is an alias for `projects`. Keep a single-stack path on public OSS children so contributors without the sibling can still release.

## Shell prompt

Install the prompt hook for your default shell with one command:

```bash
release-kit prompt install
```

This supports zsh, bash, fish, tcsh/csh, and PowerShell. The installer writes an
idempotent managed block to the appropriate startup file. Use
`release-kit prompt install --force` to replace it.

For manual installation, print the block and append it to the startup file:

```bash
release-kit prompt snippet --shell zsh >> ~/.zshrc
```

The CLI computes status from the current directory and aggregates multi-project
workspaces. Git-only companion checkouts (empty stamp/deploy, `buildInfo`
disabled) stay out of the parent aggregate so a product deploy can return the
workspace prompt to `in-sync`. `cd` into a companion still reports that
checkout. Existing users sourcing `shell/release-prompt.zsh` keep working; it
now delegates to `release-kit prompt`.

### Safety notes (git)

- Detached HEAD is refused (no silent `main` fallback).
- Release commits use an explicit pathspec so unrelated staged files stay out.
- Conflicting tags (same name, different commit) fail fast.
- Branch and tag are pushed separately; partial push triggers remote + local rollback when enabled.
- Local rollback uses `git reset --mixed` (not `--hard`) and the configured `tagTemplate`.
- Dirty worktrees refuse a full release unless `--allow-dirty` or `--skip-git`.
- `release-kit sync` (stamp-only) skips channel/branch gates.

## Migration guide

1. **Install the CLI globally** on maintainer machines (`npm link` from this package, later `npm i -g`).
2. **Add `releasekit.config.json`** mapping your old hardcoded paths/commands.
3. **Thin wrappers** — parse legacy flags, then `spawn` `release-kit` from PATH (soft-skip for sync/status). Copy [`docs/thin-wrapper.example.ts`](./docs/thin-wrapper.example.ts).
4. **Remove** `@crossingcontour/release-kit` from package.json and any `vendor/*release-kit*.tgz`.
5. **Port tests**: keep calling your old helpers until golden parity, then delete local `release-version.ts` when unused.
6. **Do not big-bang** every repo — pilot one, then family rollouts.

Out of scope for v1: environment-file management and organization-specific workspace planning.

## Library API

The package exports a TypeScript API for advanced tooling. Prefer the CLI or MCP
for product repos. Full generated docs for every module export:

**[TypeDoc API reference](https://jeremydavidson.github.io/release-kit/)** (from the `docs` branch)

```ts
import {
  computeNextVersion,
  parseReleaseConfig,
  runPipeline,
  stampAll,
  getReleaseStatus,
  inspectProject,
} from "@crossingcontour/release-kit"
```

Regenerate locally with `yarn docs:api` (output in `api-site/`). CI publishes
that site to the `docs` branch on every push to `main`.

## Develop

```bash
cd release-kit
yarn
yarn test
yarn build
yarn docs:api
```

`prepublishOnly` runs `yarn build`. Published `files`: `dist`, `shell`, the
example config, and the thin-wrapper / zsh prompt snippets. Mintlify guides live
on `main`; generated TypeDoc HTML is published to the `docs` branch / GitHub
Pages, not the npm tarball.

## License

MIT
