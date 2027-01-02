/**
 * Creates, stamps, guards and deletes the throwaway kind cluster the proof runs on.
 * Side effects only; the decision of whether a cluster is ours lives in guard.ts.
 * CI only — kind is never run on a laptop.
 *
 * Usage:
 *   node ci/prove/cluster.ts create   # make the cluster and stamp it as ours
 *   node ci/prove/cluster.ts guard    # throw unless the current cluster is the one we made
 *   node ci/prove/cluster.ts delete   # tear it down and forget the local marker
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  CLUSTER_NAME,
  confirmOurs,
  MARKER_NAMESPACE,
  newId,
  ownerMarker,
  RefusedError,
} from './guard.ts';

/** Where the id of the cluster we created this run is kept. Never committed. */
const MARKER_FILE = '.proof-marker';

function run(command: string, args: string[], input?: string): string {
  const result = spawnSync(command, args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with ${result.status ?? result.signal}`);
  }
  return result.stdout;
}

function currentContext(): string {
  return run('kubectl', ['config', 'current-context']).trim();
}

function localId(): string | null {
  return existsSync(MARKER_FILE) ? readFileSync(MARKER_FILE, 'utf8').trim() || null : null;
}

/** Reads the cluster's stamp, or null if it has none. */
function clusterId(): string | null {
  const result = spawnSync(
    'kubectl',
    ['get', 'configmap', 'owner', '-n', MARKER_NAMESPACE, '-o', 'jsonpath={.data.id}'],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) return null; // no namespace or no configmap: not stamped
  return result.stdout.trim() || null;
}

function create(): void {
  const id = newId();
  run('kind', ['create', 'cluster', '--name', CLUSTER_NAME, '--wait', '90s']);
  run('kubectl', ['create', 'namespace', MARKER_NAMESPACE]);
  run('kubectl', ['apply', '-f', '-'], JSON.stringify(ownerMarker(id)));
  writeFileSync(MARKER_FILE, id);
  console.log(`created ${CLUSTER_NAME} and stamped it`);
}

/** Throws unless the current cluster is the throwaway one we created and stamped. */
export function guard(): void {
  confirmOurs({ context: currentContext(), localId: localId(), clusterId: clusterId() });
}

function remove(): void {
  run('kind', ['delete', 'cluster', '--name', CLUSTER_NAME]);
  rmSync(MARKER_FILE, { force: true });
  console.log(`deleted ${CLUSTER_NAME}`);
}

function main(): void {
  const command = process.argv[2];
  switch (command) {
    case 'create':
      return create();
    case 'guard':
      guard();
      return console.log('the current cluster is the one the runner created');
    case 'delete':
      return remove();
    default:
      throw new Error(`usage: node ci/prove/cluster.ts create|guard|delete (got ${command ?? ''})`);
  }
}

// Only run the CLI when invoked directly, so other scripts can import guard().
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    if (error instanceof RefusedError) {
      console.error(error.message);
      process.exit(2);
    }
    throw error;
  }
}
