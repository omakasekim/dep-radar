import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { analyzeLockfile } from '../core/lockfileParser.ts';
import { diffLockfiles } from '../core/lockfileDiff.ts';
import { SAMPLE_CARGO_LOCK, SAMPLE_PACKAGE_LOCK, SAMPLE_PNPM_LOCK, SAMPLE_UV_LOCK } from '../core/samples.ts';
import { toCycloneDx } from '../core/sbom.ts';
import type { DepGraph } from '../core/types.ts';

const USAGE = `Usage: dep-radar [lockfile] [--json | --sbom]
       dep-radar --diff <before> <after>
       dep-radar --npm | --pnpm | --cargo | --uv     report on a built-in sample

Reads package-lock.json, pnpm-lock.yaml, Cargo.lock or uv.lock; without a path, the one in the
current folder. --json prints the graph, --sbom a CycloneDX 1.5 document. Nothing is written or sent.`;

const LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'Cargo.lock', 'uv.lock'];
const SAMPLES: Record<string, [text: string, filename: string]> = {
  '--npm': [SAMPLE_PACKAGE_LOCK, 'package-lock.json'],
  '--pnpm': [SAMPLE_PNPM_LOCK, 'pnpm-lock.yaml'],
  '--cargo': [SAMPLE_CARGO_LOCK, 'Cargo.lock'],
  '--uv': [SAMPLE_UV_LOCK, 'uv.lock'],
};

/** Lockfiles are untrusted: a package name must not be able to send control sequences to the terminal. */
// eslint-disable-next-line no-control-regex
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');
const print = (s: string) => console.log(clean(s));

function load(path: string): DepGraph {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(existsSync(path) ? `Could not read ${path}: ${(err as Error).message}` : `Lockfile not found: ${path}`);
  }
  try {
    return analyzeLockfile(text, basename(path));
  } catch (err) {
    throw new Error(`Could not read ${path}: ${(err as Error).message}`);
  }
}

function printReport(graph: DepGraph, isSample: boolean) {
  print(`dep-radar (${graph.ecosystem}) — ${graph.projectName}${isSample ? ' (built-in sample, not your project)' : ''}`);
  print(
    `packages=${graph.stats.totalPackages} direct=${graph.stats.directCount} maxDepth=${graph.stats.maxDepth} ` +
      `duplicates=${graph.stats.duplicatePackages} scripts=${graph.stats.scriptsRecorded ? graph.stats.scriptCount : 'not-recorded'} highRisk=${graph.stats.highRiskCount}`,
  );
  const top = [...graph.nodes].sort((a, b) => b.riskScore - a.riskScore || b.transitiveCount - a.transitiveCount).slice(0, 8);
  for (const n of top) {
    print(`  - ${n.id.padEnd(28)} risk=${String(n.riskScore).padStart(3)} depth=${n.depth} subtree=${n.transitiveCount} caps=[${n.capabilities.join(',')}]`);
  }
}

function printDiff(before: DepGraph, after: DepGraph) {
  const d = diffLockfiles(before, after);
  print(`dep-radar diff — added=${d.added.length} removed=${d.removed.length} changed=${d.upgraded.length} risk=${d.netRiskDelta >= 0 ? '+' : ''}${d.netRiskDelta}`);
  for (const n of d.added) print(`  + ${n.id}`);
  for (const n of d.removed) print(`  - ${n.id}`);
  for (const u of d.upgraded) print(`  ~ ${u.name} ${u.beforeVersion} -> ${u.afterVersion}`);
  print(`new install scripts: ${after.stats.scriptsRecorded ? d.newScriptPackages.map((n) => n.id).join(', ') || 'none' : 'not recorded in this lockfile'}`);
  if (after.stats.scriptsRecorded && !d.scriptsComparable) print('  (the older lockfile does not record them, so packages that were there before are not listed)');
}

/** Returns the exit code: 0 for a report, 2 for bad arguments or an unreadable lockfile. */
export function runCli(argv: string[], cwd = process.cwd()): number {
  const flags = new Set(argv.filter((a) => a.startsWith('-')));
  const paths = argv.filter((a) => !a.startsWith('-'));
  if (flags.has('--help') || flags.has('-h')) {
    console.log(USAGE);
    return 0;
  }
  try {
    const unknown = [...flags].find((f) => !['--json', '--sbom', '--diff'].includes(f) && !SAMPLES[f]);
    if (unknown) throw new Error(`Unknown option ${unknown}. See --help.`);
    if (flags.has('--diff')) {
      if (paths.length !== 2 || flags.size > 1) throw new Error('--diff needs exactly two lockfiles: --diff <before> <after>');
      printDiff(load(resolve(cwd, paths[0])), load(resolve(cwd, paths[1])));
      return 0;
    }
    if (paths.length > 1) throw new Error('Give one lockfile, or use --diff <before> <after>.');
    const sample = [...flags].map((f) => SAMPLES[f]).find(Boolean);
    let graph: DepGraph;
    if (paths[0]) graph = load(resolve(cwd, paths[0]));
    else if (sample) graph = analyzeLockfile(...sample);
    else {
      const found = LOCKFILES.map((f) => join(cwd, f)).find((p) => existsSync(p));
      if (!found) throw new Error(`No lockfile in ${cwd}. Give a path, or see --help.`);
      graph = load(found);
    }
    if (flags.has('--sbom')) console.log(JSON.stringify(toCycloneDx(graph), null, 2));
    else if (flags.has('--json')) console.log(JSON.stringify(graph, null, 2));
    else printReport(graph, !paths[0] && Boolean(sample));
    return 0;
  } catch (err) {
    console.error(clean(`dep-radar: ${(err as Error).message}`));
    return 2;
  }
}
