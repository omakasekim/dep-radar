import { describe, expect, it } from 'vitest';
import { analyzeLockfile, classifyLicenseTier, computeBlastRadius, inferCapabilities } from '../src/core/lockfileParser.ts';
import * as parser from '../src/core/lockfileParser.ts';
import { diffLockfiles, generateDedupeOverrides } from '../src/core/lockfileDiff.ts';

type Graph = ReturnType<typeof analyzeLockfile>;
const direct = (g: Graph) => g.nodes.filter((n) => n.direct).map((n) => n.id).sort();
const deps = (g: Graph, id: string) => [...(g.nodes.find((n) => n.id === id)?.dependencies ?? [])].sort();
const npm = (packages: Record<string, unknown>) => analyzeLockfile(JSON.stringify({ name: 'x', lockfileVersion: 3, packages }), 'package-lock.json');

const PNPM9 = `lockfileVersion: '9.0'

importers:

  .:
    optionalDependencies:
      fsevents:
        specifier: ^2.0.0
        version: 2.3.3
    dependencies:
      debug:
        specifier: ^4.0.0
        version: 4.3.7
      old:
        specifier: ^1.0.0
        version: 1.0.0(debug@4.3.7)
      short:
        specifier: npm:ms@2.0.0
        version: ms@2.0.0
  packages/a:
    dependencies:
      version:
        specifier: ^1.0.0
        version: 1.0.0
      sibling:
        specifier: workspace:*
        version: link:../b

packages:

  debug@4.3.7:
    resolution: {integrity: sha512-a}
    engines: {node: '>=6.0'}
    peerDependencies:
      supports-color: '*'

  fsevents@2.3.3:
    resolution: {integrity: sha512-a}

  ms@2.0.0:
    resolution: {integrity: sha512-a}

  ms@2.1.3:
    resolution: {integrity: sha512-a}

  old@1.0.0:
    resolution: {integrity: sha512-a}

  version@1.0.0:
    resolution: {integrity: sha512-a}

  priv@git+ssh://git@github.com/x/priv.git#abc:
    resolution: {commit: abc}

snapshots:

  debug@4.3.7:
    dependencies:
      ms: 2.1.3

  fsevents@2.3.3:
    optional: true

  ms@2.0.0: {}

  ms@2.1.3: {}

  old@1.0.0(debug@4.3.7):
    dependencies:
      ms: 2.0.0
      debug: 4.3.7

  version@1.0.0: {}

  priv@git+ssh://git@github.com/x/priv.git#abc: {}
`;

describe('pnpm resolution', () => {
  it('links every dependency to its locked version and reads all importer sections', () => {
    const g = analyzeLockfile(PNPM9, 'pnpm-lock.yaml');
    expect(deps(g, 'debug@4.3.7')).toEqual(['ms@2.1.3']);
    expect(deps(g, 'old@1.0.0')).toEqual(['debug@4.3.7', 'ms@2.0.0']);
    expect(direct(g)).toEqual(['debug@4.3.7', 'fsevents@2.3.3', 'ms@2.0.0', 'old@1.0.0', 'version@1.0.0']);
    expect(g.nodes.map((n) => n.name)).toContain('priv');
    expect(g.stats.scriptsRecorded).toBe(false);
  });

  it('reads the project, not the package manager document pnpm 11 puts in front of it', () => {
    const env = `---\nlockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    packageManagerDependencies:\n      pnpm:\n        specifier: 11.0.0\n        version: 11.0.0\n\npackages:\n\n  pnpm@11.0.0:\n    resolution: {integrity: x}\n\n---\n`;
    expect(analyzeLockfile(env + PNPM9, 'pnpm-lock.yaml')).toEqual(analyzeLockfile(PNPM9, 'pnpm-lock.yaml'));
  });

  it('reads single-project lockfiles of pnpm 8 (v6) and pnpm 7 (v5.4)', () => {
    const v6 = `lockfileVersion: '6.0'\n\ndependencies:\n  a:\n    specifier: ^1.0.0\n    version: 1.0.0\n\npackages:\n\n  /a@1.0.0:\n    resolution: {integrity: x}\n    dependencies:\n      '@s/b': 2.0.0(a@1.0.0)\n    dev: false\n\n  /@s/b@2.0.0(a@1.0.0):\n    resolution: {integrity: x}\n    requiresBuild: true\n    dev: false\n`;
    const v5 = `lockfileVersion: 5.4\n\nspecifiers:\n  a: ^1.0.0\n\ndependencies:\n  a: 1.0.0\n\npackages:\n\n  /a/1.0.0:\n    resolution: {integrity: x}\n    dependencies:\n      '@s/b': 2.0.0_a@1.0.0\n    dev: false\n\n  /@s/b/2.0.0_a@1.0.0:\n    resolution: {integrity: x}\n    requiresBuild: true\n    dev: false\n`;
    for (const text of [v6, v5]) {
      const g = analyzeLockfile(text, 'pnpm-lock.yaml');
      expect(g.nodes.map((n) => n.id).sort()).toEqual(['@s/b@2.0.0', 'a@1.0.0']);
      expect(direct(g)).toEqual(['a@1.0.0']);
      expect(deps(g, 'a@1.0.0')).toEqual(['@s/b@2.0.0']);
      expect(g.stats).toMatchObject({ scriptCount: 1, scriptsRecorded: true });
    }
  });
});

describe('npm resolution', () => {
  it('treats workspace members, even without a version, and what they list as direct', () => {
    const g = npm({
      '': { workspaces: ['packages/*'] },
      'node_modules/w': { resolved: 'packages/w', link: true },
      'packages/w': { dependencies: { a: '1' }, devDependencies: { t: '1' } },
      'node_modules/a': { version: '1.0.0', dependencies: { b: '1' } },
      'node_modules/b': { version: '1.0.0' },
      'node_modules/t': { version: '1.0.0' },
    });
    expect(direct(g)).toEqual(['a@1.0.0', 't@1.0.0', 'w@workspace']);
  });

  it('keeps an aliased direct dependency direct and follows required peers only', () => {
    const g = npm({
      '': { dependencies: { alias: 'npm:real@1' } },
      'node_modules/alias': { name: 'real', version: '1.0.0', peerDependencies: { p: '1', o: '1' }, peerDependenciesMeta: { o: { optional: true } } },
      'node_modules/p': { version: '1.0.0' },
      'node_modules/o': { version: '1.0.0' },
    });
    expect(direct(g)).toEqual(['real@1.0.0']);
    expect(deps(g, 'real@1.0.0')).toEqual(['p@1.0.0']);
  });

  it('resolves lockfile v1 by nesting, counts each package once and does not call hoisted packages direct', () => {
    const g = analyzeLockfile(
      JSON.stringify({
        lockfileVersion: 1,
        dependencies: {
          ms: { version: '2.1.3' },
          a: { version: '1.0.0', requires: { ms: '2.0.0' }, dependencies: { ms: { version: '2.0.0' } } },
          b: { version: '1.0.0', requires: { ms: '2.0.0' }, dependencies: { ms: { version: '2.0.0' } } },
          c: { version: '1.0.0', requires: { ms: '^2.1.0' } },
        },
      }),
      'package-lock.json',
    );
    expect(g.nodes.map((n) => n.id).sort()).toEqual(['a@1.0.0', 'b@1.0.0', 'c@1.0.0', 'ms@2.0.0', 'ms@2.1.3']);
    expect(deps(g, 'a@1.0.0')).toEqual(['ms@2.0.0']);
    expect(deps(g, 'c@1.0.0')).toEqual(['ms@2.1.3']);
    expect(direct(g)).toEqual(['a@1.0.0', 'b@1.0.0', 'c@1.0.0']);
  });
});

describe('uv dev groups and extras', () => {
  const lock = `version = 1

[[package]]
name = "app"
version = "0.1.0"
source = { virtual = "." }
dependencies = [
    { name = "uvicorn", extra = ["standard"] },
]

[package.optional-dependencies]
s3 = [
    { name = "boto3" },
]

[package.dev-dependencies]
dev = [
    { name = "pytest" },
]

[package.metadata]
requires-dist = [{ name = "ghost" }]

[[package]]
name = "uvicorn"
version = "1.0.0"
source = { registry = "https://pypi.org/simple" }

[package.optional-dependencies]
standard = [
    { name = "httptools", marker = "python_full_version < '4'" },
]

[[package]]
name = "httptools"
version = "1.0.0"
source = { registry = "https://pypi.org/simple" }
sdist = { url = "https://x/h.tar.gz", hash = "sha256:0", size = 1 }

[[package]]
name = "boto3"
version = "1.0.0"
source = { registry = "https://pypi.org/simple" }
sdist = { url = "https://x/b.tar.gz", hash = "sha256:0", size = 1 }
wheels = [
    { url = "https://x/b.whl", hash = "sha256:0", size = 1 },
]

[[package]]
name = "pytest"
version = "1.0.0"
source = { registry = "https://pypi.org/simple" }
`;
  it('makes them direct, links extras, and flags packages that only ship source', () => {
    const g = analyzeLockfile(lock, 'uv.lock');
    expect(direct(g)).toEqual(['boto3@1.0.0', 'pytest@1.0.0', 'uvicorn@1.0.0']);
    expect(deps(g, 'uvicorn@1.0.0')).toEqual(['httptools@1.0.0']);
    expect(g.nodes.filter((n) => n.capabilities.includes('install-script')).map((n) => n.name)).toEqual(['httptools']);
  });
});

describe('graph questions', () => {
  it('finds the chain of a package more than seven levels deep', () => {
    const packages: Record<string, unknown> = { '': { dependencies: { p0: '1' } } };
    for (let i = 0; i < 12; i++) packages[`node_modules/p${i}`] = { version: '1.0.0', dependencies: { [`p${i + 1}`]: '1' } };
    const g = npm(packages);
    expect(computeBlastRadius(g, 'p11@1.0.0').rootPaths[0]).toHaveLength(12);
  });

  it('does not count packages that were unreachable all along as removed', () => {
    const g = npm({ '': { dependencies: { a: '1' } }, 'node_modules/a': { version: '1.0.0' }, 'node_modules/stray': { version: '1.0.0' } });
    expect([...parser.findPruned(g, new Set(['a@1.0.0']))]).toEqual(['a@1.0.0']);
    expect(g.nodes.find((n) => n.name === 'stray')!.depth).toBe(0);
  });

  it('sees added copies, scripts gained in an upgrade, and picks release versions within one major', () => {
    const before = npm({ '': {}, 'node_modules/a': { version: '1.0.0' }, 'node_modules/ms': { version: '2.0.0' } });
    const after = npm({
      '': {},
      'node_modules/a': { version: '1.0.1', hasInstallScript: true },
      'node_modules/ms': { version: '2.0.0' },
      'node_modules/a/node_modules/ms': { version: '2.1.0' },
      'node_modules/a/node_modules/a': { version: '1.0.1' },
    });
    const d = diffLockfiles(before, after);
    expect(d.added.map((n) => n.id)).toEqual(['ms@2.1.0']);
    expect(d.newScriptPackages.map((n) => n.id)).toEqual(['a@1.0.1']);
    const dup = npm({
      '': {},
      'node_modules/ms': { version: '2.1.0-beta.1' }, 'node_modules/z/node_modules/ms': { version: '2.1.0' },
      'node_modules/q': { version: '1.0.0' }, 'node_modules/z/node_modules/q': { version: '2.0.0' },
      'node_modules/r': { version: '0.8.5' }, 'node_modules/z/node_modules/r': { version: '0.9.0' },
    });
    expect(generateDedupeOverrides(dup)).toEqual({ ms: '2.1.0' });
  });
});

describe('license and capability classification', () => {
  it('does not find a license name inside another word', () => {
    for (const l of ['LicenseRef-Limited', 'Commercial, not permitted', 'SEE LICENSE IN MIT-LICENSE.txt']) expect(classifyLicenseTier(l), l).toBe('unknown');
  });
  it('knows more common licenses', () => {
    for (const l of ['BlueOak-1.0.0', 'Python-2.0', 'Unicode-3.0', 'BSL-1.0', 'CC-BY-4.0', 'The MIT License', 'MIT/Apache-2.0', 'Apache 2.0']) expect(classifyLicenseTier(l), l).toBe('permissive');
    for (const l of ['GPL-1.0-or-later', 'GPL', 'GPLv3', 'GNU GPL v3', 'AGPL-3.0']) expect(classifyLicenseTier(l), l).toBe('strong-copyleft');
    for (const l of ['MPL-1.1', 'GNU LGPL', 'LGPLv3']) expect(classifyLicenseTier(l), l).toBe('weak-copyleft');
    for (const l of ['BSL-1.1', 'BUSL-1.1', 'CC-BY-NC-4.0']) expect(classifyLicenseTier(l), l).toBe('unknown');
  });
  it('matches whole name parts only', () => {
    for (const n of ['globals', 'target-lexicon', 'bcryptjs', 'gotrue', 'wsl', 'ccount']) expect(inferCapabilities(n, false, []), n).toEqual([]);
    expect(inferCapabilities('node-fetch', false, [])).toEqual(['network']);
    expect(inferCapabilities('@img/sharp-darwin-arm64', false, [])).toEqual(['native-code']);
  });
});

describe('hostile input stays fast', () => {
  const fast = (f: () => unknown) => {
    const t = performance.now();
    f();
    expect(performance.now() - t).toBeLessThan(1000);
  };
  it('unterminated strings in Cargo.lock', () => {
    fast(() => analyzeLockfile(`[[package]]\nname = "a"\nversion = "1.0.0"\ndependencies = [\n "${'a '.repeat(30_000)}`, 'Cargo.lock'));
  });
  it('a license field of nothing but brackets', () => {
    fast(() => classifyLicenseTier('('.repeat(40_000) + ')'.repeat(40_000)));
  });
});
