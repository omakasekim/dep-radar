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
  /** Exact ids of the dependencies present in the lockfile. */
  depIds: string[];
}

interface ParsedLock {
  projectName: string;
  packages: RawPkg[];
  scriptsRecorded: boolean;
  /** Names the project itself lists, as far as the lockfile tells them apart from those of its workspaces. */
  rootDependencies?: string[];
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
  // No real expression is this long; the limit keeps hostile nesting cheap.
  if (license.length > 1000) return 'unknown';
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

// Matched at the start and up to a word end, so "LicenseRef-Limited" is not "MIT".
const STRONG_COPYLEFT = /^(A?GPL)(?=V?\d|[-\s+]|$)/;
const WEAK_COPYLEFT = /^(LGPL|MPL|EPL|EUPL|CDDL)(?=V?\d|[-\s+]|$)/;
const PERMISSIVE = /^(MIT|ISC|BSD|APACHE|0BSD|CC0|UNLICENSE|ZLIB|BLUEOAK|PYTHON-2|PSF|UNICODE|WTFPL|X11|NCSA|POSTGRESQL|BSL-1\.0|CC-BY-\d)(?![A-Z])/;

function classifySingleLicense(license: string): LicenseTier {
  const l = license.trim().toUpperCase().replace(/^THE\s/, '').replace(/^GNU\s/, '');
  // Old Cargo manifests write "MIT/Apache-2.0" for a choice.
  if (/^[\w.+-]+(\/[\w.+-]+)+$/.test(l)) {
    return l.split('/').map(classifySingleLicense).reduce((best, t) => (TIER_RANK[t] < TIER_RANK[best] ? t : best));
  }
  if (STRONG_COPYLEFT.test(l)) return 'strong-copyleft';
  if (WEAK_COPYLEFT.test(l)) return 'weak-copyleft';
  return PERMISSIVE.test(l) ? 'permissive' : 'unknown';
}

/** Flags other than `install-script` are guesses from well-known package names; no lockfile records them. */
export function inferCapabilities(name: string, hasInstallScript: boolean, depNames: string[]): CapabilityFlag[] {
  const n = name.toLowerCase();
  const flags = new Set<CapabilityFlag>();
  if (hasInstallScript) flags.add('install-script');
  if (/(^|[-_/])(axios|fetch|undici|got|superagent|reqwest|hyper|httpx|aiohttp|urllib3|ws|socket|grpc|grpcio|tonic)(?![a-z0-9])/.test(n)) {
    flags.add('network');
  }
  if (/(^|[-_/])(fs-extra|rimraf|glob|globby|chokidar|tar|unzip|walkdir|tempfile|multer)(?![a-z0-9])/.test(n)) {
    flags.add('filesystem');
  }
  if (/(^|[-_/])(execa|cross-spawn|shelljs|child|spawn)(?![a-z0-9])/.test(n)) {
    flags.add('child-process');
  }
  if (
    /(^|[-_/])(sharp|esbuild|canvas|sqlite3|bcrypt|ffi|napi|node-gyp|cc|bindgen|cmake|libc|ring|openssl-sys|cryptography|pydantic-core|numpy|torch)(?![a-z0-9])/.test(n) ||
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
  /** Peers npm must install (optional ones left out). */
  requiredPeers?: Record<string, string>;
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

type JsonRecord = Record<string, unknown>;

/** Rewrites the nested `dependencies` tree of lockfile v1 as the flat `packages` map of v2/v3. */
function packagesFromV1(tree: JsonRecord): JsonRecord {
  const packages: JsonRecord = {};
  const required = new Set<string>();
  const walk = (deps: JsonRecord, prefix: string) => {
    for (const [name, meta] of Object.entries(deps)) {
      if (!isRecord(meta)) continue;
      const path = `${prefix}node_modules/${name}`;
      const requires = specMap(meta.requires);
      for (const d of Object.keys(requires ?? {})) required.add(d);
      packages[path] = { version: meta.version, dependencies: requires };
      if (isRecord(meta.dependencies)) walk(meta.dependencies, `${path}/`);
    }
  };
  walk(tree, '');
  // v1 does not say what the project itself asks for: take the top-level packages nothing else requires.
  packages[''] = { dependencies: Object.fromEntries(Object.keys(tree).filter((n) => !required.has(n)).map((n) => [n, ''])) };
  return packages;
}

function parsePackageLockJson(text: string): ParsedLock {
  const data: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!isRecord(data)) throw new Error('Not a package-lock.json lockfile: expected a JSON object');
  const projectName = typeof data.name === 'string' && data.name ? data.name : 'npm-workspace';
  const scriptsRecorded = isRecord(data.packages);
  const source = isRecord(data.packages) ? data.packages : isRecord(data.dependencies) ? packagesFromV1(data.dependencies) : {};

  // Folders that links point to are the project's own packages; private ones often have no version.
  const linkTargets = new Set<unknown>();
  for (const meta of Object.values(source)) if (isRecord(meta) && meta.link === true) linkTargets.add(meta.resolved);

  // Keep only well-formed entries so hostile or truncated files cannot produce broken nodes.
  const packages = new Map<string, PackageLockEntry>();
  for (const [pkgPath, meta] of Object.entries(source)) {
    if (!isRecord(meta)) continue;
    const version = typeof meta.version === 'string' && meta.version ? meta.version : linkTargets.has(pkgPath) ? 'workspace' : undefined;
    if (pkgPath !== '' && meta.link !== true && !version) continue;
    const peerMeta = isRecord(meta.peerDependenciesMeta) ? meta.peerDependenciesMeta : {};
    const isOptionalPeer = (name: string) => {
      const m = Object.hasOwn(peerMeta, name) ? peerMeta[name] : undefined;
      return isRecord(m) && m.optional === true;
    };
    packages.set(pkgPath, {
      name: typeof meta.name === 'string' ? meta.name : undefined,
      version,
      license: typeof meta.license === 'string' ? meta.license : undefined,
      resolved: typeof meta.resolved === 'string' ? meta.resolved : undefined,
      link: meta.link === true,
      hasInstallScript: meta.hasInstallScript === true,
      dependencies: specMap(meta.dependencies),
      devDependencies: specMap(meta.devDependencies),
      optionalDependencies: specMap(meta.optionalDependencies),
      requiredPeers: Object.fromEntries(Object.entries(specMap(meta.peerDependencies) ?? {}).filter(([n]) => !isOptionalPeer(n))),
    });
  }
  // Workspace packages appear twice: "node_modules/<name>" (link) and "<dir>" (the real entry).
  const linkNameByTarget = new Map<string, string>();
  for (const [pkgPath, meta] of packages) {
    if (meta.link && meta.resolved !== undefined) {
      linkNameByTarget.set(meta.resolved, pkgPath.slice(pkgPath.lastIndexOf('node_modules/') + 'node_modules/'.length));
    }
  }
  const nameForPath = (pkgPath: string, meta: PackageLockEntry): string => {
    if (meta.name) return meta.name;
    const linked = linkNameByTarget.get(pkgPath);
    if (linked) return linked;
    const nmIdx = pkgPath.lastIndexOf('node_modules/');
    return nmIdx >= 0 ? pkgPath.slice(nmIdx + 'node_modules/'.length) : pkgPath;
  };
  const idByPath = new Map<string, string>();
  for (const [pkgPath, meta] of packages) {
    if (pkgPath !== '' && !meta.link && meta.version) idByPath.set(pkgPath, `${nameForPath(pkgPath, meta)}@${meta.version}`);
  }
  for (const [pkgPath, meta] of packages) {
    const target = meta.link && meta.resolved !== undefined ? idByPath.get(meta.resolved) : undefined;
    if (target) idByPath.set(pkgPath, target);
  }
  // npm's lookup: <pkg>/node_modules/<dep>, then each ancestor's node_modules, then the root.
  const resolveDep = (fromPath: string, dep: string): string | undefined => {
    let base = fromPath;
    for (;;) {
      const hit = idByPath.get(base ? `${base}/node_modules/${dep}` : `node_modules/${dep}`);
      if (hit) return hit;
      if (!base) return undefined;
      const idx = base.lastIndexOf('/node_modules/');
      base = idx >= 0 ? base.slice(0, idx) : '';
    }
  };

  // Direct = what the project and each of its workspace packages list, plus those packages themselves.
  const directIds = new Set<string>();
  const rawList: RawPkg[] = [];
  for (const [pkgPath, meta] of packages) {
    const isLocal = pkgPath === '' || linkNameByTarget.has(pkgPath);
    const depNames = [
      ...new Set([meta.dependencies, meta.optionalDependencies, meta.requiredPeers, isLocal ? meta.devDependencies : undefined].flatMap((m) => Object.keys(m ?? {}))),
    ];
    const depIds = depNames.map((d) => resolveDep(pkgPath, d)).filter((id): id is string => Boolean(id));
    if (isLocal) for (const id of depIds) directIds.add(id);
    const id = idByPath.get(pkgPath);
    if (pkgPath === '' || meta.link || !id) continue;
    if (isLocal) directIds.add(id);
    rawList.push({
      id,
      name: nameForPath(pkgPath, meta),
      version: meta.version!,
      direct: false,
      license: meta.license ?? LICENSE_NOT_RECORDED,
      hasInstallScript: Boolean(meta.hasInstallScript),
      depNames,
      depIds,
    });
  }
  for (const p of rawList) p.direct = directIds.has(p.id);
  const root = packages.get('');
  const rootDependencies = [root?.dependencies, root?.devDependencies, root?.optionalDependencies, root?.requiredPeers].flatMap((m) => Object.keys(m ?? {}));
  return { projectName, packages: rawList, scriptsRecorded, rootDependencies };
}

/** Splits "key: value" at the colon that ends a YAML key; quotes around either side are dropped. */
function yamlEntry(line: string): [key: string, value: string] {
  const quoted = /^(['"])(.*?)\1:\s*(.*)$/.exec(line);
  if (quoted) return [quoted[2], unquote(quoted[3])];
  const i = line.endsWith(':') && !line.includes(': ') ? line.length - 1 : line.indexOf(': ');
  return i < 0 ? [line, ''] : [line.slice(0, i), unquote(line.slice(i + 2))];
}

const unquote = (s: string) => s.trim().replace(/^(['"])(.*)\1$/, '$2');

/** Name and version of a pnpm package key: "a@1.0.0(peer@2)", "/a@1.0.0" (v6) or "/a/1.0.0_peer@2" (v5). */
function pnpmKey(key: string): { name: string; version: string } | null {
  const spec = key.split('(')[0].replace(/^\//, '');
  const v5 = /^((?:@[^/@]+\/)?[^/@]+)\/(\d[^/_]*)(?:_.*)?$/.exec(spec);
  if (v5) return { name: v5[1], version: v5[2] };
  // The first "@" after the name: URLs in the version part can contain more of them.
  const at = spec.indexOf('@', 1);
  return at > 0 ? { name: spec.slice(0, at), version: spec.slice(at + 1) } : null;
}

const PNPM_DEP_SECTIONS = new Set(['dependencies', 'devDependencies', 'optionalDependencies']);

function parsePnpmLockYaml(yaml: string): ParsedLock {
  // pnpm 11 can put a document about pnpm itself first; the project is the last one.
  const text = yaml.split(/^---\s*$/m).pop()!;
  const byId = new Map<string, RawPkg>();
  const refsById = new Map<string, [name: string, ref: string][]>();
  const directRefs: [name: string, ref: string][] = [];
  const isV5 = /^lockfileVersion:\s*['"]?5/m.test(text);
  let sawRequiresBuild = false;
  let lockVersion = 0;

  let section = '';
  let curPkg: RawPkg | null = null;
  let inDeps = false;
  let curDep = '';

  // YAML writes a key of more than 1,024 characters, such as one with many peers, as "? key" and ": value" below it.
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.replace(/^ {2}\? (.*\S)\s*$/, '  $1:').replace(/^ {2}: /, '    '));
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = raw.search(/\S/);
    const [key, value] = yamlEntry(trimmed);

    if (indent === 0) {
      section = PNPM_DEP_SECTIONS.has(key) ? 'root-deps' : key;
      if (key === 'lockfileVersion') lockVersion = Number.parseFloat(value) || 0;
      curPkg = null;
      inDeps = false;
      continue;
    }

    if (section === 'importers' || section === 'root-deps') {
      // Under "importers" everything sits four columns deeper than in a single-project lockfile.
      const base = section === 'importers' ? 6 : 2;
      if (indent < base) inDeps = indent === base - 2 && PNPM_DEP_SECTIONS.has(key);
      else if (section === 'root-deps' || inDeps) {
        if (indent === base) {
          curDep = key;
          if (value) directRefs.push([key, value]);
        } else if (key === 'version') directRefs.push([curDep, value]);
      }
      continue;
    }
    if (section !== 'packages' && section !== 'snapshots') continue;

    if (indent === 2) {
      const parsed = pnpmKey(trimmed.endsWith(': {}') ? yamlEntry(trimmed.slice(0, -3))[0] : key);
      curPkg = null;
      inDeps = false;
      if (parsed) {
        const id = `${parsed.name}@${parsed.version}`;
        curPkg = byId.get(id) ?? { id, ...parsed, direct: false, license: LICENSE_NOT_RECORDED, hasInstallScript: false, depNames: [], depIds: [] };
        byId.set(id, curPkg);
      }
    } else if (curPkg && indent === 4) {
      inDeps = key === 'dependencies' || key === 'optionalDependencies';
      if (key === 'requiresBuild') {
        curPkg.hasInstallScript = value === 'true';
        sawRequiresBuild = true;
      } else if (key === 'license' && value) curPkg.license = value;
    } else if (curPkg && inDeps && indent === 6) {
      const refs = refsById.get(curPkg.id) ?? [];
      refs.push([key, value]);
      refsById.set(curPkg.id, refs);
      if (!curPkg.depNames.includes(key)) curPkg.depNames.push(key);
    }
  }

  // A reference is a version ("1.0.0(peer@2)"), or a whole package key when the dependency is aliased.
  const resolveRef = ([name, ref]: [string, string]): string | undefined => {
    const version = isV5 ? ref.split('_')[0] : ref.split('(')[0];
    if (byId.has(`${name}@${version}`)) return `${name}@${version}`;
    const key = pnpmKey(ref);
    return key && byId.has(`${key.name}@${key.version}`) ? `${key.name}@${key.version}` : undefined;
  };
  for (const [id, refs] of refsById) byId.get(id)!.depIds = refs.map(resolveRef).filter((d): d is string => Boolean(d));
  for (const ref of directRefs) {
    const id = resolveRef(ref);
    if (id) byId.get(id)!.direct = true;
  }
  return { projectName: 'pnpm-workspace', packages: Array.from(byId.values()), scriptsRecorded: sawRequiresBuild || (lockVersion > 0 && lockVersion < 9) };
}

interface DepRef {
  name: string;
  version?: string;
}

/** Returns the body of the top-level `dependencies = [ ... ]` array, skipping brackets nested inside it. */
function extractDependencyArray(block: string, key = /^dependencies\s*=\s*\[/m): string | null {
  const head = key.exec(block);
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

function uvRefs(body: string): DepRef[] {
  const refs: DepRef[] = [];
  for (const m of body.matchAll(/\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g)) {
    const n = /(?:^|[\s,])name\s*=\s*"([^"]+)"/.exec(m[1]);
    if (!n) continue;
    const v = /(?:^|[\s,])version\s*=\s*"([^"]+)"/.exec(m[1]);
    refs.push({ name: n[1], version: v?.[1] });
  }
  return refs;
}

function uvGroupRefs(rawBlock: string): DepRef[] {
  const refs: DepRef[] = [];
  for (const table of rawBlock.split(/^(?=\[package\.)/m).slice(1)) {
    if (!/^\[package\.(optional-dependencies|dev-dependencies)\]/.test(table)) continue;
    const header = /^[\w."-]+\s*=\s*\[/gm;
    for (let m = header.exec(table); m; m = header.exec(table)) {
      refs.push(...uvRefs(extractDependencyArray(table.slice(m.index), /^[\w."-]+\s*=\s*\[/m) ?? ''));
    }
  }
  return refs;
}

function parseTomlLockfile(text: string, ecosystem: 'cargo' | 'uv'): ParsedLock {
  const blocks = text.replace(/\r\n/g, '\n').split(/^\[\[package\]\]/m).slice(1);
  const rawList: RawPkg[] = [];
  const refsById = new Map<RawPkg, DepRef[]>();
  let rootPkgName = ecosystem === 'cargo' ? 'cargo-workspace' : 'uv-workspace';
  let rootRefs: DepRef[] | null = null;
  const locals: { pkg: RawPkg; isDot: boolean }[] = [];

  for (const rawBlock of blocks) {
    // Only the [[package]] table itself; [package.metadata], [[patch.unused]] etc. follow it.
    const sub = /^\[/m.exec(rawBlock);
    const block = sub ? rawBlock.slice(0, sub.index) : rawBlock;
    const nameMatch = /^name\s*=\s*"([^"]+)"/m.exec(block);
    const verMatch = /^version\s*=\s*"([^"]+)"/m.exec(block);
    const sourceLine = /^source\s*=\s*(.*)$/m.exec(block)?.[1] ?? null;
    // uv leaves the version out when the project computes it at build time.
    const isUvLocal = ecosystem === 'uv' && /^\{\s*(virtual|editable|directory)\s*=/.test(sourceLine ?? '');
    const version = verMatch?.[1] ?? (isUvLocal ? 'workspace' : undefined);
    if (!nameMatch || !version) continue;
    const name = nameMatch[1];
    const licMatch = /^license\s*=\s*"([^"]+)"/m.exec(block);

    const refs: DepRef[] = [];
    const depsBody = extractDependencyArray(block);
    if (depsBody) {
      if (ecosystem === 'cargo') {
        // "name", "name version" or "name version (source)"
        for (const m of depsBody.matchAll(/"([^"\n]*)"/g)) {
          const [name, version] = m[1].split(' ');
          if (name) refs.push({ name, version });
        }
      } else {
        refs.push(...uvRefs(depsBody));
      }
    }
    // uv keeps extras and dev groups in tables of their own; those packages are installed too.
    const extraRefs = ecosystem === 'uv' ? uvGroupRefs(rawBlock) : [];
    refs.push(...extraRefs);

    const pkg: RawPkg = {
      id: `${name}@${version}`,
      name,
      version,
      direct: false,
      license: licMatch?.[1] ?? LICENSE_NOT_RECORDED,
      // A Python package without wheels, or taken from git, runs its own build code when it is installed.
      hasInstallScript: ecosystem === 'uv' && (/^sdist\s*=/m.test(block) || /^\{\s*git\s*=/.test(sourceLine ?? '')) && !/^wheels\s*=/m.test(block),
      depNames: [...new Set(refs.map((r) => r.name))],
      depIds: [],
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
    for (const d of p.depIds) if (localIds.has(d)) patched.add(d);
  }
  const members = locals.filter((l) => l !== root && !patched.has(l.pkg.id)).map((l) => l.pkg);

  let directIds: Set<string>;
  if (rootRefs || members.length > 0) {
    // Direct = what the root and every workspace member list in their own dependencies, plus the members.
    directIds = new Set([...(rootRefs ?? []).map(resolveRef).filter((id): id is string => Boolean(id))]);
    for (const m of members) {
      directIds.add(m.id);
      for (const d of m.depIds) directIds.add(d);
    }
    if (!root && members.length > 1) {
      // Name the workspace after its only top-level member (one no other member depends on), if there is one.
      const usedByMember = new Set(members.flatMap((m) => m.depIds));
      const tops = members.filter((m) => !usedByMember.has(m.id));
      if (tops.length === 1) rootPkgName = tops[0].name;
    } else if (!root && members.length === 1) {
      rootPkgName = members[0].name;
    }
  } else {
    // No local package at all (a hand-trimmed lockfile): fall back to packages nothing depends on.
    const referenced = new Set<string>();
    for (const p of rawList) for (const d of p.depIds) referenced.add(d);
    directIds = new Set(rawList.filter((p) => !referenced.has(p.id)).map((p) => p.id));
  }
  for (const p of rawList) p.direct = directIds.has(p.id);

  return { projectName: rootPkgName, packages: rawList, scriptsRecorded: ecosystem === 'uv' };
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
    return trimmed.includes('{ name =') || /^requires-python\s*=/m.test(trimmed) ? 'uv' : 'cargo';
  }
  return 'pnpm';
}

const UNSUPPORTED: [name: string, looksLike: RegExp][] = [
  ['yarn.lock', /^# yarn lockfile v\d|^__metadata:/m],
  ['bun.lock', /^\s*\{\s*"lockfileVersion": \d+,(?:\s*"configVersion": \d+,)?\s*"workspaces":/],
  // Keys of a [[package]] in Python lockfiles; Cargo.lock and uv.lock have none of them.
  ['poetry.lock or pdm.lock', /^(?:python-versions|requires_python|content-hash|content_hash)\s*=/m],
];

/**
 * Reads a lockfile. Throws when the text is not one of the four formats; a graph without nodes
 * means a project that depends on nothing.
 */
export function analyzeLockfile(text: string, filename = ''): DepGraph {
  const unsupported = UNSUPPORTED.find(([, looksLike]) => looksLike.test(text));
  if (unsupported) throw new Error(`${unsupported[0]} is not supported; expected package-lock.json, pnpm-lock.yaml, Cargo.lock or uv.lock`);
  const ecosystem = detectLockfileEcosystem(text, filename);
  const parsed =
    ecosystem === 'npm'
      ? parsePackageLockJson(text)
      : ecosystem === 'pnpm'
        ? parsePnpmLockYaml(text)
        : parseTomlLockfile(text, ecosystem);

  if (parsed.packages.length === 0 && !(ecosystem === 'npm' ? /"lockfileVersion"\s*:/ : ecosystem === 'pnpm' ? /^lockfileVersion:/m : /^version\s*=\s*\d/m).test(text)) {
    throw new Error('no packages found; expected package-lock.json, pnpm-lock.yaml, Cargo.lock or uv.lock');
  }

  // npm can install the same version in several places; it is one package here.
  const byId = new Map<string, RawPkg>();
  for (const p of parsed.packages) {
    const first = byId.get(p.id);
    if (!first) {
      byId.set(p.id, p);
      continue;
    }
    first.direct ||= p.direct;
    first.hasInstallScript ||= p.hasInstallScript;
    first.depNames = [...new Set([...first.depNames, ...p.depNames])];
    first.depIds = [...new Set([...first.depIds, ...p.depIds])];
  }
  const packages = [...byId.values()];
  const byName = new Map<string, RawPkg[]>();

  for (const p of packages) {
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
  const adj = new Map<string, string[]>();
  const revAdj = new Map<string, string[]>();

  for (const p of packages) {
    const targets = [...new Set(p.depIds)].filter((id) => id !== p.id && byId.has(id));
    adj.set(p.id, targets);
    for (const target of targets) {
      edges.push({ id: `${p.id}->${target}`, source: p.id, target });
      const rev = revAdj.get(target);
      if (rev) rev.push(p.id);
      else revAdj.set(target, [p.id]);
    }
  }

  // BFS depth from direct roots
  const depthMap = new Map<string, number>();
  const queue: string[] = [];
  for (const p of packages) {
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

  const nodes: DepNode[] = packages.map((p) => {
    const depth = depthMap.get(p.id) ?? 0;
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

  const maxDepth = nodes.reduce((max, n) => Math.max(max, n.depth), 0);
  return {
    ecosystem,
    projectName: parsed.projectName,
    nodes,
    edges,
    duplicateNames,
    rootDependencies: parsed.rootDependencies ?? [],
    stats: {
      totalPackages: nodes.length,
      directCount: nodes.filter((n) => n.direct).length,
      maxDepth,
      duplicatePackages: duplicateNames.length,
      scriptCount: nodes.filter((n) => n.capabilities.includes('install-script')).length,
      scriptsRecorded: parsed.scriptsRecorded,
      highRiskCount: nodes.filter((n) => n.riskScore >= 40).length,
      copyleftCount: nodes.filter((n) => n.licenseTier === 'weak-copyleft' || n.licenseTier === 'strong-copyleft').length,
    },
  };
}

/** Packages that only the removed ones brought in, plus the removed ones themselves. */
export function findPruned(graph: DepGraph, removed: ReadonlySet<string>): Set<string> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const reach = (skip: ReadonlySet<string>) => {
    const seen = new Set(graph.nodes.filter((n) => n.direct && !skip.has(n.id)).map((n) => n.id));
    for (const id of seen) {
      for (const dep of byId.get(id)?.dependencies ?? []) if (!skip.has(dep)) seen.add(dep);
    }
    return seen;
  };
  const before = reach(new Set());
  const after = reach(removed);
  return new Set(graph.nodes.filter((n) => removed.has(n.id) || (before.has(n.id) && !after.has(n.id))).map((n) => n.id));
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
      if (!visitedPathNodes.has(parent)) {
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
