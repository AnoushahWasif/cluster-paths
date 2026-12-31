import type { Cluster, LabelSelector, PolicyRule, Role } from '../reader/model.ts';

/**
 * The rules each role really gives, with collected ones added. Kubernetes replaces a
 * collecting role's own rules. Here both are kept: when a file holds only part of a cluster,
 * the written rules may be all there is to see.
 */
export function effectiveRules(roles: Cluster['roles']): Map<Role, PolicyRule[]> {
  const clusterRoles = roles.filter((role) => role.kind === 'ClusterRole');
  const collected = new Map(
    clusterRoles
      .filter((role) => role.collects.length > 0)
      .map((role) => [
        role,
        clusterRoles.filter((other) => role.collects.some((s) => selects(s, other.labels))),
      ]),
  );
  return new Map(roles.map((role) => [role, rulesOf(role, collected)]));
}

/** A collected role can collect others in turn, even in a circle. */
function rulesOf(role: Role, collected: Map<Role, Role[]>): PolicyRule[] {
  const seen = new Set([role]);
  // A Set also visits what is added while looping.
  for (const next of seen) for (const other of collected.get(next) ?? []) seen.add(other);
  return [...seen].flatMap((each) => each.rules);
}

export function selects(selector: LabelSelector, labels: Record<string, string>): boolean {
  const value = (key: string) => (Object.hasOwn(labels, key) ? labels[key] : undefined);
  return (
    Object.entries(selector.labels).every(([key, wanted]) => value(key) === wanted) &&
    selector.expressions.every(({ key, operator, values }) => {
      const found = value(key);
      switch (operator) {
        case 'In':
          return found !== undefined && values.includes(found);
        case 'NotIn':
          return found === undefined || !values.includes(found);
        case 'Exists':
          return found !== undefined;
        case 'DoesNotExist':
          return found === undefined;
      }
    })
  );
}
