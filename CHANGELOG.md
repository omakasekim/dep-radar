# Changelog

## 0.3.0 - 2026-12-22

### Changed
- Cargo workspaces with several local crates: "direct" used the fallback rule (crates nothing else depends on), so crates the members use but other crates also pull in (serde, thiserror, the members' own internal crates) were not direct. Each local crate is now a workspace member, and direct = the members plus what each member lists in its own lockfile `dependencies`, at the exact locked version. A local crate that a registry or git crate depends on is recognised as a `[patch]` override and is not a member. Real rea lockfile (17 members, 783 crates): 4 -> 86 direct crates, equal to the union of the members' `Cargo.toml` dependency tables; `wgpu-hal` (patched from `vendor/`) stays transitive. The workspace is named after its only top-level member when there is one.
- SKILL.md listed URL-hash sharing and a Cmd/Ctrl+K palette that the app does not have; it now lists what the app does.

## 0.2.0 - 2026-12-22

### Fixed
- `Cargo.lock` versioned dependency references (`"rand 0.8.5"`, `"rand 0.9.2 (registry+...)"`) linked to whichever copy of the crate came first. On a real 1,437-crate workspace lockfile 1,790 of 2,181 such references pointed at the wrong version; now 0 do. A root that lists one version of a duplicated crate no longer marks every version as direct.
- `uv.lock`: a dependency with extras (`{ name = "uvicorn", extra = ["standard"] }`) ended the dependency list early, so every later dependency was dropped. Pinned `version = "..."` references now pick that exact version.
- `uv.lock`: the project package (`source = { virtual = "." }` or `editable = "."`) was shown as an ordinary dependency instead of the root, so its real direct dependencies were drawn at depth 2.
- `package-lock.json` with wrong value types (null entries, numeric versions or licenses) crashed the parser or produced nodes that broke the page; malformed entries are now skipped, and JSON that is not an object is rejected with a clear error.
- Pasting or dropping a file that is not a readable lockfile did nothing (the error was swallowed); the app now shows an error banner and keeps the current graph.

### Changed
- Toolchain: Vite 5 -> 8, Vitest 2 -> 5, @vitejs/plugin-react 4 -> 6, esbuild 0.24 -> 0.28. `npm audit`: 6 findings (3 critical) -> 0. Client JS 204.2 -> 196.5 kB, CSS 18.6 -> 17.1 kB, `vite build` 1.07 s -> 0.16-0.27 s. Node.js 22.12+ is now required (CI uses Node 24).
- `package-lock.json` analysis output is byte-identical to 0.1.0 on 12 real lockfiles.

## 0.1.0

- Initial release: npm, pnpm, Cargo and uv lockfile parsers, gravity-well graph, license tiers, blast radius, CLI.
