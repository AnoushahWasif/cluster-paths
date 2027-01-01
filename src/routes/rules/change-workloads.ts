import type { WorkloadKind } from '../../reader/model.ts';
import { newPod } from '../position.ts';
import { appPosition } from '../world.ts';
import { reachPod } from './exec.ts';
import type { Rule } from './rule.ts';

/** Kinds that make pods from a template. */
const TEMPLATES: [WorkloadKind, string, string][] = [
  ['Deployment', 'apps', 'deployments'],
  ['StatefulSet', 'apps', 'statefulsets'],
  ['DaemonSet', 'apps', 'daemonsets'],
  ['ReplicaSet', 'apps', 'replicasets'],
  ['ReplicationController', '', 'replicationcontrollers'],
  ['CronJob', 'batch', 'cronjobs'],
  ['Job', 'batch', 'jobs'],
];

export const changeWorkloads: Rule = {
  id: 'change-workloads',
  title: 'Create or change workloads',
  why: 'A Deployment makes pods from its template, so changing the template is as good as creating a pod.',
  fix: 'Remove "create", "update" and "patch" on workloads, or give them only to the tool that deploys.',
  *moves(access, world) {
    for (const [kind, group, resource] of TEMPLATES) {
      const create = access.to('create', group, resource);
      for (const namespace of create.namespaces(world)) {
        const need = create.on(namespace);
        if (!need) continue;
        const text = `Create a ${kind} in ${namespace}, which starts a pod`;
        yield { to: newPod(namespace), text, needs: [need], condition: null };
      }
      // Kubernetes refuses changes to the template of a Job.
      if (kind === 'Job') continue;
      for (const verb of ['patch', 'update']) {
        const change = access.to(verb, group, resource);
        for (const namespace of change.namespaces(world)) {
          for (const app of world.appsIn(namespace)) {
            const need = app.kind === kind ? change.on(namespace, app.name) : null;
            if (!need) continue;
            const text = `Change ${appPosition(app).label} so it starts a pod of your choice`;
            yield { to: newPod(namespace), text, needs: [need], condition: null };
            break; // Another one in the same namespace leads to the same place.
          }
        }
      }
    }

    // Of a running pod only the image can change, which is enough to run code in it.
    const list = access.to('list', '', 'pods');
    for (const verb of ['patch', 'update']) {
      const change = access.to(verb, '', 'pods');
      for (const namespace of change.namespaces(world)) {
        for (const app of world.appsIn(namespace)) {
          const move = reachPod(change, list, app);
          if (move) yield { ...move, text: `Swap the image in a pod of ${move.to.label}` };
        }
      }
    }
  },
};
