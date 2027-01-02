/**
 * Safety gate for the proof runner. The runner executes real privilege-escalation
 * steps, so it must only ever touch a throwaway cluster it created itself. It stamps
 * the cluster it creates with a random id and keeps the same id in a local file; both
 * the kube-context name and the stamp have to match before any attack is run.
 */
import { randomUUID } from 'node:crypto';

/** The name of the throwaway kind cluster, and the context kind gives it. */
export const CLUSTER_NAME = 'cluster-paths-proof';
export const CONTEXT = `kind-${CLUSTER_NAME}`;

/** Where the cluster is stamped as one the runner made. */
export const MARKER_NAMESPACE = 'cluster-paths-proof-marker';
export const MARKER_NAME = 'owner';

/** Thrown when the target is not the cluster the runner just created. */
export class RefusedError extends Error {
  constructor(reason: string) {
    super(`refusing to run the proof on this cluster: ${reason}`);
    this.name = 'RefusedError';
  }
}

export function newId(): string {
  return randomUUID();
}

/** The ConfigMap that stamps a cluster as one the runner created this run. */
export function ownerMarker(id: string): unknown {
  return {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: MARKER_NAME, namespace: MARKER_NAMESPACE },
    data: { id },
  };
}

export interface Target {
  /** The current kube-context, from `kubectl config current-context`. */
  context: string;
  /** The id the runner wrote locally when it created a cluster this run, or null. */
  localId: string | null;
  /** The id read back from the cluster's stamp, or null if there is no stamp. */
  clusterId: string | null;
}

/**
 * Throws a RefusedError unless the target is the throwaway cluster the runner created
 * and stamped this run. Every branch here is a cluster the proof must not touch.
 */
export function confirmOurs({ context, localId, clusterId }: Target): void {
  if (context !== CONTEXT) {
    throw new RefusedError(
      `the current context is "${context}", not "${CONTEXT}" — the runner only touches the cluster it creates`,
    );
  }
  if (localId === null || localId === '') {
    throw new RefusedError(
      'no local marker was written: the runner did not create a cluster this run',
    );
  }
  if (clusterId === null || clusterId === '') {
    throw new RefusedError('the cluster carries no owner stamp: it was not created by the runner');
  }
  if (clusterId !== localId) {
    throw new RefusedError("the cluster's owner stamp is from a different run");
  }
}
