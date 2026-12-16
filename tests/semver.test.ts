import { describe, expect, it } from "vitest"

import {
  computeNextVersion,
  formatVersion,
  isStableReleaseBranch,
  parseVersion,
  releaseTypeFromChoice,
} from "../src/semver.js"

describe("parseVersion", () => {
  it("parses stable versions with zero-padded patch", () => {
    expect(parseVersion("1.0.018")).toEqual({
      major: 1,
      minor: 0,
      patch: 18,
      beta: null,
      prerelease: null,
    })
  })

  it("parses unpadded stable versions", () => {
    expect(parseVersion("2.1.3")).toEqual({
      major: 2,
      minor: 1,
      patch: 3,
      beta: null,
      prerelease: null,
    })
  })

  it("parses beta prerelease versions", () => {
    expect(parseVersion("1.0.019-beta.2")).toEqual({
      major: 1,
      minor: 0,
      patch: 19,
      beta: 2,
      prerelease: "beta.2",
    })
  })

  it("parses non-beta prerelease versions", () => {
    expect(parseVersion("1.0.3-x.y")).toMatchObject({
      major: 1,
      minor: 0,
      patch: 3,
      beta: null,
      prerelease: "x.y",
    })
  })
})

describe("computeNextVersion (padded patch versions)", () => {
  const pad = { padPatch: true }

  it("bumps patch on production without a prerelease suffix", () => {
    expect(computeNextVersion("1.0.018", "patch", false, pad)).toBe("1.0.019")
  })

  it("adds beta.0 on dev releases for the first prerelease", () => {
    expect(computeNextVersion("1.0.018", "patch", true, pad)).toBe(
      "1.0.019-beta.0",
    )
  })

  it("increments beta on subsequent dev patch releases", () => {
    expect(computeNextVersion("1.0.019-beta.0", "patch", true, pad)).toBe(
      "1.0.019-beta.1",
    )
  })

  it("promotes a beta to production without another bump", () => {
    expect(computeNextVersion("1.0.019-beta.2", "patch", false, pad)).toBe(
      "1.0.019",
    )
  })

  it("promotes any prerelease suffix to production without another bump", () => {
    expect(computeNextVersion("1.0.3-x.y", "patch", false)).toBe("1.0.3")
  })

  it("bumps minor on dev releases with beta.0", () => {
    expect(computeNextVersion("1.0.019-beta.1", "minor", true, pad)).toBe(
      "1.1.000-beta.0",
    )
  })

  it("bumps major on production", () => {
    expect(computeNextVersion("1.2.003", "major", false, pad)).toBe("2.0.000")
  })
})

describe("computeNextVersion (padPatch false — default)", () => {
  it("bumps without zero padding", () => {
    expect(computeNextVersion("1.0.18", "patch", false)).toBe("1.0.19")
    expect(computeNextVersion("1.0.18", "patch", true)).toBe("1.0.19-beta.0")
    expect(computeNextVersion("1.0.19-beta.0", "minor", true)).toBe(
      "1.1.0-beta.0",
    )
  })
})

describe("release helpers", () => {
  it("formats beta versions with padding", () => {
    expect(
      formatVersion(
        { major: 1, minor: 0, patch: 19, beta: 0, prerelease: "beta.0" },
        true,
        { padPatch: true },
      ),
    ).toBe("1.0.019-beta.0")
  })

  it("detects stable branches", () => {
    expect(isStableReleaseBranch("main")).toBe(true)
    expect(isStableReleaseBranch("master")).toBe(true)
    expect(isStableReleaseBranch("feature/foo")).toBe(false)
  })

  it("maps menu choices to release types", () => {
    expect(releaseTypeFromChoice("")).toBe("patch")
    expect(releaseTypeFromChoice("1")).toBe("patch")
    expect(releaseTypeFromChoice("2")).toBe("minor")
    expect(releaseTypeFromChoice("3")).toBe("major")
    expect(releaseTypeFromChoice("9")).toBeNull()
  })
})
