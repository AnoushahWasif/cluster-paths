import type { Access, Need } from '../access.ts';
import type { Position } from '../position.ts';
import type { World } from '../world.ts';

/** One move of an attacker. */
export interface Step {
  rule: string;
  from: Position;
  to: Position;
  /** What the attacker does, in plain words. */
  text: string;
  /** The requests it takes, each with the grant that allows it. Empty: no permission needed. */
  needs: Need[];
  /** Something the files can't show, without which the step fails. */
  condition: string | null;
}

export type Move = Omit<Step, 'rule' | 'from'>;

/** A way to turn permissions into more. */
export interface Rule {
  id: string;
  title: string;
  why: string;
  fix: string;
  moves(access: Access, world: World): Iterable<Move>;
}
