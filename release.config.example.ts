import type { ReleaseConfigInput } from "./src/index.js"

/**
 * Example single-repo config (Sprig-family style).
 * Copy to your product repo as `release.config.ts`.
 */
const config: ReleaseConfigInput = {
  versionStyle: { padPatch: true, prerelease: "beta" },
  stamp: [
    { type: "packageJson", path: "package.json" },
    // { type: "tsConst", path: "packages/env/src/app-version.ts", exportName: "APP_VERSION" },
    // { type: "versionJson", path: "frontend/public/version.json" },
    // { type: "expoAppJson", path: "app.json", bumpNativeCounters: true },
  ],
  channels: {
    prod: { branch: ["main", "master"], prerelease: false },
    naje: { branch: ["main", "master"], prerelease: false },
    dev: { prerelease: true },
  },
  // qualityGate: "yarn lint",
  deploy: [
    // { id: "aws", command: "yarn deploy:infra:app", when: { flag: "aws", channel: ["prod", "naje"] } },
    // { id: "vercel", command: "vercel deploy --prod", when: { flag: "vercel" } },
    // { id: "shopify", command: "yarn shopify:deploy" },
  ],
  // verify: "curl -sf https://example.com/version",
  git: {
    commitTemplate: "chore: release {version}",
    tagTemplate: "v{version}",
    rollbackOnDeployFailure: true,
    // extraPaths: ["extensions/theme/assets/*.min.js"],
  },
}

export default config
