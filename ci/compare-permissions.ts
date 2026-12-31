/**
 * Asks the engine and a real cluster the same questions. Every disagreement is a failure.
 * Usage: node ci/compare-permissions.ts <export folder>, with kubectl pointing at the cluster.
 */
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  accountIdentity,
  allows,
  type Grant,
  type Identity,
  Permissions,
  type Request,
} from '../src/permissions/index.ts';
import { readFiles } from '../src/reader/index.ts';

const PER_IDENTITY = 150;
/** The accounts in ci/permissions.yaml, where a wrong engine is most likely to show. */
const PER_AWKWARD_ACCOUNT = 1000;
const AT_ONCE = 20;
const SEED = 20261231;

const folder = process.argv[2];
if (!folder) throw new Error('usage: node ci/compare-permissions.ts <export folder>');
const { cluster } = readFiles(
  readdirSync(folder).map((name) => ({ name, bytes: readFileSync(join(folder, name)) })),
);
const permissions = new Permissions(cluster);

// The same questions every run (mulberry32).
let state = SEED;
function random(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
}
function pick<T>(list: readonly T[]): T {
  const item = list[Math.floor(random() * list.length)];
  if (item === undefined) throw new Error('nothing to pick from');
  return item;
}

const identities = new Map<string, Identity>();
const add = (who: Identity) => identities.set(JSON.stringify(who), who);
cluster.serviceAccounts.forEach((account) => add(accountIdentity(account)));
for (const subject of cluster.bindings.flatMap((b) => b.subjects)) {
  if (subject.kind === 'User') add({ user: subject.name, groups: ['system:authenticated'] });
  if (subject.kind === 'Group') add({ user: 'somebody', groups: [subject.name] });
}

const allRules = cluster.roles.flatMap((role) => role.rules);
const real = (values: string[]) => [...new Set(values)].filter((value) => value !== '*');
const pool = {
  verbs: real(allRules.flatMap((rule) => rule.verbs)),
  groups: real(allRules.flatMap((rule) => rule.apiGroups)),
  resources: real(allRules.flatMap((rule) => rule.resources)),
  names: [...real(allRules.flatMap((rule) => rule.resourceNames)), 'nobody-has-this'],
  namespaces: [...new Set(cluster.serviceAccounts.map((a) => a.namespace)), null],
};

/** Aims at a rule: exactly at first, then usually with one part changed. */
function question(rule: Grant['rule'], home: string | null): Request {
  const choose = (values: string[], other: string[]) => {
    const value = values.length > 0 ? pick(values) : pick(other);
    return value === '*' ? pick(other) : value;
  };
  let verb = choose(rule.verbs, pool.verbs);
  let group = choose(rule.apiGroups, pool.groups);
  let resource = choose(rule.resources, pool.resources);
  let name = rule.resourceNames.length > 0 ? pick(rule.resourceNames) : undefined;
  let namespace = home ?? pick(pool.namespaces);
  switch (pick(['none', 'none', 'verb', 'group', 'resource', 'part', 'name', 'namespace'])) {
    case 'verb':
      verb = pick(pool.verbs);
      break;
    case 'group':
      group = pick(pool.groups);
      break;
    case 'resource':
      resource = pick(pool.resources);
      break;
    case 'part':
      resource = `${resource.split('/')[0]}/${pick(['exec', 'log', 'scale', 'status', 'token'])}`;
      break;
    case 'name':
      name = random() < 0.5 ? undefined : pick(pool.names);
      break;
    case 'namespace':
      namespace = pick(pool.namespaces);
      break;
  }
  // "*/scale" and "pods/*" are patterns. Ask about something they could be meant for.
  const [first = '', second] = resource.split('/');
  const base = first === '*' ? pick(['deployments', 'pods', 'statefulsets']) : first;
  const subresource = second === '*' ? pick(['exec', 'log', 'status']) : second;
  return {
    verb,
    group,
    resource: base,
    namespace,
    ...(subresource && { subresource }),
    ...(name && { name }),
  };
}

const questions = new Map<string, { who: Identity; request: Request }>();
for (const who of identities.values()) {
  const own = [...permissions.grants(who)];
  const awkward = who.user.startsWith('system:serviceaccount:blog:');
  for (let i = 0; i < (awkward ? PER_AWKWARD_ACCOUNT : PER_IDENTITY); i++) {
    const grant = own.length > 0 && random() < 0.7 ? pick(own) : null;
    const request = grant
      ? question(grant.rule, grant.binding.namespace)
      : question(pick(allRules), null);
    questions.set(JSON.stringify([who, request]), { who, request });
  }
}

const proxy = spawn('kubectl', ['proxy', '--port=0'], { stdio: ['ignore', 'pipe', 'inherit'] });
const address = await new Promise<string>((resolve, reject) => {
  proxy.stdout.on('data', (data: Buffer) => {
    const found = /127\.0\.0\.1:\d+/.exec(data.toString());
    if (found) resolve(`http://${found[0]}`);
  });
  proxy.on('exit', () => reject(new Error('kubectl proxy stopped')));
});

async function askCluster(who: Identity, request: Request): Promise<boolean> {
  const { namespace, ...rest } = request;
  const response = await fetch(`${address}/apis/authorization.k8s.io/v1/subjectaccessreviews`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      apiVersion: 'authorization.k8s.io/v1',
      kind: 'SubjectAccessReview',
      spec: { ...who, resourceAttributes: { ...rest, namespace: namespace ?? '' } },
    }),
  });
  const body = (await response.json()) as { status?: { allowed?: unknown } };
  if (response.status !== 201 || typeof body.status?.allowed !== 'boolean') {
    throw new Error(`the cluster answered ${response.status}: ${JSON.stringify(body)}`);
  }
  return body.status.allowed;
}

interface Answer {
  who: Identity;
  request: Request;
  cluster: boolean;
}
const answers: Answer[] = [];
const waiting = [...questions.values()];
try {
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let next = waiting.pop(); next; next = waiting.pop()) {
        answers.push({ ...next, cluster: await askCluster(next.who, next.request) });
      }
    }),
  );
} finally {
  proxy.kill();
}

type Engine = (who: Identity, request: Request) => boolean;
const wrong = (engine: Engine) => answers.filter((a) => engine(a.who, a.request) !== a.cluster);

const disagreements = wrong((who, request) => permissions.allowedBy(who, request) !== null);
const allowed = answers.filter((a) => a.cluster).length;
console.log(`${identities.size} identities, ${answers.length} questions (seed ${SEED})`);
console.log(`the cluster said yes to ${allowed} and no to ${answers.length - allowed}`);
console.log(`disagreements: ${disagreements.length}`);
for (const answer of disagreements.slice(0, 20)) console.log(JSON.stringify(answer));

// If a broken engine agreed as well, the questions would prove nothing.
const some =
  (change: (grant: Grant, request: Request) => boolean): Engine =>
  (who, request) =>
    [...permissions.grants(who)].some((grant) => change(grant, request));
const broken: Record<string, Engine> = {
  'ignores groups': (who, request) =>
    permissions.allowedBy({ ...who, groups: [] }, request) !== null,
  'ignores names': some((grant, request) =>
    allows({ ...grant, rule: { ...grant.rule, resourceNames: [] } }, request),
  ),
  'lets list through a rule limited to names': some(
    (grant, request) =>
      allows(grant, request) ||
      (!request.name && allows({ ...grant, rule: { ...grant.rule, resourceNames: [] } }, request)),
  ),
  'treats every binding as cluster-wide': some((grant, request) =>
    allows({ ...grant, binding: { ...grant.binding, namespace: null } }, request),
  ),
  'ignores the part after the slash': some((grant, request) =>
    allows(grant, { ...request, subresource: '' }),
  ),
  'ignores */scale': some((grant, request) => {
    const resources = grant.rule.resources.filter((resource) => !resource.startsWith('*/'));
    return allows({ ...grant, rule: { ...grant.rule, resources } }, request);
  }),
  'believes in pods/*': some((grant, request) => {
    const meant = grant.rule.resources.includes(`${request.resource}/*`) && request.subresource;
    const resources = meant ? ['*'] : grant.rule.resources;
    return allows({ ...grant, rule: { ...grant.rule, resources } }, request);
  }),
};
let blind = 0;
for (const [name, engine] of Object.entries(broken)) {
  const count = wrong(engine).length;
  if (count === 0) blind++;
  console.log(`broken on purpose, ${name}: ${count} caught`);
}

if (disagreements.length > 0 || blind > 0) process.exitCode = 1;
