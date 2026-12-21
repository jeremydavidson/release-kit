/**
 * Public library surface for `@crossingcontour/release-kit`.
 *
 * Prefer the CLI (`release-kit`) or MCP (`release-kit-mcp`) for product repos.
 * Import these exports when embedding release-kit in custom tooling.
 *
 * @module
 * @packageDocumentation
 */

export {
  STABLE_BRANCHES,
  computeNextVersion,
  formatVersion,
  isStableReleaseBranch,
  parseVersion,
  releaseTypeFromChoice,
  type FormatVersionOptions,
  type ParsedVersion,
  type ReleaseBump,
} from "./semver.js"

export {
  collectStampPaths,
  readPackageVersion,
  restoreFiles,
  snapshotFiles,
  stampAll,
  stampTarget,
  type FileSnapshot,
  type StampTarget,
} from "./stamp.js"

export {
  aggregateReleaseStatuses,
  commitRelease,
  createGitReleaseState,
  createTag,
  findLastReleaseRef,
  formatStatusLine,
  getCurrentBranch,
  getGitHead,
  getReleaseStatus,
  isWorkingTreeDirty,
  pushBranch,
  pushRelease,
  requireCurrentBranch,
  resolveTemplate,
  rollbackGitRelease,
  rollbackLocalGit,
  runShellCommand,
  tagExists,
  tagPointsAtHead,
  type GitReleaseState,
  type ReleaseStatus,
  type ReleaseStatusMode,
  type ReleaseStatusOptions,
} from "./git.js"

export {
  CONFIG_FILENAMES,
  asStampTargets,
  channelAllowsBranch,
  channelUsesPrerelease,
  isNonMainDevRelease,
  findConfigPath,
  isMultiProject,
  loadReleaseConfig,
  parseReleaseConfig,
  releaseConfigSchema,
  isGitOnlyCompanionProject,
  projectRootFor,
  resolveProjects,
  selectDeployStatusTargets,
  selectMultiProjectStatusTargets,
  type BuildInfoConfig,
  type ChannelConfig,
  type DeployHook,
  type GithubReleaseConfigInput as ConfigGithubReleaseConfigInput,
  type ProjectConfig,
  type ReleaseConfig,
  type ReleaseConfigInput,
  type PromptsConfig,
  type VersionGateConfig,
} from "./config.js"

export {
  hashContentPaths,
  matchGlob,
  type ContentHashOptions,
} from "./content-hash.js"

export {
  ensureNpmAuth,
  extractNpmRegistry,
  isNpmAuthError,
  isNpmPublishCommand,
  npmIsLoggedIn,
  type NpmAuthOptions,
} from "./npm-auth.js"

export {
  DEFAULT_BUILD_INFO_PATH,
  nextBuildInfo,
  readBuildInfo,
  resolveBuildInfoPath,
  writeBuildInfo,
  type BuildInfoDocument,
} from "./build-info.js"

export {
  createSignedGithubRelease,
  deleteGithubRelease,
  mergeGithubReleaseConfig,
  resolveGithubReleaseConfig,
  shouldPublishGithubRelease,
  type CommandRunner,
  type CreateSignedGithubReleaseInput,
  type GithubReleaseConfig,
  type GithubReleaseConfigInput,
} from "./github-release.js"

export {
  assertChannelBranch,
  collectRollbackPaths,
  incrementBuildInfo,
  resolveReleaseVersion,
  resolveVersionResolution,
  runPipeline,
  type PipelineOptions,
  type PipelineResult,
  type VersionResolution,
} from "./pipeline.js"

export {
  detectPromptShell,
  formatPromptStatus,
  installPrompt,
  promptRcPath,
  promptSnippet,
  resolvePromptStatus,
  PROMPT_MARKERS,
  type PromptFormat,
  type PromptInstallOptions,
  type PromptInstallResult,
  type PromptShell,
} from "./prompt.js"

export {
  INIT_CONFIG_FILENAME,
  buildDefaultInitAnswers,
  buildInitConfig,
  defaultStampsFromHints,
  detectInitHints,
  formatInitConfig,
  resolveInitConfigPath,
  writeReleasekitConfig,
  type DetectedStampOption,
  type InitAnswers,
  type InitDeployChoice,
  type InitDeploySelection,
  type InitHints,
  type WriteInitConfigOptions,
} from "./init.js"

export {
  buildPulumiDeployHooks,
  detectPulumiProjects,
  type DetectedPulumiProject,
} from "./pulumi.js"

export {
  detectMonorepo,
  detectPackageManager,
  inspectProject,
  resolveWithinRoot,
  type MonorepoInfo,
  type PackageManager,
  type ProjectInspection,
  type ProjectScripts,
} from "./inspect.js"

export { createReleaseKitMcpServer } from "./mcp/server.js"
export {
  handleGetReleaseStatus,
  handleInitGuide,
  handleInspectProject,
  handleSuggestConfig,
  handleValidateConfig,
  handleWriteConfig,
} from "./mcp/handlers.js"
