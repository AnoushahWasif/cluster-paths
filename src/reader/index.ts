import { Reader, ShapeError } from './fields.ts';
import { WORKLOAD_KINDS, type Cluster } from './model.ts';
import { Notices, printable, type Notice } from './notices.ts';
import {
  type Id,
  readBinding,
  readRole,
  readSecret,
  readServiceAccount,
  readWorkload,
} from './objects.ts';
import { parseFile, type InputFile, type RawObject } from './parse.ts';

export type { Cluster, InputFile, Notice };

export interface ReadResult {
  cluster: Cluster;
  notices: Notice[];
}

const RBAC = 'rbac.authorization.k8s.io';
const GROUPS: Record<string, string> = {
  ServiceAccount: '',
  Secret: '',
  Pod: '',
  ReplicationController: '',
  Role: RBAC,
  ClusterRole: RBAC,
  RoleBinding: RBAC,
  ClusterRoleBinding: RBAC,
  Deployment: 'apps',
  ReplicaSet: 'apps',
  StatefulSet: 'apps',
  DaemonSet: 'apps',
  Job: 'batch',
  CronJob: 'batch',
};
const CLUSTER_WIDE = new Set(['ClusterRole', 'ClusterRoleBinding']);

/** Reads exported files or manifests into one cluster. Never throws on bad input. */
export function readFiles(files: InputFile[]): ReadResult {
  const notices = new Notices();
  const found = new Map<string, Entry>();
  const ignored = new Map<string, number>();
  let withoutNamespace = 0;
  let withValues = 0;

  for (const file of files) {
    for (const raw of parseFile(file, notices)) {
      if (!isUsed(raw)) {
        const kind = printable(`${raw.kind} (${raw.apiVersion})`);
        ignored.set(kind, (ignored.get(kind) ?? 0) + 1);
        continue;
      }
      try {
        const entry = readObject(raw, notices);
        if (found.has(entry.key)) {
          notices.problem(entry.where, 'Listed more than once. The last one is used');
        }
        found.set(entry.key, entry);
        if (entry.assumedNamespace) withoutNamespace++;
        if (entry.hadValues) withValues++;
      } catch (error) {
        if (!(error instanceof ShapeError)) throw error;
        notices.problem(`${raw.where}, ${raw.kind}`, `Left out: ${error.message}`);
      }
    }
  }

  const cluster: Cluster = {
    serviceAccounts: [],
    roles: [],
    bindings: [],
    workloads: [],
    secrets: [],
  };
  for (const entry of found.values()) entry.addTo(cluster);

  if (found.size === 0) notices.problem('all files', 'Nothing to check was found');
  if (withoutNamespace > 0) {
    notices.note(
      'all files',
      `Objects without a namespace, read as "default": ${withoutNamespace}`,
    );
  }
  if (withValues > 0) {
    notices.note(
      'all files',
      `Secrets that had their values in the file: ${withValues}. None were kept`,
    );
  }
  if (ignored.size > 0) {
    const kinds = [...ignored].map(([kind, count]) => `${kind}: ${count}`);
    const shown = kinds.slice(0, 20).join(', ') + (kinds.length > 20 ? ' and others' : '');
    notices.note('all files', `Not used by any rule: ${shown}`);
  }
  return { cluster, notices: notices.all() };
}

interface Entry {
  key: string;
  where: string;
  assumedNamespace: boolean;
  hadValues: boolean;
  addTo: (cluster: Cluster) => void;
}

/** Other products have kinds with the same names, so the API group has to match as well. */
function isUsed({ kind, apiVersion }: RawObject): boolean {
  const group = apiVersion.includes('/') ? apiVersion.split('/')[0] : '';
  return Object.hasOwn(GROUPS, kind) && GROUPS[kind] === group;
}

function readObject(raw: RawObject, notices: Notices): Entry {
  const { kind } = raw;
  const object = new Reader(raw.fields);
  const metadata = object.object('metadata');
  // A manifest can leave the name's ending to Kubernetes.
  const name = metadata.optionalText('name') || `${metadata.text('generateName')}*`;
  const written = metadata.optionalText('namespace');
  const id: Id = { namespace: written || 'default', name };
  const clusterWide = CLUSTER_WIDE.has(kind);
  const where = `${raw.where}, ${kind} ${clusterWide ? name : `${id.namespace}/${name}`}`;

  const addTo = reader(kind, id, object);
  if (object.has('aggregationRule') && object.objects('rules').length === 0) {
    notices.problem(where, 'Its permissions come from other roles, which is not worked out yet');
  }
  return {
    key: JSON.stringify([kind, clusterWide ? null : id.namespace, name]),
    where,
    assumedNamespace: !clusterWide && !written,
    hadValues: kind === 'Secret' && (object.has('data') || object.has('stringData')),
    addTo,
  };
}

function reader(kind: string, id: Id, object: Reader): Entry['addTo'] {
  switch (kind) {
    case 'ServiceAccount': {
      const account = readServiceAccount(id, object);
      return (cluster) => cluster.serviceAccounts.push(account);
    }
    case 'Secret': {
      const secret = readSecret(id, object);
      return (cluster) => cluster.secrets.push(secret);
    }
    case 'Role':
    case 'ClusterRole': {
      const role = readRole(kind, id, object);
      return (cluster) => cluster.roles.push(role);
    }
    case 'RoleBinding':
    case 'ClusterRoleBinding': {
      const binding = readBinding(kind, id, object);
      return (cluster) => cluster.bindings.push(binding);
    }
    default: {
      const workloadKind = WORKLOAD_KINDS.find((known) => known === kind);
      if (!workloadKind) throw new Error(`no reader for ${kind}`);
      const workload = readWorkload(workloadKind, id, object);
      return (cluster) => cluster.workloads.push(workload);
    }
  }
}
