# Architecture

release-kit keeps release orchestration explicit. The CLI loads a validated
configuration, builds one or more project plans, and passes those plans
through a small pipeline.

```text
configuration
    ↓
version resolution ── content hash / explicit version / bump
    ↓
file snapshots
    ↓
stamping ── package JSON, TypeScript constants, JSON, Expo, text
    ↓
quality gate ── optional configured shell command
    ↓
deploy hooks ── optional configured shell commands
    ↓
verification ── optional configured shell command
    ↓
git commit, tag, and push
```

## Trust boundaries

The configuration is executable release policy. `qualityGate`, `deploy`, and
`verify` commands run through the user's shell in the configured working
directory. Only use configurations from repositories you trust.

The pipeline snapshots files before stamping. If a quality gate, deploy hook,
or verification command fails and rollback is enabled, release-kit restores the
files it changed before returning the failure.

Git commits use explicit pathspecs for stamped files and configured extra
paths. Unrelated staged changes are not included. Remote rollback is best
effort because a remote may become unavailable after a partial push.

## Module boundaries

- `config.ts` validates and resolves configuration files.
- `semver.ts` parses and computes versions.
- `stamp.ts` applies and restores file changes.
- `content-hash.ts` computes version-gate inputs.
- `build-info.ts` manages deploy-only build counters.
- `pipeline.ts` coordinates release stages.
- `git.ts` contains branch, commit, tag, push, and status operations.
- `cli.ts` adapts command-line options to the library.

The public library exports these modules through `src/index.ts`. The CLI is a
thin adapter and is published as the `release-kit` executable.

Generated TypeDoc for every export in `src/` is published to the `docs` branch
and served at [jeremydavidson.github.io/release-kit](https://jeremydavidson.github.io/release-kit/).
Run `yarn docs:api` locally to regenerate into `api-site/`.
