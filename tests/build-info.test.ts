import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
  nextBuildInfo,
  readBuildInfo,
  writeBuildInfo,
} from "../src/build-info.js"

const temps: string[] = []

afterEach(() => {
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("build-info", () => {
  it("reads defaults and increments build", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rk-build-"))
    temps.push(dir)
    const file = path.join(dir, "build-info.json")
    const missing = readBuildInfo(file, "1.2.0")
    expect(missing.build).toBe(0)
    expect(missing.version).toBe("1.2.0")

    const next = nextBuildInfo({
      previous: missing,
      version: "1.2.1",
      contentHash: "sha256:abc",
      gitSha: "deadbee",
      incrementBuild: true,
      builtAt: "2026-01-01T00:00:00.000Z",
    })
    writeBuildInfo(file, next)
    const loaded = readBuildInfo(file)
    expect(loaded).toEqual(next)
    expect(loaded.build).toBe(1)
  })
})
