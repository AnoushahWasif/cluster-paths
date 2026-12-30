import { isFields, type Fields } from './parse.ts';

/** A field has the wrong type. The message names the field, never its value. */
export class ShapeError extends Error {}

const MAX_TEXT = 1024;

/**
 * Reads fields of an untrusted object. Kubernetes treats a missing field and null the same,
 * so both give the fallback. Anything of the wrong type throws.
 */
export class Reader {
  readonly #fields: Fields;
  readonly #path: string;

  constructor(fields: Fields, path = '') {
    this.#fields = fields;
    this.#path = path;
  }

  #get(key: string): unknown {
    return Object.hasOwn(this.#fields, key) ? (this.#fields[key] ?? undefined) : undefined;
  }

  #at(key: string): string {
    return this.#path ? `${this.#path}.${key}` : key;
  }

  has(key: string): boolean {
    return this.#get(key) !== undefined;
  }

  text(key: string): string {
    const value = this.optionalText(key);
    if (value === null || value === '') throw new ShapeError(`${this.#at(key)} is missing`);
    return value;
  }

  optionalText(key: string): string | null {
    const value = this.#get(key);
    return value === undefined ? null : checkText(value, this.#at(key));
  }

  optionalFlag(key: string): boolean | null {
    const value = this.#get(key);
    if (value === undefined) return null;
    if (typeof value !== 'boolean') throw new ShapeError(`${this.#at(key)} is not true or false`);
    return value;
  }

  flag(key: string): boolean {
    return this.optionalFlag(key) ?? false;
  }

  optionalNumber(key: string): number | null {
    const value = this.#get(key);
    if (value === undefined) return null;
    if (typeof value !== 'number') throw new ShapeError(`${this.#at(key)} is not a number`);
    return value;
  }

  #array(key: string): unknown[] {
    const value = this.#get(key);
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new ShapeError(`${this.#at(key)} is not a list`);
    return value;
  }

  texts(key: string): string[] {
    return this.#array(key).map((item, i) => checkText(item, `${this.#at(key)}[${i}]`));
  }

  /** A missing object reads as an empty one. */
  object(key: string): Reader {
    const value = this.#get(key);
    if (value === undefined) return new Reader({}, this.#at(key));
    if (!isFields(value)) throw new ShapeError(`${this.#at(key)} is not an object`);
    return new Reader(value, this.#at(key));
  }

  objects(key: string): Reader[] {
    return this.#array(key).map((item, i) => {
      const at = `${this.#at(key)}[${i}]`;
      if (!isFields(item)) throw new ShapeError(`${at} is not an object`);
      return new Reader(item, at);
    });
  }

  textMap(key: string): Record<string, string> {
    const value = this.#get(key);
    if (value === undefined) return {};
    if (!isFields(value)) throw new ShapeError(`${this.#at(key)} is not an object`);
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        checkText(k, this.#at(key)),
        checkText(v, this.#at(key)),
      ]),
    );
  }
}

/** Kubernetes names have no control characters, so one that does is broken or trying something. */
function checkText(value: unknown, at: string): string {
  if (typeof value !== 'string') throw new ShapeError(`${at} is not text`);
  if (value.length > MAX_TEXT) throw new ShapeError(`${at} is too long`);
  if (/\p{C}/u.test(value)) throw new ShapeError(`${at} has hidden characters`);
  return value;
}
