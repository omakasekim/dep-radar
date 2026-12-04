import { describe, expect, it } from 'vitest';
import { analyzeLockfile, classifyLicenseTier, computeBlastRadius } from '../src/core/lockfileParser.ts';
import {
  SAMPLE_CARGO_LOCK,
  SAMPLE_PACKAGE_LOCK,
  SAMPLE_PNPM_LOCK,
  SAMPLE_UV_LOCK,
} from '../src/core/samples.ts';

describe('dep-radar lockfile parsers & blast-radius engine', () => {
  it('parses package-lock.json v3, flags install scripts, duplicates, and upstream blast chains', () => {
    const graph = analyzeLockfile(SAMPLE_PACKAGE_LOCK, 'package-lock.json');
    expect(graph.ecosystem).toBe('npm');
    expect(graph.stats.totalPackages).toBeGreaterThanOrEqual(20);
    expect(graph.stats.scriptCount).toBeGreaterThanOrEqual(2);
    expect(graph.duplicateNames).toContain('ms');

    const ms = graph.nodes.find((n) => n.name === 'ms' && n.version === '2.1.3');
    expect(ms).toBeDefined();
    expect(ms!.depth).toBeGreaterThanOrEqual(3);

    const blast = computeBlastRadius(graph, ms!.id);
    expect(blast.rootPaths.length).toBeGreaterThanOrEqual(1);
    expect(blast.upstreamIds.size).toBeGreaterThanOrEqual(2);
  });

  it('parses pnpm-lock.yaml, Cargo.lock, and uv.lock cleanly', () => {
    const pnpm = analyzeLockfile(SAMPLE_PNPM_LOCK, 'pnpm-lock.yaml');
    expect(pnpm.ecosystem).toBe('pnpm');
    expect(pnpm.nodes.some((n) => n.name === 'vite')).toBe(true);
    expect(pnpm.nodes.some((n) => n.name === 'pg-protocol')).toBe(true);

    const cargo = analyzeLockfile(SAMPLE_CARGO_LOCK, 'Cargo.lock');
    expect(cargo.ecosystem).toBe('cargo');
    expect(cargo.nodes.some((n) => n.name === 'tokio')).toBe(true);
    expect(cargo.nodes.some((n) => n.name === 'ring' && n.capabilities.includes('native-code'))).toBe(true);

    const uv = analyzeLockfile(SAMPLE_UV_LOCK, 'uv.lock');
    expect(uv.ecosystem).toBe('uv');
    expect(uv.nodes.some((n) => n.name === 'fastapi')).toBe(true);
    expect(uv.nodes.some((n) => n.name === 'pydantic-core')).toBe(true);
  });

  it('computes exclusive removal impact cleanly for direct dependencies', () => {
    const graph = analyzeLockfile(SAMPLE_PACKAGE_LOCK, 'package-lock.json');
    const sharp = graph.nodes.find((n) => n.name === 'sharp')!;
    const blast = computeBlastRadius(graph, sharp.id);
    expect(blast.exclusiveRemovalIds).toContain(sharp.id);
    expect(blast.exclusiveRemovalIds.length).toBeGreaterThanOrEqual(3);
  });
});

describe('SPDX license expressions', () => {
  it('lets the licensee pick the most permissive option of an OR expression', () => {
    expect(classifyLicenseTier('(MIT OR GPL-3.0-or-later)')).toBe('permissive');
    expect(classifyLicenseTier('LGPL-2.1-or-later OR MIT')).toBe('permissive');
    expect(classifyLicenseTier('MPL-2.0 OR GPL-3.0')).toBe('weak-copyleft');
  });

  it('applies every license of an AND expression', () => {
    expect(classifyLicenseTier('MIT AND GPL-3.0')).toBe('strong-copyleft');
    expect(classifyLicenseTier('(MIT OR Apache-2.0) AND BSD-3-Clause')).toBe('permissive');
    expect(classifyLicenseTier('(MIT OR Apache-2.0) AND MPL-2.0')).toBe('weak-copyleft');
    expect(classifyLicenseTier('MIT AND LicenseRef-Custom')).toBe('unknown');
  });

  it('keeps existing single-license behaviour', () => {
    expect(classifyLicenseTier('GPL-2.0 WITH Classpath-exception-2.0')).toBe('strong-copyleft');
    expect(classifyLicenseTier('ISC')).toBe('permissive');
    expect(classifyLicenseTier('UNLICENSED')).toBe('unknown');
  });
});

describe('licenses are only reported when the lockfile records them', () => {
  it('marks Cargo, uv and pnpm packages without license data as UNKNOWN instead of assuming MIT', () => {
    for (const [text, name] of [
      [SAMPLE_CARGO_LOCK, 'Cargo.lock'],
      [SAMPLE_UV_LOCK, 'uv.lock'],
      [SAMPLE_PNPM_LOCK, 'pnpm-lock.yaml'],
    ] as const) {
      const graph = analyzeLockfile(text, name);
      expect(graph.nodes.length, name).toBeGreaterThan(0);
      for (const n of graph.nodes) expect(n.license, `${name}: ${n.id}`).toBe('UNKNOWN');
    }
  });

  it('keeps an explicit license entry when one is present', () => {
    const graph = analyzeLockfile(
      ['[[package]]', 'name = "demo"', 'version = "0.1.0"', 'dependencies = ["gpl-crate"]', '', '[[package]]', 'name = "gpl-crate"', 'version = "1.0.0"', 'source = "registry+https://github.com/rust-lang/crates.io-index"', 'license = "GPL-3.0"'].join('\n'),
      'Cargo.lock',
    );
    expect(graph.nodes.find((n) => n.name === 'gpl-crate')!.licenseTier).toBe('strong-copyleft');
  });

  it('marks npm lockfile v1 packages (no license field) as UNKNOWN', () => {
    const graph = analyzeLockfile(
      JSON.stringify({ name: 'legacy', lockfileVersion: 1, dependencies: { leftpad: { version: '1.0.0' } } }),
      'package-lock.json',
    );
    expect(graph.nodes[0].license).toBe('UNKNOWN');
  });
});

describe('package-lock node_modules resolution', () => {
  it('links each dependency to the copy npm actually resolves (nearest node_modules), not a name match', () => {
    const lock = {
      name: 'app',
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { a: '^1.0.0', b: '^1.0.0', w: '*' } },
        'node_modules/ms': { version: '2.1.3', license: 'MIT' },
        'node_modules/a': { version: '1.0.0', license: 'MIT', dependencies: { ms: '~2.0.0' } },
        'node_modules/a/node_modules/ms': { version: '2.0.1', license: 'MIT' },
        'node_modules/b': { version: '1.0.0', license: 'MIT', dependencies: { ms: '^2.1.0', w: '*' } },
        'node_modules/w': { resolved: 'packages/w', link: true },
        'packages/w': { version: '0.0.1', license: 'MIT', dependencies: { ms: '^2.0.0' } },
      },
    };
    const graph = analyzeLockfile(JSON.stringify(lock), 'package-lock.json');
    const deps = (id: string) => graph.nodes.find((n) => n.id === id)!.dependencies;
    expect(deps('a@1.0.0')).toEqual(['ms@2.0.1']);
    expect(deps('b@1.0.0')).toEqual(['ms@2.1.3', 'w@0.0.1']);
    expect(deps('w@0.0.1')).toEqual(['ms@2.1.3']);
    expect(graph.nodes.find((n) => n.id === 'w@0.0.1')!.direct).toBe(true);
  });
});
