import type { ReportValueFormat } from './parser';
import { formatReportValue } from './sqlEngine';

export const VALID_VALUE_FORMATS: readonly ReportValueFormat[] = [
  'number',
  'integer',
  'percent',
  'percent_points',
  'signed_percent',
  'signed_percent_points',
  'signed_number',
  'currency',
  'duration_s',
  'bytes',
  'compact',
  'date',
] as const;

const VALID_VALUE_FORMAT_SET = new Set<string>(VALID_VALUE_FORMATS);

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_EXPR_LENGTH = 512;
const MAX_EXPR_TOKENS = 128;
const MAX_EXPR_DEPTH = 16;

export type ExprAst =
  | { kind: 'literal'; value: string | number | boolean | null }
  | { kind: 'array'; elements: ExprAst[] }
  | { kind: 'path'; segments: string[] }
  | { kind: 'unary'; op: '!' | '-'; arg: ExprAst }
  | {
      kind: 'binary';
      op: '??' | '||' | '&&' | '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in';
      left: ExprAst;
      right: ExprAst;
    }
  | { kind: 'ternary'; test: ExprAst; consequent: ExprAst; alternate: ExprAst }
  | { kind: 'pipe'; expr: ExprAst; format: ReportValueFormat };

export interface ParsedExpression {
  source: string;
  ast: ExprAst;
}

export type ParsedTemplate =
  | { kind: 'literal'; raw: string }
  | { kind: 'single'; raw: string; expr: ParsedExpression }
  | {
      kind: 'interpolated';
      raw: string;
      parts: ({ kind: 'text'; value: string } | { kind: 'expr'; expr: ParsedExpression })[];
    };

export interface QueryEvalSnapshot {
  rows: Record<string, unknown>[];
  first: Record<string, unknown> | null;
  count: number;
  loading: boolean;
  truncated: boolean;
  error: string | null;
}

export interface ExprEvalContext {
  state: Record<string, unknown>;
  queries: Record<string, QueryEvalSnapshot>;
  /** Lexical row scopes: always includes `row` (innermost) plus any named `as:` aliases */
  rows?: Record<string, Record<string, unknown>>;
}

export interface ExprDependencies {
  stateVars: Set<string>;
  queryRefs: Set<string>;
  queryColRefs: { query: string; column: string }[];
  invalidQueryProps: { query: string; prop: string }[];
  rowRefs: { alias: string; column: string }[];
  unknownRoots: Set<string>;
}

/** Shared emptiness predicate used uniformly by `toggle`, truthiness, and URL sync */
export function isEmptyValue(val: unknown): boolean {
  if (val === null || val === undefined || val === '') return true;
  if (Array.isArray(val)) return val.length === 0;
  return false;
}

/** Overlay open predicate: `false`, `null`, `undefined`, `""`, and `[]` are closed */
export function isOverlayOpenValue(val: unknown): boolean {
  if (isEmptyValue(val)) return false;
  if (val === false) return false;
  return true;
}

/** Truthiness rule: false, 0, and empty (null, undefined, '', []) are falsy */
export function isTruthyValue(val: unknown): boolean {
  if (isEmptyValue(val)) return false;
  if (val === false || val === 0) return false;
  return true;
}

/** Strict structural equality for allowed state/expression values */
export function structuralEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!structuralEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a as Record<string, unknown>);
    const kb = Object.keys(b as Record<string, unknown>);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (
        !structuralEqual(
          (a as Record<string, unknown>)[k],
          (b as Record<string, unknown>)[k]
        )
      ) {
        return false;
      }
    }
    return true;
  }
  return false;
}

// ==================== TOKENIZER ====================

type TokenKind =
  | 'ident'
  | 'number'
  | 'string'
  | 'op'
  | 'punct'
  | 'eof';

interface Token {
  kind: TokenKind;
  value: string;
  pos: number;
}

function tokenizeExpression(input: string): { tokens: Token[]; error?: string } {
  if (input.length > MAX_EXPR_LENGTH) {
    return {
      tokens: [],
      error: `Expression exceeds maximum length of ${MAX_EXPR_LENGTH} characters.`,
    };
  }
  const tokens: Token[] = [];
  let i = 0;
  const n = input.length;

  while (i < n) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }

    if (tokens.length >= MAX_EXPR_TOKENS) {
      return {
        tokens: [],
        error: `Expression exceeds maximum token budget (${MAX_EXPR_TOKENS}).`,
      };
    }

    // String literal ('...' or "...")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;
      let str = '';
      let closed = false;
      while (i < n) {
        const c = input[i];
        if (c === '\\' && i + 1 < n) {
          const esc = input[i + 1];
          str += esc === 'n' ? '\n' : esc === 't' ? '\t' : esc;
          i += 2;
          continue;
        }
        if (c === quote) {
          i += 1;
          closed = true;
          break;
        }
        str += c;
        i += 1;
      }
      if (!closed) {
        return { tokens: [], error: `Unterminated string literal at position ${start}.` };
      }
      tokens.push({ kind: 'string', value: str, pos: start });
      continue;
    }

    // Number literal
    if (ch >= '0' && ch <= '9') {
      const start = i;
      while (i < n && input[i] >= '0' && input[i] <= '9') i += 1;
      if (i < n && input[i] === '.' && i + 1 < n && input[i + 1] >= '0' && input[i + 1] <= '9') {
        i += 1;
        while (i < n && input[i] >= '0' && input[i] <= '9') i += 1;
      }
      tokens.push({ kind: 'number', value: input.slice(start, i), pos: start });
      continue;
    }

    // Identifier / keyword
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      const start = i;
      while (
        i < n &&
        ((input[i] >= 'a' && input[i] <= 'z') ||
          (input[i] >= 'A' && input[i] <= 'Z') ||
          (input[i] >= '0' && input[i] <= '9') ||
          input[i] === '_')
      ) {
        i += 1;
      }
      const word = input.slice(start, i);
      if (word === 'in') {
        tokens.push({ kind: 'op', value: 'in', pos: start });
      } else {
        tokens.push({ kind: 'ident', value: word, pos: start });
      }
      continue;
    }

    // Two-character operators
    const two = input.slice(i, i + 2);
    if (
      two === '??' ||
      two === '||' ||
      two === '&&' ||
      two === '==' ||
      two === '!=' ||
      two === '<=' ||
      two === '>='
    ) {
      // Explicitly catch === / !== to give a clear message
      if ((two === '==' || two === '!=') && input[i + 2] === '=') {
        return {
          tokens: [],
          error: `Use "${two}" instead of "${two}=" (equality is always strict).`,
        };
      }
      tokens.push({ kind: 'op', value: two, pos: i });
      i += 2;
      continue;
    }

    // Single-character operators
    if (ch === '!' || ch === '<' || ch === '>' || ch === '-' || ch === '|') {
      tokens.push({ kind: 'op', value: ch, pos: i });
      i += 1;
      continue;
    }

    // Punctuation
    if (
      ch === '.' ||
      ch === ',' ||
      ch === '(' ||
      ch === ')' ||
      ch === '[' ||
      ch === ']' ||
      ch === '?' ||
      ch === ':'
    ) {
      tokens.push({ kind: 'punct', value: ch, pos: i });
      i += 1;
      continue;
    }

    return { tokens: [], error: `Unexpected character "${ch}" at position ${i}.` };
  }

  tokens.push({ kind: 'eof', value: '', pos: n });
  return { tokens };
}

// ==================== RECURSIVE DESCENT PARSER ====================

export function parseExpression(
  source: string,
  options: { allowPipe?: boolean } = {}
): { parsed?: ParsedExpression; error?: string } {
  const trimmed = source.trim();
  if (!trimmed) return { error: 'Empty expression.' };

  const { tokens, error: tokErr } = tokenizeExpression(trimmed);
  if (tokErr) return { error: tokErr };

  let pos = 0;
  let depth = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const enter = () => {
    depth += 1;
    if (depth > MAX_EXPR_DEPTH) {
      throw new Error(`Expression exceeds maximum nesting depth (${MAX_EXPR_DEPTH}).`);
    }
  };
  const leave = () => {
    depth -= 1;
  };

  function parseTop(): ExprAst {
    const expr = parseTernary();
    if (peek().kind === 'op' && peek().value === '|') {
      if (!options.allowPipe) {
        throw new Error('Formatting pipes ("| format") are only allowed inside {{ ... }} templates.');
      }
      consume(); // '|'
      const fmtTok = peek();
      if (fmtTok.kind !== 'ident') {
        throw new Error(`Expected format name after "|", got "${fmtTok.value || 'end of expression'}".`);
      }
      consume();
      if (!VALID_VALUE_FORMAT_SET.has(fmtTok.value)) {
        throw new Error(
          `Unknown format "${fmtTok.value}". Valid formats: ${VALID_VALUE_FORMATS.join(', ')}.`
        );
      }
      return { kind: 'pipe', expr, format: fmtTok.value as ReportValueFormat };
    }
    return expr;
  }

  function parseTernary(): ExprAst {
    enter();
    try {
      const test = parseNullish();
      if (peek().kind === 'punct' && peek().value === '?') {
        consume();
        const consequent = parseTernary();
        const colon = peek();
        if (colon.kind !== 'punct' || colon.value !== ':') {
          throw new Error('Expected ":" in ternary expression.');
        }
        consume();
        const alternate = parseTernary();
        return { kind: 'ternary', test, consequent, alternate };
      }
      return test;
    } finally {
      leave();
    }
  }

  function parseNullish(): ExprAst {
    let left = parseOr();
    while (peek().kind === 'op' && peek().value === '??') {
      consume();
      const right = parseOr();
      left = { kind: 'binary', op: '??', left, right };
    }
    return left;
  }

  function parseOr(): ExprAst {
    let left = parseAnd();
    while (peek().kind === 'op' && peek().value === '||') {
      consume();
      const right = parseAnd();
      left = { kind: 'binary', op: '||', left, right };
    }
    return left;
  }

  function parseAnd(): ExprAst {
    let left = parseEquality();
    while (peek().kind === 'op' && peek().value === '&&') {
      consume();
      const right = parseEquality();
      left = { kind: 'binary', op: '&&', left, right };
    }
    return left;
  }

  function parseEquality(): ExprAst {
    let left = parseComparison();
    while (peek().kind === 'op' && (peek().value === '==' || peek().value === '!=')) {
      const op = consume().value as '==' | '!=';
      const right = parseComparison();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  function parseComparison(): ExprAst {
    let left = parseUnary();
    while (
      peek().kind === 'op' &&
      (peek().value === '<' ||
        peek().value === '<=' ||
        peek().value === '>' ||
        peek().value === '>=' ||
        peek().value === 'in')
    ) {
      const op = consume().value as '<' | '<=' | '>' | '>=' | 'in';
      const right = parseUnary();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  function parseUnary(): ExprAst {
    if (peek().kind === 'op' && (peek().value === '!' || peek().value === '-')) {
      enter();
      try {
        const op = consume().value as '!' | '-';
        const arg = parseUnary();
        if (op === '-' && arg.kind === 'literal' && typeof arg.value === 'number') {
          return { kind: 'literal', value: -arg.value };
        }
        return { kind: 'unary', op, arg };
      } finally {
        leave();
      }
    }
    return parsePrimary();
  }

  function parsePrimary(): ExprAst {
    const tok = peek();

    if (tok.kind === 'number') {
      consume();
      return { kind: 'literal', value: Number(tok.value) };
    }

    if (tok.kind === 'string') {
      consume();
      return { kind: 'literal', value: tok.value };
    }

    if (tok.kind === 'punct' && tok.value === '(') {
      enter();
      try {
        consume();
        const inner = parseTernary();
        const close = peek();
        if (close.kind !== 'punct' || close.value !== ')') {
          throw new Error('Expected closing ")".');
        }
        consume();
        return inner;
      } finally {
        leave();
      }
    }

    if (tok.kind === 'punct' && tok.value === '[') {
      enter();
      try {
        consume();
        const elements: ExprAst[] = [];
        if (!(peek().kind === 'punct' && peek().value === ']')) {
          while (true) {
            elements.push(parseTernary());
            if (peek().kind === 'punct' && peek().value === ',') {
              consume();
              if (peek().kind === 'punct' && peek().value === ']') break;
              continue;
            }
            break;
          }
        }
        const close = peek();
        if (close.kind !== 'punct' || close.value !== ']') {
          throw new Error('Expected closing "]".');
        }
        consume();
        return { kind: 'array', elements };
      } finally {
        leave();
      }
    }

    if (tok.kind === 'ident') {
      consume();
      if (tok.value === 'true') return { kind: 'literal', value: true };
      if (tok.value === 'false') return { kind: 'literal', value: false };
      if (tok.value === 'null') return { kind: 'literal', value: null };

      if (FORBIDDEN_PATH_SEGMENTS.has(tok.value)) {
        throw new Error(`Disallowed identifier "${tok.value}".`);
      }

      const segments = [tok.value];
      while (peek().kind === 'punct' && peek().value === '.') {
        consume();
        const seg = peek();
        if (seg.kind !== 'ident') {
          throw new Error(`Expected property name after ".", got "${seg.value || 'end'}".`);
        }
        if (FORBIDDEN_PATH_SEGMENTS.has(seg.value)) {
          throw new Error(`Disallowed property "${seg.value}".`);
        }
        consume();
        segments.push(seg.value);
      }

      // Reject function calls cleanly
      if (peek().kind === 'punct' && peek().value === '(') {
        throw new Error(
          `Function calls ("${segments.join('.')}(...)") are not supported in expressions. Move data calculations into SQL.`
        );
      }
      return { kind: 'path', segments };
    }

    throw new Error(
      `Unexpected token "${tok.value || 'end of expression'}" at position ${tok.pos}.`
    );
  }

  try {
    const ast = parseTop();
    if (peek().kind !== 'eof') {
      return {
        error: `Unexpected trailing token "${peek().value}" at position ${peek().pos}.`,
      };
    }
    return { parsed: { source: trimmed, ast } };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Invalid expression.' };
  }
}

// ==================== TEMPLATE PARSER (`{{ ... }}`) ====================

/**
 * Scan a string for `{{ ... }}` interpolations, respecting single/double quoted string literals
 * inside `{{ ... }}` so a literal `"}}"` never terminates the interpolation early.
 */
export function parseTemplate(raw: string): { template?: ParsedTemplate; error?: string } {
  if (!raw.includes('{{')) {
    return { template: { kind: 'literal', raw } };
  }

  const parts: ({ kind: 'text'; value: string } | { kind: 'expr'; expr: ParsedExpression })[] = [];
  let i = 0;
  const n = raw.length;
  let textStart = 0;

  while (i < n) {
    if (raw[i] === '{' && raw[i + 1] === '{') {
      if (i > textStart) {
        parts.push({ kind: 'text', value: raw.slice(textStart, i) });
      }
      const exprStart = i + 2;
      i = exprStart;
      let closed = false;
      let inQuote: "'" | '"' | null = null;

      while (i < n) {
        const ch = raw[i];
        if (inQuote) {
          if (ch === '\\' && i + 1 < n) {
            i += 2;
            continue;
          }
          if (ch === inQuote) inQuote = null;
          i += 1;
          continue;
        }
        if (ch === "'" || ch === '"') {
          inQuote = ch;
          i += 1;
          continue;
        }
        if (ch === '}' && raw[i + 1] === '}') {
          const exprSrc = raw.slice(exprStart, i);
          const res = parseExpression(exprSrc, { allowPipe: true });
          if (res.error || !res.parsed) {
            return { error: `Invalid template "{{${exprSrc}}}": ${res.error}` };
          }
          parts.push({ kind: 'expr', expr: res.parsed });
          i += 2;
          textStart = i;
          closed = true;
          break;
        }
        i += 1;
      }

      if (!closed) {
        return { error: `Unterminated "{{" in template: "${raw.slice(0, 60)}"` };
      }
      continue;
    }
    i += 1;
  }

  if (textStart < n) {
    parts.push({ kind: 'text', value: raw.slice(textStart) });
  }

  if (parts.length === 1 && parts[0].kind === 'expr') {
    return { template: { kind: 'single', raw, expr: parts[0].expr } };
  }
  return { template: { kind: 'interpolated', raw, parts } };
}

// ==================== SAFE AST EVALUATOR ====================

function readOwn(obj: unknown, key: string): unknown {
  if (obj === null || obj === undefined) return null;
  if (FORBIDDEN_PATH_SEGMENTS.has(key)) return null;
  if (key === 'length' && (Array.isArray(obj) || typeof obj === 'string')) {
    return obj.length;
  }
  if (typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key)) {
    const val = (obj as Record<string, unknown>)[key];
    return val === undefined ? null : val;
  }
  return null;
}

function resolvePath(segments: string[], ctx: ExprEvalContext): unknown {
  const [root, ...rest] = segments;
  if (!root) return null;

  let cur: unknown = null;
  if (root === 'state') {
    cur = ctx.state;
  } else if (root === 'queries') {
    if (rest.length === 0) return null;
    const [qName, ...qRest] = rest;
    const snap = Object.prototype.hasOwnProperty.call(ctx.queries, qName)
      ? ctx.queries[qName]
      : null;
    if (!snap) return null;
    cur = snap;
    for (const seg of qRest) {
      cur = readOwn(cur, seg);
    }
    return cur;
  } else if (ctx.rows && Object.prototype.hasOwnProperty.call(ctx.rows, root)) {
    cur = ctx.rows[root];
  } else {
    return null;
  }

  for (const seg of rest) {
    cur = readOwn(cur, seg);
  }
  return cur;
}

export function evaluateAst(ast: ExprAst, ctx: ExprEvalContext): unknown {
  switch (ast.kind) {
    case 'literal':
      return ast.value;
    case 'array':
      return ast.elements.map((el) => evaluateAst(el, ctx));
    case 'path':
      return resolvePath(ast.segments, ctx);
    case 'unary': {
      const v = evaluateAst(ast.arg, ctx);
      if (ast.op === '!') return !isTruthyValue(v);
      return typeof v === 'number' ? -v : null;
    }
    case 'pipe': {
      const v = evaluateAst(ast.expr, ctx);
      if (v === null || v === undefined || v === '') return '';
      return formatReportValue(v, ast.format);
    }
    case 'ternary': {
      const cond = isTruthyValue(evaluateAst(ast.test, ctx));
      return cond ? evaluateAst(ast.consequent, ctx) : evaluateAst(ast.alternate, ctx);
    }
    case 'binary': {
      if (ast.op === '??') {
        const l = evaluateAst(ast.left, ctx);
        return l !== null && l !== undefined ? l : evaluateAst(ast.right, ctx);
      }
      if (ast.op === '||') {
        const l = evaluateAst(ast.left, ctx);
        return isTruthyValue(l) ? l : evaluateAst(ast.right, ctx);
      }
      if (ast.op === '&&') {
        const l = evaluateAst(ast.left, ctx);
        return isTruthyValue(l) ? evaluateAst(ast.right, ctx) : l;
      }
      const l = evaluateAst(ast.left, ctx);
      const r = evaluateAst(ast.right, ctx);
      switch (ast.op) {
        case '==':
          return structuralEqual(l, r);
        case '!=':
          return !structuralEqual(l, r);
        case 'in':
          if (!Array.isArray(r)) return false;
          return r.some((item) => structuralEqual(item, l));
        case '<':
        case '<=':
        case '>':
        case '>=': {
          if (l === null || r === null || l === undefined || r === undefined) return false;
          if (typeof l === 'number' && typeof r === 'number') {
            if (ast.op === '<') return l < r;
            if (ast.op === '<=') return l <= r;
            if (ast.op === '>') return l > r;
            return l >= r;
          }
          if (typeof l === 'string' && typeof r === 'string') {
            if (ast.op === '<') return l < r;
            if (ast.op === '<=') return l <= r;
            if (ast.op === '>') return l > r;
            return l >= r;
          }
          return false;
        }
      }
    }
  }
}

export function evaluateTemplate(
  template: ParsedTemplate,
  ctx: ExprEvalContext
): unknown {
  if (template.kind === 'literal') return template.raw;
  if (template.kind === 'single') {
    return evaluateAst(template.expr.ast, ctx);
  }
  let out = '';
  for (const part of template.parts) {
    if (part.kind === 'text') {
      out += part.value;
    } else {
      const val = evaluateAst(part.expr.ast, ctx);
      if (val !== null && val !== undefined) {
        out += String(val);
      }
    }
  }
  return out;
}

export function evaluateTemplateString(
  template: ParsedTemplate,
  ctx: ExprEvalContext
): string {
  const val = evaluateTemplate(template, ctx);
  if (val === null || val === undefined) return '';
  return String(val);
}

// ==================== STATIC DEPENDENCY EXTRACTOR ====================

const VALID_QUERY_SNAPSHOT_PROPS = new Set(['first', 'count', 'loading', 'truncated', 'error', 'rows']);

export function extractAstDependencies(
  ast: ExprAst,
  knownRowAliases: ReadonlySet<string> = new Set(['row'])
): ExprDependencies {
  const deps: ExprDependencies = {
    stateVars: new Set(),
    queryRefs: new Set(),
    queryColRefs: [],
    invalidQueryProps: [],
    rowRefs: [],
    unknownRoots: new Set(),
  };

  function visit(node: ExprAst) {
    switch (node.kind) {
      case 'literal':
        return;
      case 'array':
        for (const el of node.elements) visit(el);
        return;
      case 'unary':
        visit(node.arg);
        return;
      case 'pipe':
        visit(node.expr);
        return;
      case 'ternary':
        visit(node.test);
        visit(node.consequent);
        visit(node.alternate);
        return;
      case 'binary':
        visit(node.left);
        visit(node.right);
        return;
      case 'path': {
        const [root, second, third, fourth] = node.segments;
        if (!root) return;
        if (root === 'state') {
          if (second) deps.stateVars.add(second);
        } else if (root === 'queries') {
          if (second) {
            deps.queryRefs.add(second);
            if (third && !VALID_QUERY_SNAPSHOT_PROPS.has(third)) {
              deps.invalidQueryProps.push({ query: second, prop: third });
            } else if (third === 'first' && fourth) {
              deps.queryColRefs.push({ query: second, column: fourth });
            }
          }
        } else if (knownRowAliases.has(root)) {
          if (second) deps.rowRefs.push({ alias: root, column: second });
        } else {
          deps.unknownRoots.add(root);
        }
      }
    }
  }

  visit(ast);
  return deps;
}

export function extractTemplateDependencies(
  template: ParsedTemplate,
  knownRowAliases: ReadonlySet<string> = new Set(['row'])
): ExprDependencies {
  const merged: ExprDependencies = {
    stateVars: new Set(),
    queryRefs: new Set(),
    queryColRefs: [],
    invalidQueryProps: [],
    rowRefs: [],
    unknownRoots: new Set(),
  };
  const absorb = (d: ExprDependencies) => {
    for (const s of d.stateVars) merged.stateVars.add(s);
    for (const q of d.queryRefs) merged.queryRefs.add(q);
    for (const qc of d.queryColRefs) merged.queryColRefs.push(qc);
    for (const iq of d.invalidQueryProps) merged.invalidQueryProps.push(iq);
    for (const r of d.rowRefs) merged.rowRefs.push(r);
    for (const u of d.unknownRoots) merged.unknownRoots.add(u);
  };
  if (template.kind === 'single') {
    absorb(extractAstDependencies(template.expr.ast, knownRowAliases));
  } else if (template.kind === 'interpolated') {
    for (const p of template.parts) {
      if (p.kind === 'expr') absorb(extractAstDependencies(p.expr.ast, knownRowAliases));
    }
  }
  return merged;
}
