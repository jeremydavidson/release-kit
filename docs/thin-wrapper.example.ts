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
  "Install once from the release-kit checkout: yarn && yarn build && npm link. Later: npm i -g @crossingcontour/release-kit"

export function findReleaseKitBin(): string | null {
  const which = process.platform === "win32" ? "where" : "which"
  for (const name of ["release-kit", "releasekit"] as const) {
    const result = spawnSync(which, [name], { encoding: "utf8" })
    if (result.status !== 0) {
      continue
    }
    const line = (result.stdout ?? "").trim().split(/\r?\n/)[0]
    if (line) {
      return line
    }
  }
  return null
}

export function runReleaseKit(
  args: string[],
  mode: "soft" | "require" = "require",
): number {
  const bin = findReleaseKitBin()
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
 * Or call runReleaseKit(["sync"], "soft") / runReleaseKit(["release", "-y"], "require")
 * from your legacy flag-parsing shim.
 */
if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2)
  const soft = argv.includes("--soft")
  const args = argv.filter((a) => a !== "--soft")
  process.exit(runReleaseKit(args, soft ? "soft" : "require"))
}
