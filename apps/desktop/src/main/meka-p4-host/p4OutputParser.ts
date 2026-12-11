import { TextDecoder } from 'node:util';

export type P4OutputFormat = 'auto' | 'json' | 'tagged';

type P4OutputRecord = Record<string, string>;

export function decodeP4Output(output: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(output);
  } catch {
    try {
      return new TextDecoder('gb18030', { fatal: true }).decode(output);
    } catch {
      throw new SyntaxError('Invalid P4 output encoding');
    }
  }
}

function parseJsonLines(lines: string[]): P4OutputRecord[] {
  return lines.filter(line => line.trim()).map(line => {
    try {
      const value: unknown = JSON.parse(line);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SyntaxError();
      return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, String(field)]));
    } catch {
      throw new SyntaxError('Invalid P4 JSON output');
    }
  });
}

function parseTaggedLines(lines: string[]): P4OutputRecord[] {
  const records: P4OutputRecord[] = [];
  let fields = new Map<string, string>();
  let field: string | undefined;
  let blankLines = 0;
  let plainError = false;
  const finishRecord = () => {
    if (fields.size === 0) return;
    if (fields.get('code') === 'error' && !fields.has('severity')) fields.set('severity', '3');
    records.push(Object.fromEntries(fields));
    fields = new Map();
    field = undefined;
    plainError = false;
  };
  for (const line of lines) {
    if (!line.trim()) {
      blankLines++;
      continue;
    }
    const tag = /^\.\.\. ([a-zA-Z0-9_][\w.-]*)(?:[ \t](.*))?$/u.exec(line);
    const error = /^error:[ \t]*(.*)$/iu.exec(line);
    if (tag) {
      const key = tag[1];
      if (plainError || fields.has(key) || key === 'code') {
        finishRecord();
      } else if (blankLines) {
        if ((field === 'desc' || field === 'Description') && !fields.has('code')) {
          fields.set(field, fields.get(field) + '\n'.repeat(blankLines));
        } else {
          finishRecord();
        }
      }
      field = key;
      fields.set(field, tag[2] ?? '');
    } else if (error) {
      finishRecord();
      plainError = true;
      field = 'data';
      fields.set('code', 'error');
      fields.set('severity', '3');
      fields.set(field, error[1]);
    } else if (field) {
      fields.set(field, fields.get(field) + '\n'.repeat(blankLines + 1) + line);
    } else {
      throw new SyntaxError('Invalid P4 tagged output');
    }
    blankLines = 0;
  }
  finishRecord();
  return records;
}

export function parseP4Output(output: string | Uint8Array, format: P4OutputFormat = 'auto'): P4OutputRecord[] {
  const decoded = typeof output === 'string' ? output : decodeP4Output(output);
  const lines = decoded.replace(/^\uFEFF/u, '').split(/\r?\n/u);
  const head = lines.find(line => line.trim())?.trimStart();
  if (!head) return [];
  return format === 'json' || (format === 'auto' && (head.startsWith('{') || head.startsWith('[')))
    ? parseJsonLines(lines) : parseTaggedLines(lines);
}
