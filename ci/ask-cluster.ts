import { spawn } from 'node:child_process';
import type { Identity, Request } from '../src/permissions/index.ts';

const AT_ONCE = 20;

export interface Question {
  who: Identity;
  request: Request;
}

/** Asks the cluster behind kubectl whether each of these would be allowed. */
export async function askCluster<Q extends Question>(
  questions: Q[],
): Promise<(Q & { cluster: boolean })[]> {
  const proxy = spawn('kubectl', ['proxy', '--port=0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const address = await new Promise<string>((resolve, reject) => {
      proxy.stdout.on('data', (data: Buffer) => {
        const found = /127\.0\.0\.1:\d+/.exec(data.toString());
        if (found) resolve(`http://${found[0]}`);
      });
      proxy.on('exit', () => reject(new Error('kubectl proxy stopped')));
    });
    const answers: (Q & { cluster: boolean })[] = [];
    const waiting = [...questions];
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (let next = waiting.pop(); next; next = waiting.pop()) {
          answers.push({ ...next, cluster: await ask(address, next) });
        }
      }),
    );
    return answers;
  } finally {
    proxy.kill();
  }
}

async function ask(address: string, { who, request }: Question): Promise<boolean> {
  const { namespace, ...rest } = request;
  const response = await fetch(`${address}/apis/authorization.k8s.io/v1/subjectaccessreviews`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      apiVersion: 'authorization.k8s.io/v1',
      kind: 'SubjectAccessReview',
      spec: { ...who, resourceAttributes: { ...rest, namespace: namespace ?? '' } },
    }),
  });
  const body = (await response.json()) as { status?: { allowed?: unknown } };
  if (response.status !== 201 || typeof body.status?.allowed !== 'boolean') {
    throw new Error(`the cluster answered ${response.status}: ${JSON.stringify(body)}`);
  }
  return body.status.allowed;
}
