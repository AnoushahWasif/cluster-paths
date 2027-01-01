import { account } from '../position.ts';
import type { Rule } from './rule.ts';

export const requestTokens: Rule = {
  id: 'request-tokens',
  title: 'Request tokens',
  why: 'Kubernetes hands out a fresh token for an account to anyone with this permission.',
  fix: 'Remove "create" on serviceaccounts/token, or limit it to the accounts by name.',
  *moves(access, world) {
    const request = access.to('create', '', 'serviceaccounts', 'token');
    for (const namespace of request.namespaces(world)) {
      for (const name of world.accountsIn(namespace)) {
        const need = request.on(namespace, name);
        if (!need) continue;
        const to = account(namespace, name);
        yield { to, text: `Ask for a token of ${to.label}`, needs: [need], condition: null };
      }
    }
  },
};
