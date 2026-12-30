/**
 * Compares what the reader finds in an export with what the cluster itself lists.
 * Usage: node ci/check-export.ts <export folder>, with kubectl pointing at the test cluster.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Cluster, readFiles } from '../src/reader/index.ts';

const folder = process.argv[2];
if (!folder) throw new Error('usage: node ci/check-export.ts <export folder>');

const load = (path: string) => ({ name: path, bytes: readFileSync(path) });
const { cluster, notices } = readFiles(readdirSync(folder).map((name) => load(join(folder, name))));
assert.deepEqual(notices, [], 'the export reads without a single notice');

const found: Record<string, { namespace: string | null; name: string }[]> = {
  serviceaccounts: cluster.serviceAccounts,
  secrets: cluster.secrets,
  roles: cluster.roles.filter((r) => r.kind === 'Role'),
  clusterroles: cluster.roles.filter((r) => r.kind === 'ClusterRole'),
  rolebindings: cluster.bindings.filter((b) => b.kind === 'RoleBinding'),
  clusterrolebindings: cluster.bindings.filter((b) => b.kind === 'ClusterRoleBinding'),
  pods: cluster.workloads.filter((w) => w.kind === 'Pod'),
  deployments: cluster.workloads.filter((w) => w.kind === 'Deployment'),
  replicasets: cluster.workloads.filter((w) => w.kind === 'ReplicaSet'),
  daemonsets: cluster.workloads.filter((w) => w.kind === 'DaemonSet'),
  cronjobs: cluster.workloads.filter((w) => w.kind === 'CronJob'),
};
for (const [kind, objects] of Object.entries(found)) {
  const path = '{range .items[*]}{.metadata.namespace}/{.metadata.name}{"\\n"}{end}';
  const listed = execFileSync('kubectl', ['get', kind, '-A', '-o', `jsonpath=${path}`], {
    encoding: 'utf8',
  });
  const expected = listed.trim().split('\n').sort();
  assert.deepEqual(objects.map((o) => `${o.namespace ?? ''}/${o.name}`).sort(), expected, kind);
  console.log(`${kind}: ${expected.length}, all found`);
}

// The planted app must read the same from its own file as from the cluster.
const planted = readFiles([load('ci/shop.yaml')]).cluster;
const lists: (keyof Cluster)[] = ['serviceAccounts', 'secrets', 'roles', 'bindings', 'workloads'];
for (const list of lists) {
  for (const object of planted[list]) {
    const same = cluster[list].find(
      (o) =>
        o.name === object.name && o.namespace === object.namespace && kindOf(o) === kindOf(object),
    );
    // The cluster fills in the rules of the role made from other roles.
    if (object.name === 'shop-sum') {
      const part = planted.roles.find((r) => r.name === 'shop-part');
      assert.deepEqual(same && 'rules' in same && same.rules, part?.rules);
    } else {
      assert.deepEqual(same, object);
    }
  }
}
const web = cluster.workloads.find((w) => w.name === 'web');
assert.equal(web?.hostPID, true);
assert.deepEqual(web.containers[0]?.addedCapabilities, ['NET_ADMIN']);
const proxy = cluster.workloads.find((w) => w.name === 'kube-proxy');
assert.equal(proxy?.containers[0]?.privileged, true);

// Its binding names the account without a namespace. The cluster has to agree on who that is.
const account = 'system:serviceaccount:shop:web';
const canCreate = ['auth', 'can-i', 'create', 'pods', '-n', 'shop', '--as', account];
assert.equal(execFileSync('kubectl', canCreate, { encoding: 'utf8' }).trim(), 'yes');
console.log('the planted app reads the same from its file and from the cluster');

const exported = readdirSync(folder).map((name) => readFileSync(join(folder, name), 'utf8'));
assert(!exported.join().includes('planted-value-one'), 'the export has no secret values');
assert(!JSON.stringify(cluster).includes('planted-value'), 'the result has no planted values');
console.log('no planted secret in the result');

function kindOf(object: object): unknown {
  return 'kind' in object ? object.kind : null;
}
