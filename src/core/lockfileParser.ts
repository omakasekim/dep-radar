import type {
  BlastRadiusResult,
  CapabilityFlag,
  DepEdge,
  DepGraph,
  DepNode,
  LicenseTier,
  LockfileEcosystem,
} from './types.ts';

interface RawPkg {
  id: string;
  name: string;
  version: string;
  direct: boolean;
  license: string;
  hasInstallScript: boolean;
  depNames: string[];
  depSpecs?: Record<string, string>;
  /** Exact dependency ids when the lockfile resolves them (package-lock node_modules paths). */
  depIds?: string[];
}

/** Lockfiles without per-package license data must not be reported as any specific license. */
const LICENSE_NOT_RECORDED = 'UNKNOWN';

const TIER_RANK: Record<LicenseTier, number> = {
  permissive: 0,
  'weak-copyleft': 1,
  unknown: 2,
  'strong-copyleft': 3,
};

/** Splits an SPDX expression on a top-level operator (outside parentheses). */
function splitTopLevel(expr: string, op: 'OR' | 'AND'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  const re = new RegExp(`\\s+${op}\\s+`, 'iy');
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && /\s/.test(c)) {
      re.lastIndex = i;
      const m = re.exec(expr);
      if (m) {
        parts.push(expr.slice(start, i));
        start = i + m[0].length;
        i = start - 1;
      }
    }
  }
  parts.push(expr.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

function stripOuterParens(expr: string): string {
  let e = expr.trim();
  while (e.startsWith('(') && e.endsWith(')')) {
    let depth = 0;
    let wrapsWhole = true;
    for (let i = 0; i < e.length; i++) {
      if (e[i] === '(') depth++;
      else if (e[i] === ')') depth--;
      if (depth === 0 && i < e.length - 1) {
        wrapsWhole = false;
        break;
      }
    }
    if (!wrapsWhole) break;
    e = e.slice(1, -1).trim();
  }
  return e;
}

/**
 * Classifies an SPDX license expression. For `A OR B` the licensee may pick either
 * license, so the least restrictive tier wins; for `A AND B` both apply, so the most
 * restrictive tier wins (an unknown license ranks between weak and strong copyleft).
 */
export function classifyLicenseTier(license: string): LicenseTier {
  const expr = stripOuterParens(license);
  const alternatives = splitTopLevel(expr, 'OR');
  if (alternatives.length > 1) {
    return alternatives
      .map((a) => classifyLicenseTier(a))
      .reduce((best, t) => (TIER_RANK[t] < TIER_RANK[best] ? t : best));
  }
  const required = splitTopLevel(expr, 'AND');
  if (required.length > 1) {
    return required
      .map((a) => classifyLicenseTier(a))
      .reduce((worst, t) => (TIER_RANK[t] > TIER_RANK[worst] ? t : worst));
  }
  return classifySingleLicense(expr);
}

function classifySingleLicense(license: string): LicenseTier {
  const l = license.trim().toUpperCase();
  if (!l || l === 'UNKNOWN' || l === 'UNLICENSED' || l === 'PROPRIETARY') return 'unknown';
  if (/(AGPL|GPL-?2|GPL-?3|GPLV)/.test(l) && !/LGPL/.test(l)) return 'strong-copyleft';
  if (/(LGPL|MPL-?2|EPL|EUPL|CDDL)/.test(l)) return 'weak-copyleft';
  if (/(MIT|ISC|BSD|APACHE|0BSD|CC0|UNLICENSE|ZLIB)/.test(l)) return 'permissive';
  return 'unknown';
}

export function inferCapabilities(name: string, hasInstallScript: boolean, depNames: string[]): CapabilityFlag[] {
  const n = name.toLowerCase();
  const flags = new Set<CapabilityFlag>();
  if (hasInstallScript) flags.add('install-script');
  if (/(^|[-_/])(axios|fetch|undici|got|superagent|reqwest|hyper|httpx|aiohttp|urllib3|ws|socket|grpc|tonic)/.test(n)) {
    flags.add('network');
  }
  if (/(^|[-_/])(fs-extra|rimraf|glob|chokidar|tar|unzip|walkdir|tempfile|multer)/.test(n)) {
    flags.add('filesystem');
  }
  if (/(^|[-_/])(execa|cross-spawn|shelljs|child|spawn)/.test(n)) {
    flags.add('child-process');
  }
  if (
    /(^|[-_/])(sharp|esbuild|canvas|sqlite3|bcrypt|ffi|napi|node-gyp|cc|bindgen|cmake|libc|ring|openssl-sys|cryptography|pydantic-core|numpy|torch)/.test(n) ||
    depNames.some((d) => /^(cc|bindgen|cmake|node-gyp|prebuild-install)$/.test(d.toLowerCase()))
  ) {
    flags.add('native-code');
  }
  return Array.from(flags);
}

interface PackageLockEntry {
  name?: string;
  version?: string;
  license?: string;
  resolved?: string;
  link?: boolean;
  hasInstallScript?: boolean;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A name -> version-range map; non-string ranges become empty so names still resolve. */
function specMap(v: unknown): Record<string, string> | undefined {
  if (!isRecord(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, spec] of Object.entries(v)) out[k] = typeof spec === 'string' ? spec : '';
  return out;
}

function parsePackageLockJson(text: string): { projectName: string; packages: RawPkg[]; rootDeps: string[] } {
  const parsedJson: unknown = JSON.parse(text);
  if (!isRecord(parsedJson)) throw new Error('Not a package-lock.json lockfile: expected a JSON object');
  const data = parsedJson as {
    name?: string;
    dependencies?: Record<string, { version?: string; requires?: Record<string, string>; dependencies?: unknown }>;
    packages?: Record<string, PackageLockEntry>;
  };

  const projectName = typeof data.name === 'string' && data.name ? data.name : 'npm-workspace';
  const rawList: RawPkg[] = [];
  const rootDeps: string[] = [];

  if (data.packages && typeof data.packages === 'object') {
    const rootEntry = data.packages[''];
    const directSet = new Set(
      isRecord(rootEntry)
        ? [rootEntry.dependencies, rootEntry.devDependencies, rootEntry.optionalDependencies].flatMap((m) => Object.keys(specMap(m) ?? {}))
        : [],
    );
    rootDeps.push(...directSet);

    // Keep only well-formed entries so hostile or truncated files cannot produce broken nodes.
    const packages: Record<string, PackageLockEntry> = {};
    for (const [pkgPath, meta] of Object.entries(data.packages as Record<string, unknown>)) {
      if (!isRecord(meta)) continue;
      if (pkgPath !== '' && meta.link !== true && (typeof meta.version !== 'string' || !meta.version)) continue;
      packages[pkgPath] = {
        name: typeof meta.name === 'string' ? meta.name : undefined,
        version: typeof meta.version === 'string' ? meta.version : undefined,
        license: typeof meta.license === 'string' ? meta.license : undefined,
        resolved: typeof meta.resolved === 'string' ? meta.resolved : undefined,
        link: meta.link === true,
        hasInstallScript: meta.hasInstallScript === true,
        dependencies: specMap(meta.dependencies),
        devDependencies: specMap(meta.devDependencies),
        optionalDependencies: specMap(meta.optionalDependencies),
      };
    }
    // Workspace packages appear twice: "node_modules/<name>" (link) and "<dir>" (the real entry).
    const linkNameByTarget = new Map<string, string>();
    for (const [pkgPath, meta] of Object.entries(packages)) {
      if (meta.link && typeof meta.resolved === 'string') {
        linkNameByTarget.set(meta.resolved, pkgPath.slice(pkgPath.lastIndexOf('node_modules/') + 'node_modules/'.length));
      }
    }
    const nameForPath = (pkgPath: string, meta: PackageLockEntry): string => {
      if (typeof meta.name === 'string' && meta.name) return meta.name;
      const linked = linkNameByTarget.get(pkgPath);
      if (linked) return linked;
      const nmIdx = pkgPath.lastIndexOf('node_modules/');
      return nmIdx >= 0 ? pkgPath.slice(nmIdx + 'node_modules/'.length) : pkgPath;
    };
    const idByPath = new Map<string, string>();
    for (const [pkgPath, meta] of Object.entries(packages)) {
      if (pkgPath !== '' && meta.version) idByPath.set(pkgPath, `${nameForPath(pkgPath, meta)}@${meta.version}`);
    }
    for (const [pkgPath, meta] of Object.entries(packages)) {
      if (meta.link && typeof meta.resolved === 'string' && idByPath.has(meta.resolved)) {
        idByPath.set(pkgPath, idByPath.get(meta.resolved)!);
      }
    }
    // npm's lookup: <pkg>/node_modules/<dep>, then each ancestor's node_modules, then the root.
    const resolveDep = (fromPath: string, dep: string): string | undefined => {
      let base = fromPath;
      for (;;) {
        const candidate = base ? `${base}/node_modules/${dep}` : `node_modules/${dep}`;
        const hit = idByPath.get(candidate);
        if (hit) return hit;
        if (!base) return undefined;
        const idx = base.lastIndexOf('/node_modules/');
        base = idx >= 0 ? base.slice(0, idx) : '';
      }
    };

    const byKey = new Map<string, RawPkg>();
    for (const [pkgPath, meta] of Object.entries(packages)) {
      if (pkgPath === '' || !meta.version) continue;
      const name = nameForPath(pkgPath, meta);
      const isTopLevel = pkgPath === `node_modules/${name}`;
      const depSpecs: Record<string, string> = {
        ...(meta.optionalDependencies ?? {}),
        ...(meta.dependencies ?? {}),
      };
      const depNames = Object.keys(depSpecs);
      const depIds = depNames
        .map((d) => resolveDep(pkgPath, d))
        .filter((id): id is string => Boolean(id));
      const item: RawPkg = {
        id: `${name}@${meta.version}`,
        name,
        version: meta.version,
        direct: (isTopLevel || linkNameByTarget.has(pkgPath)) && directSet.has(name),
        license: meta.license ?? LICENSE_NOT_RECORDED,
        hasInstallScript: Boolean(meta.hasInstallScript),
        depNames,
        depSpecs,
        depIds,
      };
      // Prefer unique name@version; merge depNames cleanly
      const existing = byKey.get(item.id);
      if (existing) {
        existing.direct = existing.direct || item.direct;
        existing.hasInstallScript = existing.hasInstallScript || item.hasInstallScript;
        for (const d of item.depNames) {
          if (!existing.depNames.includes(d)) existing.depNames.push(d);
        }
        for (const d of item.depIds ?? []) {
          if (!existing.depIds?.includes(d)) (existing.depIds ??= []).push(d);
        }
      } else {
        byKey.set(item.id, item);
      }
    }
    rawList.push(...byKey.values());
  } else if (data.dependencies && typeof data.dependencies === 'object') {
    const walkV1 = (deps: typeof data.dependencies, isTop: boolean) => {
      for (const [name, meta] of Object.entries(deps ?? {})) {
        if (!isRecord(meta)) continue;
        const ver = typeof meta.version === 'string' && meta.version ? meta.version : '0.0.0';
        const depNames = Object.keys(specMap(meta.requires) ?? {});
        if (isTop) rootDeps.push(name);
        rawList.push({
          id: `${name}@${ver}`,
          name,
          version: ver,
          direct: isTop,
          license: LICENSE_NOT_RECORDED,
          hasInstallScript: false,
          depNames,
        });
        if (meta.dependencies && typeof meta.dependencies === 'object') {
          walkV1(meta.dependencies as typeof data.dependencies, false);
        }
      }
    };
    walkV1(data.dependencies, true);
  }

  return { projectName, packages: rawList, rootDeps };
}

function parsePnpmLockYaml(text: string): { projectName: string; packages: RawPkg[]; rootDeps: string[] } {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const directSet = new Set<string>();
  const byId = new Map<string, RawPkg>();

  let section: 'none' | 'importers' | 'packages' | 'snapshots' = 'none';
  let inDeps = false;
  let curPkg: RawPkg | null = null;
  let inPkgDeps = false;

  for (const raw of lines) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const indent = raw.search(/\S/);
    const trimmed = raw.trim();

    if (indent === 0) {
      curPkg = null;
      inDeps = false;
      inPkgDeps = false;
      if (trimmed.startsWith('importers:') || trimmed.startsWith('dependencies:') || trimmed.startsWith('devDependencies:')) {
        section = 'importers';
        if (!trimmed.startsWith('importers:')) inDeps = true;
      } else if (trimmed.startsWith('packages:')) section = 'packages';
      else if (trimmed.startsWith('snapshots:')) section = 'snapshots';
      else section = 'none';
      continue;
    }

    if (section === 'importers') {
      if (trimmed === 'dependencies:' || trimmed === 'devDependencies:') {
        inDeps = true;
        continue;
      }
      if (inDeps && indent >= 4 && trimmed.includes(':')) {
        const key = trimmed.split(':')[0].replace(/['"]/g, '').trim();
        if (key && key !== 'specifier' && key !== 'version') directSet.add(key);
      }
    } else if (section === 'packages' || section === 'snapshots') {
      if (indent === 2 && trimmed.endsWith(':')) {
        let spec = trimmed.slice(0, -1).replace(/^['"]|['"]$/g, '').replace(/^\//, '');
        spec = spec.split('(')[0];
        const atIdx = spec.lastIndexOf('@');
        if (atIdx > 0) {
          const name = spec.slice(0, atIdx);
          const version = spec.slice(atIdx + 1);
          const id = `${name}@${version}`;
          curPkg = byId.get(id) ?? {
            id,
            name,
            version,
            direct: directSet.has(name),
            license: LICENSE_NOT_RECORDED,
            hasInstallScript: false,
            depNames: [],
          };
          byId.set(id, curPkg);
          inPkgDeps = false;
        }
        continue;
      }
      if (!curPkg) continue;
      if (indent === 4 && (trimmed === 'dependencies:' || trimmed === 'optionalDependencies:')) {
        inPkgDeps = true;
        continue;
      }
      if (indent === 4 && trimmed.startsWith('requiresBuild:')) {
        curPkg.hasInstallScript = trimmed.includes('true');
        inPkgDeps = false;
        continue;
      }
      if (indent === 4 && trimmed.startsWith('license:')) {
        curPkg.license = trimmed.slice(8).trim().replace(/^['"]|['"]$/g, '');
        inPkgDeps = false;
        continue;
      }
      if (indent === 4 && trimmed.endsWith(':')) {
        inPkgDeps = false;
        continue;
      }
      if (inPkgDeps && indent >= 6 && trimmed.includes(':')) {
        const depName = trimmed.split(':')[0].replace(/['"]/g, '').trim();
        if (depName && !curPkg.depNames.includes(depName)) curPkg.depNames.push(depName);
      }
    }
  }

  for (const pkg of byId.values()) {
    pkg.direct = directSet.has(pkg.name);
  }
  return { projectName: 'pnpm-workspace', packages: Array.from(byId.values()), rootDeps: Array.from(directSet) };
}

interface DepRef {
  name: string;
  version?: string;
}

/** Returns the body of the top-level `dependencies = [ ... ]` array, skipping brackets nested inside it. */
function extractDependencyArray(block: string): string | null {
  const head = /^dependencies\s*=\s*\[/m.exec(block);
  if (!head) return null;
  let depth = 1;
  let inStr = false;
  const from = head.index + head[0].length;
  for (let i = from; i < block.length; i++) {
    const c = block[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '[') depth++;
    else if (c === ']' && --depth === 0) return block.slice(from, i);
  }
  return block.slice(from);
}

function parseTomlLockfile(text: string, ecosystem: 'cargo' | 'uv'): { projectName: string; packages: RawPkg[]; rootDeps: string[] } {
  const blocks = text.replace(/\r\n/g, '\n').split(/^\[\[package\]\]/m).slice(1);
  const rawList: RawPkg[] = [];
  const refsById = new Map<RawPkg, DepRef[]>();
  let rootPkgName = ecosystem === 'cargo' ? 'cargo-workspace' : 'uv-workspace';
  let rootRefs: DepRef[] | null = null;
  const locals: { pkg: RawPkg; isDot: boolean }[] = [];

  for (const rawBlock of blocks) {
    // Only the [[package]] table itself; [package.metadata] etc. follow it.
    const sub = /^\[[^\[]/m.exec(rawBlock);
    const block = sub ? rawBlock.slice(0, sub.index) : rawBlock;
    const nameMatch = /^name\s*=\s*"([^"]+)"/m.exec(block);
    const verMatch = /^version\s*=\s*"([^"]+)"/m.exec(block);
    if (!nameMatch || !verMatch) continue;
    const name = nameMatch[1];
    const version = verMatch[1];
    const sourceLine = /^source\s*=\s*(.*)$/m.exec(block)?.[1] ?? null;
    const licMatch = /^license\s*=\s*"([^"]+)"/m.exec(block);

    const refs: DepRef[] = [];
    const depsBody = extractDependencyArray(block);
    if (depsBody) {
      if (ecosystem === 'cargo') {
        // "name", "name version" or "name version (source)"
        for (const m of depsBody.matchAll(/"([^"\s]+)(?:\s+([^"\s(]+))?[^"]*"/g)) {
          refs.push({ name: m[1], version: m[2] });
        }
      } else {
        for (const m of depsBody.matchAll(/\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g)) {
          const n = /(?:^|[\s,])name\s*=\s*"([^"]+)"/.exec(m[1]);
          if (!n) continue;
          const v = /(?:^|[\s,])version\s*=\s*"([^"]+)"/.exec(m[1]);
          refs.push({ name: n[1], version: v?.[1] });
        }
      }
    }

    const pkg: RawPkg = {
      id: `${name}@${version}`,
      name,
      version,
      direct: false,
      license: licMatch?.[1] ?? LICENSE_NOT_RECORDED,
      hasInstallScript: /^build\s*=|sdist\s*=/.test(block) && name.endsWith('-sys'),
      depNames: [...new Set(refs.map((r) => r.name))],
    };
    // Workspace crates have no source; uv marks project members as virtual or editable.
    if (sourceLine === null || (ecosystem === 'uv' && /^\{\s*(virtual|editable)\s*=/.test(sourceLine))) {
      locals.push({ pkg, isDot: sourceLine !== null && /^\{\s*(virtual|editable)\s*=\s*"\.\/?"\s*\}/.test(sourceLine) });
    }
    refsById.set(pkg, refs);
    rawList.push(pkg);
  }

  // The project itself: uv's member at ".", else the only local package.
  const root = locals.find((l) => l.isDot) ?? (locals.length === 1 && refsById.get(locals[0].pkg)!.length > 0 ? locals[0] : null);
  if (root) {
    rootPkgName = root.pkg.name;
    rootRefs = refsById.get(root.pkg)!;
    refsById.delete(root.pkg);
    rawList.splice(rawList.indexOf(root.pkg), 1);
  }
  const localIds = new Set(locals.map((l) => l.pkg.id));

  const byName = new Map<string, RawPkg[]>();
  for (const p of rawList) {
    const list = byName.get(p.name) ?? [];
    list.push(p);
    byName.set(p.name, list);
  }
  // A versioned reference names one exact package; an unversioned one is unambiguous by construction.
  const resolveRef = (r: DepRef): string | undefined => {
    const candidates = byName.get(r.name);
    if (!candidates) return undefined;
    if (r.version) return (candidates.find((c) => c.version === r.version) ?? candidates[0]).id;
    return candidates[0].id;
  };
  for (const [pkg, refs] of refsById) {
    pkg.depIds = [...new Set(refs.map(resolveRef).filter((id): id is string => Boolean(id)))];
  }

  // Workspace members are the local packages (no source). A local package that a registry or git
  // package depends on is a `[patch]` override of a third-party crate, not a member.
  const patched = new Set<string>();
  for (const p of rawList) {
    if (localIds.has(p.id)) continue;
    for (const d of p.depIds ?? []) if (localIds.has(d)) patched.add(d);
  }
  const members = locals.filter((l) => l !== root && !patched.has(l.pkg.id)).map((l) => l.pkg);

  let directIds: Set<string>;
  if (rootRefs || members.length > 0) {
    // Direct = what the root and every workspace member list in their own dependencies, plus the members.
    directIds = new Set([...(rootRefs ?? []).map(resolveRef).filter((id): id is string => Boolean(id))]);
    for (const m of members) {
      directIds.add(m.id);
      for (const d of m.depIds ?? []) directIds.add(d);
    }
    if (!root && members.length > 1) {
      // Name the workspace after its only top-level member (one no other member depends on), if there is one.
      const usedByMember = new Set(members.flatMap((m) => m.depIds ?? []));
      const tops = members.filter((m) => !usedByMember.has(m.id));
      if (tops.length === 1) rootPkgName = tops[0].name;
    } else if (!root && members.length === 1) {
      rootPkgName = members[0].name;
    }
  } else {
    // No local package at all (a hand-trimmed lockfile): fall back to packages nothing depends on.
    const referenced = new Set<string>();
    for (const p of rawList) for (const d of p.depIds ?? []) referenced.add(d);
    directIds = new Set(rawList.filter((p) => !referenced.has(p.id)).map((p) => p.id));
  }
  for (const p of rawList) p.direct = directIds.has(p.id);
  const rootDeps = [...new Set(rawList.filter((p) => p.direct).map((p) => p.name))];

  return { projectName: rootPkgName, packages: rawList, rootDeps };
}

export function detectLockfileEcosystem(text: string, filename = ''): LockfileEcosystem {
  const lower = filename.toLowerCase();
  if (lower.endsWith('cargo.lock')) return 'cargo';
  if (lower.endsWith('uv.lock')) return 'uv';
  if (lower.endsWith('pnpm-lock.yaml')) return 'pnpm';
  if (lower.endsWith('.json')) return 'npm';
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) return 'npm';
  if (trimmed.includes('[[package]]')) {
    return trimmed.includes('{ name =') ? 'uv' : 'cargo';
  }
  return 'pnpm';
}

export function analyzeLockfile(text: string, filename = ''): DepGraph {
  const ecosystem = detectLockfileEcosystem(text, filename);
  const parsed =
    ecosystem === 'npm'
      ? parsePackageLockJson(text)
      : ecosystem === 'pnpm'
        ? parsePnpmLockYaml(text)
        : parseTomlLockfile(text, ecosystem);

  const byId = new Map<string, RawPkg>();
  const byName = new Map<string, RawPkg[]>();

  for (const p of parsed.packages) {
    byId.set(p.id, p);
    const list = byName.get(p.name) ?? [];
    list.push(p);
    byName.set(p.name, list);
  }

  const duplicateNames = Array.from(byName.entries())
    .filter(([, list]) => list.length > 1)
    .map(([name]) => name);
  const dupSet = new Set(duplicateNames);

  // Build adjacency lists (source -> targets)
  const edges: DepEdge[] = [];
  const edgeKeys = new Set<string>();
  const adj = new Map<string, string[]>();
  const revAdj = new Map<string, string[]>();

  for (const p of parsed.packages) {
    const targets: string[] = [];
    if (p.depIds) {
      for (const targetId of p.depIds) {
        if (targetId === p.id || !byId.has(targetId) || targets.includes(targetId)) continue;
        targets.push(targetId);
        const ek = `${p.id}->${targetId}`;
        if (!edgeKeys.has(ek)) {
          edgeKeys.add(ek);
          edges.push({ id: ek, source: p.id, target: targetId });
          const rev = revAdj.get(targetId) ?? [];
          rev.push(p.id);
          revAdj.set(targetId, rev);
        }
      }
      adj.set(p.id, targets);
      continue;
    }
    for (const dName of p.depNames) {
      const candidates = byName.get(dName);
      if (!candidates || candidates.length === 0) continue;
      let chosen = candidates[0];
      const spec = p.depSpecs?.[dName];
      if (spec && candidates.length > 1) {
        const cleanSpec = spec.replace(/^[\^~>=<\s]+/, '');
        chosen = candidates.find((c) => c.version === cleanSpec || c.version.startsWith(cleanSpec)) ?? chosen;
      }
      const targetId = chosen.id;
      if (targetId === p.id) continue;
      targets.push(targetId);
      const ek = `${p.id}->${targetId}`;
      if (!edgeKeys.has(ek)) {
        edgeKeys.add(ek);
        edges.push({ id: ek, source: p.id, target: targetId });
        const rev = revAdj.get(targetId) ?? [];
        rev.push(p.id);
        revAdj.set(targetId, rev);
      }
    }
    adj.set(p.id, targets);
  }

  // BFS depth from direct roots
  const depthMap = new Map<string, number>();
  const queue: string[] = [];
  for (const p of parsed.packages) {
    if (p.direct) {
      depthMap.set(p.id, 1);
      queue.push(p.id);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curD = depthMap.get(cur) ?? 1;
    for (const nxt of adj.get(cur) ?? []) {
      const existingD = depthMap.get(nxt);
      if (existingD === undefined || curD + 1 < existingD) {
        depthMap.set(nxt, curD + 1);
        queue.push(nxt);
      }
    }
  }

  const countReachable = (start: string, graphMap: Map<string, string[]>): number => {
    const seen = new Set<string>([start]);
    const q = [start];
    while (q.length > 0) {
      const c = q.shift()!;
      for (const n of graphMap.get(c) ?? []) {
        if (!seen.has(n)) {
          seen.add(n);
          q.push(n);
        }
      }
    }
    return seen.size - 1;
  };

  const nodes: DepNode[] = parsed.packages.map((p) => {
    const depth = depthMap.get(p.id) ?? 2;
    const transitiveCount = countReachable(p.id, adj);
    const dependentCount = countReachable(p.id, revAdj);
    const licenseTier = classifyLicenseTier(p.license);
    const capabilities = inferCapabilities(p.name, p.hasInstallScript, p.depNames);
    const duplicateVersion = dupSet.has(p.name);

    let risk = 0;
    if (licenseTier === 'strong-copyleft') risk += 45;
    else if (licenseTier === 'unknown') risk += 25;
    else if (licenseTier === 'weak-copyleft') risk += 15;
    if (capabilities.includes('install-script')) risk += 30;
    if (capabilities.includes('child-process')) risk += 18;
    if (capabilities.includes('native-code')) risk += 14;
    if (capabilities.includes('network')) risk += 10;
    if (duplicateVersion) risk += 10;
    risk += Math.min(20, transitiveCount * 2);

    return {
      id: p.id,
      name: p.name,
      version: p.version,
      direct: p.direct,
      depth,
      transitiveCount,
      dependentCount,
      license: p.license,
      licenseTier,
      capabilities,
      duplicateVersion,
      riskScore: Math.min(100, risk),
      dependencies: adj.get(p.id) ?? [],
      dependents: revAdj.get(p.id) ?? [],
    };
  });

  const maxDepth = Math.max(0, ...nodes.map((n) => n.depth));
  return {
    ecosystem,
    projectName: parsed.projectName,
    nodes,
    edges,
    duplicateNames,
    stats: {
      totalPackages: nodes.length,
      directCount: nodes.filter((n) => n.direct).length,
      maxDepth,
      duplicatePackages: duplicateNames.length,
      scriptCount: nodes.filter((n) => n.capabilities.includes('install-script')).length,
      highRiskCount: nodes.filter((n) => n.riskScore >= 40).length,
      copyleftCount: nodes.filter((n) => n.licenseTier === 'weak-copyleft' || n.licenseTier === 'strong-copyleft').length,
    },
  };
}

export function computeBlastRadius(graph: DepGraph, selectedId: string): BlastRadiusResult {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const selected = byId.get(selectedId);
  if (!selected) {
    return {
      selectedId,
      upstreamIds: new Set(),
      downstreamIds: new Set(),
      highlightedEdgeIds: new Set(),
      rootPaths: [],
      exclusiveRemovalIds: [],
    };
  }

  // Upstream ("Why is this here?")
  const upstreamIds = new Set<string>();
  const highlightedEdgeIds = new Set<string>();
  const qUp = [selectedId];
  while (qUp.length > 0) {
    const cur = qUp.shift()!;
    const node = byId.get(cur);
    if (!node) continue;
    for (const depBy of node.dependents) {
      highlightedEdgeIds.add(`${depBy}->${cur}`);
      if (!upstreamIds.has(depBy)) {
        upstreamIds.add(depBy);
        qUp.push(depBy);
      }
    }
  }

  // Downstream subtree
  const downstreamIds = new Set<string>();
  const qDown = [selectedId];
  while (qDown.length > 0) {
    const cur = qDown.shift()!;
    const node = byId.get(cur);
    if (!node) continue;
    for (const dep of node.dependencies) {
      highlightedEdgeIds.add(`${cur}->${dep}`);
      if (!downstreamIds.has(dep)) {
        downstreamIds.add(dep);
        qDown.push(dep);
      }
    }
  }

  // Shortest upstream paths to direct roots (up to 4)
  const rootPaths: string[][] = [];
  const pathQueue: string[][] = [[selectedId]];
  const visitedPathNodes = new Set<string>([selectedId]);
  while (pathQueue.length > 0 && rootPaths.length < 4) {
    const path = pathQueue.shift()!;
    const head = byId.get(path[0]);
    if (!head) continue;
    if (head.direct || head.dependents.length === 0) {
      rootPaths.push(path);
      continue;
    }
    for (const parent of head.dependents) {
      if (!visitedPathNodes.has(parent) && path.length < 7) {
        visitedPathNodes.add(parent);
        pathQueue.push([parent, ...path]);
      }
    }
  }

  // Removal impact: nodes reachable from roots WITHOUT selectedId vs WITH selectedId
  const reachableWithout = new Set<string>();
  const qSim: string[] = [];
  for (const n of graph.nodes) {
    if (n.direct && n.id !== selectedId) {
      reachableWithout.add(n.id);
      qSim.push(n.id);
    }
  }
  while (qSim.length > 0) {
    const cur = qSim.shift()!;
    const node = byId.get(cur);
    if (!node) continue;
    for (const d of node.dependencies) {
      if (d !== selectedId && !reachableWithout.has(d)) {
        reachableWithout.add(d);
        qSim.push(d);
      }
    }
  }
  const exclusiveRemovalIds = graph.nodes
    .filter((n) => n.id === selectedId || (downstreamIds.has(n.id) && !reachableWithout.has(n.id)))
    .map((n) => n.id);

  return {
    selectedId,
    upstreamIds,
    downstreamIds,
    highlightedEdgeIds,
    rootPaths,
    exclusiveRemovalIds,
  };
}
