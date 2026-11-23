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
  it("reads defaults and resets build to 1 on version change", () => {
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

  it("resets build to 1 when version increases from a high prior build", () => {
    const next = nextBuildInfo({
      previous: {
        version: "1.2.0",
        build: 47,
        builtAt: "2026-01-01T00:00:00.000Z",
        contentHash: "sha256:old",
        gitSha: "aaa",
      },
      version: "1.2.1",
      contentHash: "sha256:new",
      gitSha: "bbb",
      incrementBuild: true,
      builtAt: "2026-01-02T00:00:00.000Z",
    })
    expect(next.build).toBe(1)
    expect(next.version).toBe("1.2.1")
  })

  it("increments build when version is unchanged", () => {
    const next = nextBuildInfo({
      previous: {
        version: "1.2.1",
        build: 3,
        builtAt: "2026-01-01T00:00:00.000Z",
        contentHash: "sha256:same",
        gitSha: "aaa",
      },
      version: "1.2.1",
      contentHash: "sha256:same",
      gitSha: "bbb",
      incrementBuild: true,
      builtAt: "2026-01-02T00:00:00.000Z",
    })
    expect(next.build).toBe(4)
  })

  it("keeps build when incrementBuild is false", () => {
    const next = nextBuildInfo({
      previous: {
        version: "1.2.1",
        build: 3,
        builtAt: "2026-01-01T00:00:00.000Z",
        contentHash: "sha256:same",
        gitSha: "aaa",
      },
      version: "1.2.2",
      contentHash: "sha256:new",
      gitSha: "bbb",
      incrementBuild: false,
      builtAt: "2026-01-02T00:00:00.000Z",
    })
    expect(next.build).toBe(3)
    expect(next.version).toBe("1.2.2")
  })
})
