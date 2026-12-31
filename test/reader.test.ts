import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { readFiles } from '../src/reader/index.ts';

type Json = Record<string, unknown>;

function read(...objects: Json[]) {
  const text = JSON.stringify({ apiVersion: 'v1', kind: 'List', items: objects });
  return readFiles([{ name: 'cluster.json', bytes: new TextEncoder().encode(text) }]);
}

const RBAC = 'rbac.authorization.k8s.io/v1';
const meta = (name: string, extra: Json = {}) => ({ name, namespace: 'shop', ...extra });
const pod = (spec: Json, metadata: Json = meta('web')): Json => ({
  apiVersion: 'v1',
  kind: 'Pod',
  metadata,
  spec: { containers: [{ name: 'app' }], ...spec },
});
const workload = (object: Json) => {
  const { cluster, notices } = read(object);
  expect(notices).toEqual([]);
  return cluster.workloads[0];
};

/** The object is left out, and the reason says which field was wrong. */
function leftOut(object: Json, reason: string) {
  const { cluster, notices } = read(object);
  expect(Object.values(cluster).flat()).toEqual([]);
  expect(notices[0]).toMatchObject({ severity: 'problem' });
  expect(notices[0]?.message).toContain(reason);
}

describe('workloads', () => {
  test('a plain pod gets the defaults Kubernetes would use', () => {
    expect(workload(pod({}))).toEqual({
      kind: 'Pod',
      namespace: 'shop',
      name: 'web',
      owner: null,
      replicas: null,
      serviceAccount: 'default',
      mountsToken: null,
      projectsToken: false,
      hostPID: false,
      hostNetwork: false,
      hostIPC: false,
      containers: [{ name: 'app', privileged: false, addedCapabilities: [], hostFolders: [] }],
    });
  });

  test.each([
    ['Deployment', 'apps/v1'],
    ['ReplicaSet', 'apps/v1'],
    ['StatefulSet', 'apps/v1'],
    ['DaemonSet', 'apps/v1'],
    ['ReplicationController', 'v1'],
    ['Job', 'batch/v1'],
  ])('%s: the pod is in its template', (kind, apiVersion) => {
    const template = { spec: { serviceAccountName: 'runner', containers: [{ name: 'app' }] } };
    const object = { apiVersion, kind, metadata: meta('web'), spec: { replicas: 2, template } };
    expect(workload(object)).toMatchObject({ kind, serviceAccount: 'runner', replicas: 2 });
  });

  test('CronJob: the pod is two templates down', () => {
    const template = { spec: { hostPID: true, containers: [{ name: 'app' }] } };
    const spec = { jobTemplate: { spec: { template } } };
    const object = { apiVersion: 'batch/v1', kind: 'CronJob', metadata: meta('nightly'), spec };
    expect(workload(object)).toMatchObject({ kind: 'CronJob', hostPID: true });
  });

  test('the old name for the service account field still counts', () => {
    expect(workload(pod({ serviceAccount: 'old' }))?.serviceAccount).toBe('old');
    const both = pod({ serviceAccount: 'old', serviceAccountName: 'new' });
    expect(workload(both)?.serviceAccount).toBe('new');
    expect(workload(pod({ serviceAccountName: '' }))?.serviceAccount).toBe('default');
  });

  test('init and debug containers count too', () => {
    const spec = {
      initContainers: [{ name: 'setup', securityContext: { privileged: true } }],
      ephemeralContainers: [
        { name: 'debug', securityContext: { capabilities: { add: ['SYS_ADMIN'] } } },
      ],
    };
    expect(workload(pod(spec))?.containers).toMatchObject([
      { name: 'setup', privileged: true },
      { name: 'app', privileged: false },
      { name: 'debug', addedCapabilities: ['SYS_ADMIN'] },
    ]);
  });

  test('host folders, only in the containers that mount them', () => {
    const spec = {
      volumes: [
        { name: 'root', hostPath: { path: '/' } },
        { name: 'logs', hostPath: { path: '/var/log/' } },
        { name: 'disk', hostPath: { path: '/dev/sda' } },
        { name: 'scratch', emptyDir: {} },
      ],
      containers: [
        { name: 'a', volumeMounts: [{ name: 'root', mountPath: '/host', readOnly: true }] },
        {
          name: 'b',
          volumeMounts: [
            { name: 'logs', mountPath: '/x', subPath: 'pods' },
            { name: 'scratch', mountPath: '/tmp' },
          ],
          volumeDevices: [
            { name: 'disk', devicePath: '/dev/xvda' },
            { name: 'claim', devicePath: '/dev/xvdb' },
          ],
        },
        { name: 'c' },
      ],
    };
    expect(workload(pod(spec))?.containers.map((c) => c.hostFolders)).toEqual([
      [{ path: '/', readOnly: true }],
      [
        { path: '/var/log/pods', readOnly: false },
        { path: '/dev/sda', readOnly: false },
      ],
      [],
    ]);
  });

  test('a token mounted by hand is seen when the automatic one is off', () => {
    const spec = {
      automountServiceAccountToken: false,
      volumes: [
        { name: 't', projected: { sources: [{ configMap: {} }, { serviceAccountToken: {} }] } },
      ],
    };
    expect(workload(pod(spec))).toMatchObject({ mountsToken: false, projectsToken: true });
  });

  test('the owner is the controller, not any reference', () => {
    const ownerReferences = [
      { kind: 'Node', name: 'n1' },
      { kind: 'ReplicaSet', name: 'web-1', controller: true },
    ];
    expect(workload(pod({}, meta('web-1-a', { ownerReferences })))?.owner).toEqual({
      kind: 'ReplicaSet',
      name: 'web-1',
    });
  });

  test('malformed ones are left out, with the field named', () => {
    leftOut(pod({ containers: [] }), 'no containers');
    leftOut(pod({ containers: 'app' }), 'spec.containers is not a list');
    leftOut(pod({ containers: ['app'] }), 'spec.containers[0] is not an object');
    leftOut(pod({ hostPID: 'true' }), 'spec.hostPID is not true or false');
    leftOut(pod({ volumes: [{ name: 'v', hostPath: '/' }] }), 'hostPath is not an object');
    leftOut(pod({ volumes: [{ name: 'v', hostPath: {} }] }), 'hostPath.path is missing');
    leftOut({ ...pod({}), spec: [] }, 'spec is not an object');
    leftOut(pod({}, {}), 'metadata.generateName is missing');
    leftOut(pod({}, meta('a\u001b[2Jb')), 'metadata.name has hidden characters');
    leftOut(pod({}, meta('a'.repeat(5000))), 'metadata.name is too long');
    const deployment = { apiVersion: 'apps/v1', kind: 'Deployment', metadata: meta('d') };
    leftOut({ ...deployment, spec: { replicas: '2' } }, 'no containers');
    const template = { spec: { containers: [{ name: 'app' }] } };
    leftOut({ ...deployment, spec: { replicas: '2', template } }, 'spec.replicas is not a number');
  });
});

describe('permissions', () => {
  const rule = { verbs: ['get'], apiGroups: [''], resources: ['secrets'] };

  test('roles', () => {
    const { cluster } = read(
      { apiVersion: RBAC, kind: 'Role', metadata: meta('reader'), rules: [rule] },
      {
        apiVersion: RBAC,
        kind: 'ClusterRole',
        metadata: { name: 'system:x', labels: { a: 'b' } },
        rules: [
          { ...rule, resourceNames: ['db'] },
          { nonResourceURLs: ['*'], verbs: ['*'] },
        ],
      },
      { apiVersion: RBAC, kind: 'Role', metadata: meta('empty'), rules: null },
    );
    expect(cluster.roles).toEqual([
      {
        kind: 'Role',
        namespace: 'shop',
        name: 'reader',
        labels: {},
        rules: [{ ...rule, resourceNames: [] }],
        collects: [],
      },
      {
        kind: 'ClusterRole',
        namespace: null,
        name: 'system:x',
        labels: { a: 'b' },
        rules: [{ ...rule, resourceNames: ['db'] }],
        collects: [],
      },
      { kind: 'Role', namespace: 'shop', name: 'empty', labels: {}, rules: [], collects: [] },
    ]);
  });

  test('a role that collects other roles', () => {
    const role = (clusterRoleSelectors: Json[]): Json => ({
      apiVersion: RBAC,
      kind: 'ClusterRole',
      metadata: { name: 'sum' },
      aggregationRule: { clusterRoleSelectors },
      rules: null,
    });
    const expression = { key: 'team', operator: 'In', values: ['a'] };
    const { cluster, notices } = read(
      role([{ matchLabels: { part: 'yes' } }, { matchExpressions: [expression] }]),
    );
    expect(notices).toEqual([]);
    expect(cluster.roles[0]?.collects).toEqual([
      { labels: { part: 'yes' }, expressions: [] },
      { labels: {}, expressions: [expression] },
    ]);
    leftOut(role([{ matchExpressions: [{ key: 'a', operator: 'in' }] }]), 'unknown operator');
  });

  const binding = (kind: string, roleRef: unknown, subjects: unknown): Json => ({
    apiVersion: RBAC,
    kind,
    metadata: kind === 'RoleBinding' ? meta('b') : { name: 'b' },
    roleRef,
    subjects,
  });

  test('bindings', () => {
    const subjects = [
      { kind: 'ServiceAccount', name: 'ci', namespace: 'tools' },
      { kind: 'Group', name: 'system:authenticated', apiGroup: 'rbac.authorization.k8s.io' },
    ];
    const { cluster } = read(
      binding('RoleBinding', { kind: 'Role', name: 'reader' }, subjects),
      binding('ClusterRoleBinding', { kind: 'ClusterRole', name: 'cluster-admin' }, null),
    );
    expect(cluster.bindings).toEqual([
      {
        kind: 'RoleBinding',
        namespace: 'shop',
        name: 'b',
        role: { kind: 'Role', name: 'reader' },
        subjects: [
          { kind: 'ServiceAccount', name: 'ci', namespace: 'tools' },
          { kind: 'Group', name: 'system:authenticated' },
        ],
      },
      {
        kind: 'ClusterRoleBinding',
        namespace: null,
        name: 'b',
        role: { kind: 'ClusterRole', name: 'cluster-admin' },
        subjects: [],
      },
    ]);
  });

  test('a service account without a namespace is in the namespace of the binding', () => {
    const subjects = [{ kind: 'ServiceAccount', name: 'ci' }];
    const { cluster } = read(binding('RoleBinding', { kind: 'Role', name: 'r' }, subjects));
    expect(cluster.bindings[0]?.subjects).toEqual([
      { kind: 'ServiceAccount', name: 'ci', namespace: 'shop' },
    ]);
  });

  test('bindings Kubernetes itself would refuse', () => {
    const role = { kind: 'Role', name: 'r' };
    leftOut(binding('ClusterRoleBinding', role, []), 'does not fit');
    leftOut(binding('RoleBinding', { kind: 'Group', name: 'r' }, []), 'does not fit');
    leftOut(binding('RoleBinding', null, []), 'roleRef.kind is missing');
    const account = { kind: 'ServiceAccount', name: 'ci' };
    const clusterRole = { kind: 'ClusterRole', name: 'r' };
    const wide = binding('ClusterRoleBinding', clusterRole, [account]);
    leftOut(wide, 'subjects[0].namespace is missing');
    leftOut(binding('RoleBinding', role, [{ kind: 'Pod', name: 'x' }]), 'a subject is not');
  });

  test('service accounts', () => {
    const account = { apiVersion: 'v1', kind: 'ServiceAccount', metadata: meta('ci') };
    const off = { ...account, metadata: meta('off'), automountServiceAccountToken: false };
    expect(read(account, off).cluster.serviceAccounts.map((a) => a.mountsToken)).toEqual([
      null,
      false,
    ]);
  });
});

describe('secrets', () => {
  test('values never reach the result, wherever they are', () => {
    const last = { 'kubectl.kubernetes.io/last-applied-configuration': '{"data":"hunter2"}' };
    const result = read(
      {
        apiVersion: 'v1',
        kind: 'Secret',
        metadata: meta('db', { annotations: last, labels: { note: 'hunter2' } }),
        data: { password: 'hunter2' },
        stringData: { password: 'hunter2' },
      },
      pod({
        containers: [
          { name: 'app', env: [{ name: 'P', value: 'hunter2' }], args: ['--password=hunter2'] },
        ],
      }),
      pod({ containers: [{ name: 'x', env: 'hunter2', volumeMounts: 'hunter2' }] }, meta('bad')),
      { apiVersion: 'v1', kind: 'ConfigMap', metadata: meta('c'), data: { password: 'hunter2' } },
    );
    expect(result.cluster.secrets).toEqual([
      { namespace: 'shop', name: 'db', type: 'Opaque', tokenOf: null },
    ]);
    expect(result.cluster.workloads).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('hunter2');
    expect(result.notices.map((n) => n.message)).toContain(
      'Secrets that had their values in the file: 1. None were kept',
    );
  });

  test('a stored token says whose it is', () => {
    const annotations = { 'kubernetes.io/service-account.name': 'ci' };
    const secret = { apiVersion: 'v1', kind: 'Secret', metadata: meta('t', { annotations }) };
    const token = { ...secret, type: 'kubernetes.io/service-account-token' };
    expect(read(token).cluster.secrets[0]?.tokenOf).toBe('ci');
    expect(read(secret).cluster.secrets[0]?.tokenOf).toBeNull();
  });
});

describe('the whole set', () => {
  test('same kind from another product is not mistaken for the real one', () => {
    const { cluster, notices } = read(pod({}), {
      apiVersion: 'iam.aws.crossplane.io/v1',
      kind: 'Role',
      metadata: { name: 'aws' },
    });
    expect(cluster.roles).toEqual([]);
    expect(notices).toEqual([
      {
        severity: 'note',
        where: 'all files',
        message: 'Not used by any rule: Role (iam.aws.crossplane.io/v1): 1',
      },
    ]);
  });

  test('listed twice: the last one wins, as with kubectl apply, and it is reported', () => {
    const { cluster, notices } = read(pod({ hostPID: true }), pod({}));
    expect(cluster.workloads).toHaveLength(1);
    expect(cluster.workloads[0]?.hostPID).toBe(false);
    expect(notices[0]?.where).toBe('cluster.json, item 2, Pod shop/web');
  });

  test('the same name in two namespaces is two objects', () => {
    const other = pod({}, { name: 'web', namespace: 'blog' });
    expect(read(pod({}), other).cluster.workloads).toHaveLength(2);
  });

  test('no namespace and no fixed name, as in a manifest', () => {
    const { cluster, notices } = read(pod({}, { generateName: 'job-' }));
    expect(cluster.workloads[0]).toMatchObject({ namespace: 'default', name: 'job-*' });
    expect(notices[0]?.message).toContain('read as "default": 1');
  });

  test('nothing useful in the files is a problem, not a clean result', () => {
    expect(readFiles([]).notices).toEqual([
      { severity: 'problem', where: 'all files', message: 'Nothing to check was found' },
    ]);
    expect(read({ apiVersion: 'v1', kind: 'ConfigMap' }).notices[0]?.severity).toBe('problem');
  });

  test('a kind named after a built-in property', () => {
    const { notices } = read({ apiVersion: 'v1', kind: 'constructor' }, pod({}));
    expect(notices[0]?.message).toContain('constructor');
  });

  test('any one field replaced by anything: never throws, and it is read or reported', async () => {
    const reference = { kind: 'ReplicaSet', name: 'web-1', controller: true };
    const template = {
      spec: {
        serviceAccountName: 'a',
        volumes: [
          { name: 'v', hostPath: { path: '/' } },
          { name: 't', projected: { sources: [{}] } },
        ],
        containers: [
          {
            name: 'app',
            securityContext: { privileged: true, capabilities: { add: ['NET_RAW'] } },
            volumeMounts: [{ name: 'v', subPath: 'x' }],
          },
        ],
      },
    };
    const valid = [
      pod(template.spec, meta('web', { ownerReferences: [reference] })),
      { apiVersion: 'apps/v1', kind: 'Deployment', metadata: meta('d'), spec: { template } },
      {
        apiVersion: RBAC,
        kind: 'Role',
        metadata: meta('r', { labels: { a: 'b' } }),
        rules: [{ verbs: ['get'], apiGroups: [''], resources: ['pods'], resourceNames: ['x'] }],
      },
      {
        apiVersion: RBAC,
        kind: 'RoleBinding',
        metadata: meta('b'),
        roleRef: { kind: 'Role', name: 'r' },
        subjects: [{ kind: 'ServiceAccount', name: 'a', namespace: 'shop' }],
      },
      { apiVersion: 'v1', kind: 'Secret', metadata: meta('s', { annotations: {} }), type: 'x' },
    ];
    const places = valid.flatMap((object, i) => paths(object).map((path) => ({ i, path })));
    expect(places.length).toBeGreaterThan(80);

    const value = fc.oneof(
      fc.constantFrom(null, true, 1, '', 'x', [], {}, [null], [{}], { name: 'x' }, '__proto__'),
      fc.jsonValue({ maxDepth: 1 }),
    );
    await fc.assert(
      fc.property(fc.constantFrom(...places), value, ({ i, path }, replacement) => {
        const object = structuredClone(valid[i]) as Json;
        const parent = path.slice(0, -1).reduce((at, key) => at[key] as Json, object);
        parent[path.at(-1) as string] = replacement;
        const { cluster, notices } = read(object);
        const count = Object.values(cluster).flat().length;
        expect(count === 1 || notices.some((n) => n.severity === 'problem')).toBe(true);
      }),
      { numRuns: 3000 },
    );
  });
});

function paths(value: unknown, at: string[] = []): string[][] {
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) => [
    [...at, key],
    ...paths(child, [...at, key]),
  ]);
}
