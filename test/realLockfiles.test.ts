import { describe, expect, it } from 'vitest';
import { analyzeLockfile } from '../src/core/lockfileParser.ts';

const CARGO_DUPES = `version = 4

[[package]]
name = "app"
version = "0.1.0"
dependencies = [
 "old-user",
 "rand 0.9.2",
]

[[package]]
name = "old-user"
version = "1.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
dependencies = [
 "rand 0.8.5",
]

[[package]]
name = "rand"
version = "0.8.5"
source = "registry+https://github.com/rust-lang/crates.io-index"
dependencies = [
 "rand_core 0.6.4",
]

[[package]]
name = "rand"
version = "0.9.2"
source = "registry+https://github.com/rust-lang/crates.io-index"
dependencies = [
 "rand_core 0.9.3",
]

[[package]]
name = "rand_core"
version = "0.6.4"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "rand_core"
version = "0.9.3"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "both"
version = "1.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
dependencies = [
 "rand 0.8.5 (registry+https://github.com/rust-lang/crates.io-index)",
 "rand 0.9.2 (registry+https://github.com/rust-lang/crates.io-index)",
]
`;

const UV_EXTRAS = `version = 1

[[package]]
name = "api"
version = "0.1.0"
source = { virtual = "." }
dependencies = [
    { name = "uvicorn", extra = ["standard"] },
    { name = "numpy", version = "1.26.4", source = { registry = "https://pypi.org/simple" }, marker = "python_full_version < '3.12'" },
    { name = "numpy", version = "2.1.0", source = { registry = "https://pypi.org/simple" }, marker = "python_full_version >= '3.12'" },
    { name = "httpx" },
]

[[package]]
name = "uvicorn"
version = "0.32.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "numpy"
version = "1.26.4"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "numpy"
version = "2.1.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "httpx"
version = "0.28.1"
source = { registry = "https://pypi.org/simple" }
`;

const deps = (g: ReturnType<typeof analyzeLockfile>, id: string) =>
  [...(g.nodes.find((n) => n.id === id)?.dependencies ?? [])].sort();

describe('versioned dependency references', () => {
  it('links Cargo "name version" references to that exact version', () => {
    const g = analyzeLockfile(CARGO_DUPES, 'Cargo.lock');
    expect(deps(g, 'old-user@1.0.0')).toEqual(['rand@0.8.5']);
    expect(deps(g, 'rand@0.9.2')).toEqual(['rand_core@0.9.3']);
    expect(deps(g, 'rand@0.8.5')).toEqual(['rand_core@0.6.4']);
    expect(deps(g, 'both@1.0.0')).toEqual(['rand@0.8.5', 'rand@0.9.2']);
    expect(g.nodes.find((n) => n.id === 'rand@0.9.2')?.direct).toBe(true);
    expect(g.nodes.find((n) => n.id === 'rand@0.8.5')?.direct).toBe(false);
  });

  it('reads every uv dependency, including ones with extras and pinned versions', () => {
    const g = analyzeLockfile(UV_EXTRAS, 'uv.lock');
    const api = g.nodes.find((n) => n.name === 'api');
    const direct = g.nodes.filter((n) => n.direct).map((n) => n.id).sort();
    expect(api ?? direct).toBeTruthy();
    expect(direct).toEqual(['httpx@0.28.1', 'numpy@1.26.4', 'numpy@2.1.0', 'uvicorn@0.32.0']);
  });
});

describe('hostile lockfiles', () => {
  it('ignores package-lock entries with the wrong types instead of producing broken nodes', () => {
    const text = JSON.stringify({
      name: 'x',
      packages: {
        '': { dependencies: { a: '1' } },
        'node_modules/a': { version: '1.0.0', license: 7, dependencies: { b: 3 } },
        'node_modules/b': { version: 5 },
        'node_modules/c': null,
        'node_modules/d': 'str',
      },
    });
    const g = analyzeLockfile(text, 'package-lock.json');
    expect(g.nodes.map((n) => n.id)).toEqual(['a@1.0.0']);
    for (const n of g.nodes) {
      expect(typeof n.version).toBe('string');
      expect(typeof n.license).toBe('string');
    }
  });

  it('rejects JSON that is not a lockfile object with a clear error', () => {
    expect(() => analyzeLockfile('[1,2]', 'package-lock.json')).toThrow(/lockfile/i);
    expect(() => analyzeLockfile('null', 'package-lock.json')).toThrow(/lockfile/i);
  });
});
