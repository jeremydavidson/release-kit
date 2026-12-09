/**
 * Example thin wrapper for product repos.
 * Copy into `scripts/run-release-kit.ts` (or inline) — do not add release-kit as a
 * package dependency. Invokes the global `release-kit` binary on PATH.
 *
 * Modes:
 * - soft: sync / status — warn and exit 0 when the CLI is missing
 * - require: release — fail with an install hint when missing
 */
import { spawnSync } from "node:child_process"

const INSTALL_HINT =
  "Install once from jeremydavidson/scripts/release-kit: yarn && yarn build && npm link. Later: npm i -g @crossingcontour/release-kit"

export function findrelease-kitBin(): string | null {
  const which = process.platform === "win32" ? "where" : "which"
  const result = spawnSync(which, ["release-kit"], { encoding: "utf8" })
  if (result.status !== 0) {
    return null
  }
  const line = (result.stdout ?? "").trim().split(/\r?\n/)[0]
  return line || null
}

export function runrelease-kit(
  args: string[],
  mode: "soft" | "require" = "require",
): number {
  const bin = findrelease-kitBin()
  if (!bin) {
    if (mode === "soft") {
      console.warn(`release-kit not on PATH; skipping. ${INSTALL_HINT}`)
      return 0
    }
    console.error(`release-kit not on PATH. ${INSTALL_HINT}`)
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
 *   "sync-version": "tsx scripts/run-release-kit.ts sync"
 *   "release-kit:status": "tsx scripts/run-release-kit.ts status --soft"
 *
 * Or call runrelease-kit(["sync"], "soft") / runrelease-kit(["release", "-y"], "require")
 * from your legacy flag-parsing shim.
 */
if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2)
  const soft = argv.includes("--soft")
  const args = argv.filter((a) => a !== "--soft")
  process.exit(runrelease-kit(args, soft ? "soft" : "require"))
}
