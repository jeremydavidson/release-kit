# Product brief

## Description

release-kit gives maintainers a predictable local release pipeline. It resolves
a version, stamps every required artifact, runs trusted quality and deployment
commands, verifies the result, and commits or tags only the intended files.

## Primary audience

Node.js maintainers of applications, services, mobile projects, and small
workspaces that need coordinated version files and deployment steps without
adopting a commit-message-driven release platform.

## Jobs to be done

- Install the CLI and configure a first release in under ten minutes.
- Keep package, application, and generated version artifacts synchronized.
- Preview release status and deploy-only build increments.
- Understand exactly what release-kit will change before allowing git or deploy
  operations.

## Motivation

Many release tools infer versions from commit history or focus on publishing
libraries from CI. release-kit focuses on explicit, local release policy:
content-hash gating, multiple stamp targets, deploy hooks, and conservative git
operations in one readable configuration.
