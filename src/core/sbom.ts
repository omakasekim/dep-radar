import type { DepGraph, DepNode } from './types.ts';

const PURL_TYPE = { npm: 'npm', pnpm: 'npm', cargo: 'cargo', uv: 'pypi' } as const;

function purl(n: DepNode, ecosystem: DepGraph['ecosystem']): string {
  const type = PURL_TYPE[ecosystem];
  const name = type === 'pypi' ? n.name.toLowerCase().replace(/_/g, '-') : n.name;
  const path = name.split('/').map(encodeURIComponent).join('/');
  return `pkg:${type}/${path}${n.version === 'workspace' ? '' : `@${encodeURIComponent(n.version)}`}`;
}

/** A CycloneDX 1.5 document. Licenses appear only where the lockfile records them. */
export function toCycloneDx(graph: DepGraph, timestamp = new Date().toISOString()) {
  const rootRef = `project:${graph.projectName}`;
  const refs = new Map(graph.nodes.map((n) => [n.id, purl(n, graph.ecosystem)]));
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    metadata: {
      timestamp,
      tools: { components: [{ type: 'application', name: 'dep-radar' }] },
      component: { type: 'application', 'bom-ref': rootRef, name: graph.projectName },
    },
    components: graph.nodes.map((n) => ({
      type: 'library',
      'bom-ref': refs.get(n.id)!,
      name: n.name,
      ...(n.version === 'workspace' ? {} : { version: n.version }),
      purl: refs.get(n.id)!,
      ...(n.license === 'UNKNOWN'
        ? {}
        : { licenses: [/\s(OR|AND|WITH)\s/.test(n.license) ? { expression: n.license } : { license: { name: n.license } }] }),
    })),
    dependencies: [
      { ref: rootRef, dependsOn: graph.nodes.filter((n) => n.direct).map((n) => refs.get(n.id)!) },
      ...graph.nodes.map((n) => ({ ref: refs.get(n.id)!, dependsOn: n.dependencies.map((d) => refs.get(d)!) })),
    ],
  };
}
