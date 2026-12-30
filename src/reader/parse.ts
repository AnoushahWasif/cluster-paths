import { loadAll, YAML11_SCHEMA, YAMLException } from 'js-yaml';
import { decode } from './decode.ts';
import type { Notices } from './notices.ts';

export interface InputFile {
  name: string;
  bytes: Uint8Array;
}

export type Fields = Record<string, unknown>;

/** One Kubernetes object, with where it came from. */
export interface RawObject {
  where: string;
  apiVersion: string;
  kind: string;
  fields: Fields;
}

const MB = 1024 * 1024;
export const MAX_JSON_BYTES = 100 * MB;
/** YAML is slower to parse than JSON, so it gets a lower limit. */
export const MAX_YAML_BYTES = 20 * MB;
/** YAML references can turn a small file into billions of list items. */
export const MAX_OBJECTS = 500_000;

const YAML_OPTIONS = {
  // Kubernetes reads YAML 1.1, where `privileged: yes` means true.
  schema: YAML11_SCHEMA,
  maxDepth: 500,
  maxAliases: 100,
  maxTotalMergeKeys: 10_000,
};

export function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Every Kubernetes object in the file. What can't be read is reported, never skipped quietly. */
export function parseFile(file: InputFile, notices: Notices): RawObject[] {
  if (file.bytes.length > MAX_JSON_BYTES) {
    notices.problem(file.name, `Not read: larger than ${MAX_JSON_BYTES / MB} MB`);
    return [];
  }
  let text: string;
  try {
    text = decode(file.bytes);
  } catch {
    notices.problem(file.name, 'Not read: not a text file');
    return [];
  }
  const documents = parseJson(text, file.name) ?? parseYaml(text, file, notices);
  return documents.flatMap(({ where, value }) => unpack(where, value, notices));
}

interface Document {
  where: string;
  value: unknown;
}

function parseJson(text: string, name: string): Document[] | null {
  if (!text.trimStart().startsWith('{')) return null;
  try {
    return [{ where: name, value: JSON.parse(text) }];
  } catch {
    // Could still be YAML, which also allows a leading brace.
    return null;
  }
}

function parseYaml(text: string, file: InputFile, notices: Notices): Document[] {
  if (file.bytes.length > MAX_YAML_BYTES) {
    notices.problem(
      file.name,
      `Not read: not valid JSON, and larger than the ${MAX_YAML_BYTES / MB} MB limit for YAML`,
    );
    return [];
  }

  const documents: Document[] = [];
  let line = 1;
  // Split on the separator first, like kubectl does, so one broken document doesn't lose the rest.
  for (const part of text.split(/^(?=---(?:\s|$))/m)) {
    const lines = part.split('\n');
    // The separator, comments, blank lines and a "%YAML 1.1" line hold nothing to read.
    const start = lines.findIndex((l) => !/^(?:%|(?:---)?\s*(?:#|$))/.test(l));
    if (start !== -1) {
      const where = `${file.name}, line ${line + start}`;
      try {
        for (const value of loadAll(part, YAML_OPTIONS)) documents.push({ where, value });
      } catch (error) {
        const at = error instanceof YAMLException ? (error.mark?.line ?? start) : start;
        notices.problem(`${file.name}, line ${line + at}`, yamlProblem(error, part));
      }
    }
    line += lines.length - 1;
  }
  return documents;
}

/** The library's own message can quote the file, so only its meaning is passed on. */
function yamlProblem(error: unknown, part: string): string {
  const reason = error instanceof YAMLException ? error.reason : '';
  if (/exceeded max/i.test(reason)) return 'Not read: nested too deeply, or too many references';
  if (part.includes('{{')) {
    return 'Not read: looks like a Helm template. Run "helm template" and use its output';
  }
  return 'Not read: not valid YAML';
}

/** Opens lists, including lists inside lists. */
function unpack(where: string, value: unknown, notices: Notices): RawObject[] {
  const objects: RawObject[] = [];
  const waiting: Document[] = [{ where, value }];
  let seen = 0;

  for (let next = waiting.pop(); next; next = waiting.pop()) {
    const { where, value } = next;
    if (value === null || value === undefined) continue;
    if (!isFields(value)) {
      notices.problem(where, 'Not read: not a Kubernetes object');
      continue;
    }
    const { kind, apiVersion } = value;
    if (typeof kind !== 'string' || typeof apiVersion !== 'string') {
      notices.problem(where, 'Not read: no kind or apiVersion');
      continue;
    }
    if (!kind.endsWith('List')) {
      objects.push({ where, apiVersion, kind, fields: value });
      continue;
    }
    const { items } = value;
    if (items === null) continue;
    if (!Array.isArray(items)) {
      notices.problem(where, 'Not read: a list without items');
      continue;
    }
    seen += items.length;
    if (seen > MAX_OBJECTS) {
      notices.problem(where, `Not read: more than ${MAX_OBJECTS} objects in one file`);
      return objects;
    }
    // The API leaves kind and apiVersion off the items of a typed list such as RoleList.
    const inherited = kind === 'List' ? {} : { kind: kind.slice(0, -'List'.length), apiVersion };
    for (let i = items.length - 1; i >= 0; i--) {
      const item: unknown = items[i];
      waiting.push({
        where: `${where}, item ${i + 1}`,
        value: isFields(item) ? { ...inherited, ...item } : (item ?? 'empty'),
      });
    }
  }
  return objects;
}
