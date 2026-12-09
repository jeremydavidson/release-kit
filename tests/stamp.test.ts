import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
  readPackageVersion,
  restoreFiles,
  snapshotFiles,
  stampAll,
} from "../src/stamp.js"

let tempDir: string | undefined

afterEach(() => {
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  tempDir = undefined
})

function makeTemp(): string {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-kit-stamp-"))
  return tempDir
}

describe("stampAll", () => {
  it("stamps package.json, tsConst, version.json, and expo app.json", () => {
    const root = makeTemp()
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "demo", version: "1.0.0" }, null, 2) + "\n",
    )
    fs.mkdirSync(path.join(root, "src"), { recursive: true })
    fs.writeFileSync(
      path.join(root, "src/app-version.ts"),
      `export const APP_VERSION = "1.0.0"\n`,
    )
    fs.writeFileSync(
      path.join(root, "version.json"),
      JSON.stringify({ version: "1.0.0" }, null, 2) + "\n",
    )
    fs.writeFileSync(
      path.join(root, "app.json"),
      JSON.stringify(
        {
          expo: {
            version: "1.0.0",
            ios: { buildNumber: "3" },
            android: { versionCode: 3 },
          },
        },
        null,
        2,
      ) + "\n",
    )

    stampAll(
      [
        { type: "packageJson", path: "package.json" },
        { type: "tsConst", path: "src/app-version.ts" },
        { type: "versionJson", path: "version.json" },
        {
          type: "expoAppJson",
          path: "app.json",
          bumpNativeCounters: true,
        },
      ],
      "1.2.3-beta.0",
      root,
    )

    expect(readPackageVersion(root)).toBe("1.2.3-beta.0")
    expect(fs.readFileSync(path.join(root, "src/app-version.ts"), "utf8")).toBe(
      `export const APP_VERSION = "1.2.3-beta.0"\n`,
    )
    expect(
      JSON.parse(fs.readFileSync(path.join(root, "version.json"), "utf8")),
    ).toEqual({ version: "1.2.3-beta.0" })
    const app = JSON.parse(
      fs.readFileSync(path.join(root, "app.json"), "utf8"),
    ) as {
      expo: {
        version: string
        ios: { buildNumber: string }
        android: { versionCode: number }
      }
    }
    expect(app.expo.version).toBe("1.2.3-beta.0")
    expect(app.expo.ios.buildNumber).toBe("4")
    expect(app.expo.android.versionCode).toBe(4)
  })

  it("stamps textReplace targets with {version} and backrefs", () => {
    const root = makeTemp()
    fs.writeFileSync(
      path.join(root, "theme.liquid"),
      `themeVersion: "1.0.0"\n`,
    )
    fs.writeFileSync(
      path.join(root, "settings_schema.json"),
      `{"theme_version": "1.0.0"}\n`,
    )

    stampAll(
      [
        {
          type: "textReplace",
          path: "theme.liquid",
          pattern: "themeVersion:\\s*[\"'][\\d.]+[\"']",
          replacement: "themeVersion: \"{version}\"",
        },
        {
          type: "textReplace",
          path: "settings_schema.json",
          pattern: "(\"theme_version\":\\s*\")[^\"]+(\")",
          replacement: "$1{version}$2",
        },
      ],
      "2.3.4",
      root,
    )

    expect(fs.readFileSync(path.join(root, "theme.liquid"), "utf8")).toBe(
      `themeVersion: "2.3.4"\n`,
    )
    expect(
      fs.readFileSync(path.join(root, "settings_schema.json"), "utf8"),
    ).toBe(`{"theme_version": "2.3.4"}\n`)
  })

  it("snapshots and restores stamped files", () => {
    const root = makeTemp()
    const pkg = path.join(root, "package.json")
    fs.writeFileSync(
      pkg,
      JSON.stringify({ version: "1.0.0" }, null, 2) + "\n",
    )
    const snap = snapshotFiles([pkg])
    stampAll([{ type: "packageJson", path: "package.json" }], "9.9.9", root)
    expect(readPackageVersion(root)).toBe("9.9.9")
    restoreFiles(snap)
    expect(readPackageVersion(root)).toBe("1.0.0")
  })
})
