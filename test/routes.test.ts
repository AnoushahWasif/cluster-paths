import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { Permissions } from '../src/permissions/index.ts';
import { findRoutes, type Goal } from '../src/routes/index.ts';
import { Build } from './clusters.ts';

/** The rules used on the way, or null when there is no route. */
function route(build: Build, from: string, goal: Goal = 'cluster'): string[] | null {
  const found = findRoutes(build.cluster).routes.find(
    (r) => r.from.name === from && r.goal === goal,
  );
  return found?.steps.map((step) => step.rule) ?? null;
}
const withAdmin = () =>
  new Build()
    .account('boss', 'ops')
    .allow({ kind: 'ServiceAccount', namespace: 'ops', name: 'boss' }, '* */*', null);

describe('routes', () => {
  test('an app that is admin already', () => {
    expect(route(new Build().app('web').allow('web', '* */*', null), 'web')).toEqual([
      'use-token',
      'is-admin',
    ]);
  });

  test('a small permission leads to everything in a few steps', () => {
    const build = withAdmin().app('web').allow('web', 'create /pods', 'ops');
    expect(route(build, 'web')).toEqual(['use-token', 'create-pods', 'pick-account', 'is-admin']);
    expect(route(build, 'web', 'machine')).toEqual(['use-token', 'create-pods', 'mount-disk']);
  });

  test('through other apps', () => {
    const build = withAdmin()
      .app('web')
      .app('helper')
      .allow('web', 'create /pods/exec')
      .allow('helper', 'create /serviceaccounts/token', 'ops');
    expect(route(build, 'web')).toEqual([
      'use-token',
      'exec',
      'use-token',
      'request-tokens',
      'is-admin',
    ]);
  });

  test('admin of one namespace is not admin of the cluster', () => {
    const build = new Build().app('web').allow('web', '* */*', 'shop');
    expect(route(build, 'web')).toBeNull();
    expect(route(build, 'web', 'machine')).not.toBeNull();
  });

  test('the token has to be in the pod', () => {
    const admin = () => new Build().account('web', 'shop', false).allow('web', '* */*', null);
    expect(route(admin().app('web'), 'web')).toBeNull();
    expect(route(admin().app('web', { mountsToken: true }), 'web')).not.toBeNull();
    expect(route(admin().app('web', { projectsToken: true }), 'web')).not.toBeNull();
    const open = new Build().account('web').allow('web', '* */*', null);
    expect(route(open.app('web', { mountsToken: false }), 'web')).toBeNull();
  });

  test('group system:masters needs no grant', () => {
    const build = new Build().app('web').allow('web', 'impersonate /users,groups', null);
    expect(route(build, 'web')).toEqual(['use-token', 'impersonate', 'is-admin']);
  });

  test('an open door for anonymous requests, even without a token', () => {
    const build = new Build()
      .app('web', { mountsToken: false })
      .allow({ kind: 'Group', name: 'system:unauthenticated' }, '* */*', null);
    const [found] = findRoutes(build.cluster).routes;
    expect(found?.steps.map((step) => step.rule)).toEqual(['use-anonymous', 'is-admin']);
    expect(found?.steps[0]?.condition).toContain('anonymous');
  });

  test('a longer route without conditions beats a shorter one with them', () => {
    const build = withAdmin()
      .app('web')
      .account('helper')
      .token('random-name', 'boss', 'ops')
      .allow('web', 'get /secrets', 'ops')
      .allow('web', 'create /serviceaccounts/token', 'shop', ['helper'])
      .allow('helper', 'create /serviceaccounts/token', 'ops', ['boss']);
    expect(route(build, 'web')).toEqual([
      'use-token',
      'request-tokens',
      'request-tokens',
      'is-admin',
    ]);
    build.cluster.bindings.pop();
    expect(route(build, 'web')).toEqual(['use-token', 'read-secrets', 'is-admin']);
  });

  test('circles end', () => {
    const build = new Build()
      .app('a')
      .app('b')
      .allow('a', 'create /pods/exec')
      .allow('b', 'create /pods/exec');
    expect(findRoutes(build.cluster).routes).toEqual([]);
  });
});

describe('apps', () => {
  const owner = (kind: string, name: string) => ({ owner: { kind, name } });

  test('a Deployment, its ReplicaSets and its pods are one app', () => {
    const build = new Build()
      .app('api', { kind: 'Deployment' })
      .app('api-1', { kind: 'ReplicaSet', replicas: 0, ...owner('Deployment', 'api') })
      .app('api-2', { kind: 'ReplicaSet', replicas: 1, ...owner('Deployment', 'api') })
      .app('api-2-x', owner('ReplicaSet', 'api-2'));
    const { apps } = findRoutes(build.cluster);
    expect(apps).toHaveLength(1);
    expect(apps[0]).toMatchObject({ kind: 'Deployment', podNames: ['api-2-x'] });
  });

  test('settings that changed in the running pod count too', () => {
    const build = new Build()
      .app('api', { kind: 'Deployment', serviceAccount: 'weak' })
      .app('api-1', { serviceAccount: 'strong', ...owner('Deployment', 'api') })
      .allow('strong', '* */*', null);
    expect(route(build, 'api')).toEqual(['use-token', 'is-admin']);
  });

  test('the old version of an app that no longer runs is not a way in', () => {
    const build = new Build()
      .app('api', { kind: 'Deployment', serviceAccount: 'weak' })
      .app('api-1', {
        kind: 'ReplicaSet',
        replicas: 0,
        ...owner('Deployment', 'api'),
        serviceAccount: 'strong',
      })
      .app('off', { kind: 'Deployment', replicas: 0, serviceAccount: 'strong' })
      .allow('strong', '* */*', null);
    expect(findRoutes(build.cluster).routes).toEqual([]);
    expect(findRoutes(build.cluster).apps.map((app) => app.name)).toEqual(['api']);
  });

  test('owners that are missing, or own each other', () => {
    const build = new Build()
      .app('lonely', owner('ReplicaSet', 'gone'))
      .app('a', owner('Pod', 'b'))
      .app('b', owner('Pod', 'a'));
    expect(findRoutes(build.cluster).apps.map((app) => app.name)).toEqual(['a', 'b', 'lonely']);
  });
});

const names = fc.constantFrom('a', 'b', 'c');
const places = fc.constantFrom('shop', 'ops');
const grants = fc.record({
  who: names,
  from: places,
  what: fc.constantFrom(
    'create /pods',
    'create /pods/exec',
    'get /pods/exec',
    'list /pods',
    'patch /pods',
    'patch apps/deployments',
    'get /secrets',
    'create /secrets',
    'create /serviceaccounts/token',
    'impersonate /users',
    'impersonate /groups',
    'impersonate /serviceaccounts',
    '* */*',
  ),
  where: fc.option(places),
  limit: fc.constantFrom<string[]>([], [], ['a'], ['a', 'token-b']),
});

function random(
  list: { who: string; from: string; what: string; where: string | null; limit: string[] }[],
) {
  const build = new Build();
  for (const place of ['shop', 'ops']) {
    for (const name of ['a', 'b', 'c'])
      build.account(name, place).token(`token-${name}`, name, place);
    build.app('a', { namespace: place }).app('b', { namespace: place, kind: 'Deployment' });
  }
  for (const { who, from, what, where, limit } of list) {
    build.allow({ kind: 'ServiceAccount', namespace: from, name: who }, what, where, limit);
  }
  return build.cluster;
}

describe('random clusters', () => {
  test('routes hang together, and every request in them is allowed', async () => {
    let seen = 0;
    await fc.assert(
      fc.property(fc.array(grants, { minLength: 5, maxLength: 12 }), (list) => {
        const cluster = random(list);
        const permissions = new Permissions(cluster);
        for (const { from, goal, steps } of findRoutes(cluster).routes) {
          seen++;
          expect(steps[0]?.from.label).toBe(`${from.kind} ${from.namespace}/${from.name}`);
          expect(steps.at(-1)?.to.id).toBe(`goal ${goal}`);
          steps.slice(1).forEach((step, i) => expect(step.from.id).toBe(steps[i]?.to.id));
          for (const { from, needs } of steps) {
            if (needs.length === 0) continue;
            if (from.kind !== 'identity') throw new Error('only an identity makes requests');
            for (const { request } of needs) {
              expect(permissions.allowedBy(from.identity, request)).not.toBeNull();
            }
          }
        }
      }),
      { numRuns: 500 },
    );
    expect(seen).toBeGreaterThan(500);
  });

  test('one more permission never removes a route', async () => {
    await fc.assert(
      fc.property(fc.array(grants, { maxLength: 6 }), grants, (list, extra) => {
        const ids = (all: typeof list) =>
          findRoutes(random(all)).routes.map((r) => `${r.goal} ${r.from.namespace}/${r.from.name}`);
        expect(ids([...list, extra])).toEqual(expect.arrayContaining(ids(list)));
      }),
      { numRuns: 300 },
    );
  });
});

test('a large cluster takes seconds, not minutes', { timeout: 20_000 }, () => {
  const build = new Build();
  for (let n = 0; n < 100; n++) {
    for (let i = 0; i < 10; i++)
      build.account(`a${i}`, `ns${n}`).app(`a${i}`, { namespace: `ns${n}` });
    const who = { kind: 'ServiceAccount', namespace: `ns${n}`, name: 'a0' } as const;
    if (n % 4 === 0) build.allow(who, 'create,get,patch,impersonate */*', null);
  }
  expect(findRoutes(build.cluster).routes.length).toBeGreaterThan(25);
});
