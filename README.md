# dep-radar

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![GitHub Pages](https://img.shields.io/badge/demo-GitHub%20Pages-f59e0b.svg)
![Ecosystems](https://img.shields.io/badge/lockfiles-npm%20%7C%20pnpm%20%7C%20Cargo%20%7C%20uv-10b981.svg)

> Zero-backend lockfile blast-radius explorer & CLI analyzer visualizing transitive footprint gravity wells, license tiers, duplicate versions, and supply-chain capability flags.

## Quickstart

```bash
npm install
npm run dev                  # Open interactive gravity-well visualizer
npm run build                # Build static Pages bundle + CLI analyzer
npx dep-radar --cargo        # Inspect built-in Cargo.lock risk report via CLI
```

## Features

- **4 Real Lockfile Parsers:** Drop or paste `package-lock.json`, `pnpm-lock.yaml`, `Cargo.lock`, or `uv.lock` (plus 3 built-in workspace samples).
- **Gravity-Well Force Graph:** Node size scales with transitive subtree weight; color encodes license/capability risk (`install-script`, `network`, `filesystem`, `child-process`, `native-code`).
- **License Tiers from Real Data:** Licenses come from the `license` field of `package-lock.json` v2/v3 entries, classified as SPDX expressions (`A OR B` takes the most permissive option, `A AND B` the most restrictive). `Cargo.lock`, `uv.lock`, `pnpm-lock.yaml` and v1 `package-lock.json` do not record licenses, so their packages show as `UNKNOWN` (scored as unknown-license risk) rather than an assumed license.
- **npm Resolution:** `package-lock.json` dependencies are linked to the copy npm actually resolves (nearest `node_modules`), so duplicate versions and workspace packages get the right edges.
- **Why Is This Here? & Removal Impact:** Click any package to trace shortest upstream chains from direct dependencies and simulate how many exclusive subtrees vanish if removed.

## Verify

```bash
npm test
npm run build
```
