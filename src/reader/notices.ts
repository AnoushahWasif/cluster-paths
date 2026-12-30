/** `problem`: something was left out, so a route could be missing. `note`: worth knowing. */
export type Severity = 'problem' | 'note';

export interface Notice {
  severity: Severity;
  where: string;
  message: string;
}

export const MAX_NOTICES = 200;

/** Text from a file, made safe to print: no terminal codes, no hidden characters, not endless. */
export function printable(text: string, max = 120): string {
  const clean = text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '?');
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
}

/**
 * Collects what the reader couldn't use. Messages never quote values from the file,
 * because a file can hold secrets.
 */
export class Notices {
  readonly #list: Notice[] = [];
  #hiddenProblems = 0;
  #hiddenNotes = 0;

  problem(where: string, message: string): void {
    if (this.#list.length < MAX_NOTICES) this.#add('problem', where, message);
    else this.#hiddenProblems++;
  }

  note(where: string, message: string): void {
    if (this.#list.length < MAX_NOTICES) this.#add('note', where, message);
    else this.#hiddenNotes++;
  }

  #add(severity: Severity, where: string, message: string): void {
    this.#list.push({ severity, where: printable(where, 400), message });
  }

  all(): Notice[] {
    const list = [...this.#list];
    if (this.#hiddenProblems > 0) {
      const message = `${this.#hiddenProblems} more problems not shown`;
      list.push({ severity: 'problem', where: 'all files', message });
    }
    if (this.#hiddenNotes > 0) {
      const message = `${this.#hiddenNotes} more notes not shown`;
      list.push({ severity: 'note', where: 'all files', message });
    }
    return list;
  }
}
