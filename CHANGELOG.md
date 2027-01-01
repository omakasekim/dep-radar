# Changelog

## 0.4.1 - 2027-01-02

### Fixed
- `pnpm-lock.yaml`: packages with many peers, whose key is longer than 1,024 characters, appeared as an extra package named `? name@version` and lost all their dependencies.
- `uv.lock`: a project that computes its version at build time has no version in the lockfile and was dropped. The report then had no project name, the workspace member was missing, and packages it asks for could show as indirect.
- `uv.lock`: packages taken from git run their build code when they are installed, and were not flagged.
- `poetry.lock` and `pdm.lock` were read as `Cargo.lock` and gave a wrong report. They, `yarn.lock` and `bun.lock` are now refused by name.
- The suggested `overrides` made `npm install` fail with `EOVERRIDE` when the project itself depends on the duplicated package. They now refer to the project's own range (`"chalk": "$chalk"`).
- A lockfile without packages counted as unreadable, so the change that adds a project's first dependency could not be compared.
- Comparing with an older lockfile that does not record install scripts called every install script new. The web page showed "0 new script(s)" when the newer lockfile does not record them.
- `Cargo.lock`: with a `[[patch.unused]]` entry, the project's own crate could count as a third-party one.

## 0.4.0 - 2026-12-24

### Fixed
- `pnpm-lock.yaml`: dependencies on a package locked at several versions went to whichever copy came first. On a real 1,668-package lockfile 608 of 3,393 edges were wrong; now all match an independent YAML parser. Direct packages are now one exact version, `optionalDependencies` and aliases are read, git URLs no longer break names, and pnpm 11's extra document about pnpm itself is skipped.
- `pnpm-lock.yaml` of pnpm 8 single projects had no direct packages, and pnpm 7 lockfiles had no packages at all.
- `package-lock.json`: workspace packages and their dependencies were not direct, private workspace packages without a version were dropped, aliased dependencies were not direct, and required peers had no edge.
- `package-lock.json` v1: every hoisted package counted as direct, nested copies were linked wrongly, and one version installed in two places counted as a duplicate.
- `uv.lock`: dev groups and extras were ignored.
- A package more than seven levels deep was shown as a "top-level direct dependency". Packages no direct dependency leads to had an invented depth of 2, and "Simulate Remove" counted them as removed.
- Licenses: `LicenseRef-Limited` counted as MIT; plain `GPL`, GPL-1.0, MPL-1.1, BlueOak, Python, Unicode, Boost and CC-BY were unknown.
- Capability guesses matched parts of words (`globals` as `glob`, `bcryptjs` as `bcrypt`).
- Lockfile diff compared only the first copy of each package and missed install scripts gained in an upgrade.
- `overrides` could pick a prerelease over its release, and forced one version across incompatible majors.
- CLI: without a path it reported on sample data as if it were your project; unreadable files ended in a stack trace; unknown options were ignored; package names could send control sequences to the terminal.
- The "SBOM" export was a private format; it is now CycloneDX 1.5.
- A deeply nested license expression could freeze the page.

### Added
- CLI: finds the lockfile in the current folder, `--diff`, `--sbom`, `--help`, samples for all four formats.
- Web: compare the loaded lockfile with your own older one.
- Reports say when a lockfile format does not record install scripts instead of showing 0.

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
