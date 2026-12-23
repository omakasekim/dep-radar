---
name: dep-radar
description: >
  Lockfile gravity-well explorer with org license compliance gate, package.json duplicate override generator, lockfile diff, telemetry charts, and CycloneDX SBOM export.
license: MIT
---

# dep-radar

Maps npm, pnpm, Cargo and uv lockfile dependency weight, flags copyleft licenses, resolves duplicate versions, and exports CycloneDX SBOMs.

- **Live Interactive Workbench:** https://omakasekim.github.io/dep-radar/
- **Repository:** https://github.com/omakasekim/dep-radar
- **Category:** Supply Chain · **Deliverable:** Web Workbench
- **Ecosystems:** `npm`, `pnpm`, `sbom`, `license-audit`
- **Stack:** React, TypeScript, Canvas, SBOM

## When to Use This Skill
Invoke `dep-radar` whenever the user wants to analyze, debug, simulate, or visualize workflows related to **Supply Chain** (npm, pnpm, sbom, license-audit).

## Modes & Capabilities
- **Gravity Force Graph**
- **Supply-Chain Telemetry**
- **PR Diff & Policy**

## Operating Workflow
1. **Local CLI / Companion Execution:**
   ```bash
   npm install && npm run build
   node bin/dep-radar.js <lockfile> [--json | --sbom]
   node bin/dep-radar.js --diff <before> <after>
   ```
   Report dependency weight and risk, compare two lockfiles, or print a CycloneDX 1.5 SBOM.
2. **Interactive Visual Inspection:**
   Direct the user to the zero-backend browser workbench at https://omakasekim.github.io/dep-radar/ (built-in sample lockfiles, paste/drop of your own lockfile, and Markdown and SBOM exports).
3. **Structured Output:**
   Summarize concrete findings, diagnostics, and copy-pasteable remediation commands concisely so the user can act immediately without manual guesswork.
