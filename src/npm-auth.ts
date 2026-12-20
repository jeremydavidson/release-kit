/**
 * npm publish authentication preflight and interactive login.
 *
 * @module
 */

import { execFileSync } from "node:child_process"

const NPM_PUBLISH_RE = /(?:^|[\s;&|])npm(?:\.cmd)?\s+publish\b/
const REGISTRY_RE = /--registry(?:=|\s+)(\S+)/
const AUTH_ERROR_RE =
  /ENEEDAUTH|E401|401 Unauthorized|need auth|not logged in/i

export type NpmAuthOptions = {
  cwd: string
  command: string
  env?: NodeJS.ProcessEnv
  isTTY?: boolean
  runLogin?: () => void
}

/** True when a deploy command invokes `npm publish`. */
export function isNpmPublishCommand(command: string): boolean {
  return NPM_PUBLISH_RE.test(command)
}

/** Registry passed to `npm publish --registry`, if any. */
export function extractNpmRegistry(command: string): string | undefined {
  const match = command.match(REGISTRY_RE)
  return match?.[1]
}

/** True when npm output indicates a missing or expired login. */
export function isNpmAuthError(output: string): boolean {
  return AUTH_ERROR_RE.test(output)
}

function npmArgs(base: string[], registry?: string): string[] {
  return registry ? [...base, "--registry", registry] : base
}

function npmEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...process.env, ...env }
}

/**
 * True when `npm whoami` succeeds for the publish registry.
 * Non-auth failures are rethrown.
 */
export function npmIsLoggedIn(
  cwd: string,
  registry?: string,
  env?: NodeJS.ProcessEnv,
): boolean {
  try {
    execFileSync("npm", npmArgs(["whoami"], registry), {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: npmEnv(env),
    })
    return true
  } catch (err) {
    const output = npmErrorOutput(err)
    if (isNpmAuthError(output)) {
      return false
    }
    throw err instanceof Error ? err : new Error(output)
  }
}

function npmErrorOutput(err: unknown): string {
  if (!err || typeof err !== "object") {
    return String(err)
  }
  const failure = err as {
    stdout?: string | Buffer
    stderr?: string | Buffer
    message?: string
  }
  return [failure.stdout, failure.stderr, failure.message]
    .filter(Boolean)
    .map(String)
    .join("\n")
}

function runNpmLogin(
  cwd: string,
  registry?: string,
  env?: NodeJS.ProcessEnv,
): void {
  execFileSync("npm", npmArgs(["login"], registry), {
    cwd,
    stdio: "inherit",
    env: npmEnv(env),
  })
}

/**
 * Ensure npm is logged in before `npm publish`.
 *
 * When the session is missing or expired and stdin is a TTY, runs interactive
 * `npm login` and rechecks. Non-interactive sessions fail with a login hint.
 */
export function ensureNpmAuth(options: NpmAuthOptions): void {
  if (!isNpmPublishCommand(options.command)) {
    return
  }
  const registry = extractNpmRegistry(options.command)
  console.log("Checking npm login before publish.")
  if (npmIsLoggedIn(options.cwd, registry, options.env)) {
    return
  }

  const tty = options.isTTY ?? Boolean(process.stdin.isTTY)
  if (!tty) {
    throw new Error(
      "npm authentication is missing or expired. Run `npm login` and retry the release.",
    )
  }

  console.log("npm login required (session missing or expired).")
  if (options.runLogin) {
    options.runLogin()
  } else {
    runNpmLogin(options.cwd, registry, options.env)
  }

  if (!npmIsLoggedIn(options.cwd, registry, options.env)) {
    throw new Error("npm login did not complete successfully.")
  }
}
