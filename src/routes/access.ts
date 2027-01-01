import { allows, type Grant, type Request } from '../permissions/index.ts';
import type { World } from './world.ts';

/** A request an attacker makes, and the grant that lets them. */
export interface Need {
  request: Request;
  grant: Grant;
}

type Action = Pick<Request, 'verb' | 'group' | 'resource' | 'subresource'>;

/** What one identity may do. */
export class Access {
  readonly #grants: Grant[];

  constructor(grants: Iterable<Grant>) {
    this.#grants = [...grants];
  }

  /** Narrows down to one action, in any namespace and on any name. */
  to(verb: string, group: string, resource: string, subresource?: string): Allowance {
    const action = { verb, group, resource, ...(subresource && { subresource }) };
    const grants = this.#grants.filter(({ binding, role, rule }) =>
      allows(
        { binding: { ...binding, namespace: null }, role, rule: { ...rule, resourceNames: [] } },
        { ...action, namespace: null },
      ),
    );
    return new Allowance(action, grants);
  }
}

export class Allowance {
  readonly #action: Action;
  readonly #grants: Grant[];

  constructor(action: Action, grants: Grant[]) {
    this.#action = action;
    this.#grants = grants;
  }

  /** The namespaces where it may be possible. */
  namespaces(world: World): string[] {
    const given = new Set(this.#grants.map((grant) => grant.binding.namespace));
    return given.has(null) ? world.namespaces : world.namespaces.filter((ns) => given.has(ns));
  }

  /** namespace null: for things outside namespaces. */
  on(namespace: string | null, name?: string): Need | null {
    const request = { ...this.#action, namespace, ...(name !== undefined && { name }) };
    const grant = this.#grants.find((each) => allows(each, request));
    return grant ? { request, grant } : null;
  }

  /** The names it is limited to. Empty when nothing is allowed by name. */
  names(): string[] {
    return this.#grants.flatMap((grant) => grant.rule.resourceNames);
  }
}
