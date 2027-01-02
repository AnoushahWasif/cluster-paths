import { WHOLE_CLUSTER } from '../position.ts';
import type { Rule } from './rule.ts';

const RBAC = 'rbac.authorization.k8s.io';

export const bindRoles: Rule = {
  id: 'bind',
  title: 'Bind roles',
  why: 'Kubernetes lets you create a binding to a role you do not hold as long as you have "bind" on that role. With "bind" on an admin role and "create" on cluster role bindings, an attacker grants that role to an account they control.',
  fix: 'Keep "create" on clusterrolebindings and "bind" on clusterroles away from apps. Give binding rights only to the tool that manages access.',
  *moves(access, world) {
    // Binding an admin ClusterRole to yourself needs a cluster-wide binding, not a namespaced one.
    const create = access.to('create', RBAC, 'clusterrolebindings').on(null);
    if (!create) return;
    const bind = access.to('bind', RBAC, 'clusterroles');
    for (const role of world.adminClusterRoles) {
      const allowed = bind.on(null, role);
      if (!allowed) continue;
      yield {
        to: WHOLE_CLUSTER,
        text: `Create a ClusterRoleBinding that gives you ${role}`,
        needs: [create, allowed],
        condition: null,
      };
    }
  },
};
