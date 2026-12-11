/**
 * Version file stamping, snapshots, and restore helpers.
 *
 * @module
 */

import fs from "node:fs"
import path from "node:path"

/** Discriminated stamp target configured in `releasekit.config.json`. */
export type StampTarget =
  | { type: "packageJson"; path: string }
  | { type: "tsConst"; path: string; exportName?: string }
  | { type: "versionJson"; path: string; key?: string }
  | {
      type: "expoAppJson"
      path: string
      /** When true, also bump ios.buildNumber and android.versionCode. Default false. */
      bumpNativeCounters?: boolean
    }
  | {
      type: "textReplace"
      path: string
      /** JavaScript RegExp source. Must match at least once. */
      pattern: string
      /**
       * Replacement string. `{version}` is substituted with the release version.
       * Standard `$1` / `$&` backreferences are supported.
       */
      replacement: string
      /** Optional RegExp flags. Defaults to no flags (first match only). */
      flags?: string
    }

/** Pre-stamp file contents used by rollback ({@link restoreFiles}). */
export type FileSnapshot = {
  path: string
  content: string | null
  existed: boolean
}

/** Absolute path for a stamp target under `rootDir`. */
export function resolveStampPath(rootDir: string, relativePath: string): string {
  return path.isAbsolute(relativePath)
    ? relativePath
    : path.join(rootDir, relativePath)
}

/** Capture file contents before stamping so failures can restore them. */
export function snapshotFiles(paths: string[]): FileSnapshot[] {
  return paths.map((filePath) => {
    const existed = fs.existsSync(filePath)
    return {
      path: filePath,
      content: existed ? fs.readFileSync(filePath, "utf8") : null,
      existed,
    }
  })
}

/**
 * Restore files from snapshots (rewrite prior content or delete if new).
 * Used when quality gate / deploy fails and rollback is enabled.
 */
export function restoreFiles(snapshots: FileSnapshot[]): void {
  for (const snapshot of snapshots) {
    if (snapshot.existed) {
      fs.writeFileSync(snapshot.path, snapshot.content ?? "")
      continue
    }
    if (fs.existsSync(snapshot.path)) {
      fs.unlinkSync(snapshot.path)
    }
  }
}

/** Absolute paths of every configured stamp target. */
export function collectStampPaths(
  targets: StampTarget[],
  rootDir: string,
): string[] {
  return targets.map((target) => resolveStampPath(rootDir, target.path))
}

/** Set `package.json` `version` field. @internal */
function writePackageJsonVersion(filePath: string, version: string): void {
  const raw = fs.readFileSync(filePath, "utf8")
  const pkg = JSON.parse(raw) as Record<string, unknown>
  pkg.version = version
  fs.writeFileSync(filePath, `${JSON.stringify(pkg, null, 2)}\n`)
}

/**
 * Create or update `export const <exportName> = "…"`.
 *
 * @internal
 */
function writeTsConstVersion(
  filePath: string,
  version: string,
  exportName = "APP_VERSION",
): void {
  const dir = path.dirname(filePath)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }

  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(
      filePath,
      `export const ${exportName} = ${JSON.stringify(version)}\n`,
    )
    return
  }

  const source = fs.readFileSync(filePath, "utf8")
  const pattern = new RegExp(
    `(export\\s+const\\s+${exportName}\\s*=\\s*)(['"\`])(.*?)\\2`,
  )
  if (!pattern.test(source)) {
    throw new Error(
      `Could not find export const ${exportName} in ${filePath}`,
    )
  }
  const next = source.replace(pattern, `$1$2${version}$2`)
  fs.writeFileSync(filePath, next)
}

/** Write/merge a JSON file key (default `version`). @internal */
function writeVersionJson(
  filePath: string,
  version: string,
  key = "version",
): void {
  const dir = path.dirname(filePath)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }

  let data: Record<string, unknown> = {}
  if (fs.existsSync(filePath)) {
    data = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<
      string,
      unknown
    >
  }
  data[key] = version
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`)
}

type ExpoAppJson = {
  expo?: {
    version?: string
    ios?: { buildNumber?: string; [key: string]: unknown }
    android?: { versionCode?: number; [key: string]: unknown }
    [key: string]: unknown
  }
  [key: string]: unknown
}

/**
 * RegExp replace in a text file; `{version}` in the replacement is substituted.
 *
 * @internal
 */
function writeTextReplace(
  filePath: string,
  version: string,
  patternSource: string,
  replacementTemplate: string,
  flags = "",
): void {
  if (!fs.existsSync(filePath)) {
    throw new Error(`textReplace target not found: ${filePath}`)
  }

  const source = fs.readFileSync(filePath, "utf8")
  let pattern: RegExp
  try {
    pattern = new RegExp(patternSource, flags)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Invalid textReplace pattern for ${filePath}: ${message}`)
  }

  if (!pattern.test(source)) {
    throw new Error(
      `textReplace pattern did not match in ${filePath}: /${patternSource}/${flags}`,
    )
  }

  pattern.lastIndex = 0
  const replacement = replacementTemplate.replaceAll("{version}", version)
  const next = source.replace(pattern, replacement)
  if (next === source) {
    return
  }
  fs.writeFileSync(filePath, next)
}

/**
 * Set `expo.version`, optionally bumping iOS buildNumber / Android versionCode.
 *
 * @internal
 */
function writeExpoAppJson(
  filePath: string,
  version: string,
  bumpNativeCounters: boolean,
): void {
  const appJson = JSON.parse(fs.readFileSync(filePath, "utf8")) as ExpoAppJson
  if (!appJson.expo) {
    throw new Error(`${filePath} is missing expo config`)
  }

  appJson.expo.version = version

  if (bumpNativeCounters) {
    const ios = appJson.expo.ios ?? {}
    const android = appJson.expo.android ?? {}
    const currentIosBuild = Number.parseInt(String(ios.buildNumber ?? "0"), 10)
    const currentAndroidCode = Number(android.versionCode ?? 0)
    const nextIosBuild = Number.isFinite(currentIosBuild) ? currentIosBuild + 1 : 1
    const nextAndroidCode = Number.isFinite(currentAndroidCode)
      ? currentAndroidCode + 1
      : 1

    appJson.expo.ios = { ...ios, buildNumber: String(nextIosBuild) }
    appJson.expo.android = { ...android, versionCode: nextAndroidCode }
  }

  fs.writeFileSync(filePath, `${JSON.stringify(appJson, null, 2)}\n`)
}

/** Apply one stamp target for `version` under `rootDir`. */
export function stampTarget(
  target: StampTarget,
  version: string,
  rootDir: string,
): void {
  const filePath = resolveStampPath(rootDir, target.path)

  switch (target.type) {
    case "packageJson":
      writePackageJsonVersion(filePath, version)
      return
    case "tsConst":
      writeTsConstVersion(filePath, version, target.exportName ?? "APP_VERSION")
      return
    case "versionJson":
      writeVersionJson(filePath, version, target.key ?? "version")
      return
    case "expoAppJson":
      writeExpoAppJson(filePath, version, target.bumpNativeCounters ?? false)
      return
    case "textReplace":
      writeTextReplace(
        filePath,
        version,
        target.pattern,
        target.replacement,
        target.flags ?? "",
      )
      return
    default: {
      const _exhaustive: never = target
      throw new Error(`Unknown stamp target: ${JSON.stringify(_exhaustive)}`)
    }
  }
}

/** Apply every stamp target in order. */
export function stampAll(
  targets: StampTarget[],
  version: string,
  rootDir: string,
): void {
  for (const target of targets) {
    stampTarget(target, version, rootDir)
  }
}

/** Read `version` from package.json (throws if missing). */
export function readPackageVersion(
  rootDir: string,
  packageJsonRelative = "package.json",
): string {
  const filePath = resolveStampPath(rootDir, packageJsonRelative)
  const pkg = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
    version?: string
  }
  const version = pkg.version?.trim()
  if (!version) {
    throw new Error(`${packageJsonRelative} is missing version`)
  }
  return version
}
