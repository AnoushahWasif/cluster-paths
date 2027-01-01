import { newPod } from '../position.ts';
import type { Rule } from './rule.ts';

export const createPods: Rule = {
  id: 'create-pods',
  title: 'Create pods',
  why: 'Whoever creates a pod picks its service account and can mount the disk of the machine.',
  fix: 'Remove "create" on pods. If it is needed, give it in a namespace with no powerful accounts, and turn on the restricted Pod Security level there.',
  *moves(access, world) {
    const create = access.to('create', '', 'pods');
    for (const namespace of create.namespaces(world)) {
      const need = create.on(namespace);
      if (!need) continue;
      const text = `Create a pod in ${namespace}`;
      yield { to: newPod(namespace), text, needs: [need], condition: null };
    }
  },
};
