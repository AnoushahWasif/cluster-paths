import { account } from '../position.ts';
import type { Rule } from './rule.ts';

export const readSecrets: Rule = {
  id: 'read-secrets',
  title: 'Read secrets',
  why: 'Some secrets hold the token of a service account. With "create" as well, an attacker can have Kubernetes make one for any account in the namespace.',
  fix: 'Limit "get" on secrets to the names an app needs, without "list" or "watch". Delete stored tokens that nothing uses.',
  *moves(access, world) {
    const get = access.to('get', '', 'secrets');
    // Both of these return the whole secret, not only its name.
    const readAll = [access.to('list', '', 'secrets'), access.to('watch', '', 'secrets')];

    for (const namespace of world.namespaces) {
      for (const { name, tokenOf } of world.tokensIn(namespace)) {
        if (tokenOf === null) continue;
        const to = account(namespace, tokenOf);
        const text = `Read secret ${namespace}/${name}, which holds the token of ${to.label}`;
        const all = readAll.map((a) => a.on(namespace) ?? a.on(namespace, name)).find(Boolean);
        const one = get.on(namespace, name);
        if (all) yield { to, text, needs: [all], condition: null };
        else if (one) {
          // A grant limited to this name gives the name away.
          const known = one.grant.rule.resourceNames.length > 0;
          const condition = known ? null : 'The attacker has to know the name of the secret';
          yield { to, text, needs: [one], condition };
        }
      }
    }

    const create = access.to('create', '', 'secrets');
    for (const namespace of create.namespaces(world)) {
      const making = create.on(namespace);
      const reading = [get, ...readAll].map((a) => a.on(namespace)).find(Boolean);
      if (!making || !reading) continue;
      for (const name of world.accountsIn(namespace)) {
        const to = account(namespace, name);
        const text = `Create a secret in ${namespace} that Kubernetes fills with the token of ${to.label}, and read it`;
        yield { to, text, needs: [making, reading], condition: null };
      }
    }
  },
};
