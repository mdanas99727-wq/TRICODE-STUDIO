/**
 * Pure-TypeScript YAML frontmatter parser for Claude Code & Hermes Markdown files.
 * Preserves ALL known and unknown metadata keys verbatim (never silently discards).
 * Zero external dependencies — runs identically in browser and Node.js tests.
 */

export interface ParsedFrontmatter {
  hasFrontmatter: boolean;
  rawFrontmatter: string;
  data: Record<string, unknown>;
  body: string;
  parseErrors: string[];
}

function unquoteScalar(raw: string): string {
  const s = raw.trim();
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    const inner = s.slice(1, -1);
    if (s.startsWith('"')) {
      return inner
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\');
    }
    return inner.replace(/''/g, "'");
  }
  return s;
}

function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && line[i - 1] !== '\\') {
      inDouble = !inDouble;
    } else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

function parseFlowArray(raw: string): unknown[] {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && inner[i - 1] !== '\\') inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '[' || ch === '{') depth++;
      else if (ch === ']' || ch === '}') depth--;
      else if (ch === ',' && depth === 0) {
        items.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) items.push(cur.trim());
  return items.map((item) => parseScalarValue(item));
}

function parseScalarValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === 'true' || trimmed === 'TRUE' || trimmed === 'True') return true;
  if (trimmed === 'false' || trimmed === 'FALSE' || trimmed === 'False') return false;
  if (trimmed === 'null' || trimmed === 'NULL' || trimmed === '~') return null;
  if (/^-?\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isSafeInteger(n)) return n;
  }
  if (/^-?\d+\.\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return parseFlowArray(trimmed);
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return {};
    try {
      return JSON.parse(trimmed);
    } catch {
      const obj: Record<string, unknown> = {};
      for (const pair of inner.split(',')) {
        const idx = pair.indexOf(':');
        if (idx > 0) {
          const k = unquoteScalar(pair.slice(0, idx));
          obj[k] = parseScalarValue(pair.slice(idx + 1));
        }
      }
      return obj;
    }
  }
  return unquoteScalar(trimmed);
}

function countIndent(line: string): number {
  let n = 0;
  while (n < line.length && line[n] === ' ') n++;
  return n;
}

function parseYamlBlock(
  lines: string[],
  startIdx: number,
  baseIndent: number,
  errors: string[]
): { value: Record<string, unknown> | unknown[]; nextIdx: number } {
  let i = startIdx;
  while (i < lines.length && (!lines[i].trim() || lines[i].trim().startsWith('#'))) i++;
  if (i >= lines.length) return { value: {}, nextIdx: i };

  const firstTrimmed = lines[i].trim();
  const isArray = firstTrimmed.startsWith('- ') || firstTrimmed === '-';

  if (isArray) {
    const arr: unknown[] = [];
    while (i < lines.length) {
      const rawLine = lines[i];
      if (!rawLine.trim() || rawLine.trim().startsWith('#')) {
        i++;
        continue;
      }
      const indent = countIndent(rawLine);
      if (indent < baseIndent) break;
      const trimmed = rawLine.trim();
      if (!trimmed.startsWith('- ') && trimmed !== '-') break;
      const rest = trimmed === '-' ? '' : stripInlineComment(trimmed.slice(2)).trim();
      i++;
      if (!rest) {
        const nested = parseYamlBlock(lines, i, indent + 2, errors);
        arr.push(nested.value);
        i = nested.nextIdx;
      } else if (rest === '|' || rest === '|-' || rest === '>' || rest === '>-') {
        const blockLines: string[] = [];
        const minIndent = indent + 2;
        while (i < lines.length) {
          const bl = lines[i];
          if (!bl.trim()) {
            blockLines.push('');
            i++;
            continue;
          }
          if (countIndent(bl) < minIndent) break;
          blockLines.push(bl.slice(minIndent));
          i++;
        }
        arr.push(rest.startsWith('>') ? blockLines.join(' ').trim() : blockLines.join('\n').trimEnd());
      } else if (/^[a-zA-Z0-9_.-]+\s*:/.test(rest)) {
        const kvIdx = rest.indexOf(':');
        const obj: Record<string, unknown> = {
          [rest.slice(0, kvIdx).trim()]: parseScalarValue(rest.slice(kvIdx + 1)),
        };
        if (i < lines.length && countIndent(lines[i]) > indent) {
          const extra = parseYamlBlock(lines, i, countIndent(lines[i]), errors);
          if (extra.value && typeof extra.value === 'object' && !Array.isArray(extra.value)) {
            Object.assign(obj, extra.value);
          }
          i = extra.nextIdx;
        }
        arr.push(obj);
      } else {
        arr.push(parseScalarValue(rest));
      }
    }
    return { value: arr, nextIdx: i };
  }

  const obj: Record<string, unknown> = {};
  while (i < lines.length) {
    const rawLine = lines[i];
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) {
      i++;
      continue;
    }
    const indent = countIndent(rawLine);
    if (indent < baseIndent) break;
    const cleaned = stripInlineComment(rawLine);
    const trimmed = cleaned.trim();
    const colonIdx = findMappingColon(trimmed);
    if (colonIdx <= 0) {
      errors.push(`Line ${i + 1}: could not parse YAML entry "${trimmed.slice(0, 60)}"`);
      i++;
      continue;
    }
    const key = unquoteScalar(trimmed.slice(0, colonIdx).trim());
    const afterColon = trimmed.slice(colonIdx + 1).trim();
    i++;

    if (afterColon === '|' || afterColon === '|-' || afterColon === '>' || afterColon === '>-' || afterColon === '|+' || afterColon === '>+') {
      const blockLines: string[] = [];
      let contentIndent: number | null = null;
      while (i < lines.length) {
        const bl = lines[i];
        if (!bl.trim()) {
          blockLines.push('');
          i++;
          continue;
        }
        const bi = countIndent(bl);
        if (bi <= indent) break;
        if (contentIndent === null) contentIndent = bi;
        blockLines.push(bl.slice(Math.min(contentIndent, bi)));
        i++;
      }
      const joined = afterColon.startsWith('>')
        ? blockLines.map((l) => l.trim()).join('\n').replace(/([^\n])\n([^\n])/g, '$1 $2').trim()
        : blockLines.join('\n').replace(/\n+$/, '');
      obj[key] = joined;
    } else if (!afterColon) {
      let j = i;
      while (j < lines.length && (!lines[j].trim() || lines[j].trim().startsWith('#'))) j++;
      if (j < lines.length && (countIndent(lines[j]) > indent || (countIndent(lines[j]) === indent && lines[j].trim().startsWith('-')))) {
        const nested = parseYamlBlock(lines, j, countIndent(lines[j]), errors);
        obj[key] = nested.value;
        i = nested.nextIdx;
      } else {
        obj[key] = '';
      }
    } else {
      obj[key] = parseScalarValue(afterColon);
    }
  }
  return { value: obj, nextIdx: i };
}

function findMappingColon(line: string): number {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== '\\') inDouble = !inDouble;
    else if (ch === ':' && !inSingle && !inDouble) {
      if (i + 1 === line.length || /\s/.test(line[i + 1])) return i;
    }
  }
  return -1;
}

export function parseYamlFrontmatter(content: string): ParsedFrontmatter {
  const normalized = String(content ?? '').replace(/^\uFEFF/, '');
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return {
      hasFrontmatter: false,
      rawFrontmatter: '',
      data: {},
      body: normalized,
      parseErrors: [],
    };
  }
  const rawFrontmatter = match[1];
  const body = normalized.slice(match[0].length);
  const errors: string[] = [];
  const lines = rawFrontmatter.split(/\r?\n/);
  const parsed = parseYamlBlock(lines, 0, 0, errors);
  const data =
    parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)
      ? parsed.value
      : {};
  return {
    hasFrontmatter: true,
    rawFrontmatter,
    data,
    body,
    parseErrors: errors,
  };
}

export function toStringArray(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    return trimmed
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export function toOptionalBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true' || lower === 'yes') return true;
    if (lower === 'false' || lower === 'no') return false;
  }
  return undefined;
}
