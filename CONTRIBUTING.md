# Contributing

## Development setup

Use Node.js 18 or newer and Yarn 1:

```bash
yarn install --frozen-lockfile
yarn typecheck
yarn test
yarn build
```

Run `yarn test:coverage` when changing release behavior. The test suite uses
temporary repositories and files, so new behavior should be covered with a
regression test rather than a mocked happy path.

## Pull requests

Keep changes focused. Explain the user-visible behavior, the risk of changing
release or rollback behavior, and the verification you ran. Do not include
credentials, generated `dist/` output, coverage output, or local release
artifacts.

Changes to the CLI, configuration schema, stamping behavior, or git operations
must update the relevant documentation and tests.
