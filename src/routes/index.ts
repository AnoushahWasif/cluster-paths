import { type Identity, Permissions } from '../permissions/index.ts';
import type { Cluster } from '../reader/model.ts';
import type { Notice } from '../reader/notices.ts';
import { Access } from './access.ts';
import {
  account,
  ANONYMOUS,
  type Goal,
  GOALS,
  MACHINE,
  type Position,
  WHOLE_CLUSTER,
} from './position.ts';
import { RULES } from './rules/index.ts';
import type { Move, Step } from './rules/rule.ts';
import { type App, appPosition, World } from './world.ts';

export type { App, Goal, Position, Step };

export interface Route {
  from: App;
  goal: Goal;
  steps: Step[];
}

export interface Findings {
  /** At most one for each app and goal. */
  routes: Route[];
  /** Every app someone could break into, with or without a route. */
  apps: App[];
  notices: Notice[];
}

/** From every running app, the best route to each goal. */
export function findRoutes(cluster: Cluster): Findings {
  const permissions = new Permissions(cluster);
  const world = new World(cluster);
  const apps = world.apps.filter((app) => app.running);
  const steps = explore(apps.map(appPosition), world, permissions);
  const into = Map.groupBy(steps, (step) => step.to.id);

  const routes: Route[] = [];
  for (const goal of GOALS) {
    // A route without conditions beats a shorter one that may not work.
    const certain = nextSteps(into, goal, (step) => step.condition === null);
    const possible = nextSteps(into, goal, () => true);
    for (const from of apps) {
      const start = appPosition(from).id;
      const next = certain.has(start) ? certain : possible;
      if (next.has(start)) routes.push({ from, goal, steps: follow(start, next) });
    }
  }
  return { routes, apps, notices: permissions.notices };
}

/** Every step that can be reached from these positions. */
function explore(starts: Position[], world: World, permissions: Permissions): Step[] {
  const steps: Step[] = [];
  const reached = new Map(starts.map((start) => [start.id, start]));
  const apps = new Map(world.apps.map((app) => [appPosition(app).id, app]));
  // A Map also visits what is added while looping.
  for (const from of reached.values()) {
    // Two ways to the same place are one too many, unless only the second always works.
    const best = new Map<string, NamedMove>();
    for (const move of movesFrom(from, apps, world, permissions)) {
      const known = best.get(move.to.id);
      if (!known || (known.condition !== null && move.condition === null)) {
        best.set(move.to.id, move);
      }
    }
    for (const move of best.values()) {
      steps.push({ ...move, from });
      if (!reached.has(move.to.id)) reached.set(move.to.id, move.to);
    }
  }
  return steps;
}

type NamedMove = Move & { rule: string };

function* movesFrom(
  from: Position,
  apps: Map<string, App>,
  world: World,
  permissions: Permissions,
): Generator<NamedMove> {
  const free = { needs: [], condition: null };
  switch (from.kind) {
    case 'app': {
      const specs = apps.get(from.id)?.specs.filter((spec) => world.hasToken(spec)) ?? [];
      for (const name of new Set(specs.map((spec) => spec.serviceAccount))) {
        const to = account(from.namespace, name);
        yield { rule: 'use-token', to, text: `Use the token in the pod, of ${to.label}`, ...free };
      }
      const condition = 'Only if the cluster answers anonymous requests';
      const text = 'Ask the cluster without saying who you are';
      yield { rule: 'use-anonymous', to: ANONYMOUS, text, needs: [], condition };
      break;
    }
    case 'new-pod': {
      const mount = 'Give it the disk of the machine it runs on';
      yield { rule: 'mount-disk', to: MACHINE, text: mount, ...free };
      for (const name of world.accountsIn(from.namespace)) {
        const to = account(from.namespace, name);
        yield { rule: 'pick-account', to, text: `Have it run as ${to.label}`, ...free };
      }
      break;
    }
    case 'identity': {
      const access = new Access(permissions.grants(from.identity));
      yield* allOfIt(from.identity, access);
      for (const rule of RULES) {
        for (const move of rule.moves(access, world)) yield { rule: rule.id, ...move };
      }
      break;
    }
    case 'goal':
      break;
  }
}

function* allOfIt(identity: Identity, access: Access): Generator<NamedMove> {
  const everything = access.to('*', '*', '*').on(null);
  // Members of this group skip every permission check.
  if (!everything && !identity.groups.includes('system:masters')) return;
  const needs = everything ? [everything] : [];
  const text = 'This may do anything in the cluster';
  yield { rule: 'is-admin', to: WHOLE_CLUSTER, text, needs, condition: null };
}

/** For every position with a route to the goal, the first step of a shortest one. */
function nextSteps(
  into: Map<string, Step[]>,
  goal: Goal,
  counts: (step: Step) => boolean,
): Map<string, Step> {
  const next = new Map<string, Step>();
  const end = goal === 'cluster' ? WHOLE_CLUSTER.id : MACHINE.id;
  // Backwards from the goal, one step further each round.
  const reached = new Set([end]);
  for (const id of reached) {
    for (const step of into.get(id) ?? []) {
      if (reached.has(step.from.id) || !counts(step)) continue;
      reached.add(step.from.id);
      next.set(step.from.id, step);
    }
  }
  return next;
}

function follow(start: string, next: Map<string, Step>): Step[] {
  const steps: Step[] = [];
  for (let step = next.get(start); step; step = next.get(step.to.id)) steps.push(step);
  return steps;
}
