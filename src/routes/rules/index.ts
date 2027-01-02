import { bindRoles } from './bind.ts';
import { changeWorkloads } from './change-workloads.ts';
import { createPods } from './create-pods.ts';
import { exec } from './exec.ts';
import { impersonate } from './impersonate.ts';
import { readSecrets } from './read-secrets.ts';
import { requestTokens } from './request-tokens.ts';
import type { Rule } from './rule.ts';

export const RULES: readonly Rule[] = [
  createPods,
  exec,
  changeWorkloads,
  readSecrets,
  requestTokens,
  impersonate,
  bindRoles,
];
