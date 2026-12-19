// Process output kept for the logs pane: plain-text lines, newest 500 only.
//
// bili writes lines such as `2026-12-19T09:53:23.845 [info] [v=0.1.219] …`.
// In Info mode the plugin hides any remaining `[debug]` lines; warnings,
// errors, and the plugin's own process events always stay.

export const LOG_LINE_LIMIT = 500;
export const MAX_LINE_LENGTH = 4000;

export type LogEntry = { id: number; text: string };

const DEBUG_LINE = /^\S+\s+\[debug\]/i;
// eslint-disable-next-line no-control-regex -- strips terminal color codes
const ANSI_ESCAPE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export function isDebugLine(line: string): boolean {
  return DEBUG_LINE.test(line);
}

export function toPlainText(line: string): string {
  const plain = line.replace(ANSI_ESCAPE, "");
  return plain.length > MAX_LINE_LENGTH
    ? `${plain.slice(0, MAX_LINE_LENGTH)}…`
    : plain;
}

/** A bounded tail of log lines with stable ids for rendering. */
export class LogBuffer {
  #entries: LogEntry[] = [];
  #nextId = 1;

  append(text: string): void {
    this.#entries.push({ id: this.#nextId++, text: toPlainText(text) });
    if (this.#entries.length > LOG_LINE_LIMIT) {
      this.#entries.splice(0, this.#entries.length - LOG_LINE_LIMIT);
    }
  }

  clear(): void {
    this.#entries = [];
  }

  entries(): LogEntry[] {
    return [...this.#entries];
  }
}

/** Turns stream chunks into complete lines; keeps the unfinished tail. */
export class LineSplitter {
  #pending = "";

  push(chunk: string): string[] {
    const parts = (this.#pending + chunk).split(/\r?\n/);
    this.#pending = parts.pop() ?? "";
    if (this.#pending.length > MAX_LINE_LENGTH) {
      parts.push(this.#pending);
      this.#pending = "";
    }
    return parts;
  }

  flush(): string[] {
    const rest = this.#pending;
    this.#pending = "";
    return rest === "" ? [] : [rest];
  }
}
