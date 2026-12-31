import { describe, expect, test } from 'vitest';
import { accountIdentity, Permissions, type Request } from '../src/permissions/index.ts';
import { selects } from '../src/permissions/roles.ts';
import type { Binding, Cluster, PolicyRule, Role, Subject } from '../src/reader/model.ts';

const rule = (parts: Partial<PolicyRule> = {}): PolicyRule => ({
  verbs: ['get'],
  apiGroups: [''],
  resources: ['pods'],
  resourceNames: [],
  ...parts,
});
const role = (name: string, rules: PolicyRule[], parts: Partial<Role> = {}): Role => ({
  kind: 'ClusterRole',
  namespace: null,
  name,
  labels: {},
  rules,
  collects: [],
  ...parts,
});
const web: Subject = { kind: 'ServiceAccount', namespace: 'shop', name: 'web' };
const bind = (to: string, subjects: Subject[] = [web], parts: Partial<Binding> = {}): Binding => ({
  kind: 'ClusterRoleBinding',
  namespace: null,
  name: 'b',
  role: { kind: 'ClusterRole', name: to },
  subjects,
  ...parts,
});
const inShop = { kind: 'RoleBinding', namespace: 'shop' } as const;

const permissions = (roles: Role[], bindings: Binding[]) =>
  new Permissions({ serviceAccounts: [], workloads: [], secrets: [], roles, bindings } as Cluster);
const me = accountIdentity(web);
const getPods: Request = { verb: 'get', group: '', resource: 'pods', namespace: 'shop' };

/** One rule, given to the account across the cluster. */
function may(parts: Partial<PolicyRule>, request: Partial<Request>): boolean {
  const one = permissions([role('r', [rule(parts)])], [bind('r')]);
  return one.allowedBy(me, { ...getPods, ...request }) !== null;
}

describe('one rule', () => {
  test('verbs, groups and resources match exactly or with a star', () => {
    expect(may({}, {})).toBe(true);
    expect(may({}, { verb: 'list' })).toBe(false);
    expect(may({}, { group: 'apps' })).toBe(false);
    expect(may({}, { resource: 'secrets' })).toBe(false);
    expect(may({ verbs: ['*'] }, { verb: 'impersonate' })).toBe(true);
    expect(may({ apiGroups: ['*'] }, { group: 'apps' })).toBe(true);
    expect(may({ resources: ['*'] }, { resource: 'secrets' })).toBe(true);
    expect(may({ verbs: ['ge*'] }, {})).toBe(false);
    expect(may({ apiGroups: [] }, {})).toBe(false);
  });

  test('a subresource needs its own mention', () => {
    const exec = { subresource: 'exec' };
    expect(may({}, exec)).toBe(false);
    expect(may({ resources: ['pods/exec'] }, exec)).toBe(true);
    expect(may({ resources: ['pods/exec'] }, {})).toBe(false);
    expect(may({ resources: ['*/exec'] }, exec)).toBe(true);
    expect(may({ resources: ['*/exec'] }, {})).toBe(false);
    expect(may({ resources: ['*'] }, exec)).toBe(true);
    // Looks like it should work, but Kubernetes has no such pattern.
    expect(may({ resources: ['pods/*'] }, exec)).toBe(false);
  });

  test('a rule limited to names never covers a request without one', () => {
    const named = { resourceNames: ['db'] };
    expect(may(named, { name: 'db' })).toBe(true);
    expect(may(named, { name: 'other' })).toBe(false);
    expect(may(named, {})).toBe(false);
    expect(may({}, { name: 'db' })).toBe(true);
  });
});

describe('bindings', () => {
  const reader = role('r', [rule()]);

  test('a cluster-wide binding covers every namespace and the cluster itself', () => {
    const wide = permissions([reader], [bind('r')]);
    expect(wide.allowedBy(me, { ...getPods, namespace: 'other' })).not.toBeNull();
    expect(wide.allowedBy(me, { ...getPods, namespace: null })).not.toBeNull();
  });

  test('a ClusterRole given in one namespace stays there', () => {
    const narrow = permissions([reader], [bind('r', [web], inShop)]);
    expect(narrow.allowedBy(me, getPods)).not.toBeNull();
    expect(narrow.allowedBy(me, { ...getPods, namespace: 'other' })).toBeNull();
    expect(narrow.allowedBy(me, { ...getPods, namespace: null })).toBeNull();
  });

  test('a Role is looked up in the namespace of the binding', () => {
    const local = role('r', [rule()], { kind: 'Role', namespace: 'other' });
    const binding = bind('r', [web], { ...inShop, role: { kind: 'Role', name: 'r' } });
    expect(permissions([local], [binding]).allowedBy(me, getPods)).toBeNull();
    const here = { ...local, namespace: 'shop' };
    expect(permissions([local, here], [binding]).allowedBy(me, getPods)?.role).toBe(here);
  });

  test('the account can be reached by its user name and by its groups', () => {
    const reach = (subject: Subject) =>
      permissions([reader], [bind('r', [subject])]).allowedBy(me, getPods) !== null;
    expect(reach({ kind: 'User', name: 'system:serviceaccount:shop:web' })).toBe(true);
    expect(reach({ kind: 'User', name: 'web' })).toBe(false);
    expect(reach({ kind: 'Group', name: 'system:serviceaccounts' })).toBe(true);
    expect(reach({ kind: 'Group', name: 'system:serviceaccounts:shop' })).toBe(true);
    expect(reach({ kind: 'Group', name: 'system:serviceaccounts:other' })).toBe(false);
    expect(reach({ kind: 'Group', name: 'system:authenticated' })).toBe(true);
    expect(reach({ kind: 'Group', name: 'system:unauthenticated' })).toBe(false);
    expect(reach({ kind: 'Group', name: me.user })).toBe(false);
    expect(reach({ ...web, namespace: 'other' })).toBe(false);
  });

  test('the answer says which binding, role and rule', () => {
    const binding = bind('r', [web, web]);
    const one = permissions([reader], [binding]);
    expect(one.allowedBy(me, getPods)).toEqual({ binding, role: reader, rule: reader.rules[0] });
    expect([...one.grants(me)]).toHaveLength(1);
  });
});

describe('roles that collect other roles', () => {
  const collects = (key: string) => [{ labels: { [key]: 'yes' }, expressions: [] }];

  test('through several steps, and in a circle', () => {
    const roles = [
      role('top', [], { collects: collects('a') }),
      role('middle', [], { labels: { a: 'yes' }, collects: collects('b') }),
      role('bottom', [rule()], { labels: { b: 'yes' }, collects: collects('a') }),
      role('unrelated', [rule({ resources: ['secrets'] })]),
    ];
    const top = permissions(roles, [bind('top')]);
    expect(top.allowedBy(me, getPods)?.role.name).toBe('top');
    expect(top.allowedBy(me, { ...getPods, resource: 'secrets' })).toBeNull();
    expect(top.notices).toEqual([]);
  });

  test('a namespaced role is never collected', () => {
    const local = role('l', [rule()], { kind: 'Role', namespace: 'shop', labels: { a: 'yes' } });
    const { notices } = permissions([role('top', [], { collects: collects('a') }), local], []);
    expect(notices[0]).toMatchObject({ severity: 'problem', where: 'ClusterRole top' });
  });

  test('label selectors', () => {
    const labels = { team: 'a' };
    const by = (operator: 'In' | 'NotIn' | 'Exists' | 'DoesNotExist', key: string) =>
      selects({ labels: {}, expressions: [{ key, operator, values: ['a', 'b'] }] }, labels);
    expect([by('In', 'team'), by('In', 'x')]).toEqual([true, false]);
    expect([by('NotIn', 'team'), by('NotIn', 'x')]).toEqual([false, true]);
    expect([by('Exists', 'team'), by('Exists', 'x')]).toEqual([true, false]);
    expect([by('DoesNotExist', 'team'), by('DoesNotExist', 'x')]).toEqual([false, true]);
    expect(by('Exists', 'constructor')).toBe(false);
    expect(selects({ labels: {}, expressions: [] }, labels)).toBe(true);
    expect(selects({ labels: { team: 'a', x: 'y' }, expressions: [] }, labels)).toBe(false);
  });
});

describe('roles that are not in the files', () => {
  test('cluster-admin is known, because every cluster has it', () => {
    const admin = permissions([], [bind('cluster-admin')]);
    expect(admin.notices).toEqual([]);
    expect(admin.allowedBy(me, { ...getPods, verb: 'x', namespace: null })).not.toBeNull();
  });

  test('any other is a problem in part of a cluster', () => {
    const { notices } = permissions([], [bind('edit', [web], inShop)]);
    expect(notices).toEqual([
      {
        severity: 'problem',
        where: 'RoleBinding shop/b',
        message: 'Its role is not in the files, so what it gives is unknown',
      },
    ]);
  });

  test('in a whole cluster it really is missing, so it gives nothing', () => {
    const { notices } = permissions([role('cluster-admin', [])], [bind('gone')]);
    expect(notices[0]).toMatchObject({ severity: 'note', where: 'ClusterRoleBinding b' });
  });
});
