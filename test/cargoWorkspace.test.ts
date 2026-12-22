import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeLockfile } from '../src/core/lockfileParser.ts';

const read = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

describe('Cargo workspace with several local crates', () => {
  // Real lockfile from the 17-member rea workspace, plus a [patch] path override (vendor/wgpu-hal).
  const lock = read('rea-workspace.Cargo.lock');
  const { members } = JSON.parse(read('rea-workspace.members.json')) as { members: Record<string, string[]> };
  const graph = analyzeLockfile(lock, 'Cargo.lock');
  const direct = new Set(graph.nodes.filter((n) => n.direct).map((n) => n.name));

  it('marks exactly the members and what their own manifests depend on as direct', () => {
    const expected = new Set([...Object.keys(members), ...Object.values(members).flat()]);
    expect([...direct].sort()).toEqual([...expected].sort());
    // Where several versions of a crate are locked, only the version a member uses is direct.
    for (const name of ['thiserror', 'windows-sys']) {
      const versions = graph.nodes.filter((n) => n.name === name);
      expect(versions.length).toBeGreaterThan(1);
      expect(versions.filter((n) => n.direct).length).toBeLessThan(versions.length);
    }
  });

  it('keeps crates the members use directly even when other crates also depend on them', () => {
    // serde is used by many members and by many registry crates; the old rule (nothing depends on it) missed it.
    for (const name of ['serde', 'serde_json', 'thiserror', 'rea-evidence', 'rea-engine']) expect(direct.has(name)).toBe(true);
  });

  it('does not treat a [patch] path override as a workspace member', () => {
    const hal = graph.nodes.find((n) => n.name === 'wgpu-hal')!;
    expect(hal).toBeDefined();
    expect(hal.direct).toBe(false);
    expect(hal.depth).toBeGreaterThan(1);
  });

  it('builds every member edge from the lockfile', () => {
    for (const [name, deps] of Object.entries(members)) {
      const node = graph.nodes.find((n) => n.name === name)!;
      const names = new Set(node.dependencies.map((id) => graph.nodes.find((n) => n.id === id)!.name));
      for (const d of deps) expect(names.has(d), `${name} -> ${d}`).toBe(true);
    }
  });
});

describe('small synthetic workspaces', () => {
  const ws = `version = 4

[[package]]
name = "app"
version = "0.1.0"
dependencies = [
 "core",
 "serde",
]

[[package]]
name = "core"
version = "0.1.0"
dependencies = [
 "log",
 "serde",
]

[[package]]
name = "log"
version = "0.4.22"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "serde"
version = "1.0.210"
source = "registry+https://github.com/rust-lang/crates.io-index"
dependencies = [
 "serde_derive",
]

[[package]]
name = "serde_derive"
version = "1.0.210"
source = "registry+https://github.com/rust-lang/crates.io-index"
`;

  it('uses each member dependency list and names the workspace after its top member', () => {
    const g = analyzeLockfile(ws, 'Cargo.lock');
    expect(g.projectName).toBe('app');
    expect(g.nodes.filter((n) => n.direct).map((n) => n.name).sort()).toEqual(['app', 'core', 'log', 'serde']);
    expect(g.nodes.find((n) => n.name === 'serde_derive')!.depth).toBe(2);
  });

  it('keeps the generic name when several members are top-level', () => {
    const g = analyzeLockfile(ws.replace('name = "log"\nversion = "0.4.22"\nsource = "registry+https://github.com/rust-lang/crates.io-index"', 'name = "xtask"\nversion = "0.1.0"'), 'Cargo.lock');
    expect(g.projectName).toBe('cargo-workspace');
    expect(g.nodes.find((n) => n.name === 'xtask')!.direct).toBe(true);
  });
});
