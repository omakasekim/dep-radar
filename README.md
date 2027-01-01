# dep-radar

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![GitHub Pages](https://img.shields.io/badge/demo-GitHub%20Pages-f59e0b.svg)
![Ecosystems](https://img.shields.io/badge/lockfiles-npm%20%7C%20pnpm%20%7C%20Cargo%20%7C%20uv-10b981.svg)

> Zero-backend lockfile blast-radius explorer & CLI analyzer visualizing transitive footprint gravity wells, license tiers, duplicate versions, and supply-chain capability flags.

## Quickstart

Requires Node.js 22.12 or newer.

```bash
npm install
npm run dev                  # Open interactive gravity-well visualizer
npm run build                # Build static Pages bundle + CLI analyzer
node bin/dep-radar.js path/to/Cargo.lock          # Risk report; without a path, the lockfile in the current folder
node bin/dep-radar.js --diff old.json new.json    # What a change adds, removes, bumps and which new install scripts it brings
node bin/dep-radar.js pnpm-lock.yaml --sbom       # CycloneDX 1.5 document on standard output (--json: the full graph)
node bin/dep-radar.js --cargo                     # Report on a built-in sample (also --npm, --pnpm, --uv)
```

The CLI is not on the npm registry; run it from a clone after `npm run build`. It only reads the files you name and prints to standard output; the web page does everything in the browser. Exit code 2 means bad arguments or an unreadable lockfile.

## Features

- **4 Real Lockfile Parsers:** Drop or paste `package-lock.json`, `pnpm-lock.yaml`, `Cargo.lock`, or `uv.lock` (plus 4 built-in workspace samples). Other lockfiles (yarn, bun, poetry), unreadable and empty input show an error banner and keeps the current graph.
- **Gravity-Well Force Graph:** Node size scales with transitive subtree weight; color encodes license/capability risk. `install-script` comes from the lockfile: `hasInstallScript` (npm v2/v3), `requiresBuild` (pnpm 8 and older), or a Python package that ships no wheel or comes from git (uv). `Cargo.lock`, pnpm 9+ and npm v1 do not record it, and the report says so. `network`, `filesystem`, `child-process` and `native-code` are guesses from well-known package names, not an analysis of the code.
- **License Tiers from Real Data:** Licenses come from the `license` field of `package-lock.json` v2/v3 entries, classified as SPDX expressions (`A OR B` takes the most permissive option, `A AND B` the most restrictive). `Cargo.lock`, `uv.lock`, `pnpm-lock.yaml` and v1 `package-lock.json` do not record licenses, so their packages show as `UNKNOWN` (scored as unknown-license risk) rather than an assumed license.
- **npm Resolution:** `package-lock.json` dependencies are linked to the copy npm actually resolves (nearest `node_modules`), so duplicate versions, aliases and workspace packages get the right edges; required peer dependencies count too. Workspace packages and what they list are direct. Lockfile v1 does not record what the project itself asks for, so there "direct" means the top-level packages that nothing else requires.
- **pnpm Resolution:** Lockfile versions 5, 6 and 9 are read, each dependency at its exact locked version. On 8 real pnpm lockfiles (497 to 1,741 packages) the packages, edges and direct dependencies are identical to those from a full YAML parser.
- **Cargo & uv Resolution:** Versioned references (`"rand 0.8.5"` in `Cargo.lock`, `{ name = "numpy", version = "2.1.0" }` in `uv.lock`) link to that exact version, so crates and wheels present in several versions get the right edges. The uv project at `source = { virtual = "." }` (or `editable`) is the root; its dependencies, extras and dev groups and the other workspace members are the direct packages.
- **Cargo Workspaces:** In a `Cargo.lock` with several local crates (no `source`), each local crate is a workspace member, and "direct" means the members plus every crate a member lists in its own `dependencies` in the lockfile (normal, dev, build and target-specific dependencies are all recorded there). Only the locked version a member uses is direct. A local crate that a registry or git crate depends on is a `[patch]` override, not a member. The workspace takes the name of its only top-level member, if there is one. On the real 17-member [rea](https://github.com/omakasekim/rea) lockfile (783 crates) this gives 86 direct crates, matching the members' own `Cargo.toml` files; the old rule (crates nothing else depends on) found 4.
- **Why Is This Here? & Removal Impact:** Click any package to trace shortest upstream chains from direct dependencies and simulate how many exclusive subtrees vanish if removed.
- **Lockfile Diff:** Compare the loaded lockfile with an older one: added and removed copies, version changes, and packages that gained an install script.
- **Overrides & SBOM:** `overrides` for duplicated npm/pnpm packages whose versions are semver-compatible (others are only counted, since forcing one version would break the other's users); a package that the project itself lists gets `$name`, as npm requires, and a CycloneDX 1.5 export.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## Verify

```bash
npm test
npm run build
```
