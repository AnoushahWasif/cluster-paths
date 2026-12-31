/**
 * What the rules need to know about a cluster, and nothing else. There is no field for a
 * secret's value or an environment variable, so they can't end up in a report.
 */
export interface Cluster {
  serviceAccounts: ServiceAccount[];
  roles: Role[];
  bindings: Binding[];
  workloads: Workload[];
  secrets: Secret[];
}

export interface ServiceAccount {
  namespace: string;
  name: string;
  /** null: not set, so the pod decides, and the default is to mount the token. */
  mountsToken: boolean | null;
}

export interface Role {
  kind: 'Role' | 'ClusterRole';
  /** null for a ClusterRole. */
  namespace: string | null;
  name: string;
  labels: Record<string, string>;
  rules: PolicyRule[];
  /** A ClusterRole can also take the rules of every ClusterRole these match. */
  collects: LabelSelector[];
}

export interface LabelSelector {
  labels: Record<string, string>;
  expressions: { key: string; operator: LabelOperator; values: string[] }[];
}

export const LABEL_OPERATORS = ['In', 'NotIn', 'Exists', 'DoesNotExist'] as const;
export type LabelOperator = (typeof LABEL_OPERATORS)[number];

export interface PolicyRule {
  verbs: string[];
  apiGroups: string[];
  resources: string[];
  /** Empty means every name. */
  resourceNames: string[];
}

export interface Binding {
  kind: 'RoleBinding' | 'ClusterRoleBinding';
  /** null for a ClusterRoleBinding. */
  namespace: string | null;
  name: string;
  role: { kind: 'Role' | 'ClusterRole'; name: string };
  subjects: Subject[];
}

export type Subject =
  | { kind: 'User' | 'Group'; name: string }
  | { kind: 'ServiceAccount'; name: string; namespace: string };

export const WORKLOAD_KINDS = [
  'Pod',
  'Deployment',
  'ReplicaSet',
  'ReplicationController',
  'StatefulSet',
  'DaemonSet',
  'Job',
  'CronJob',
] as const;
export type WorkloadKind = (typeof WORKLOAD_KINDS)[number];

/** A pod, or something that makes pods. */
export interface Workload {
  kind: WorkloadKind;
  namespace: string;
  name: string;
  /** What made it, for example the ReplicaSet behind a Pod. */
  owner: { kind: string; name: string } | null;
  /** null where the kind has no such setting, or it isn't set. */
  replicas: number | null;
  serviceAccount: string;
  mountsToken: boolean | null;
  /** A token mounted by hand, which works even when the automatic one is off. */
  projectsToken: boolean;
  hostPID: boolean;
  hostNetwork: boolean;
  hostIPC: boolean;
  containers: Container[];
}

export interface Container {
  name: string;
  privileged: boolean;
  addedCapabilities: string[];
  hostFolders: HostFolder[];
}

export interface HostFolder {
  /** On the machine, including any subPath. */
  path: string;
  readOnly: boolean;
}

export interface Secret {
  namespace: string;
  name: string;
  type: string;
  /** Set when it holds a service account's token. */
  tokenOf: string | null;
}
