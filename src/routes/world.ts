import type { Cluster, PolicyRule, Secret, Workload, WorkloadKind } from '../reader/model.ts';
import { effectiveRules } from '../permissions/roles.ts';
import type { Position } from './position.ts';

/** A workload and the pods it made, seen as one thing to break into. */
export interface App {
  namespace: string;
  kind: WorkloadKind;
  name: string;
  running: boolean;
  /** The settings it runs with: its own, and those of its pods. */
  specs: Workload[];
  /** The names of its pods, as far as the files show them. */
  podNames: string[];
  /** Whether those names have a random ending that an attacker has to find out. */
  randomPodNames: boolean;
}

export function appPosition({ namespace, kind, name }: App): Position {
  const label = `${kind} ${namespace}/${name}`;
  return { kind: 'app', namespace, id: `app ${label}`, label };
}

/** The cluster, arranged by namespace for the rules. Sorted, so results don't depend on file order. */
export class World {
  readonly namespaces: string[];
  readonly apps: App[];
  readonly users: string[];
  readonly groups: string[];
  /** ClusterRoles whose rules grant everything, so binding one to yourself is admin. */
  readonly adminClusterRoles: string[];
  readonly #apps: Map<string, App[]>;
  readonly #accounts = new Map<string, Map<string, boolean | null>>();
  readonly #tokens: Map<string, Secret[]>;

  constructor(cluster: Cluster) {
    this.apps = groupApps(cluster.workloads);
    this.#apps = Map.groupBy(this.apps, (app) => app.namespace);

    for (const { namespace, name, mountsToken } of cluster.serviceAccounts) {
      this.#accountsOf(namespace).set(name, mountsToken);
    }
    // Manifests use accounts they don't list. Every namespace has one called "default".
    for (const { namespace, serviceAccount } of cluster.workloads) {
      const accounts = this.#accountsOf(namespace);
      if (!accounts.has(serviceAccount)) accounts.set(serviceAccount, null);
    }
    for (const { namespace } of [...cluster.secrets, ...cluster.roles, ...cluster.bindings]) {
      if (namespace !== null) this.#accountsOf(namespace);
    }
    this.namespaces = [...this.#accounts.keys()].sort();
    for (const accounts of this.#accounts.values()) {
      if (!accounts.has('default')) accounts.set('default', null);
    }

    const tokens = cluster.secrets.filter(
      (secret) =>
        secret.tokenOf !== null && this.#accounts.get(secret.namespace)?.has(secret.tokenOf),
    );
    this.#tokens = Map.groupBy(tokens.sort(byName), (secret) => secret.namespace);

    const subjects = cluster.bindings.flatMap((binding) => binding.subjects);
    const named = (kind: 'User' | 'Group') =>
      subjects.filter((subject) => subject.kind === kind).map((subject) => subject.name);
    this.users = [...new Set(named('User'))].sort();
    this.groups = [...new Set([...named('Group'), 'system:masters'])].sort();

    // cluster-admin is always present, even when an export leaves it out.
    const admin = new Set(['cluster-admin']);
    for (const [role, rules] of effectiveRules(cluster.roles)) {
      if (role.kind === 'ClusterRole' && rules.some(grantsEverything)) admin.add(role.name);
    }
    this.adminClusterRoles = [...admin].sort();
  }

  #accountsOf(namespace: string): Map<string, boolean | null> {
    const accounts = this.#accounts.get(namespace) ?? new Map<string, boolean | null>();
    this.#accounts.set(namespace, accounts);
    return accounts;
  }

  appsIn(namespace: string): App[] {
    return this.#apps.get(namespace) ?? [];
  }

  accountsIn(namespace: string): string[] {
    return [...(this.#accounts.get(namespace)?.keys() ?? [])].sort();
  }

  /** Secrets that hold a service account's token. */
  tokensIn(namespace: string): Secret[] {
    return this.#tokens.get(namespace) ?? [];
  }

  /** Whether the token of its account is inside the pod. */
  hasToken(spec: Workload): boolean {
    if (spec.projectsToken) return true;
    const account = this.#accounts.get(spec.namespace)?.get(spec.serviceAccount);
    return spec.mountsToken ?? account ?? true;
  }
}

/** A rule that allows every verb on every resource in every group, with no name limit. */
function grantsEverything(rule: PolicyRule): boolean {
  const all = (list: string[]) => list.includes('*');
  return (
    rule.resourceNames.length === 0 && all(rule.verbs) && all(rule.apiGroups) && all(rule.resources)
  );
}

const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : 1);

const key = (namespace: string, kind: string, name: string) =>
  JSON.stringify([namespace, kind, name]);

function groupApps(workloads: Workload[]): App[] {
  const byKey = new Map(workloads.map((w) => [key(w.namespace, w.kind, w.name), w]));
  const ownerOf = ({ namespace, owner }: Workload) =>
    owner ? byKey.get(key(namespace, owner.kind, owner.name)) : undefined;
  /** Pod to ReplicaSet to Deployment, as far as they are in the files. */
  const topOf = (workload: Workload) => {
    const seen = new Set([workload]);
    for (const each of seen) {
      const owner = ownerOf(each);
      if (!owner) return each;
      seen.add(owner);
    }
    return workload; // They own each other, so none is the top.
  };

  const members = Map.groupBy(workloads, topOf);
  const apps = [...members].map(([top, all]): App => {
    // A ReplicaSet in the middle repeats the settings, or has old ones that no longer run.
    const pods = all.filter((w) => w.kind === 'Pod');
    return {
      namespace: top.namespace,
      kind: top.kind,
      name: top.name,
      running: pods.length > 0 || top.replicas !== 0,
      specs: top.kind === 'Pod' ? [top] : [top, ...pods],
      podNames:
        pods.length === 0 && top.kind === 'StatefulSet'
          ? [`${top.name}-0`]
          : pods.map((p) => p.name),
      randomPodNames:
        top.kind === 'Pod'
          ? top.owner !== null || top.name.endsWith('*')
          : top.kind !== 'StatefulSet',
    };
  });
  return apps.sort((a, b) => (appPosition(a).id < appPosition(b).id ? -1 : 1));
}
