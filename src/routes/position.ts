import type { Identity } from '../permissions/index.ts';
import { accountIdentity } from '../permissions/index.ts';

/** Something an attacker can hold. Two positions are the same when their ids are. */
export type Position = { id: string; label: string } & (
  | { kind: 'app'; namespace: string }
  | { kind: 'identity'; identity: Identity }
  /** A pod in this namespace with settings of the attacker's choice. */
  | { kind: 'new-pod'; namespace: string }
  | { kind: 'goal'; goal: Goal }
);

export const GOALS = ['cluster', 'machine'] as const;
export type Goal = (typeof GOALS)[number];

export const WHOLE_CLUSTER: Position = {
  kind: 'goal',
  goal: 'cluster',
  id: 'goal cluster',
  label: 'the whole cluster',
};
export const MACHINE: Position = {
  kind: 'goal',
  goal: 'machine',
  id: 'goal machine',
  label: 'a machine in the cluster',
};

export function account(namespace: string, name: string): Position {
  return {
    kind: 'identity',
    identity: accountIdentity({ namespace, name }),
    id: `account ${namespace}/${name}`,
    label: `service account ${namespace}/${name}`,
  };
}

export function user(name: string): Position {
  const identity = { user: name, groups: ['system:authenticated'] };
  return { kind: 'identity', identity, id: `user ${name}`, label: `user ${name}` };
}

/** Somebody in this group. Which user it is doesn't matter. */
export function group(name: string): Position {
  // Kubernetes adds the second group to every claim except this one.
  const groups = name === 'system:unauthenticated' ? [name] : [name, 'system:authenticated'];
  const identity = { user: '', groups };
  return { kind: 'identity', identity, id: `group ${name}`, label: `group ${name}` };
}

export const ANONYMOUS: Position = {
  kind: 'identity',
  identity: { user: 'system:anonymous', groups: ['system:unauthenticated'] },
  id: 'anonymous',
  label: 'nobody in particular (anonymous)',
};

export function newPod(namespace: string): Position {
  return {
    kind: 'new-pod',
    namespace,
    id: `new-pod ${namespace}`,
    label: `a pod of your own in ${namespace}`,
  };
}
