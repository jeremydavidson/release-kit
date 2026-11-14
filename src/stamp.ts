import fs from "node:fs"
import path from "node:path"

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

export type FileSnapshot = {
  path: string
  content: string | null
  existed: boolean
}

export function resolveStampPath(rootDir: string, relativePath: string): string {
  return path.isAbsolute(relativePath)
    ? relativePath
    : path.join(rootDir, relativePath)
}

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

export function collectStampPaths(
  targets: StampTarget[],
  rootDir: string,
): string[] {
  return targets.map((target) => resolveStampPath(rootDir, target.path))
}

function writePackageJsonVersion(filePath: string, version: string): void {
  const raw = fs.readFileSync(filePath, "utf8")
  const pkg = JSON.parse(raw) as Record<string, unknown>
  pkg.version = version
  fs.writeFileSync(filePath, `${JSON.stringify(pkg, null, 2)}\n`)
}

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
    default: {
      const _exhaustive: never = target
      throw new Error(`Unknown stamp target: ${JSON.stringify(_exhaustive)}`)
    }
  }
}

export function stampAll(
  targets: StampTarget[],
  version: string,
  rootDir: string,
): void {
  for (const target of targets) {
    stampTarget(target, version, rootDir)
  }
}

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
