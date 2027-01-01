import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/cli/analyze.ts';
import { diffLockfiles, generateDedupeOverrides } from '../src/core/lockfileDiff.ts';
import { analyzeLockfile } from '../src/core/lockfileParser.ts';

const direct = (g: ReturnType<typeof analyzeLockfile>) => g.nodes.filter((n) => n.direct).map((n) => n.id).sort();

describe('pnpm keys of more than 1,024 characters', () => {
  // As pnpm 10 writes them: "? key" on one line and ": value" on the next.
  const peers = Array.from({ length: 45 }, (_, i) => `(a-long-name-for-a-peer-${i}@1.0.0)`).join('');
  const lock = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      p:
        specifier: ^1.0.0
        version: 1.0.0${peers}

packages:

  ms@2.0.0:
    resolution: {integrity: sha512-a}

  p@1.0.0:
    resolution: {integrity: sha512-b}

snapshots:

  ms@2.0.0: {}

  ? p@1.0.0${peers}
  : dependencies:
      ms: 2.0.0
`;
  it('belong to the package itself and keep its dependencies', () => {
    const g = analyzeLockfile(lock, 'pnpm-lock.yaml');
    expect(g.nodes.map((n) => n.id).sort()).toEqual(['ms@2.0.0', 'p@1.0.0']);
    expect(g.edges.map((e) => e.id)).toEqual(['p@1.0.0->ms@2.0.0']);
    expect(direct(g)).toEqual(['p@1.0.0']);
  });
});

describe('uv', () => {
  // uv leaves out the version of a project that computes it at build time.
  const lock = `version = 1
revision = 3
requires-python = ">=3.10"

[manifest]
members = ["m", "root-proj"]

[[package]]
name = "idna"
version = "3.22"
source = { registry = "https://pypi.org/simple" }
sdist = { url = "https://x/idna-3.22.tar.gz", hash = "sha256:1" }
wheels = [
    { url = "https://x/idna-3.22-py3-none-any.whl", hash = "sha256:2" },
]

[[package]]
name = "from-git"
version = "1.0"
source = { git = "https://x/y?rev=1#1" }
dependencies = [
    { name = "idna" },
]

[[package]]
name = "m"
source = { editable = "packages/m" }
dependencies = [
    { name = "from-git" },
]

[[package]]
name = "root-proj"
source = { editable = "." }
dependencies = [
    { name = "idna" },
    { name = "m" },
]
`;
  it('reads projects without a version', () => {
    const g = analyzeLockfile(lock, 'uv.lock');
    expect(g.projectName).toBe('root-proj');
    expect(direct(g)).toEqual(['from-git@1.0', 'idna@3.22', 'm@workspace']);
  });
  it('flags packages that are built from a git checkout', () => {
    const g = analyzeLockfile(lock);
    expect(g.nodes.filter((n) => n.capabilities.includes('install-script')).map((n) => n.name)).toEqual(['from-git']);
  });
});

describe('Cargo.lock', () => {
  it('does not take the source of an unused patch for the source of the last crate', () => {
    const g = analyzeLockfile(
      `version = 4

[[package]]
name = "serde"
version = "1.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "zzz"
version = "0.1.0"
dependencies = [
 "serde",
]

[[patch.unused]]
name = "other"
version = "1.0.0"
source = "git+https://x/other#1"
`,
      'Cargo.lock',
    );
    expect(g.projectName).toBe('zzz');
    expect(g.nodes.map((n) => n.id)).toEqual(['serde@1.0.0']);
  });
});

describe('what is not one of the four lockfiles', () => {
  it('is named instead of read as something else', () => {
    const poetry = '[[package]]\nname = "idna"\nversion = "3.7"\npython-versions = ">=3.5"\nfiles = []\n\n[metadata]\nlock-version = "2.1"\n';
    expect(() => analyzeLockfile(poetry, 'poetry.lock')).toThrow(/poetry\.lock or pdm\.lock is not supported/);
    expect(() => analyzeLockfile('# yarn lockfile v1\n\nchalk@^4:\n  version "4.1.2"\n')).toThrow(/yarn\.lock is not supported/);
    expect(() => analyzeLockfile('{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": {},\n  },\n}', 'bun.lock')).toThrow(/bun\.lock is not supported/);
    expect(() => analyzeLockfile('hello')).toThrow(/no packages found/);
  });
});

describe('overrides for a duplicated package', () => {
  // npm install ends with EOVERRIDE when an override differs from the project's own range.
  it('refer to the dependency of the project when it has one', () => {
    const lock = (own: object) =>
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { dependencies: { ora: '^5', ...own } },
          'node_modules/chalk': { version: '4.1.2' },
          'node_modules/ora': { version: '5.0.0', dependencies: { chalk: '^4.0.0' } },
          'node_modules/ora/node_modules/chalk': { version: '4.1.0' },
        },
      });
    expect(generateDedupeOverrides(analyzeLockfile(lock({ chalk: '^4.1.1' })))).toEqual({ chalk: '$chalk' });
    expect(generateDedupeOverrides(analyzeLockfile(lock({})))).toEqual({ chalk: '4.1.2' });
  });
});

describe('comparing', () => {
  const npm = (packages: object) => JSON.stringify({ name: 'x', lockfileVersion: 3, packages: { '': {}, ...packages } });
  afterEach(() => vi.restoreAllMocks());

  it('does not call an install script new when the older lockfile does not record scripts', () => {
    const before = analyzeLockfile("lockfileVersion: '9.0'\n\npackages:\n\n  esbuild@0.21.5:\n    resolution: {integrity: a}\n", 'pnpm-lock.yaml');
    const after = analyzeLockfile(npm({ 'node_modules/esbuild': { version: '0.21.5', hasInstallScript: true }, 'node_modules/new': { version: '1.0.0', hasInstallScript: true } }));
    const report = diffLockfiles(before, after);
    expect(report.scriptsComparable).toBe(false);
    expect(report.newScriptPackages.map((n) => n.name)).toEqual(['new']);
  });

  it('works for a project that had no dependencies before', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dep-radar-'));
    let out = '';
    vi.spyOn(console, 'log').mockImplementation((s) => void (out += `${s}\n`));
    try {
      writeFileSync(join(dir, 'a.json'), npm({}));
      writeFileSync(join(dir, 'b.json'), npm({ 'node_modules/ms': { version: '2.1.3' } }));
      expect(runCli(['--diff', 'a.json', 'b.json'], dir)).toBe(0);
      expect(out).toContain('added=1 removed=0');
      expect(runCli(['a.json'], dir)).toBe(0);
      expect(out).toContain('packages=0');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
