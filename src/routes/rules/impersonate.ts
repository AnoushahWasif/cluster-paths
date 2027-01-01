import { account, group, user } from '../position.ts';
import type { Rule } from './rule.ts';

const ACCOUNT = 'system:serviceaccount:';

export const impersonate: Rule = {
  id: 'impersonate',
  title: 'Act as someone else',
  why: 'With "impersonate", a request can claim to come from another account, user or group.',
  fix: 'Remove "impersonate", or limit it by name to the users that are needed. Never allow it on groups without names.',
  *moves(access, world) {
    const accounts = access.to('impersonate', '', 'serviceaccounts');
    for (const namespace of accounts.namespaces(world)) {
      for (const name of world.accountsIn(namespace)) {
        const need = accounts.on(namespace, name);
        if (!need) continue;
        const to = account(namespace, name);
        yield { to, text: `Act as ${to.label}`, needs: [need], condition: null };
      }
    }

    const users = access.to('impersonate', '', 'users');
    for (const name of world.users) {
      // Kubernetes treats this as an account, which needs the permission above.
      const need = name.startsWith(ACCOUNT) ? null : users.on(null, name);
      if (!need) continue;
      const to = user(name);
      yield { to, text: `Act as ${to.label}`, needs: [need], condition: null };
    }

    const groups = access.to('impersonate', '', 'groups');
    // A group can't be claimed alone: the request has to name someone too.
    const someone =
      ['anyone', ...users.names().filter((name) => !name.startsWith(ACCOUNT))]
        .map((name) => users.on(null, name))
        .find(Boolean) ??
      accounts
        .namespaces(world)
        .flatMap((ns) => world.accountsIn(ns).map((name) => accounts.on(ns, name)))
        .find(Boolean);
    if (!someone) return;
    for (const name of world.groups) {
      const need = groups.on(null, name);
      if (!need) continue;
      const to = group(name);
      yield { to, text: `Act as ${to.label}`, needs: [someone, need], condition: null };
    }
  },
};
