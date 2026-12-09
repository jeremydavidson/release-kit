/**
 * Example thin wrapper for product repos.
 * Copy into `scripts/run-releasekit.ts` (or inline) — do not add releasekit as a
 * package dependency. Invokes the global `releasekit` binary on PATH.
 *
 * Modes:
 * - soft: sync / status — warn and exit 0 when the CLI is missing
 * - require: release — fail with an install hint when missing
 */
import { spawnSync } from "node:child_process"

const INSTALL_HINT =
  "Install once from jeremydavidson/scripts/releasekit: yarn && yarn build && npm link. Later: npm i -g @crossingcontour/releasekit"

export function findReleasekitBin(): string | null {
  const which = process.platform === "win32" ? "where" : "which"
  const result = spawnSync(which, ["releasekit"], { encoding: "utf8" })
  if (result.status !== 0) {
    return null
  }
  const line = (result.stdout ?? "").trim().split(/\r?\n/)[0]
  return line || null
}

export function runReleasekit(
  args: string[],
  mode: "soft" | "require" = "require",
): number {
  const bin = findReleasekitBin()
  if (!bin) {
    if (mode === "soft") {
      console.warn(`releasekit not on PATH; skipping. ${INSTALL_HINT}`)
      return 0
    }
    console.error(`releasekit not on PATH. ${INSTALL_HINT}`)
    return 1
  }

  const result = spawnSync(bin, args, { stdio: "inherit" })
  if (result.error) {
    console.error(result.error.message)
    return 1
  }
  return result.status ?? 1
}

/**
 * package.json examples:
 *   "release": "tsx scripts/sync-version.ts"
 *   "sync-version": "tsx scripts/run-releasekit.ts sync"
 *   "releasekit:status": "tsx scripts/run-releasekit.ts status --soft"
 *
 * Or call runReleasekit(["sync"], "soft") / runReleasekit(["release", "-y"], "require")
 * from your legacy flag-parsing shim.
 */
if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2)
  const soft = argv.includes("--soft")
  const args = argv.filter((a) => a !== "--soft")
  process.exit(runReleasekit(args, soft ? "soft" : "require"))
}
