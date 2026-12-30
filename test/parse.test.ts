import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { MAX_NOTICES, Notices, printable } from '../src/reader/notices.ts';
import { MAX_JSON_BYTES, MAX_YAML_BYTES, parseFile } from '../src/reader/parse.ts';

function parse(content: string | Uint8Array, name = 'file.yaml') {
  const notices = new Notices();
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const objects = parseFile({ name, bytes }, notices);
  return { objects, notices: notices.all() };
}

const pod = (name: string) => `apiVersion: v1\nkind: Pod\nmetadata:\n  name: ${name}\n`;
const podJson = { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'web' } };

describe('formats', () => {
  test('several YAML documents, with empty ones between', () => {
    const { objects, notices } = parse(`# only a comment\n---\n${pod('a')}---\n---\n${pod('b')}`);
    expect(objects.map((o) => o.fields['metadata'])).toEqual([{ name: 'a' }, { name: 'b' }]);
    expect(objects[1]?.where).toBe('file.yaml, line 9');
    expect(notices).toEqual([]);
  });

  test('an empty file is not a problem', () => {
    expect(parse('')).toEqual({ objects: [], notices: [] });
  });

  test('a list from kubectl', () => {
    const list = { apiVersion: 'v1', kind: 'List', items: [podJson, podJson] };
    const { objects } = parse(JSON.stringify(list));
    expect(objects.map((o) => o.where)).toEqual(['file.yaml, item 1', 'file.yaml, item 2']);
  });

  test('items of a typed list get the kind the API leaves out', () => {
    const list = {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'RoleList',
      items: [{ metadata: { name: 'reader' } }],
    };
    expect(parse(JSON.stringify(list)).objects[0]).toMatchObject({
      kind: 'Role',
      apiVersion: 'rbac.authorization.k8s.io/v1',
    });
  });

  test('a list with null items is empty', () => {
    expect(parse('{"apiVersion":"v1","kind":"PodList","items":null}').notices).toEqual([]);
  });

  test('YAML that starts with a brace', () => {
    expect(parse('{apiVersion: v1, kind: Pod}').objects).toHaveLength(1);
  });

  test('yes and on mean true, as they do to Kubernetes', () => {
    const { objects } = parse('apiVersion: v1\nkind: Pod\na: yes\nb: on\nc: "yes"\n');
    expect(objects[0]?.fields).toMatchObject({ a: true, b: true, c: 'yes' });
  });

  test.each([
    ['utf-16le', [0xff, 0xfe], false],
    ['utf-16be', [0xfe, 0xff], true],
  ])('%s, which PowerShell writes', (_, bom, swap) => {
    const body = Buffer.from(JSON.stringify(podJson), 'utf16le');
    if (swap) body.swap16();
    expect(parse(new Uint8Array([...bom, ...body])).objects).toHaveLength(1);
  });

  test('Windows line endings, a version line and a comment after the separator', () => {
    const text = `%YAML 1.1\n--- # first\n\n${pod('a')}...\n---\n${pod('b')}`.replaceAll(
      '\n',
      '\r\n',
    );
    const { objects, notices } = parse(text);
    expect(notices).toEqual([]);
    expect(objects.map((o) => o.where)).toEqual(['file.yaml, line 4', 'file.yaml, line 10']);
  });

  test('UTF-8 with a byte order mark', () => {
    expect(parse(`\uFEFF${JSON.stringify(podJson)}`).objects).toHaveLength(1);
  });
});

describe('bad input is reported', () => {
  const problem = (content: string | Uint8Array) => {
    const { objects, notices } = parse(content);
    expect(objects).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.severity).toBe('problem');
    return notices[0];
  };

  test('a picture', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(problem(png)?.message).toContain('not a text file');
    expect(problem(new Uint8Array(20))?.message).toContain('not a text file');
  });

  test('plain text', () => {
    expect(problem('hello')?.message).toContain('not a Kubernetes object');
  });

  test('no kind', () => {
    expect(problem('apiVersion: v1\n')?.message).toContain('no kind');
    expect(problem('apiVersion: v1\nkind: 5\n')?.message).toContain('no kind');
  });

  test('a list without items, or with an empty item', () => {
    expect(problem('{"apiVersion":"v1","kind":"List"}')?.message).toContain('without items');
    problem('{"apiVersion":"v1","kind":"List","items":[null]}');
  });

  test('a Helm template', () => {
    expect(problem('kind: Pod\nmetadata: {{ .Values.meta }}\n  x: 1\n')?.message).toContain('Helm');
  });

  test('one broken document does not lose the others', () => {
    const { objects, notices } = parse(`${pod('a')}---\nkind: [\n---\n${pod('b')}`);
    expect(objects).toHaveLength(2);
    expect(notices).toHaveLength(1);
  });

  test('the same key twice', () => {
    expect(problem('apiVersion: v1\nkind: Pod\nkind: Role\n')?.where).toBe('file.yaml, line 3');
  });

  test('messages never quote the file', () => {
    for (const content of [
      '{"kind": "Secret", "password": hunter2}',
      'password: *hunter2',
      'password: "hunter2',
      'a: hunter2: hunter2',
      '- hunter2',
      '%hunter2\n---\na: !hunter2 [',
    ]) {
      const { notices } = parse(content);
      expect(notices.length).toBeGreaterThan(0);
      expect(JSON.stringify(notices)).not.toContain('hunter2');
    }
  });
});

describe('hostile input', () => {
  /** Each level repeats the one before nine times: 9^12 items if nothing stops it. */
  const bomb = (wrap: (items: string) => string) => {
    const levels = [`a0: &a0 ${wrap(Array(9).fill('x').join(','))}`];
    for (let i = 1; i < 12; i++) {
      levels.push(
        `a${i}: &a${i} ${wrap(
          Array(9)
            .fill(`*a${i - 1}`)
            .join(','),
        )}`,
      );
    }
    return levels.join('\n');
  };

  test('references that expand to billions of items', () => {
    const { objects, notices } = parse(bomb((items) => `[${items}]`));
    expect(objects).toEqual([]);
    expect(notices).toHaveLength(1);
  });

  test('the same with lists inside lists, using few references', () => {
    const list = (items: string) => `{apiVersion: v1, kind: List, items: [${items}]}`;
    const levels = [`- &a0 ${list(Array(1000).fill('{apiVersion: v1, kind: Pod}').join(','))}`];
    for (let i = 1; i < 11; i++)
      levels.push(
        `- &a${i} ${list(
          Array(9)
            .fill(`*a${i - 1}`)
            .join(','),
        )}`,
      );
    const { notices } = parse(`apiVersion: v1\nkind: List\nitems:\n${levels.join('\n')}`);
    expect(notices[0]?.message).toContain('more than 500000 objects');
  });

  test('a hundred thousand references to one value', () => {
    const text = `a: &a [1]\nb:\n${'- *a\n'.repeat(100_000)}`;
    expect(parse(text).notices[0]?.message).toContain('references');
  });

  test('a huge number of merged keys', () => {
    const base = `a: &a {${Array.from({ length: 1000 }, (_, i) => `k${i}: 1`).join(',')}}\n`;
    const uses = Array.from({ length: 50 }, (_, i) => `b${i}: {<<: *a}\n`).join('');
    expect(parse(base + uses).notices[0]?.message).toContain('references');
  });

  test('forty thousand keys in one map', { timeout: 5000 }, () => {
    const keys = Array.from({ length: 40_000 }, (_, i) => `  k${i}: v\n`).join('');
    expect(parse(`apiVersion: v1\nkind: ConfigMap\ndata:\n${keys}`).objects).toHaveLength(1);
  });

  test.each([
    ['YAML', '['.repeat(200_000)],
    ['JSON', `{"a":${'['.repeat(200_000)}${']'.repeat(200_000)}}`],
    ['nested lists', nestedLists(50_000)],
  ])('very deep %s', (_, content) => {
    const { objects, notices } = parse(content);
    expect(objects).toEqual([]);
    expect(notices.length).toBeGreaterThan(0);
  });

  test('too large', () => {
    expect(parse(new Uint8Array(MAX_JSON_BYTES + 1)).notices[0]?.message).toContain('100 MB');
    expect(parse(new Uint8Array(MAX_YAML_BYTES + 1).fill(0x61)).notices[0]?.message).toContain(
      '20 MB limit for YAML',
    );
  });

  test('a key named __proto__ changes nothing else', () => {
    parse('{"apiVersion":"v1","kind":"Pod","__proto__":{"polluted":true}}');
    parse('apiVersion: v1\nkind: Pod\n__proto__:\n  polluted: true\n');
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  test('any bytes at all: never throws', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.uint8Array(), fc.json(), fc.string()), (content) => {
        const { objects, notices } = parse(content);
        for (const o of objects) expect(typeof o.kind).toBe('string');
        expect(Array.isArray(notices)).toBe(true);
      }),
      { numRuns: 2000 },
    );
  });
});

test('JSON that holds something is either read or reported', async () => {
  await fc.assert(
    fc.property(fc.json(), (content) => {
      fc.pre(JSON.parse(content) !== null);
      const { objects, notices } = parse(content);
      expect(objects.length + notices.length).toBeGreaterThan(0);
    }),
    { numRuns: 1000 },
  );
});

function nestedLists(depth: number): string {
  const open = '{"apiVersion":"v1","kind":"List","items":[';
  return `${open.repeat(depth)}1${']}'.repeat(depth)}`;
}

describe('notices', () => {
  test('hides terminal codes and reversed text, and cuts long text', () => {
    expect(printable('a\u001b[31mb\u202Ec\nd')).toBe('a?[31mb?c?d');
    expect(printable('x'.repeat(500))).toHaveLength(123);
  });

  test('stops listing after a while but still counts, problems apart from notes', () => {
    const notices = new Notices();
    for (let i = 0; i < MAX_NOTICES + 3; i++) notices.problem('f', 'bad');
    notices.note('f', 'hm');
    expect(notices.all().slice(MAX_NOTICES)).toEqual([
      { severity: 'problem', where: 'all files', message: '3 more problems not shown' },
      { severity: 'note', where: 'all files', message: '1 more notes not shown' },
    ]);
  });
});
