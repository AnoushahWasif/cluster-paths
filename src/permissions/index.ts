import type { Binding, Cluster, PolicyRule, Role, Subject } from '../reader/model.ts';
import { type Notice, Notices } from '../reader/notices.ts';
import { effectiveRules } from './roles.ts';

/** Who is asking. A service account is a user with a fixed name and groups. */
export interface Identity {
  user: string;
  groups: string[];
}

export interface Request {
  verb: string;
  /** '' for the core group. */
  group: string;
  resource: string;
  subresource?: string;
  /** Leave out for requests without one, such as list and create. */
  name?: string;
  /** null: the whole cluster, or something that isn't in a namespace. */
  namespace: string | null;
}

/** Why something is allowed: the binding, the role it points to, and the rule in it. */
export interface Grant {
  binding: Binding;
  role: Role;
  rule: PolicyRule;
}

export function accountIdentity(account: { namespace: string; name: string }): Identity {
  return {
    user: `system:serviceaccount:${account.namespace}:${account.name}`,
    groups: [
      'system:serviceaccounts',
      `system:serviceaccounts:${account.namespace}`,
      'system:authenticated',
    ],
  };
}

/**
 * Answers what Kubernetes' own role check (RBAC) would answer, from
 * plugin/pkg/auth/authorizer/rbac and pkg/apis/rbac/v1/evaluation_helpers.go.
 */
export class Permissions {
  readonly notices: Notice[];
  readonly #grants = new Map<string, Grant[]>();

  constructor(cluster: Cluster) {
    const notices = new Notices();
    const rules = effectiveRules(cluster.roles);
    const roles = new Map(cluster.roles.map((role) => [roleKey(role), role]));
    // Every cluster has this role, so a file without it isn't a whole export.
    const wholeCluster = roles.has(roleKey(ADMIN));
    if (!wholeCluster) {
      roles.set(roleKey(ADMIN), ADMIN);
      rules.set(ADMIN, ADMIN.rules);
    }

    for (const role of cluster.roles) {
      if (role.collects.length > 0 && rules.get(role)?.length === 0) {
        notices.problem(
          `ClusterRole ${role.name}`,
          'Its permissions come from other roles, and none of those are in the files',
        );
      }
    }
    for (const binding of cluster.bindings) {
      const namespace = binding.role.kind === 'Role' ? binding.namespace : null;
      const role = roles.get(roleKey({ ...binding.role, namespace }));
      if (!role) {
        const where = `${binding.kind} ${binding.namespace ? `${binding.namespace}/` : ''}${binding.name}`;
        if (wholeCluster) notices.note(where, 'Gives nothing: its role does not exist');
        else notices.problem(where, 'Its role is not in the files, so what it gives is unknown');
        continue;
      }
      const grants = (rules.get(role) ?? []).map((rule) => ({ binding, role, rule }));
      for (const key of new Set(binding.subjects.map(subjectKey))) {
        const list = this.#grants.get(key);
        if (list) for (const grant of grants) list.push(grant);
        else this.#grants.set(key, [...grants]);
      }
    }
    this.notices = notices.all();
  }

  /** Everything given to this identity, by name or through a group. */
  *grants(who: Identity): Generator<Grant> {
    yield* this.#grants.get(userKey(who.user)) ?? [];
    for (const group of new Set(who.groups)) yield* this.#grants.get(groupKey(group)) ?? [];
  }

  /** The first grant that allows the request, or null. */
  allowedBy(who: Identity, request: Request): Grant | null {
    for (const grant of this.grants(who)) if (allows(grant, request)) return grant;
    return null;
  }
}

export function allows({ binding, rule }: Grant, request: Request): boolean {
  if (binding.namespace !== null && binding.namespace !== request.namespace) return false;
  const { resource, subresource } = request;
  const full = subresource ? `${resource}/${subresource}` : resource;
  return (
    has(rule.verbs, request.verb) &&
    has(rule.apiGroups, request.group) &&
    (has(rule.resources, full) || (!!subresource && rule.resources.includes(`*/${subresource}`))) &&
    // A rule limited to names never covers a request without one.
    (rule.resourceNames.length === 0 || rule.resourceNames.includes(request.name ?? ''))
  );
}

const ADMIN: Role = {
  kind: 'ClusterRole',
  namespace: null,
  name: 'cluster-admin',
  labels: {},
  rules: [{ verbs: ['*'], apiGroups: ['*'], resources: ['*'], resourceNames: [] }],
  collects: [],
};

function has(list: string[], wanted: string): boolean {
  return list.includes('*') || list.includes(wanted);
}

function roleKey({ kind, namespace, name }: Pick<Role, 'kind' | 'namespace' | 'name'>): string {
  return JSON.stringify([kind, namespace, name]);
}

const userKey = (name: string) => `user ${name}`;
const groupKey = (name: string) => `group ${name}`;

function subjectKey(subject: Subject): string {
  switch (subject.kind) {
    case 'User':
      return userKey(subject.name);
    case 'Group':
      return groupKey(subject.name);
    case 'ServiceAccount':
      return userKey(accountIdentity(subject).user);
  }
}
