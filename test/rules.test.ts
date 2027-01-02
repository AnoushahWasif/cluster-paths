import { describe, expect, test } from 'vitest';
import { accountIdentity, Permissions } from '../src/permissions/index.ts';
import { Access } from '../src/routes/access.ts';
import { RULES } from '../src/routes/rules/index.ts';
import { World } from '../src/routes/world.ts';
import { Build } from './clusters.ts';

/** What shop/web can do with one rule: "target" or "target ? condition". */
function moves(id: string, build: Build): string[] {
  const rule = RULES.find((each) => each.id === id);
  if (!rule) throw new Error(`no rule ${id}`);
  const permissions = new Permissions(build.cluster);
  const who = accountIdentity({ namespace: 'shop', name: 'web' });
  const world = new World(build.cluster);
  return [...rule.moves(new Access(permissions.grants(who)), world)].map((move) => {
    // Every request a move names must be one the account may really make.
    for (const { request, grant } of move.needs) {
      expect(permissions.allowedBy(who, request)).not.toBeNull();
      expect([...permissions.grants(who)]).toContainEqual(grant);
    }
    return move.condition ? `${move.to.id} ? ${move.condition}` : move.to.id;
  });
}

const shop = () => new Build().account('web').account('default').account('admin', 'ops');

describe('create pods', () => {
  test('in the namespaces where it is allowed', () => {
    expect(moves('create-pods', shop().allow('web', 'create /pods'))).toEqual(['new-pod shop']);
    expect(moves('create-pods', shop().allow('web', 'create /pods', null))).toEqual([
      'new-pod ops',
      'new-pod shop',
    ]);
  });

  test('near misses', () => {
    expect(moves('create-pods', shop().allow('web', 'get,list,delete /pods'))).toEqual([]);
    expect(moves('create-pods', shop().allow('web', 'create apps/pods'))).toEqual([]);
    expect(moves('create-pods', shop().allow('web', 'create /pods', 'shop', ['x']))).toEqual([]);
    expect(moves('create-pods', shop().allow('default', 'create /pods'))).toEqual([]);
  });
});

describe('run commands in pods', () => {
  const fixed = () => shop().app('db', { kind: 'StatefulSet' }).app('other', { namespace: 'ops' });

  test('pods whose names can be guessed', () => {
    expect(moves('exec', fixed().allow('web', 'create /pods/exec'))).toEqual([
      'app StatefulSet shop/db',
    ]);
    expect(moves('exec', fixed().allow('web', 'create /pods/exec', null))).toEqual([
      'app Pod ops/other',
      'app StatefulSet shop/db',
    ]);
  });

  test('a random name has to be found out, unless pods can be listed', () => {
    const random = () =>
      shop().app('api', { kind: 'Deployment' }).allow('web', 'create /pods/exec');
    expect(moves('exec', random())).toEqual([
      'app Deployment shop/api ? The attacker has to find out the name of the pod',
    ]);
    expect(moves('exec', random().allow('web', 'list /pods'))).toEqual(['app Deployment shop/api']);
    expect(moves('exec', random().allow('web', 'list /pods', 'ops'))).toHaveLength(1);
  });

  test('"get" alone worked until Kubernetes 1.35', () => {
    expect(moves('exec', fixed().allow('web', 'get /pods/exec'))).toEqual([
      'app StatefulSet shop/db ? Only on Kubernetes older than 1.35',
    ]);
  });

  test('limited to the name of one pod', () => {
    const build = () => fixed().app('cache');
    expect(moves('exec', build().allow('web', 'create /pods/exec', 'shop', ['cache']))).toEqual([
      'app Pod shop/cache',
    ]);
    expect(moves('exec', build().allow('web', 'create /pods/exec', 'shop', ['gone']))).toEqual([]);
  });

  test('near misses', () => {
    expect(moves('exec', fixed().allow('web', 'create,get /pods'))).toEqual([]);
    expect(moves('exec', fixed().allow('web', 'create /pods/log'))).toEqual([]);
    const off = shop().app('old', { kind: 'Deployment', replicas: 0 });
    expect(moves('exec', off.allow('web', 'create /pods/exec'))).toEqual([]);
  });
});

describe('create or change workloads', () => {
  test.each([
    'apps/deployments',
    'apps/statefulsets',
    'apps/daemonsets',
    'apps/replicasets',
    '/replicationcontrollers',
    'batch/jobs',
    'batch/cronjobs',
  ])('create %s', (target) => {
    expect(moves('change-workloads', shop().allow('web', `create ${target}`))).toEqual([
      'new-pod shop',
    ]);
  });

  test('change one that exists', () => {
    const build = () => shop().app('api', { kind: 'Deployment', replicas: 0 });
    const may = (verb: string, names: string[] = []) =>
      moves('change-workloads', build().allow('web', `${verb} apps/deployments`, 'shop', names));
    expect(may('patch')).toEqual(['new-pod shop']);
    expect(may('update')).toEqual(['new-pod shop']);
    expect(may('patch', ['api'])).toEqual(['new-pod shop']);
    expect(may('patch', ['other'])).toEqual([]);
    expect(may('delete')).toEqual([]);
  });

  test('near misses: nothing to change, only the scale, or a job', () => {
    const build = () => shop().app('api', { kind: 'Deployment' }).app('once', { kind: 'Job' });
    const may = (what: string) => moves('change-workloads', build().allow('web', what));
    expect(may('patch apps/statefulsets')).toEqual([]);
    expect(may('patch apps/deployments/scale')).toEqual([]);
    expect(may('patch batch/jobs')).toEqual([]);
  });

  test('swap the image of a running pod', () => {
    const build = shop().app('db').allow('web', 'patch /pods');
    expect(moves('change-workloads', build)).toEqual(['app Pod shop/db']);
  });
});

describe('read secrets', () => {
  const stored = () =>
    shop().token('t', 'default').token('password', null).token('x', 'admin', 'ops');

  test('a stored token is that account', () => {
    expect(moves('read-secrets', stored().allow('web', 'list /secrets'))).toEqual([
      'account shop/default',
    ]);
    expect(moves('read-secrets', stored().allow('web', 'watch /secrets', null))).toEqual([
      'account ops/admin',
      'account shop/default',
    ]);
  });

  test('"get" needs the name', () => {
    expect(moves('read-secrets', stored().allow('web', 'get /secrets'))).toEqual([
      'account shop/default ? The attacker has to know the name of the secret',
    ]);
    const named = (name: string) =>
      moves('read-secrets', stored().allow('web', 'get /secrets', 'shop', [name]));
    expect(named('t')).toEqual(['account shop/default']);
    expect(named('password')).toEqual([]);
  });

  test('with "create" too, Kubernetes makes a token for any account there', () => {
    expect(moves('read-secrets', shop().allow('web', 'create,get /secrets'))).toEqual([
      'account shop/default',
      'account shop/web',
    ]);
    expect(moves('read-secrets', shop().allow('web', 'create /secrets'))).toEqual([]);
    const apart = shop().allow('web', 'create /secrets').allow('web', 'get /secrets', 'ops');
    expect(moves('read-secrets', apart)).toEqual([]);
  });

  test('a token of an account that is gone is worth nothing', () => {
    const build = shop().token('old', 'deleted').allow('web', 'list /secrets');
    expect(moves('read-secrets', build)).toEqual([]);
  });
});

describe('request tokens', () => {
  test('for any account, or the named ones', () => {
    const may = (what: string, namespace: string | null = 'shop', names: string[] = []) =>
      moves('request-tokens', shop().allow('web', what, namespace, names));
    expect(may('create /serviceaccounts/token')).toEqual([
      'account shop/default',
      'account shop/web',
    ]);
    expect(may('create /serviceaccounts/token', null, ['admin'])).toEqual(['account ops/admin']);
    expect(may('create /serviceaccounts')).toEqual([]);
    expect(may('get /serviceaccounts/token')).toEqual([]);
  });
});

describe('act as someone else', () => {
  const staff = { kind: 'Group', name: 'staff' } as const;
  const build = () =>
    shop()
      .allow(staff, 'get /pods')
      .allow({ kind: 'User', name: 'amina' }, 'get /pods')
      .allow({ kind: 'User', name: 'system:serviceaccount:ops:admin' }, 'get /pods');
  const may = (what: string, namespace: string | null = null, names: string[] = []) =>
    moves('impersonate', build().allow('web', what, namespace, names));

  test('accounts, also in one namespace', () => {
    expect(may('impersonate /serviceaccounts', 'shop')).toEqual([
      'account shop/default',
      'account shop/web',
    ]);
    expect(may('impersonate /serviceaccounts', null, ['admin'])).toEqual(['account ops/admin']);
  });

  test('users, but an account written as a user needs the permission on accounts', () => {
    expect(may('impersonate /users')).toEqual(['user amina']);
    expect(may('impersonate /users', null, ['amina'])).toEqual(['user amina']);
    // Users are not in a namespace, so a namespaced grant gives nothing.
    expect(may('impersonate /users', 'shop')).toEqual([]);
  });

  test('a group only together with someone', () => {
    expect(may('impersonate /groups')).toEqual([]);
    expect(may('impersonate /users,groups')).toEqual([
      'user amina',
      'group staff',
      'group system:masters',
    ]);
    const one = build()
      .allow('web', 'impersonate /groups', null, ['staff'])
      .allow('web', 'impersonate /serviceaccounts', 'shop', ['web']);
    expect(moves('impersonate', one)).toEqual(['account shop/web', 'group staff']);
    const wrong = build()
      .allow('web', 'impersonate /groups', null)
      .allow('web', 'impersonate /users', null, ['system:serviceaccount:ops:admin']);
    expect(moves('impersonate', wrong)).toEqual([]);
  });
});

describe('bind roles', () => {
  const RBAC = 'rbac.authorization.k8s.io';
  const createCrb = `create ${RBAC}/clusterrolebindings`;
  const bindAdmin = `bind ${RBAC}/clusterroles`;

  test('bind an admin role to yourself', () => {
    const able = shop()
      .allow('web', createCrb, null)
      .allow('web', bindAdmin, null, ['cluster-admin']);
    expect(moves('bind', able)).toEqual(['goal cluster']);
    // "bind" on any role covers cluster-admin too.
    const anyRole = shop().allow('web', createCrb, null).allow('web', bindAdmin, null);
    expect(moves('bind', anyRole)).toEqual(['goal cluster']);
  });

  test('near misses', () => {
    // Create without bind: Kubernetes blocks granting a role you don't hold.
    expect(moves('bind', shop().allow('web', createCrb, null))).toEqual([]);
    // Bind without create: nothing to make the binding with.
    expect(moves('bind', shop().allow('web', bindAdmin, null, ['cluster-admin']))).toEqual([]);
    // Bind limited to a role that isn't admin.
    const other = shop().allow('web', createCrb, null).allow('web', bindAdmin, null, ['view']);
    expect(moves('bind', other)).toEqual([]);
    // Both rights but only inside a namespace: clusterrolebindings are cluster-wide.
    const namespaced = shop()
      .allow('web', createCrb, 'shop')
      .allow('web', bindAdmin, 'shop', ['cluster-admin']);
    expect(moves('bind', namespaced)).toEqual([]);
  });
});

test('every rule explains itself', () => {
  for (const rule of RULES) {
    for (const text of [rule.title, rule.why, rule.fix]) expect(text.length).toBeGreaterThan(5);
  }
  expect(new Set(RULES.map((rule) => rule.id)).size).toBe(RULES.length);
});
