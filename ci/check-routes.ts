/**
 * Finds routes in an export of the test cluster. The planted apps must give exactly the routes
 * they were made for, and the cluster must allow every request in every route.
 * Usage: node ci/check-routes.ts <export folder>, with kubectl pointing at the cluster.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readFiles } from '../src/reader/index.ts';
import { findRoutes } from '../src/routes/index.ts';
import { askCluster } from './ask-cluster.ts';

const folder = process.argv[2];
if (!folder) throw new Error('usage: node ci/check-routes.ts <export folder>');
const files = readdirSync(folder).map((name) => ({
  name,
  bytes: readFileSync(join(folder, name)),
}));
const { apps, routes } = findRoutes(readFiles(files).cluster);

const expected: Record<string, string[] | null> = {
  creator: ['use-token', 'create-pods', 'pick-account', 'is-admin'],
  execer: ['use-token', 'exec', 'use-token', 'is-admin'],
  changer: ['use-token', 'change-workloads', 'pick-account', 'is-admin'],
  reader: ['use-token', 'read-secrets', 'is-admin'],
  requester: ['use-token', 'request-tokens', 'is-admin'],
  actor: ['use-token', 'impersonate', 'is-admin'],
  binder: ['use-token', 'bind'],
  looker: null,
  unbound: null,
  scaler: null,
  misnamed: null,
  'other-secret': null,
  'no-token': null,
};
const planted = apps.filter((app) => app.namespace === 'market');
assert.deepEqual(planted.map((app) => app.name).sort(), Object.keys(expected).sort());
for (const [name, rules] of Object.entries(expected)) {
  const found = routes.filter((r) => r.from.namespace === 'market' && r.from.name === name);
  const toCluster = found.find((route) => route.goal === 'cluster');
  assert.deepEqual(toCluster?.steps.map((step) => step.rule) ?? null, rules, name);
  if (rules === null) assert.deepEqual(found, [], name);
  assert(!toCluster?.steps.some((step) => step.condition), `${name}: no conditions`);
  console.log(`${name}: ${rules ? rules.join(', ') : 'no route'}`);
}

const questions = routes.flatMap((route) =>
  route.steps.flatMap(({ from, needs }) => {
    if (from.kind !== 'identity') return [];
    return needs.map(({ request }) => ({ who: from.identity, request, route }));
  }),
);
const refused = (await askCluster(questions)).filter((answer) => !answer.cluster);
console.log(`${apps.length} apps, ${routes.length} routes, ${questions.length} requests in them`);
console.log(`the cluster would refuse: ${refused.length}`);
for (const { who, request } of refused.slice(0, 20)) console.log(JSON.stringify({ who, request }));
assert.equal(refused.length, 0);

console.log('\nRoutes of everything else in the cluster:');
for (const { from, goal, steps } of routes.filter((route) => route.from.namespace !== 'market')) {
  const conditions = steps.map((step) => step.condition).filter(Boolean);
  console.log(`${from.kind} ${from.namespace}/${from.name} to the ${goal}:`);
  for (const step of steps) console.log(`  - ${step.text}`);
  for (const condition of conditions) console.log(`  (${condition})`);
}
