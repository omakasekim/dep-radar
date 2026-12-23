import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/cli/analyze.ts';
import { SAMPLE_PACKAGE_LOCK } from '../src/core/samples.ts';
import { SAMPLE_UPGRADED_PACKAGE_LOCK } from '../src/core/lockfileDiff.ts';

let dir: string;
let out = '';
let err = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dep-radar-'));
  out = err = '';
  vi.spyOn(console, 'log').mockImplementation((s) => void (out += `${s}\n`));
  vi.spyOn(console, 'error').mockImplementation((s) => void (err += `${s}\n`));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});
const file = (name: string, text: string) => {
  const p = join(dir, name);
  writeFileSync(p, text);
  return p;
};

describe('CLI', () => {
  it('never shows sample data as if it were the user project', () => {
    expect(runCli([], dir)).toBe(2);
    expect(out).toBe('');
    expect(err).toMatch(/No lockfile/);
    expect(runCli(['--cargo'], dir)).toBe(0);
    expect(out).toMatch(/built-in sample/i);
  });

  it('picks up the lockfile of the current folder', () => {
    file('package-lock.json', SAMPLE_PACKAGE_LOCK);
    expect(runCli([], dir)).toBe(0);
    expect(out).toContain('chronos-web-stack');
    expect(out).not.toMatch(/sample/i);
  });

  it('fails with one clear line on unreadable, empty or unknown input', () => {
    for (const args of [[file('package-lock.json', '{oops')], [file('Cargo.lock', '')], [dir], [join(dir, 'nope.lock')], ['--wat']]) {
      err = '';
      expect(runCli(args, dir), args[0]).toBe(2);
      expect(err.trim().split('\n').length).toBeLessThan(3);
      expect(err).not.toMatch(/^\s+at /m);
    }
  });

  it('strips terminal escapes from names in the text report', () => {
    const evil = JSON.stringify({ name: 'x\u001b[2J', packages: { '': { dependencies: { 'a\u001b]0;pwn\u0007': '1' } }, 'node_modules/a\u001b]0;pwn\u0007': { version: '1.0.0' } } });
    expect(runCli([file('package-lock.json', evil)], dir)).toBe(0);
    // eslint-disable-next-line no-control-regex
    expect(out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  });

  it('compares two lockfiles', () => {
    expect(runCli(['--diff', file('a-package-lock.json', SAMPLE_PACKAGE_LOCK), file('b-package-lock.json', SAMPLE_UPGRADED_PACKAGE_LOCK)], dir)).toBe(0);
    expect(out).toContain('+ node-pty@1.0.0');
    expect(out).toContain('~ next 15.5.0 -> 15.6.0');
    expect(out).toMatch(/new install scripts: node-pty@1\.0\.0/);
  });

  it('writes a CycloneDX document whose references all resolve', () => {
    expect(runCli(['--sbom', file('package-lock.json', SAMPLE_PACKAGE_LOCK)], dir)).toBe(0);
    const s = JSON.parse(out);
    expect(s).toMatchObject({ bomFormat: 'CycloneDX', specVersion: '1.5', version: 1 });
    const swc = s.components.find((c: { name: string }) => c.name === '@swc/core');
    expect(swc.purl).toBe('pkg:npm/%40swc/core@1.9.3');
    expect(swc.licenses).toEqual([{ license: { name: 'Apache-2.0' } }]);
    const refs = new Set([s.metadata.component['bom-ref'], ...s.components.map((c: Record<string, string>) => c['bom-ref'])]);
    expect(refs.size).toBe(s.components.length + 1);
    for (const d of s.dependencies) for (const r of [d.ref, ...d.dependsOn]) expect(refs.has(r)).toBe(true);
    expect(s.dependencies.find((d: { ref: string }) => d.ref === s.metadata.component['bom-ref']).dependsOn).toHaveLength(5);
    expect(readFileSync(join(dir, 'package-lock.json'), 'utf8')).toBe(SAMPLE_PACKAGE_LOCK);
  });
});
