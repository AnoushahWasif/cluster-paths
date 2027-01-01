import type { Allowance } from '../access.ts';
import { type App, appPosition, type World } from '../world.ts';
import type { Move, Rule } from './rule.ts';

export const exec: Rule = {
  id: 'exec',
  title: 'Run commands in pods',
  why: 'A command inside another pod can read the token of that pod.',
  fix: 'Remove "create" and "get" on pods/exec. People who debug can get it for a short time.',
  *moves(access, world) {
    const list = access.to('list', '', 'pods');
    yield* run(access.to('create', '', 'pods', 'exec'), list, world, null);
    // A browser connection starts with "get", and that alone was enough for years.
    const old = 'Only on Kubernetes older than 1.35';
    yield* run(access.to('get', '', 'pods', 'exec'), list, world, old);
  },
};

function* run(
  allowance: Allowance,
  list: Allowance,
  world: World,
  condition: string | null,
): Generator<Move> {
  for (const namespace of allowance.namespaces(world)) {
    for (const app of world.appsIn(namespace)) {
      const move = reachPod(allowance, list, app);
      if (!move) continue;
      const text = `Run a command in a pod of ${appPosition(app).label}`;
      const conditions = [condition, move.condition].filter((c) => c !== null);
      yield { ...move, text, condition: conditions.join('. ') || null };
    }
  }
}

/** Gets at one of an app's pods. The name has to be known, and it is often random. */
export function reachPod(
  allowance: Allowance,
  list: Allowance,
  app: App,
): Omit<Move, 'text'> | null {
  if (!app.running) return null;
  const to = appPosition(app);
  const anyPod = allowance.on(app.namespace);
  if (!anyPod) {
    // Limited to names. Anyone can look up their own permissions, so the name is known.
    for (const name of app.podNames) {
      const need = allowance.on(app.namespace, name);
      if (need) return { to, needs: [need], condition: null };
    }
    return null;
  }
  const name = app.podNames[0];
  const need = name === undefined ? anyPod : allowance.on(app.namespace, name);
  if (!need) return null;
  if (!app.randomPodNames) return { to, needs: [need], condition: null };
  const listing = list.on(app.namespace);
  return listing
    ? { to, needs: [listing, need], condition: null }
    : { to, needs: [need], condition: 'The attacker has to find out the name of the pod' };
}
