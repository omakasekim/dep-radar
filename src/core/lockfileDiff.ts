import type { DepGraph, DepNode } from './types.ts';

export type LicensePolicyMode = 'strict-permissive' | 'allow-weak-copyleft' | 'open';

export interface LockfileDiffReport {
  added: DepNode[];
  removed: DepNode[];
  /** Versions that replaced others, in either direction. */
  upgraded: Array<{ name: string; beforeVersion: string; afterVersion: string; riskDelta: number }>;
  newScriptPackages: DepNode[];
  /** False when the older lockfile does not record scripts: only packages that are new altogether are listed then. */
  scriptsComparable: boolean;
  netRiskDelta: number;
}

export function diffLockfiles(before: DepGraph, after: DepGraph): LockfileDiffReport {
  const group = (g: DepGraph) => {
    const byName = new Map<string, DepNode[]>();
    for (const n of g.nodes) {
      const list = byName.get(n.name);
      if (list) list.push(n);
      else byName.set(n.name, [n]);
    }
    return byName;
  };
  const beforeByName = group(before);
  const afterByName = group(after);
  const maxRisk = (nodes: DepNode[]) => nodes.reduce((m, n) => Math.max(m, n.riskScore), 0);
  const versions = (nodes: DepNode[]) => nodes.map((n) => n.version).join(', ');

  const added: DepNode[] = [];
  const removed: DepNode[] = [];
  const upgraded: LockfileDiffReport['upgraded'] = [];

  // A package can be locked at several versions: compare the sets, not just the first copy.
  for (const name of new Set([...afterByName.keys(), ...beforeByName.keys()])) {
    const bs = beforeByName.get(name) ?? [];
    const as = afterByName.get(name) ?? [];
    const gone = bs.filter((b) => !as.some((a) => a.version === b.version));
    const come = as.filter((a) => !bs.some((b) => b.version === a.version));
    if (gone.length > 0 && come.length > 0) {
      upgraded.push({ name, beforeVersion: versions(gone), afterVersion: versions(come), riskDelta: maxRisk(come) - maxRisk(gone) });
    } else {
      added.push(...come);
      removed.push(...gone);
    }
  }

  // Also packages that had no install script before and gained one in an upgrade.
  const hasScript = (n: DepNode) => n.capabilities.includes('install-script');
  const newScriptPackages = after.nodes.filter((n) => hasScript(n) && !(beforeByName.get(n.name) ?? []).some((b) => hasScript(b) || !before.stats.scriptsRecorded));
  const beforeRisk = before.nodes.reduce((a, n) => a + n.riskScore, 0);
  const afterRisk = after.nodes.reduce((a, n) => a + n.riskScore, 0);

  return {
    added,
    removed,
    upgraded,
    newScriptPackages,
    scriptsComparable: before.stats.scriptsRecorded || before.nodes.length === 0,
    netRiskDelta: afterRisk - beforeRisk,
  };
}

export function evaluateLicensePolicy(graph: DepGraph, policy: LicensePolicyMode): DepNode[] {
  if (policy === 'open') return [];
  if (policy === 'allow-weak-copyleft') {
    return graph.nodes.filter((n) => n.licenseTier === 'strong-copyleft' || n.licenseTier === 'unknown');
  }
  return graph.nodes.filter((n) => n.licenseTier !== 'permissive');
}

/** Versions a caret range treats as compatible share this key: the major, or the minor below 1.0. */
function compatKey(version: string): string {
  const [major, minor, patch] = version.split(/[.+-]/);
  return major !== '0' ? major : minor !== '0' ? `0.${minor}` : `0.0.${patch}`;
}

/** Semver precedence: numeric parts, then a release above its own prereleases. */
function compareVersions(a: string, b: string): number {
  const [coreA, preA] = a.split('+')[0].split(/-(.*)/s);
  const [coreB, preB] = b.split('+')[0].split(/-(.*)/s);
  const core = coreA.localeCompare(coreB, 'en', { numeric: true });
  if (core !== 0 || preA === preB) return core;
  if (preA === undefined) return 1;
  return preB === undefined ? -1 : preA.localeCompare(preB, 'en', { numeric: true });
}

/**
 * `overrides` for duplicated packages whose versions are all semver-compatible.
 * npm refuses an override that differs from the project's own dependency on the package, so there
 * the override refers to that dependency ("$name").
 * Packages locked at incompatible versions are left out: forcing one would break the other's users.
 */
export function generateDedupeOverrides(graph: DepGraph): Record<string, string> {
  const versionsByName = new Map<string, string[]>();
  for (const n of graph.nodes) versionsByName.set(n.name, [...(versionsByName.get(n.name) ?? []), n.version]);
  const overrides: Record<string, string> = {};
  const own = new Set(graph.rootDependencies);
  for (const [name, versions] of versionsByName) {
    if (versions.length > 1 && new Set(versions.map(compatKey)).size === 1) overrides[name] = own.has(name) ? `$${name}` : versions.sort(compareVersions).pop()!;
  }
  return overrides;
}

export const SAMPLE_UPGRADED_PACKAGE_LOCK = JSON.stringify(
  {
    name: 'chronos-web-stack',
    lockfileVersion: 3,
    packages: {
      '': {
        name: 'chronos-web-stack',
        dependencies: {
          next: '15.6.0',
          axios: '1.8.2',
          sharp: '0.33.5',
          zod: '3.24.1',
          'node-pty': '1.0.0',
        },
      },
      'node_modules/next': {
        version: '15.6.0',
        license: 'MIT',
        dependencies: { react: '19.0.0', postcss: '8.4.49', '@swc/core': '1.10.1' },
      },
      'node_modules/react': { version: '19.0.0', license: 'MIT' },
      'node_modules/postcss': { version: '8.4.49', license: 'MIT', dependencies: { nanoid: '3.3.8', picocolors: '1.1.1' } },
      'node_modules/nanoid': { version: '3.3.8', license: 'MIT' },
      'node_modules/picocolors': { version: '1.1.1', license: 'ISC' },
      'node_modules/@swc/core': { version: '1.10.1', license: 'Apache-2.0', hasInstallScript: true },
      'node_modules/axios': { version: '1.8.2', license: 'MIT', dependencies: { 'follow-redirects': '1.15.9' } },
      'node_modules/follow-redirects': { version: '1.15.9', license: 'MIT', dependencies: { debug: '4.3.7' } },
      'node_modules/debug': { version: '4.3.7', license: 'MIT', dependencies: { ms: '2.1.3' } },
      'node_modules/ms': { version: '2.1.3', license: 'MIT' },
      'node_modules/sharp': { version: '0.33.5', license: 'Apache-2.0', hasInstallScript: true },
      'node_modules/zod': { version: '3.24.1', license: 'MIT' },
      'node_modules/node-pty': { version: '1.0.0', license: 'GPL-3.0', hasInstallScript: true },
    },
  },
  null,
  2,
);
