import type { Cluster, PolicyRule, Secret, Subject, Workload } from '../src/reader/model.ts';

/** Builds small clusters for tests. Everything is in "shop" unless said otherwise. */
export class Build {
  readonly cluster: Cluster = {
    serviceAccounts: [],
    roles: [],
    bindings: [],
    workloads: [],
    secrets: [],
  };

  account(name: string, namespace = 'shop', mountsToken: boolean | null = null): this {
    this.cluster.serviceAccounts.push({ namespace, name, mountsToken });
    return this;
  }

  app(name: string, parts: Partial<Workload> = {}): this {
    this.cluster.workloads.push({
      kind: 'Pod',
      namespace: 'shop',
      name,
      owner: null,
      replicas: null,
      serviceAccount: name,
      mountsToken: null,
      projectsToken: false,
      hostPID: false,
      hostNetwork: false,
      hostIPC: false,
      containers: [{ name: 'c', privileged: false, addedCapabilities: [], hostFolders: [] }],
      ...parts,
    });
    return this;
  }

  token(name: string, tokenOf: string | null, namespace = 'shop'): this {
    const type = tokenOf === null ? 'Opaque' : 'kubernetes.io/service-account-token';
    const secret: Secret = { namespace, name, type, tokenOf };
    this.cluster.secrets.push(secret);
    return this;
  }

  /**
   * Written as "verbs group/resources", for example "get,list /pods/exec". Stars work too.
   * namespace null gives it across the cluster.
   */
  allow(
    who: string | Subject,
    what: string,
    namespace: string | null = 'shop',
    resourceNames: string[] = [],
  ): this {
    const [verbs = '', target = ''] = what.split(' ');
    const slash = target.indexOf('/');
    const rule: PolicyRule = {
      verbs: verbs.split(','),
      apiGroups: [target.slice(0, slash)],
      resources: target.slice(slash + 1).split(','),
      resourceNames,
    };
    const name = `r${this.cluster.roles.length}`;
    const kind = namespace === null ? 'ClusterRole' : 'Role';
    const subject: Subject =
      typeof who === 'string' ? { kind: 'ServiceAccount', namespace: 'shop', name: who } : who;
    this.cluster.roles.push({ kind, namespace, name, labels: {}, rules: [rule], collects: [] });
    this.cluster.bindings.push({
      kind: namespace === null ? 'ClusterRoleBinding' : 'RoleBinding',
      namespace,
      name,
      role: { kind, name },
      subjects: [subject],
    });
    return this;
  }
}
