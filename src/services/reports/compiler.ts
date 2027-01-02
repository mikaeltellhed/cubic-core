import { parseDocument, isAlias, isMap, isSeq, isScalar, type YAMLMap } from 'yaml';
import { slugifyHeading } from '../../utils/markdown';
import {
  extractAstDependencies,
  extractTemplateDependencies,
  parseExpression,
  parseTemplate,
  VALID_VALUE_FORMATS,
  type ParsedExpression,
  type ParsedTemplate,
} from './expr';
import {
  parseReportMarkdown,
  type ReportBlockWidth,
  type ReportChartConfig,
  type ReportChartCurve,
  type ReportChartType,
  type ReportHeading,
  type ReportKpiItem,
  type ReportKpiVariant,
  type ReportLayoutMode,
  type ReportReferenceBand,
  type ReportReferenceLine,
  type ReportSourceColumnSchema,
  type ReportSourceFormat,
  type ReportSourceSpec,
  type ReportTableColumnConfig,
  type ReportTableConfig,
  type ReportValueFormat,
} from './parser';
import {
  NODE_KINDS,
  REPORT_ICON_ALIASES,
  REPORT_ICON_NAMES,
  VALID_STATE_TYPES,
  type CompiledReport,
  type CompiledSqlQuery,
  type CompilerDiagnostic,
  type DateRangeValue,
  type KpiLiteralItem,
  type LayoutGap,
  type NodeRevealMode,
  type OverlayNode,
  type OverlayPresentation,
  type OverlaySize,
  type QueryDependencyInfo,
  type RepeatNode,
  type ReportIconName,
  type ReportNode,
  type ReportNodeBase,
  type SelectOptionSpec,
  type SemanticTone,
  type StateAction,
  type StateValue,
  type StateVarSpec,
  type StateVarType,
} from './schema';
import { analyzeSqlQuery, validateReadOnlySingleStatement } from './sqlParams';

const VALID_IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const RESERVED_PROTO_NAMES = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
]);
const VALID_VALUE_FORMAT_SET = new Set<string>(VALID_VALUE_FORMATS);
const VALID_STATE_TYPE_SET = new Set<string>(VALID_STATE_TYPES);
const VALID_NODE_KIND_SET = new Set<string>(NODE_KINDS);
const VALID_ICON_SET = new Set<string>(REPORT_ICON_NAMES);
const VALID_TONES = new Set<string>(['default', 'muted', 'info', 'success', 'warning', 'danger']);
const VALID_GAPS = new Set<string>(['none', 'xs', 'sm', 'md', 'lg']);
const VALID_JUSTIFY = new Set<string>(['start', 'between', 'end', 'center']);
const VALID_ALIGN = new Set<string>(['start', 'center', 'end', 'stretch']);
const VALID_REVEAL = new Set<string>(['always', 'hover']);
const VALID_BUTTON_VARIANTS = new Set<string>(['primary', 'subtle', 'ghost']);
const VALID_TEXT_SIZES = new Set<string>(['xs', 'sm', 'md', 'lg']);
const VALID_TEXT_WEIGHTS = new Set<string>(['normal', 'medium', 'semibold']);
const VALID_SELECT_AS = new Set<string>(['dropdown', 'segmented']);
const VALID_REPEAT_LAYOUTS = new Set<string>(['list', 'grid']);
const VALID_SPARKLINE_TYPES = new Set<string>(['line', 'bar']);
const VALID_TABLE_COL_TYPES = new Set<string>(['text', 'sparkline', 'badge']);
const VALID_TABLE_COL_ALIGN = new Set<string>(['left', 'right', 'center']);
const VALID_TABLE_COL_KEYS = [
  'key',
  'label',
  'type',
  'format',
  'precision',
  'align',
  'bold',
  'nowrap',
  'width',
  'subtextColumn',
  'tagColumn',
  'toneColumn',
  'sparklineLabelsColumn',
  'nullLabel',
  'linkColumn',
] as const;
const VALID_CHART_TYPES = new Set<string>([
  'line',
  'area',
  'bar',
  'bar_horizontal',
  'scatter',
  'stacked_bar',
]);
const VALID_CURVES = new Set<string>(['monotone', 'straight', 'step']);
const VALID_KPI_VARIANTS = new Set<string>(['frameless', 'cards', 'minimal']);
const VALID_OVERLAY_PRESENTATIONS = new Set<string>(['modal', 'drawer', 'popover']);
const VALID_OVERLAY_SIZES = new Set<string>(['sm', 'md', 'lg', 'xl']);
const MAX_REPORT_BYTES = 512 * 1024;
const MAX_TREE_DEPTH = 12;
const MAX_TOTAL_NODES = 500;
const RESERVED_URL_KEYS = new Set(['org']);

// ==================== LEVENSHTEIN SUGGESTION HELPER ====================

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  let curr = new Array<number>(n + 1);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

export function findClosestMatch(input: string, candidates: readonly string[]): string | undefined {
  const low = input.toLowerCase();
  let best: string | undefined;
  let bestDist = Infinity;
  for (const c of candidates) {
    const d = levenshtein(low, c.toLowerCase());
    if (d < bestDist && d <= Math.max(2, Math.floor(c.length / 2))) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

// ==================== SAFE STRICT YAML PARSER ====================

interface YamlParseResult {
  value: unknown;
  errors: { message: string; code: string; line?: number }[];
}

function detectYamlPitfalls(rawYaml: string, baseLine: number): { message: string; code: string; line?: number }[] {
  const pitfalls: { message: string; code: string; line?: number }[] = [];
  const lines = rawYaml.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const trimmed = ln.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    // Detect unquoted `key: {{...}}` (YAML parses `{{` as a nested flow map)
    if (/:\s*\{\{/.test(ln) && !/:\s*["']/.test(ln)) {
      pitfalls.push({
        code: 'YAML_UNQUOTED_TEMPLATE',
        line: baseLine + i,
        message: 'Unquoted template expression "{{...}}" is parsed as a YAML mapping. Wrap it in quotes, e.g. value: "{{row.x}}".',
      });
    }
    // Detect unquoted `when: !expr` (YAML parses `!` as a custom tag)
    if (/:\s*![a-zA-Z_]/.test(ln) && !/:\s*["']/.test(ln)) {
      pitfalls.push({
        code: 'YAML_UNQUOTED_NEGATION',
        line: baseLine + i,
        message: 'Unquoted "!" is parsed as a YAML tag. Wrap negated expressions in quotes, e.g. when: "!state.flag".',
      });
    }
  }
  return pitfalls;
}

function parseStrictYaml(raw: string, baseLine: number): YamlParseResult {
  const pitfalls = detectYamlPitfalls(raw, baseLine);
  if (pitfalls.length > 0) {
    return { value: null, errors: pitfalls };
  }

  const doc = parseDocument(raw, {
    schema: 'core',
    uniqueKeys: true,
    strict: true,
  });

  if (doc.errors.length > 0) {
    return {
      value: null,
      errors: doc.errors.map((e) => ({
        code: 'YAML_SYNTAX_ERROR',
        line: e.linePos?.[0]?.line ? baseLine + e.linePos[0].line - 1 : baseLine,
        message: e.message.replace(/\n[\s\S]*$/, '').trim(),
      })),
    };
  }

  // Reject custom YAML tags & non-string map keys before converting to JS
  const tagErrors: { message: string; code: string; line?: number }[] = [];
  const checkNode = (node: unknown, depth: number) => {
    if (depth > MAX_TREE_DEPTH + 6) {
      tagErrors.push({
        code: 'YAML_DEPTH_EXCEEDED',
        line: baseLine,
        message: `YAML nesting exceeds maximum allowed depth.`,
      });
      return;
    }
    if (isAlias(node) || Boolean((node as { anchor?: unknown })?.anchor)) {
      tagErrors.push({
        code: 'YAML_ALIAS_DISALLOWED',
        line: baseLine,
        message: 'YAML aliases/anchors are not allowed in report definitions.',
      });
      return;
    }
    if (isMap(node)) {
      for (const pair of (node as YAMLMap).items) {
        if (!isScalar(pair.key) || typeof pair.key.value !== 'string') {
          tagErrors.push({
            code: 'YAML_NON_STRING_KEY',
            line: baseLine,
            message: 'YAML object keys must be plain strings (quote expressions like "{{row.x}}").',
          });
        }
        checkNode(pair.value, depth + 1);
      }
    } else if (isSeq(node)) {
      for (const item of node.items) checkNode(item, depth + 1);
    } else if (isScalar(node) && node.tag && !node.tag.startsWith('tag:yaml.org,2002:')) {
      tagErrors.push({
        code: 'YAML_CUSTOM_TAG_DISALLOWED',
        line: baseLine,
        message: `Custom YAML tag "${node.tag}" is not allowed (quote strings starting with "!").`,
      });
    }
  };
  checkNode(doc.contents, 0);
  if (tagErrors.length > 0) {
    return { value: null, errors: tagErrors };
  }

  try {
    const js = doc.toJS({ maxAliasCount: 0 });
    return { value: js, errors: [] };
  } catch (err) {
    return {
      value: null,
      errors: [
        {
          code: 'YAML_CONVERSION_ERROR',
          line: baseLine,
          message: err instanceof Error ? err.message : 'Failed to parse YAML.',
        },
      ],
    };
  }
}

// ==================== STATE VALIDATION & COERCION ====================

export function inferStateType(val: unknown): StateVarType | null {
  if (typeof val === 'string') return 'string';
  if (typeof val === 'number' && Number.isFinite(val)) return 'number';
  if (typeof val === 'boolean') return 'boolean';
  if (Array.isArray(val) && val.length > 0) {
    if (val.every((x) => typeof x === 'string')) return 'string[]';
    if (val.every((x) => typeof x === 'number' && Number.isFinite(x))) return 'number[]';
  }
  if (
    val &&
    typeof val === 'object' &&
    !Array.isArray(val) &&
    ('start' in val || 'end' in val)
  ) {
    return 'date_range';
  }
  return null;
}

export function validateValueForStateSpec(
  spec: StateVarSpec,
  val: unknown
): { valid: boolean; value?: StateValue; error?: string } {
  const { type } = spec;

  if (val === null || val === undefined) {
    if (type === 'string?' || type === 'number?' || type === 'boolean?' || type === 'date_range') {
      return { valid: true, value: type === 'date_range' ? { start: null, end: null } : null };
    }
    return { valid: false, error: `State "${spec.name}" (${type}) cannot be null.` };
  }

  let coerced: StateValue;
  switch (type) {
    case 'string':
    case 'string?':
      if (typeof val !== 'string') {
        return { valid: false, error: `State "${spec.name}" expects a string, got ${typeof val}.` };
      }
      if (spec.maxLength !== undefined && val.length > spec.maxLength) {
        return { valid: false, error: `State "${spec.name}" exceeds maxLength ${spec.maxLength}.` };
      }
      coerced = val;
      break;
    case 'number':
    case 'number?':
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        return { valid: false, error: `State "${spec.name}" expects a finite number.` };
      }
      if (spec.min !== undefined && val < spec.min) {
        return { valid: false, error: `State "${spec.name}" must be >= ${spec.min}.` };
      }
      if (spec.max !== undefined && val > spec.max) {
        return { valid: false, error: `State "${spec.name}" must be <= ${spec.max}.` };
      }
      coerced = val;
      break;
    case 'boolean':
    case 'boolean?':
      if (typeof val !== 'boolean') {
        return { valid: false, error: `State "${spec.name}" expects a boolean.` };
      }
      coerced = val;
      break;
    case 'string[]': {
      if (!Array.isArray(val) || !val.every((x) => typeof x === 'string')) {
        return { valid: false, error: `State "${spec.name}" expects string[].` };
      }
      if (spec.maxItems !== undefined && val.length > spec.maxItems) {
        return { valid: false, error: `State "${spec.name}" exceeds maxItems ${spec.maxItems}.` };
      }
      coerced = val as string[];
      break;
    }
    case 'number[]': {
      if (!Array.isArray(val) || !val.every((x) => typeof x === 'number' && Number.isFinite(x))) {
        return { valid: false, error: `State "${spec.name}" expects number[].` };
      }
      if (spec.maxItems !== undefined && val.length > spec.maxItems) {
        return { valid: false, error: `State "${spec.name}" exceeds maxItems ${spec.maxItems}.` };
      }
      coerced = val as number[];
      break;
    }
    case 'date_range': {
      if (typeof val !== 'object' || Array.isArray(val)) {
        return { valid: false, error: `State "${spec.name}" expects { start, end } date_range.` };
      }
      const o = val as Record<string, unknown>;
      const start = typeof o.start === 'string' && o.start.trim() ? o.start.trim() : null;
      const end = typeof o.end === 'string' && o.end.trim() ? o.end.trim() : null;
      coerced = { start, end } satisfies DateRangeValue;
      break;
    }
  }

  if (spec.enum && spec.enum.length > 0 && !Array.isArray(coerced) && typeof coerced !== 'object') {
    if (!spec.enum.includes(coerced)) {
      return {
        valid: false,
        error: `Value ${JSON.stringify(coerced)} is not in enum [${spec.enum.map((x) => JSON.stringify(x)).join(', ')}] for state "${spec.name}".`,
      };
    }
  }

  return { valid: true, value: coerced };
}

// ==================== SHARED COMPILER ====================

interface CompileContext {
  strict: boolean;
  diagnostics: CompilerDiagnostic[];
  state: Record<string, StateVarSpec>;
  sqlNames: Set<string>;
  nodeCount: number;
  idCounter: number;
  overlays: OverlayNode[];
  usedStateVars: Set<string>;
  /** Query usage tracker populated during recursive node compilation */
  queryUsage: Map<
    string,
    {
      usedInTopLevel: boolean;
      usedInGuards: boolean;
      overlayBinds: Set<string>;
      usedWithMatch: boolean;
    }
  >;
}

const V2_FENCE_KINDS = new Set(['controls', 'repeat', 'overlay', 'view']);

function ensureQueryUsage(ctx: CompileContext, queryName: string) {
  let u = ctx.queryUsage.get(queryName);
  if (!u) {
    u = {
      usedInTopLevel: false,
      usedInGuards: false,
      overlayBinds: new Set(),
      usedWithMatch: false,
    };
    ctx.queryUsage.set(queryName, u);
  }
  return u;
}

function addDiag(ctx: CompileContext, d: CompilerDiagnostic) {
  ctx.diagnostics.push(d);
}

function checkUnknownKeys(
  ctx: CompileContext,
  obj: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  line?: number
) {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      addDiag(ctx, {
        severity: ctx.strict ? 'error' : 'warning',
        code: 'UNKNOWN_PROPERTY',
        line,
        path: `${path}.${key}`,
        message: `Unknown property "${key}" at ${path}.`,
        suggestion: findClosestMatch(key, allowed),
        available: [...allowed],
      });
    }
  }
}

function compileExprField(
  ctx: CompileContext,
  raw: unknown,
  path: string,
  rowAliases: ReadonlySet<string>,
  activeOverlayBind: string | null,
  options: { isGuard?: boolean; allowBareLiteral?: boolean; line?: number } = {}
): ParsedExpression | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    if (options.allowBareLiteral && (typeof raw === 'number' || typeof raw === 'boolean' || raw === null)) {
      const litSrc = raw === null ? 'null' : String(raw);
      const res = parseExpression(litSrc);
      return res.parsed;
    }
    addDiag(ctx, {
      severity: 'error',
      code: 'INVALID_EXPRESSION_TYPE',
      line: options.line,
      path,
      message: `Expected expression string at ${path}.`,
    });
    return undefined;
  }

  // Allow optional `{{ ... }}` wrapping inside action/expression fields for agent ergonomics
  let src = raw.trim();
  if (src.startsWith('{{') && src.endsWith('}}') && src.slice(2, -2).indexOf('{{') === -1) {
    src = src.slice(2, -2).trim();
  }

  const res = parseExpression(src, { allowPipe: false });
  if (res.error || !res.parsed) {
    addDiag(ctx, {
      severity: 'error',
      code: 'INVALID_EXPRESSION',
      line: options.line,
      path,
      message: `Invalid expression at ${path}: ${res.error}`,
    });
    return undefined;
  }

  const deps = extractAstDependencies(res.parsed.ast, rowAliases);
  for (const s of deps.stateVars) {
    if (!Object.prototype.hasOwnProperty.call(ctx.state, s)) {
      const available = Object.keys(ctx.state);
      addDiag(ctx, {
        severity: 'error',
        code: 'UNKNOWN_STATE_VAR',
        line: options.line,
        path,
        message: `Expression references undeclared state variable "state.${s}".`,
        suggestion: findClosestMatch(s, available),
        available,
      });
    } else {
      ctx.usedStateVars.add(s);
    }
  }
  for (const q of deps.queryRefs) {
    if (!ctx.sqlNames.has(q)) {
      const available = Array.from(ctx.sqlNames);
      addDiag(ctx, {
        severity: 'error',
        code: 'UNKNOWN_QUERY',
        line: options.line,
        path,
        message: `Expression references unknown query "queries.${q}".`,
        suggestion: findClosestMatch(q, available),
        available,
      });
    } else {
      const usage = ensureQueryUsage(ctx, q);
      if (options.isGuard) usage.usedInGuards = true;
      if (activeOverlayBind) usage.overlayBinds.add(activeOverlayBind);
      else usage.usedInTopLevel = true;
    }
  }
  for (const iq of deps.invalidQueryProps) {
    addDiag(ctx, {
      severity: 'error',
      code: 'INVALID_QUERY_PROP',
      line: options.line,
      path,
      message: `Invalid property "${iq.prop}" on queries.${iq.query}. Valid properties: first, count, loading, truncated, error, rows.`,
      suggestion: findClosestMatch(iq.prop, ['first', 'count', 'loading', 'truncated', 'error', 'rows']),
      available: ['first', 'count', 'loading', 'truncated', 'error', 'rows'],
    });
  }
  for (const u of deps.unknownRoots) {
    const validRoots = ['state', 'queries', ...Array.from(rowAliases)];
    const isBareLiteralMistake = Boolean(options.allowBareLiteral && src === u);
    addDiag(ctx, {
      severity: 'error',
      code: 'UNKNOWN_SCOPE_ROOT',
      line: options.line,
      path,
      message: isBareLiteralMistake
        ? `Unknown scope root "${u}" in expression "${src}". If you meant the string literal "${u}", wrap it in quotes: "'${u}'".`
        : `Unknown scope root "${u}" in expression "${src}". Valid scopes here: [${validRoots.join(', ')}].`,
      suggestion: isBareLiteralMistake ? `"'${u}'"` : findClosestMatch(u, validRoots),
      available: validRoots,
    });
  }

  return res.parsed;
}

function compileTemplateField(
  ctx: CompileContext,
  raw: unknown,
  path: string,
  rowAliases: ReadonlySet<string>,
  activeOverlayBind: string | null,
  line?: number
): ParsedTemplate | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') {
    addDiag(ctx, {
      severity: 'error',
      code: 'INVALID_TEMPLATE',
      line,
      path,
      message: `Expected scalar string/number/boolean at ${path}, got object/array.`,
    });
    return undefined;
  }
  const str = typeof raw === 'string' ? raw : String(raw);
  const res = parseTemplate(str);
  if (res.error || !res.template) {
    addDiag(ctx, {
      severity: 'error',
      code: 'INVALID_TEMPLATE',
      line,
      path,
      message: `${res.error} (at ${path})`,
    });
    return undefined;
  }

  // Warn if someone wrote bare `row.foo` or `state.bar` without `{{ ... }}` in a display text field
  if (
    res.template.kind === 'literal' &&
    /^(?:state|row|queries)\.[a-zA-Z_][a-zA-Z0-9_.]*$/.test(str.trim())
  ) {
    addDiag(ctx, {
      severity: 'warning',
      code: 'UNBRACED_SCOPE_LITERAL',
      line,
      path,
      message: `"${str}" looks like a binding expression without "{{ ... }}". Wrap it as "{{${str.trim()}}}" to evaluate dynamically.`,
      suggestion: `{{${str.trim()}}}`,
    });
  }

  const deps = extractTemplateDependencies(res.template, rowAliases);
  for (const s of deps.stateVars) {
    if (!Object.prototype.hasOwnProperty.call(ctx.state, s)) {
      const available = Object.keys(ctx.state);
      addDiag(ctx, {
        severity: 'error',
        code: 'UNKNOWN_STATE_VAR',
        line,
        path,
        message: `Template references undeclared state variable "state.${s}".`,
        suggestion: findClosestMatch(s, available),
        available,
      });
    } else {
      ctx.usedStateVars.add(s);
    }
  }
  for (const q of deps.queryRefs) {
    if (!ctx.sqlNames.has(q)) {
      const available = Array.from(ctx.sqlNames);
      addDiag(ctx, {
        severity: 'error',
        code: 'UNKNOWN_QUERY',
        line,
        path,
        message: `Template references unknown query "queries.${q}".`,
        suggestion: findClosestMatch(q, available),
        available,
      });
    } else {
      const usage = ensureQueryUsage(ctx, q);
      if (activeOverlayBind) usage.overlayBinds.add(activeOverlayBind);
      else usage.usedInTopLevel = true;
    }
  }
  for (const iq of deps.invalidQueryProps) {
    addDiag(ctx, {
      severity: 'error',
      code: 'INVALID_QUERY_PROP',
      line,
      path,
      message: `Invalid property "${iq.prop}" on queries.${iq.query}. Valid properties: first, count, loading, truncated, error, rows.`,
      suggestion: findClosestMatch(iq.prop, ['first', 'count', 'loading', 'truncated', 'error', 'rows']),
      available: ['first', 'count', 'loading', 'truncated', 'error', 'rows'],
    });
  }
  for (const u of deps.unknownRoots) {
    const validRoots = ['state', 'queries', ...Array.from(rowAliases)];
    addDiag(ctx, {
      severity: 'error',
      code: 'UNKNOWN_SCOPE_ROOT',
      line,
      path,
      message: `Unknown scope root "${u}" in template "${str}". Valid scopes here: [${validRoots.join(', ')}].`,
      suggestion: findClosestMatch(u, validRoots),
      available: validRoots,
    });
  }

  return res.template;
}

function compileActions(
  ctx: CompileContext,
  raw: unknown,
  path: string,
  rowAliases: ReadonlySet<string>,
  activeOverlayBind: string | null,
  line?: number
): StateAction[] | undefined {
  if (raw === undefined) return undefined;
  const list = Array.isArray(raw) ? raw : [raw];
  const actions: StateAction[] = [];
  const startErrorCount = ctx.diagnostics.filter((d) => d.severity === 'error').length;

  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    const p = `${path}[${i}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      addDiag(ctx, {
        severity: 'error',
        code: 'INVALID_ACTION',
        line,
        path: p,
        message: `Expected action object ({ set: ... }, { toggle: ... }, or { reset: ... }).`,
      });
      continue;
    }
    const obj = entry as Record<string, unknown>;
    checkUnknownKeys(ctx, obj, ['set', 'toggle', 'reset'], p, line);

    if ('set' in obj) {
      if (!obj.set || typeof obj.set !== 'object' || Array.isArray(obj.set)) {
        addDiag(ctx, {
          severity: 'error',
          code: 'INVALID_ACTION',
          line,
          path: `${p}.set`,
          message: `"set" must be an object mapping state variable names to expressions.`,
        });
      } else {
        const values: Record<string, ParsedExpression> = {};
        for (const [varName, rawExpr] of Object.entries(obj.set as Record<string, unknown>)) {
          if (!Object.prototype.hasOwnProperty.call(ctx.state, varName)) {
            const available = Object.keys(ctx.state);
            addDiag(ctx, {
              severity: 'error',
              code: 'UNKNOWN_STATE_VAR',
              line,
              path: `${p}.set.${varName}`,
              message: `Cannot set undeclared state variable "${varName}".`,
              suggestion: findClosestMatch(varName, available),
              available,
            });
            continue;
          }
          ctx.usedStateVars.add(varName);
          const compiled = compileExprField(ctx, rawExpr, `${p}.set.${varName}`, rowAliases, activeOverlayBind, {
            allowBareLiteral: true,
            line,
          });
          if (compiled) {
            // Statically validate pure literals against target state type & enum constraints
            const spec = ctx.state[varName];
            if (compiled.ast.kind === 'literal') {
              const check = validateValueForStateSpec(spec, compiled.ast.value);
              if (!check.valid) {
                addDiag(ctx, {
                  severity: 'error',
                  code: 'INVALID_ACTION_VALUE',
                  line,
                  path: `${p}.set.${varName}`,
                  message: `Invalid literal value for set.${varName}: ${check.error}`,
                });
              }
            } else if (compiled.ast.kind === 'array' && compiled.ast.elements.every((el) => el.kind === 'literal')) {
              const arrVal = compiled.ast.elements.map((el) => (el.kind === 'literal' ? el.value : null));
              const check = validateValueForStateSpec(spec, arrVal);
              if (!check.valid) {
                addDiag(ctx, {
                  severity: 'error',
                  code: 'INVALID_ACTION_VALUE',
                  line,
                  path: `${p}.set.${varName}`,
                  message: `Invalid array literal for set.${varName}: ${check.error}`,
                });
              }
            }
            values[varName] = compiled;
          }
        }
        actions.push({ kind: 'set', values });
      }
    }

    if ('toggle' in obj) {
      if (!obj.toggle || typeof obj.toggle !== 'object' || Array.isArray(obj.toggle)) {
        addDiag(ctx, {
          severity: 'error',
          code: 'INVALID_ACTION',
          line,
          path: `${p}.toggle`,
          message: `"toggle" must be an object mapping state variable names to expressions.`,
        });
      } else {
        const values: Record<string, ParsedExpression> = {};
        for (const [varName, rawExpr] of Object.entries(obj.toggle as Record<string, unknown>)) {
          if (!Object.prototype.hasOwnProperty.call(ctx.state, varName)) {
            const available = Object.keys(ctx.state);
            addDiag(ctx, {
              severity: 'error',
              code: 'UNKNOWN_STATE_VAR',
              line,
              path: `${p}.toggle.${varName}`,
              message: `Cannot toggle undeclared state variable "${varName}".`,
              suggestion: findClosestMatch(varName, available),
              available,
            });
            continue;
          }
          ctx.usedStateVars.add(varName);
          const compiled = compileExprField(ctx, rawExpr, `${p}.toggle.${varName}`, rowAliases, activeOverlayBind, {
            allowBareLiteral: true,
            line,
          });
          if (compiled) {
            const spec = ctx.state[varName];
            if (compiled.ast.kind === 'literal') {
              const val = compiled.ast.value;
              if (spec.type === 'string[]' && typeof val !== 'string') {
                addDiag(ctx, {
                  severity: 'error',
                  code: 'INVALID_ACTION_VALUE',
                  line,
                  path: `${p}.toggle.${varName}`,
                  message: `Cannot toggle non-string literal (${typeof val}) in string[] state "${varName}".`,
                });
              } else if (spec.type === 'number[]' && typeof val !== 'number') {
                addDiag(ctx, {
                  severity: 'error',
                  code: 'INVALID_ACTION_VALUE',
                  line,
                  path: `${p}.toggle.${varName}`,
                  message: `Cannot toggle non-number literal (${typeof val}) in number[] state "${varName}".`,
                });
              } else if (spec.type !== 'string[]' && spec.type !== 'number[]') {
                const check = validateValueForStateSpec(spec, val);
                if (!check.valid) {
                  addDiag(ctx, {
                    severity: 'error',
                    code: 'INVALID_ACTION_VALUE',
                    line,
                    path: `${p}.toggle.${varName}`,
                    message: `Invalid literal value for toggle.${varName}: ${check.error}`,
                  });
                }
              }
            }
            values[varName] = compiled;
          }
        }
        actions.push({ kind: 'toggle', values });
      }
    }

    if ('reset' in obj) {
      if (obj.reset === 'all') {
        actions.push({ kind: 'reset', targets: 'all' });
      } else if (Array.isArray(obj.reset) && obj.reset.every((x) => typeof x === 'string')) {
        const targets: string[] = [];
        for (const varName of obj.reset as string[]) {
          if (!Object.prototype.hasOwnProperty.call(ctx.state, varName)) {
            const available = Object.keys(ctx.state);
            addDiag(ctx, {
              severity: 'error',
              code: 'UNKNOWN_STATE_VAR',
              line,
              path: `${p}.reset`,
              message: `Cannot reset undeclared state variable "${varName}".`,
              suggestion: findClosestMatch(varName, available),
              available,
            });
          } else {
            targets.push(varName);
          }
        }
        actions.push({ kind: 'reset', targets });
      } else {
        addDiag(ctx, {
          severity: 'error',
          code: 'INVALID_ACTION',
          line,
          path: `${p}.reset`,
          message: `"reset" must be "all" or an array of declared state variable names.`,
        });
      }
    }
  }

  const endErrorCount = ctx.diagnostics.filter((d) => d.severity === 'error').length;
  // Never leave a partially-invalid action executable at runtime
  if (endErrorCount > startErrorCount) return undefined;
  return actions.length > 0 ? actions : undefined;
}

function compileMatch(
  ctx: CompileContext,
  raw: unknown,
  path: string,
  rowAliases: ReadonlySet<string>,
  activeOverlayBind: string | null,
  line?: number
): Record<string, ParsedExpression> | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    addDiag(ctx, {
      severity: 'error',
      code: 'INVALID_MATCH',
      line,
      path,
      message: `"match" must be an object mapping target column names to expressions (e.g. { case_id: row.case_id }).`,
    });
    return undefined;
  }
  const out: Record<string, ParsedExpression> = {};
  for (const [col, rawExpr] of Object.entries(raw as Record<string, unknown>)) {
    const compiled = compileExprField(ctx, rawExpr, `${path}.${col}`, rowAliases, activeOverlayBind, {
      allowBareLiteral: true,
      line,
    });
    if (compiled) out[col] = compiled;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseWidth(raw: unknown): ReportBlockWidth | number | string | undefined {
  if (raw === 'half' || raw === '1/2' || raw === 0.5) return 'half';
  if (raw === 'full' || raw === '1/1' || raw === 1) return 'full';
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  return undefined;
}

function parseFormat(
  ctx: CompileContext,
  raw: unknown,
  path: string,
  line?: number
): ReportValueFormat | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const s = String(raw).trim();
  if (VALID_VALUE_FORMAT_SET.has(s)) return s as ReportValueFormat;
  addDiag(ctx, {
    severity: ctx.strict ? 'error' : 'warning',
    code: 'UNKNOWN_FORMAT',
    line,
    path,
    message: `Unknown value format "${s}".`,
    suggestion: findClosestMatch(s, VALID_VALUE_FORMATS),
    available: [...VALID_VALUE_FORMATS],
  });
  return undefined;
}

function compileChartConfig(
  ctx: CompileContext,
  obj: Record<string, unknown>,
  path: string,
  activeOverlayBind: string | null,
  hasMatch: boolean,
  line?: number
): ReportChartConfig | null {
  const query = typeof obj.query === 'string' ? obj.query.trim() : '';
  const x = typeof obj.x === 'string' ? obj.x.trim() : '';
  const y = typeof obj.y === 'string' ? obj.y.trim() : '';
  if (!query || !x || !y) {
    addDiag(ctx, {
      severity: 'error',
      code: 'MISSING_REQUIRED_FIELD',
      line,
      path,
      message: `Chart requires "query", "x", and "y" fields.`,
    });
    return null;
  }

  if (!ctx.sqlNames.has(query)) {
    const available = Array.from(ctx.sqlNames);
    addDiag(ctx, {
      severity: 'error',
      code: 'UNKNOWN_QUERY',
      line,
      path: `${path}.query`,
      message: `Chart references unknown query "${query}".`,
      suggestion: findClosestMatch(query, available),
      available,
    });
  } else {
    const u = ensureQueryUsage(ctx, query);
    if (activeOverlayBind) u.overlayBinds.add(activeOverlayBind);
    else u.usedInTopLevel = true;
    if (hasMatch) u.usedWithMatch = true;
  }

  const rawType = typeof obj.type === 'string' ? obj.type.trim().toLowerCase() : 'line';
  let type: ReportChartType = 'line';
  if (VALID_CHART_TYPES.has(rawType)) {
    type = rawType as ReportChartType;
  } else {
    addDiag(ctx, {
      severity: ctx.strict ? 'error' : 'warning',
      code: 'UNKNOWN_CHART_TYPE',
      line,
      path: `${path}.type`,
      message: `Unknown chart type "${rawType}".`,
      suggestion: findClosestMatch(rawType, Array.from(VALID_CHART_TYPES)),
      available: Array.from(VALID_CHART_TYPES),
    });
  }

  let curve: ReportChartCurve | undefined;
  if (typeof obj.curve === 'string' && obj.curve.trim()) {
    const c = obj.curve.trim().toLowerCase();
    if (VALID_CURVES.has(c)) curve = c as ReportChartCurve;
    else {
      addDiag(ctx, {
        severity: ctx.strict ? 'error' : 'warning',
        code: 'UNKNOWN_CURVE',
        line,
        path: `${path}.curve`,
        message: `Unknown curve "${c}".`,
        suggestion: findClosestMatch(c, Array.from(VALID_CURVES)),
        available: Array.from(VALID_CURVES),
      });
    }
  }

  let yDomain: [number, number] | undefined;
  if (Array.isArray(obj.yDomain) && obj.yDomain.length >= 2) {
    const a = Number(obj.yDomain[0]);
    const b = Number(obj.yDomain[1]);
    if (Number.isFinite(a) && Number.isFinite(b)) yDomain = [a, b];
  }

  let colors: Record<string, string> | undefined;
  if (obj.colors && typeof obj.colors === 'object' && !Array.isArray(obj.colors)) {
    colors = {};
    for (const [k, v] of Object.entries(obj.colors as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) colors[k] = v.trim();
    }
  }

  let referenceLines: ReportReferenceLine[] | undefined;
  if (Array.isArray(obj.referenceLines)) {
    referenceLines = [];
    for (const r of obj.referenceLines) {
      if (r && typeof r === 'object' && !Array.isArray(r)) {
        const ro = r as Record<string, unknown>;
        const yVal = Number(ro.y);
        if (Number.isFinite(yVal)) {
          referenceLines.push({
            y: yVal,
            label: typeof ro.label === 'string' ? ro.label : undefined,
            color: typeof ro.color === 'string' ? ro.color : undefined,
            dashed: ro.dashed === false ? false : true,
          });
        }
      }
    }
  }

  let referenceBands: ReportReferenceBand[] | undefined;
  if (Array.isArray(obj.referenceBands)) {
    referenceBands = [];
    for (const r of obj.referenceBands) {
      if (r && typeof r === 'object' && !Array.isArray(r)) {
        const ro = r as Record<string, unknown>;
        const y1 = Number(ro.y1);
        const y2 = Number(ro.y2);
        if (Number.isFinite(y1) && Number.isFinite(y2)) {
          referenceBands.push({
            y1,
            y2,
            label: typeof ro.label === 'string' ? ro.label : undefined,
            color: typeof ro.color === 'string' ? ro.color : undefined,
          });
        }
      }
    }
  }

  return {
    query,
    type,
    x,
    y,
    series: typeof obj.series === 'string' ? obj.series : undefined,
    color: typeof obj.color === 'string' ? obj.color : undefined,
    colors,
    title: typeof obj.title === 'string' ? obj.title : undefined,
    subtitle: typeof obj.subtitle === 'string' ? obj.subtitle : undefined,
    xLabel: typeof obj.xLabel === 'string' ? obj.xLabel : undefined,
    yLabel: typeof obj.yLabel === 'string' ? obj.yLabel : undefined,
    yFormat: parseFormat(ctx, obj.yFormat, `${path}.yFormat`, line),
    yPrecision: typeof obj.yPrecision === 'number' ? obj.yPrecision : undefined,
    yDomain,
    curve,
    dateGaps: typeof obj.dateGaps === 'boolean' ? obj.dateGaps : undefined,
    referenceLines,
    referenceBands,
    height: typeof obj.height === 'number' ? Math.max(120, Math.min(720, obj.height)) : undefined,
    grid: obj.grid === false ? false : true,
    width: parseWidth(obj.width) === 'half' ? 'half' : 'full',
    framed: obj.framed === true ? true : undefined,
  };
}

function compileTableConfig(
  ctx: CompileContext,
  obj: Record<string, unknown>,
  path: string,
  activeOverlayBind: string | null,
  hasMatch: boolean,
  line?: number
): ReportTableConfig | null {
  const query = typeof obj.query === 'string' ? obj.query.trim() : '';
  if (!query) {
    addDiag(ctx, {
      severity: 'error',
      code: 'MISSING_REQUIRED_FIELD',
      line,
      path,
      message: `Table requires a "query" field.`,
    });
    return null;
  }

  if (!ctx.sqlNames.has(query)) {
    const available = Array.from(ctx.sqlNames);
    addDiag(ctx, {
      severity: 'error',
      code: 'UNKNOWN_QUERY',
      line,
      path: `${path}.query`,
      message: `Table references unknown query "${query}".`,
      suggestion: findClosestMatch(query, available),
      available,
    });
  } else {
    const u = ensureQueryUsage(ctx, query);
    if (activeOverlayBind) u.overlayBinds.add(activeOverlayBind);
    else u.usedInTopLevel = true;
    if (hasMatch) u.usedWithMatch = true;
  }

  let columns: (string | ReportTableColumnConfig)[] | undefined;
  if (Array.isArray(obj.columns)) {
    columns = [];
    for (let ci = 0; ci < obj.columns.length; ci++) {
      const c = obj.columns[ci];
      if (typeof c === 'string') {
        columns.push(c);
      } else if (c && typeof c === 'object' && !Array.isArray(c)) {
        const co = c as Record<string, unknown>;
        const colPath = `${path}.columns[${ci}]`;
        checkUnknownKeys(ctx, co, VALID_TABLE_COL_KEYS, colPath, line);
        const key = typeof co.key === 'string' ? co.key.trim() : '';
        if (!key) {
          addDiag(ctx, {
            severity: ctx.strict ? 'error' : 'warning',
            code: 'MISSING_REQUIRED_FIELD',
            line,
            path: `${colPath}.key`,
            message: `Table column object requires a non-empty "key" naming a SQL result column.`,
          });
          continue;
        }
        let colType: 'text' | 'sparkline' | 'badge' | undefined;
        if (co.type !== undefined) {
          if (typeof co.type === 'string' && VALID_TABLE_COL_TYPES.has(co.type)) {
            colType = co.type as 'text' | 'sparkline' | 'badge';
          } else {
            addDiag(ctx, {
              severity: ctx.strict ? 'error' : 'warning',
              code: 'INVALID_ENUM_VALUE',
              line,
              path: `${colPath}.type`,
              message: `Invalid table column type "${String(co.type)}".`,
              suggestion: findClosestMatch(String(co.type), Array.from(VALID_TABLE_COL_TYPES)),
              available: Array.from(VALID_TABLE_COL_TYPES),
            });
          }
        }
        let colAlign: 'left' | 'right' | 'center' | undefined;
        if (co.align !== undefined) {
          if (typeof co.align === 'string' && VALID_TABLE_COL_ALIGN.has(co.align)) {
            colAlign = co.align as 'left' | 'right' | 'center';
          } else {
            addDiag(ctx, {
              severity: ctx.strict ? 'error' : 'warning',
              code: 'INVALID_ENUM_VALUE',
              line,
              path: `${colPath}.align`,
              message: `Invalid table column align "${String(co.align)}".`,
              available: Array.from(VALID_TABLE_COL_ALIGN),
            });
          }
        }
        const widthStr =
          typeof co.width === 'number' && Number.isFinite(co.width) && co.width > 0
            ? `${Math.round(co.width)}px`
            : typeof co.width === 'string' && co.width.trim()
              ? co.width.trim()
              : undefined;
        columns.push({
          key,
          label: typeof co.label === 'string' ? co.label : undefined,
          type: colType,
          format: parseFormat(ctx, co.format, `${path}.columns.${key}.format`, line),
          precision: typeof co.precision === 'number' ? co.precision : undefined,
          align: colAlign,
          bold: co.bold === true ? true : undefined,
          nowrap: co.nowrap === true ? true : undefined,
          width: widthStr,
          subtextColumn: typeof co.subtextColumn === 'string' ? co.subtextColumn : undefined,
          tagColumn: typeof co.tagColumn === 'string' ? co.tagColumn : undefined,
          toneColumn: typeof co.toneColumn === 'string' ? co.toneColumn : undefined,
          sparklineLabelsColumn:
            typeof co.sparklineLabelsColumn === 'string' ? co.sparklineLabelsColumn : undefined,
          nullLabel: typeof co.nullLabel === 'string' ? co.nullLabel : undefined,
          linkColumn: typeof co.linkColumn === 'string' ? co.linkColumn : undefined,
        });
      }
    }
  }

  return {
    query,
    title: typeof obj.title === 'string' ? obj.title : undefined,
    subtitle: typeof obj.subtitle === 'string' ? obj.subtitle : undefined,
    rightLabel: typeof obj.rightLabel === 'string' ? obj.rightLabel : undefined,
    groupBy: typeof obj.groupBy === 'string' ? obj.groupBy : undefined,
    columns,
    search: obj.search === false ? false : true,
    pageSize: typeof obj.pageSize === 'number' ? Math.max(5, Math.min(200, obj.pageSize)) : 25,
    sortBy: typeof obj.sortBy === 'string' ? obj.sortBy : undefined,
    sortDir: obj.sortDir === 'asc' || obj.sortDir === 'desc' ? obj.sortDir : undefined,
    width: parseWidth(obj.width) === 'half' ? 'half' : 'full',
    framed: obj.framed === true ? true : undefined,
  };
}

function compileNode(
  ctx: CompileContext,
  rawNode: unknown,
  path: string,
  depth: number,
  rowAliases: ReadonlySet<string>,
  activeOverlayBind: string | null,
  line?: number
): ReportNode | null {
  if (depth > MAX_TREE_DEPTH) {
    addDiag(ctx, {
      severity: 'error',
      code: 'MAX_DEPTH_EXCEEDED',
      line,
      path,
      message: `Component nesting depth exceeds maximum of ${MAX_TREE_DEPTH}.`,
    });
    return null;
  }
  ctx.nodeCount += 1;
  if (ctx.nodeCount > MAX_TOTAL_NODES) {
    addDiag(ctx, {
      severity: 'error',
      code: 'MAX_NODES_EXCEEDED',
      line,
      path,
      message: `Report exceeds maximum of ${MAX_TOTAL_NODES} component nodes.`,
    });
    return null;
  }

  if (!rawNode || typeof rawNode !== 'object' || Array.isArray(rawNode)) {
    addDiag(ctx, {
      severity: 'error',
      code: 'INVALID_NODE',
      line,
      path,
      message: `Expected a name-as-key node object (e.g. { text: "Hello" } or { row: { children: [...] } }).`,
    });
    return null;
  }

  const wrapper = rawNode as Record<string, unknown>;
  // Name-as-key: `{ row: { ... } }` or `{ text: "Hello", weight: "semibold" }`
  const matchingKinds = Object.keys(wrapper).filter((k) => VALID_NODE_KIND_SET.has(k));

  if (matchingKinds.length === 0) {
    const keys = Object.keys(wrapper);
    // Helpful hint if someone used `{ type: "row", ... }` instead of `{ row: { ... } }`
    if (typeof wrapper.type === 'string' && VALID_NODE_KIND_SET.has(wrapper.type)) {
      addDiag(ctx, {
        severity: 'error',
        code: 'USE_NAME_AS_KEY',
        line,
        path,
        message: `Use name-as-key syntax "{ ${wrapper.type}: { ... } }" instead of "{ type: ${wrapper.type}, ... }".`,
        suggestion: wrapper.type,
      });
    } else {
      const firstKey = keys[0] ?? '';
      addDiag(ctx, {
        severity: 'error',
        code: 'UNKNOWN_NODE_KIND',
        line,
        path,
        message: `Unknown component node "${firstKey || '(empty)'}".`,
        suggestion: findClosestMatch(firstKey, NODE_KINDS),
        available: [...NODE_KINDS],
      });
    }
    return null;
  }

  if (matchingKinds.length > 1) {
    addDiag(ctx, {
      severity: 'error',
      code: 'AMBIGUOUS_NODE_KIND',
      line,
      path,
      message: `Node has multiple component keys [${matchingKinds.join(', ')}]; each node must have exactly one.`,
    });
    return null;
  }

  const kind = matchingKinds[0] as (typeof NODE_KINDS)[number];
  const rawPayload = wrapper[kind];
  const extraProps: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(wrapper)) {
    if (k !== kind) extraProps[k] = v;
  }

  // Merge shorthand `{ text: "Hello", weight: "semibold" }` into payload `{ value: "Hello", weight: "semibold" }`
  let obj: Record<string, unknown>;
  if (rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)) {
    obj = { ...(rawPayload as Record<string, unknown>), ...extraProps };
  } else if (
    (kind === 'text' || kind === 'markdown' || kind === 'badge') &&
    (typeof rawPayload === 'string' || typeof rawPayload === 'number')
  ) {
    obj = { value: String(rawPayload), ...extraProps };
  } else if (kind === 'kpi' && Array.isArray(rawPayload)) {
    obj = { items: rawPayload, ...extraProps };
  } else {
    addDiag(ctx, {
      severity: 'error',
      code: 'INVALID_NODE_PAYLOAD',
      line,
      path: `${path}.${kind}`,
      message: `Invalid payload for "${kind}" node.`,
    });
    return null;
  }

  const nodePath = `${path}.${kind}`;
  const id =
    typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim()
      : `${kind}-${++ctx.idCounter}`;

  const base: ReportNodeBase = {
    id,
    line,
    when: compileExprField(ctx, obj.when, `${nodePath}.when`, rowAliases, activeOverlayBind, {
      isGuard: true,
      line,
    }),
    active: compileExprField(ctx, obj.active, `${nodePath}.active`, rowAliases, activeOverlayBind, {
      line,
    }),
    width: parseWidth(obj.width),
    grow: typeof obj.grow === 'number' && Number.isFinite(obj.grow) ? obj.grow : undefined,
  };

  const compileChildren = (rawChildren: unknown, childPath: string, childAliases = rowAliases, childOverlayBind = activeOverlayBind): ReportNode[] => {
    if (!Array.isArray(rawChildren)) {
      addDiag(ctx, {
        severity: 'error',
        code: 'MISSING_CHILDREN',
        line,
        path: childPath,
        message: `"${kind}" requires a "children" list.`,
      });
      return [];
    }
    const out: ReportNode[] = [];
    for (let i = 0; i < rawChildren.length; i++) {
      const child = compileNode(ctx, rawChildren[i], `${childPath}[${i}]`, depth + 1, childAliases, childOverlayBind, line);
      if (child) out.push(child);
    }
    return out;
  };

  const parseEnum = <T extends string>(
    val: unknown,
    valid: ReadonlySet<string>,
    propPath: string,
    code = 'INVALID_ENUM_VALUE'
  ): T | undefined => {
    if (val === undefined) return undefined;
    const s = String(val);
    if (typeof val === 'string' && valid.has(val)) return val as T;
    addDiag(ctx, {
      severity: ctx.strict ? 'error' : 'warning',
      code,
      line,
      path: propPath,
      message: `Invalid value "${s}" at ${propPath}.`,
      suggestion: findClosestMatch(s, Array.from(valid)),
      available: Array.from(valid),
    });
    return undefined;
  };

  const parseGap = (val: unknown, p: string): LayoutGap | undefined =>
    parseEnum<LayoutGap>(val, VALID_GAPS, p, 'INVALID_GAP');

  const parseReveal = (val: unknown, p: string): NodeRevealMode | undefined =>
    parseEnum<NodeRevealMode>(val, VALID_REVEAL, p, 'INVALID_ENUM_VALUE');

  switch (kind) {
    case 'row': {
      checkUnknownKeys(ctx, obj, ['id', 'when', 'active', 'width', 'grow', 'reveal', 'gap', 'justify', 'align', 'wrap', 'children'], nodePath, line);
      return {
        ...base,
        reveal: parseReveal(obj.reveal, `${nodePath}.reveal`),
        kind: 'row',
        gap: parseGap(obj.gap, `${nodePath}.gap`),
        justify: parseEnum<'start' | 'between' | 'end' | 'center'>(obj.justify, VALID_JUSTIFY, `${nodePath}.justify`),
        align: parseEnum<'start' | 'center' | 'end' | 'stretch'>(obj.align, VALID_ALIGN, `${nodePath}.align`),
        wrap: typeof obj.wrap === 'boolean' ? obj.wrap : undefined,
        children: compileChildren(obj.children, `${nodePath}.children`),
      };
    }

    case 'stack': {
      checkUnknownKeys(
        ctx,
        obj,
        ['id', 'when', 'active', 'width', 'grow', 'reveal', 'gap', 'align', 'framed', 'divided', 'tone', 'onClick', 'children'],
        nodePath,
        line
      );
      return {
        ...base,
        reveal: parseReveal(obj.reveal, `${nodePath}.reveal`),
        kind: 'stack',
        gap: parseGap(obj.gap, `${nodePath}.gap`),
        align: parseEnum<'start' | 'center' | 'end' | 'stretch'>(obj.align, VALID_ALIGN, `${nodePath}.align`),
        framed: obj.framed === true ? true : undefined,
        divided: obj.divided === true ? true : undefined,
        tone: parseEnum<SemanticTone>(obj.tone, VALID_TONES, `${nodePath}.tone`),
        onClick: compileActions(ctx, obj.onClick, `${nodePath}.onClick`, rowAliases, activeOverlayBind, line),
        children: compileChildren(obj.children, `${nodePath}.children`),
      };
    }

    case 'grid': {
      checkUnknownKeys(ctx, obj, ['id', 'when', 'active', 'width', 'grow', 'columns', 'gap', 'children'], nodePath, line);
      const rawCols = obj.columns === undefined ? 2 : obj.columns;
      const cols = Number(rawCols);
      const validCols = Number.isInteger(cols) && (cols === 1 || cols === 2 || cols === 3 || cols === 4);
      if (!validCols) {
        addDiag(ctx, {
          severity: ctx.strict ? 'error' : 'warning',
          code: 'INVALID_ENUM_VALUE',
          line,
          path: `${nodePath}.columns`,
          message: `Invalid grid columns "${String(rawCols)}". Must be an integer from 1 to 4.`,
          available: ['1', '2', '3', '4'],
        });
      }
      const safeCols: 1 | 2 | 3 | 4 = validCols ? (cols as 1 | 2 | 3 | 4) : 2;
      return {
        ...base,
        kind: 'grid',
        columns: safeCols,
        gap: parseGap(obj.gap, `${nodePath}.gap`),
        children: compileChildren(obj.children, `${nodePath}.children`),
      };
    }

    case 'details': {
      checkUnknownKeys(ctx, obj, ['id', 'when', 'active', 'width', 'grow', 'label', 'defaultOpen', 'children'], nodePath, line);
      const label = compileTemplateField(ctx, obj.label ?? 'Details', `${nodePath}.label`, rowAliases, activeOverlayBind, line);
      return {
        ...base,
        kind: 'details',
        label: label ?? { kind: 'literal', raw: 'Details' },
        defaultOpen: obj.defaultOpen === true ? true : undefined,
        children: compileChildren(obj.children, `${nodePath}.children`),
      };
    }

    case 'repeat': {
      checkUnknownKeys(
        ctx,
        obj,
        [
          'id', 'when', 'active', 'width', 'grow',
          'query', 'match', 'fromJson', 'as', 'rowKey',
          'layout', 'columns', 'gap', 'divided', 'pageSize', 'emptyText',
          'onClick', 'href', 'item', 'expand',
        ],
        nodePath,
        line
      );
      const query = typeof obj.query === 'string' && obj.query.trim() ? obj.query.trim() : undefined;
      const fromJson = compileExprField(ctx, obj.fromJson, `${nodePath}.fromJson`, rowAliases, activeOverlayBind, { line });
      const match = compileMatch(ctx, obj.match, `${nodePath}.match`, rowAliases, activeOverlayBind, line);

      if ((query && fromJson) || (!query && !fromJson)) {
        addDiag(ctx, {
          severity: 'error',
          code: 'REPEAT_DATA_SOURCE',
          line,
          path: nodePath,
          message: `"repeat" must specify exactly one of "query" or "fromJson".`,
        });
      }
      if (query) {
        if (!ctx.sqlNames.has(query)) {
          const available = Array.from(ctx.sqlNames);
          addDiag(ctx, {
            severity: 'error',
            code: 'UNKNOWN_QUERY',
            line,
            path: `${nodePath}.query`,
            message: `Repeater references unknown query "${query}".`,
            suggestion: findClosestMatch(query, available),
            available,
          });
        } else {
          const u = ensureQueryUsage(ctx, query);
          if (activeOverlayBind) u.overlayBinds.add(activeOverlayBind);
          else u.usedInTopLevel = true;
          if (match) u.usedWithMatch = true;
        }
      }

      let asAlias: string | undefined;
      if (typeof obj.as === 'string' && obj.as.trim()) {
        asAlias = obj.as.trim();
        if (!VALID_IDENT.test(asAlias) || asAlias === 'state' || asAlias === 'queries' || asAlias === 'row') {
          addDiag(ctx, {
            severity: 'error',
            code: 'INVALID_ALIAS',
            line,
            path: `${nodePath}.as`,
            message: `Invalid repeat alias "${asAlias}". Cannot be "state", "queries", or "row".`,
          });
          asAlias = undefined;
        } else if (rowAliases.has(asAlias)) {
          addDiag(ctx, {
            severity: 'error',
            code: 'DUPLICATE_ALIAS',
            line,
            path: `${nodePath}.as`,
            message: `Duplicate repeat alias "${asAlias}" shadows an enclosing repeater.`,
          });
          asAlias = undefined;
        }
      }

      const nextAliases = new Set(rowAliases);
      nextAliases.add('row');
      if (asAlias) nextAliases.add(asAlias);

      const itemNode = compileNode(ctx, obj.item, `${nodePath}.item`, depth + 1, nextAliases, activeOverlayBind, line);
      if (!itemNode) return null;

      const expandNode =
        obj.expand !== undefined
          ? (compileNode(ctx, obj.expand, `${nodePath}.expand`, depth + 1, nextAliases, activeOverlayBind, line) ?? undefined)
          : undefined;

      // Re-compile active / onClick / href using `nextAliases` (they evaluate per repeated row!)
      const rowActive = compileExprField(ctx, obj.active, `${nodePath}.active`, nextAliases, activeOverlayBind, { line });
      const rowOnClick = compileActions(ctx, obj.onClick, `${nodePath}.onClick`, nextAliases, activeOverlayBind, line);
      const rowHref = compileTemplateField(ctx, obj.href, `${nodePath}.href`, nextAliases, activeOverlayBind, line);

      // Remove any spurious unknown-root diagnostics that came from compiling `base.active` before adding `row`
      if (obj.active !== undefined) {
        for (let i = ctx.diagnostics.length - 1; i >= 0; i--) {
          if (ctx.diagnostics[i].path === `${nodePath}.active` && ctx.diagnostics[i].code === 'UNKNOWN_SCOPE_ROOT') {
            ctx.diagnostics.splice(i, 1);
          }
        }
      }

      const layout =
        obj.layout === undefined
          ? 'list'
          : (parseEnum<'list' | 'grid'>(obj.layout, VALID_REPEAT_LAYOUTS, `${nodePath}.layout`) ?? 'list');
      const rawCols = obj.columns === undefined ? 2 : obj.columns;
      const cols = Number(rawCols);
      const validCols = Number.isInteger(cols) && (cols === 2 || cols === 3 || cols === 4);
      if (obj.columns !== undefined && !validCols) {
        addDiag(ctx, {
          severity: ctx.strict ? 'error' : 'warning',
          code: 'INVALID_ENUM_VALUE',
          line,
          path: `${nodePath}.columns`,
          message: `Invalid repeat grid columns "${String(rawCols)}". Must be 2, 3, or 4.`,
          available: ['2', '3', '4'],
        });
      }
      const safeCols: 2 | 3 | 4 = validCols ? (cols as 2 | 3 | 4) : 2;

      const rowKey = typeof obj.rowKey === 'string' && obj.rowKey.trim() ? obj.rowKey.trim() : undefined;
      if (expandNode && !rowKey) {
        addDiag(ctx, {
          severity: 'warning',
          code: 'EXPAND_WITHOUT_ROW_KEY',
          line,
          path: `${nodePath}.expand`,
          message: `Repeat with "expand" should set "rowKey" so expanded state stays attached to the same item when filtered or sorted.`,
        });
      }

      return {
        ...base,
        active: rowActive,
        kind: 'repeat',
        query,
        match,
        fromJson,
        as: asAlias,
        rowKey,
        layout,
        columns: layout === 'grid' ? safeCols : undefined,
        gap: parseGap(obj.gap, `${nodePath}.gap`),
        divided: obj.divided === false ? false : layout === 'list',
        pageSize:
          typeof obj.pageSize === 'number' && Number.isFinite(obj.pageSize)
            ? Math.max(1, Math.min(200, Math.floor(obj.pageSize)))
            : 25,
        emptyText: typeof obj.emptyText === 'string' ? obj.emptyText : undefined,
        onClick: rowOnClick,
        href: rowHref,
        item: itemNode,
        expand: expandNode,
      } satisfies RepeatNode;
    }

    case 'overlay': {
      checkUnknownKeys(
        ctx,
        obj,
        ['id', 'when', 'presentation', 'bind', 'size', 'title', 'subtitle', 'children'],
        nodePath,
        line
      );
      const rawPres = typeof obj.presentation === 'string' ? obj.presentation.trim().toLowerCase() : 'modal';
      const presentation: OverlayPresentation = VALID_OVERLAY_PRESENTATIONS.has(rawPres)
        ? (rawPres as OverlayPresentation)
        : 'modal';
      if (!VALID_OVERLAY_PRESENTATIONS.has(rawPres)) {
        addDiag(ctx, {
          severity: 'error',
          code: 'INVALID_OVERLAY_PRESENTATION',
          line,
          path: `${nodePath}.presentation`,
          message: `Invalid overlay presentation "${rawPres}".`,
          available: Array.from(VALID_OVERLAY_PRESENTATIONS),
        });
      }

      const bind = typeof obj.bind === 'string' ? obj.bind.trim() : '';
      if (!bind) {
        addDiag(ctx, {
          severity: 'error',
          code: 'MISSING_REQUIRED_FIELD',
          line,
          path: `${nodePath}.bind`,
          message: `Overlay requires "bind" pointing to a declared nullable state variable.`,
        });
        return null;
      }
      if (!Object.prototype.hasOwnProperty.call(ctx.state, bind)) {
        const available = Object.keys(ctx.state);
        addDiag(ctx, {
          severity: 'error',
          code: 'UNKNOWN_STATE_VAR',
          line,
          path: `${nodePath}.bind`,
          message: `Overlay bind "${bind}" is not declared in frontmatter state.`,
          suggestion: findClosestMatch(bind, available),
          available,
        });
      } else {
        ctx.usedStateVars.add(bind);
      }

      const size: OverlaySize =
        obj.size === undefined
          ? 'lg'
          : (parseEnum<OverlaySize>(obj.size, VALID_OVERLAY_SIZES, `${nodePath}.size`) ?? 'lg');

      const node: OverlayNode = {
        ...base,
        kind: 'overlay',
        presentation,
        bind,
        size,
        title: compileTemplateField(ctx, obj.title, `${nodePath}.title`, rowAliases, bind, line),
        subtitle: compileTemplateField(ctx, obj.subtitle, `${nodePath}.subtitle`, rowAliases, bind, line),
        children: compileChildren(obj.children, `${nodePath}.children`, rowAliases, bind),
      };
      ctx.overlays.push(node);
      return node;
    }

    case 'select': {
      checkUnknownKeys(
        ctx,
        obj,
        ['id', 'when', 'active', 'width', 'grow', 'bind', 'as', 'label', 'placeholder', 'options', 'optionsQuery', 'labelField', 'valueField', 'clearable'],
        nodePath,
        line
      );
      const bind = typeof obj.bind === 'string' ? obj.bind.trim() : '';
      const bindSpec = bind ? ctx.state[bind] : undefined;
      if (!bind || !bindSpec) {
        const available = Object.keys(ctx.state);
        addDiag(ctx, {
          severity: 'error',
          code: bind ? 'UNKNOWN_STATE_VAR' : 'MISSING_REQUIRED_FIELD',
          line,
          path: `${nodePath}.bind`,
          message: bind
            ? `Select bind "${bind}" is not declared in frontmatter state.`
            : `Select requires "bind" pointing to a declared state variable.`,
          suggestion: bind ? findClosestMatch(bind, available) : undefined,
          available,
        });
      } else {
        ctx.usedStateVars.add(bind);
        if (bindSpec.type === 'date_range') {
          addDiag(ctx, {
            severity: 'error',
            code: 'INVALID_BIND_TYPE',
            line,
            path: `${nodePath}.bind`,
            message: `Select cannot bind to date_range state "${bind}". Use date_range control instead.`,
          });
        }
      }
      const selectAs =
        obj.as === undefined
          ? 'dropdown'
          : (parseEnum<'dropdown' | 'segmented'>(obj.as, VALID_SELECT_AS, `${nodePath}.as`) ?? 'dropdown');
      if (selectAs === 'segmented' && bindSpec && (bindSpec.type === 'string[]' || bindSpec.type === 'number[]')) {
        addDiag(ctx, {
          severity: 'error',
          code: 'INVALID_BIND_TYPE',
          line,
          path: `${nodePath}.as`,
          message: `Segmented select cannot bind to array state "${bind}" (${bindSpec.type}). Use dropdown (default) for multi-select.`,
        });
      }
      const optionsQuery =
        typeof obj.optionsQuery === 'string' && obj.optionsQuery.trim()
          ? obj.optionsQuery.trim()
          : undefined;
      if (optionsQuery) {
        if (!ctx.sqlNames.has(optionsQuery)) {
          const available = Array.from(ctx.sqlNames);
          addDiag(ctx, {
            severity: 'error',
            code: 'UNKNOWN_QUERY',
            line,
            path: `${nodePath}.optionsQuery`,
            message: `Select optionsQuery references unknown query "${optionsQuery}".`,
            suggestion: findClosestMatch(optionsQuery, available),
            available,
          });
        } else {
          const u = ensureQueryUsage(ctx, optionsQuery);
          if (activeOverlayBind) u.overlayBinds.add(activeOverlayBind);
          else u.usedInTopLevel = true;
        }
      }
      let options: SelectOptionSpec[] | undefined;
      if (Array.isArray(obj.options)) {
        options = [];
        for (const o of obj.options) {
          if (o && typeof o === 'object' && !Array.isArray(o)) {
            const oo = o as Record<string, unknown>;
            const val = oo.value === undefined ? null : (oo.value as string | number | boolean | null);
            options.push({
              label: typeof oo.label === 'string' ? oo.label : String(val ?? ''),
              value: val,
            });
          } else if (typeof o === 'string' || typeof o === 'number' || typeof o === 'boolean' || o === null) {
            options.push({ label: o === null ? 'All' : String(o), value: o });
          }
        }
      }
      if (!optionsQuery && (!options || options.length === 0)) {
        addDiag(ctx, {
          severity: 'warning',
          code: 'EMPTY_SELECT_OPTIONS',
          line,
          path: nodePath,
          message: `Select "${bind || nodePath}" has neither "options" nor "optionsQuery".`,
        });
      }
      return {
        ...base,
        kind: 'select',
        bind,
        as: selectAs,
        label: typeof obj.label === 'string' ? obj.label : undefined,
        placeholder: typeof obj.placeholder === 'string' ? obj.placeholder : undefined,
        options,
        optionsQuery,
        labelField: typeof obj.labelField === 'string' ? obj.labelField : undefined,
        valueField: typeof obj.valueField === 'string' ? obj.valueField : undefined,
        clearable: obj.clearable === true ? true : undefined,
      };
    }

    case 'search': {
      checkUnknownKeys(ctx, obj, ['id', 'when', 'active', 'width', 'grow', 'bind', 'label', 'placeholder', 'debounce'], nodePath, line);
      const bind = typeof obj.bind === 'string' ? obj.bind.trim() : '';
      const bindSpec = bind ? ctx.state[bind] : undefined;
      if (!bind || !bindSpec) {
        const available = Object.keys(ctx.state);
        addDiag(ctx, {
          severity: 'error',
          code: bind ? 'UNKNOWN_STATE_VAR' : 'MISSING_REQUIRED_FIELD',
          line,
          path: `${nodePath}.bind`,
          message: bind
            ? `Search bind "${bind}" is not declared in frontmatter state.`
            : `Search requires "bind" pointing to a declared string state variable.`,
          suggestion: bind ? findClosestMatch(bind, available) : undefined,
          available,
        });
      } else {
        ctx.usedStateVars.add(bind);
        if (bindSpec.type !== 'string' && bindSpec.type !== 'string?') {
          addDiag(ctx, {
            severity: 'error',
            code: 'INVALID_BIND_TYPE',
            line,
            path: `${nodePath}.bind`,
            message: `Search control must bind to a string/string? state variable ("${bind}" is ${bindSpec.type}).`,
          });
        }
      }
      return {
        ...base,
        kind: 'search',
        bind,
        label: typeof obj.label === 'string' ? obj.label : undefined,
        placeholder: typeof obj.placeholder === 'string' ? obj.placeholder : undefined,
        debounce: typeof obj.debounce === 'number' ? Math.max(0, Math.min(2000, obj.debounce)) : 180,
      };
    }

    case 'toggle': {
      checkUnknownKeys(ctx, obj, ['id', 'when', 'active', 'width', 'grow', 'bind', 'label'], nodePath, line);
      const bind = typeof obj.bind === 'string' ? obj.bind.trim() : '';
      const bindSpec = bind ? ctx.state[bind] : undefined;
      if (!bind || !bindSpec) {
        const available = Object.keys(ctx.state);
        addDiag(ctx, {
          severity: 'error',
          code: bind ? 'UNKNOWN_STATE_VAR' : 'MISSING_REQUIRED_FIELD',
          line,
          path: `${nodePath}.bind`,
          message: bind
            ? `Toggle bind "${bind}" is not declared in frontmatter state.`
            : `Toggle requires "bind" pointing to a declared boolean state variable.`,
          suggestion: bind ? findClosestMatch(bind, available) : undefined,
          available,
        });
      } else {
        ctx.usedStateVars.add(bind);
        if (bindSpec.type !== 'boolean' && bindSpec.type !== 'boolean?') {
          addDiag(ctx, {
            severity: 'error',
            code: 'INVALID_BIND_TYPE',
            line,
            path: `${nodePath}.bind`,
            message: `Toggle control must bind to a boolean/boolean? state variable ("${bind}" is ${bindSpec.type}).`,
          });
        }
      }
      return {
        ...base,
        kind: 'toggle',
        bind,
        label: typeof obj.label === 'string' ? obj.label : bind,
      };
    }

    case 'date_range': {
      checkUnknownKeys(ctx, obj, ['id', 'when', 'active', 'width', 'grow', 'bind', 'label'], nodePath, line);
      let bind: string | [string, string] = '';
      if (typeof obj.bind === 'string') {
        bind = obj.bind.trim();
        const bindSpec = ctx.state[bind];
        if (!bindSpec) {
          const available = Object.keys(ctx.state);
          addDiag(ctx, {
            severity: 'error',
            code: 'UNKNOWN_STATE_VAR',
            line,
            path: `${nodePath}.bind`,
            message: `date_range bind "${bind}" is not declared in frontmatter state.`,
            suggestion: findClosestMatch(bind, available),
            available,
          });
        } else {
          ctx.usedStateVars.add(bind);
          if (bindSpec.type !== 'date_range') {
            addDiag(ctx, {
              severity: 'error',
              code: 'INVALID_BIND_TYPE',
              line,
              path: `${nodePath}.bind`,
              message: `Single date_range bind "${bind}" must have type "date_range" (got ${bindSpec.type}). Use [fromVar, toVar] for scalar strings.`,
            });
          }
        }
      } else if (Array.isArray(obj.bind) && obj.bind.length === 2 && obj.bind.every((x) => typeof x === 'string')) {
        const pair: [string, string] = [obj.bind[0].trim(), obj.bind[1].trim()];
        bind = pair;
        for (const v of pair) {
          const bindSpec = ctx.state[v];
          if (!bindSpec) {
            const available = Object.keys(ctx.state);
            addDiag(ctx, {
              severity: 'error',
              code: 'UNKNOWN_STATE_VAR',
              line,
              path: `${nodePath}.bind`,
              message: `date_range bind "${v}" is not declared in frontmatter state.`,
              suggestion: findClosestMatch(v, available),
              available,
            });
          } else {
            ctx.usedStateVars.add(v);
            if (bindSpec.type !== 'string' && bindSpec.type !== 'string?') {
              addDiag(ctx, {
                severity: 'error',
                code: 'INVALID_BIND_TYPE',
                line,
                path: `${nodePath}.bind`,
                message: `date_range pair bind "${v}" must be string or string? (got ${bindSpec.type}).`,
              });
            }
          }
        }
      } else {
        addDiag(ctx, {
          severity: 'error',
          code: 'MISSING_REQUIRED_FIELD',
          line,
          path: `${nodePath}.bind`,
          message: `date_range requires "bind" as a state variable name or [fromVar, toVar] pair.`,
        });
      }
      return {
        ...base,
        kind: 'date_range',
        bind,
        label: typeof obj.label === 'string' ? obj.label : undefined,
      };
    }

    case 'button': {
      checkUnknownKeys(
        ctx,
        obj,
        ['id', 'when', 'active', 'width', 'grow', 'reveal', 'label', 'variant', 'icon', 'iconOnly', 'tooltip', 'onClick', 'href'],
        nodePath,
        line
      );
      const rawLabel = typeof obj.label === 'string' ? obj.label.trim() : obj.label !== undefined && obj.label !== null ? String(obj.label).trim() : '';
      if (!rawLabel) {
        addDiag(ctx, {
          severity: 'error',
          code: 'MISSING_REQUIRED_FIELD',
          line,
          path: `${nodePath}.label`,
          message: `Button requires a non-empty "label" (used as visible text, or as aria-label and tooltip when iconOnly: true).`,
        });
      }
      const label = compileTemplateField(ctx, rawLabel || 'Button', `${nodePath}.label`, rowAliases, activeOverlayBind, line);
      const variant =
        obj.variant === undefined
          ? 'subtle'
          : (parseEnum<'primary' | 'subtle' | 'ghost'>(obj.variant, VALID_BUTTON_VARIANTS, `${nodePath}.variant`) ?? 'subtle');

      let icon: ReportIconName | undefined;
      if (obj.icon !== undefined && obj.icon !== null && obj.icon !== '') {
        if (typeof obj.icon !== 'string' || obj.icon.includes('{{')) {
          addDiag(ctx, {
            severity: 'error',
            code: 'INVALID_ICON',
            line,
            path: `${nodePath}.icon`,
            message: `Button "icon" must be a literal icon name from the curated registry (dynamic templates are not supported).`,
            available: [...REPORT_ICON_NAMES],
          });
        } else {
          const candidate = obj.icon.trim().toLowerCase();
          if (VALID_ICON_SET.has(candidate)) {
            icon = candidate as ReportIconName;
          } else {
            const aliasHit = REPORT_ICON_ALIASES[candidate];
            addDiag(ctx, {
              severity: 'error',
              code: 'UNKNOWN_ICON',
              line,
              path: `${nodePath}.icon`,
              message: `Unknown icon "${obj.icon}".`,
              suggestion: aliasHit ?? findClosestMatch(candidate, REPORT_ICON_NAMES),
              available: [...REPORT_ICON_NAMES],
            });
          }
        }
      }

      const iconOnly = obj.iconOnly === true ? true : undefined;
      if (iconOnly && !icon) {
        addDiag(ctx, {
          severity: 'error',
          code: 'MISSING_REQUIRED_FIELD',
          line,
          path: `${nodePath}.icon`,
          message: `Button with "iconOnly: true" requires a valid "icon".`,
          available: [...REPORT_ICON_NAMES],
        });
      }

      const tooltip = compileTemplateField(ctx, obj.tooltip, `${nodePath}.tooltip`, rowAliases, activeOverlayBind, line);
      const onClick = compileActions(ctx, obj.onClick, `${nodePath}.onClick`, rowAliases, activeOverlayBind, line);
      const href = compileTemplateField(ctx, obj.href, `${nodePath}.href`, rowAliases, activeOverlayBind, line);
      if (!onClick && !href) {
        addDiag(ctx, {
          severity: 'warning',
          code: 'DEAD_BUTTON',
          line,
          path: nodePath,
          message: `Button "${rawLabel || id}" has neither "onClick" nor "href" and does nothing when clicked.`,
        });
      }

      return {
        ...base,
        reveal: parseReveal(obj.reveal, `${nodePath}.reveal`),
        kind: 'button',
        label: label ?? { kind: 'literal', raw: rawLabel || 'Button' },
        variant,
        icon,
        iconOnly,
        tooltip,
        onClick,
        href,
      };
    }

    case 'text': {
      checkUnknownKeys(ctx, obj, ['id', 'when', 'active', 'width', 'grow', 'value', 'size', 'weight', 'tone', 'mono', 'block', 'maxHeight', 'href'], nodePath, line);
      const value = compileTemplateField(ctx, obj.value ?? '', `${nodePath}.value`, rowAliases, activeOverlayBind, line);
      const tone = compileTemplateField(ctx, obj.tone, `${nodePath}.tone`, rowAliases, activeOverlayBind, line);
      if (tone && tone.kind === 'literal' && !VALID_TONES.has(tone.raw)) {
        addDiag(ctx, {
          severity: ctx.strict ? 'error' : 'warning',
          code: 'INVALID_ENUM_VALUE',
          line,
          path: `${nodePath}.tone`,
          message: `Invalid value "${tone.raw}" at ${nodePath}.tone.`,
          suggestion: findClosestMatch(tone.raw, Array.from(VALID_TONES)),
          available: Array.from(VALID_TONES),
        });
      }
      return {
        ...base,
        kind: 'text',
        value: value ?? { kind: 'literal', raw: '' },
        size: parseEnum<'xs' | 'sm' | 'md' | 'lg'>(obj.size, VALID_TEXT_SIZES, `${nodePath}.size`),
        weight: parseEnum<'normal' | 'medium' | 'semibold'>(obj.weight, VALID_TEXT_WEIGHTS, `${nodePath}.weight`),
        tone,
        mono: obj.mono === true ? true : undefined,
        block: obj.block === true ? true : undefined,
        maxHeight: typeof obj.maxHeight === 'number' ? obj.maxHeight : undefined,
        href: compileTemplateField(ctx, obj.href, `${nodePath}.href`, rowAliases, activeOverlayBind, line),
      };
    }

    case 'markdown': {
      checkUnknownKeys(ctx, obj, ['id', 'when', 'active', 'width', 'grow', 'value'], nodePath, line);
      const value = compileTemplateField(ctx, obj.value ?? '', `${nodePath}.value`, rowAliases, activeOverlayBind, line);
      return {
        ...base,
        kind: 'markdown',
        value: value ?? { kind: 'literal', raw: '' },
      };
    }

    case 'badge': {
      checkUnknownKeys(ctx, obj, ['id', 'when', 'active', 'width', 'grow', 'value', 'tone'], nodePath, line);
      const value = compileTemplateField(ctx, obj.value ?? '', `${nodePath}.value`, rowAliases, activeOverlayBind, line);
      const tone = compileTemplateField(ctx, obj.tone, `${nodePath}.tone`, rowAliases, activeOverlayBind, line);
      return {
        ...base,
        kind: 'badge',
        value: value ?? { kind: 'literal', raw: '' },
        tone,
      };
    }

    case 'progress': {
      checkUnknownKeys(ctx, obj, ['id', 'when', 'active', 'width', 'grow', 'value', 'max', 'format', 'tone', 'label'], nodePath, line);
      const value = compileTemplateField(ctx, obj.value ?? 0, `${nodePath}.value`, rowAliases, activeOverlayBind, line);
      const tone = compileTemplateField(ctx, obj.tone, `${nodePath}.tone`, rowAliases, activeOverlayBind, line);
      const label = compileTemplateField(ctx, obj.label, `${nodePath}.label`, rowAliases, activeOverlayBind, line);
      return {
        ...base,
        kind: 'progress',
        value: value ?? { kind: 'literal', raw: '0' },
        max: typeof obj.max === 'number' && Number.isFinite(obj.max) && obj.max > 0 ? obj.max : 1,
        format: parseFormat(ctx, obj.format, `${nodePath}.format`, line),
        tone,
        label,
      };
    }

    case 'sparkline': {
      checkUnknownKeys(
        ctx,
        obj,
        [
          'id', 'when', 'active', 'width', 'grow',
          'type', 'fromJson', 'query', 'match', 'valueField', 'labelField', 'toneField',
          'format', 'tone', 'nullLabel', 'height', 'maxBarWidth', 'slots', 'onClick',
        ],
        nodePath,
        line
      );
      const sparkType =
        obj.type === undefined
          ? 'line'
          : (parseEnum<'line' | 'bar'>(obj.type, VALID_SPARKLINE_TYPES, `${nodePath}.type`) ?? 'line');
      const query = typeof obj.query === 'string' && obj.query.trim() ? obj.query.trim() : undefined;
      const fromJson = compileExprField(ctx, obj.fromJson, `${nodePath}.fromJson`, rowAliases, activeOverlayBind, { line });
      const match = compileMatch(ctx, obj.match, `${nodePath}.match`, rowAliases, activeOverlayBind, line);

      if ((query && fromJson) || (!query && !fromJson)) {
        addDiag(ctx, {
          severity: 'error',
          code: 'SPARKLINE_DATA_SOURCE',
          line,
          path: nodePath,
          message: `Sparkline must specify exactly one of "fromJson" or "query".`,
        });
        return null;
      }
      if (fromJson && match) {
        addDiag(ctx, {
          severity: ctx.strict ? 'error' : 'warning',
          code: 'INVALID_MATCH_WITH_FROM_JSON',
          line,
          path: `${nodePath}.match`,
          message: `"match" can only be used with "query", not "fromJson".`,
        });
      }
      if (query) {
        if (!ctx.sqlNames.has(query)) {
          const available = Array.from(ctx.sqlNames);
          addDiag(ctx, {
            severity: 'error',
            code: 'UNKNOWN_QUERY',
            line,
            path: `${nodePath}.query`,
            message: `Sparkline references unknown query "${query}".`,
            suggestion: findClosestMatch(query, available),
            available,
          });
        } else {
          const u = ensureQueryUsage(ctx, query);
          if (activeOverlayBind) u.overlayBinds.add(activeOverlayBind);
          else u.usedInTopLevel = true;
          if (match) u.usedWithMatch = true;
        }
        if (rowAliases.size > 0 && !match) {
          addDiag(ctx, {
            severity: 'warning',
            code: 'UNMATCHED_QUERY_IN_REPEAT',
            line,
            path: `${nodePath}.query`,
            message: `Query-backed sparkline "${query}" inside a repeat has no "match:", so every row renders all rows of "${query}". Add "match: { ... }" to partition per row.`,
          });
        }
      }

      let height: number | undefined;
      if (obj.height !== undefined) {
        if (typeof obj.height === 'number' && Number.isFinite(obj.height)) {
          if (obj.height < 16 || obj.height > 120) {
            addDiag(ctx, {
              severity: ctx.strict ? 'error' : 'warning',
              code: 'INVALID_HEIGHT',
              line,
              path: `${nodePath}.height`,
              message: `Sparkline "height" (${obj.height}) must be between 16 and 120 px.`,
            });
          }
          height = Math.max(16, Math.min(120, Math.round(obj.height)));
        } else {
          addDiag(ctx, {
            severity: ctx.strict ? 'error' : 'warning',
            code: 'INVALID_HEIGHT',
            line,
            path: `${nodePath}.height`,
            message: `Sparkline "height" must be a finite number (16..120 px).`,
          });
        }
      }

      let maxBarWidth: number | undefined;
      if (obj.maxBarWidth !== undefined) {
        if (typeof obj.maxBarWidth === 'number' && Number.isFinite(obj.maxBarWidth)) {
          if (obj.maxBarWidth < 2 || obj.maxBarWidth > 64) {
            addDiag(ctx, {
              severity: ctx.strict ? 'error' : 'warning',
              code: 'INVALID_MAX_BAR_WIDTH',
              line,
              path: `${nodePath}.maxBarWidth`,
              message: `Sparkline "maxBarWidth" (${obj.maxBarWidth}) must be between 2 and 64 px.`,
            });
          }
          maxBarWidth = Math.max(2, Math.min(64, obj.maxBarWidth));
        } else {
          addDiag(ctx, {
            severity: ctx.strict ? 'error' : 'warning',
            code: 'INVALID_MAX_BAR_WIDTH',
            line,
            path: `${nodePath}.maxBarWidth`,
            message: `Sparkline "maxBarWidth" must be a finite number (2..64 px).`,
          });
        }
      }

      let slots: number | undefined;
      if (obj.slots !== undefined) {
        if (typeof obj.slots === 'number' && Number.isInteger(obj.slots) && obj.slots >= 1 && obj.slots <= 500) {
          slots = obj.slots;
        } else {
          addDiag(ctx, {
            severity: ctx.strict ? 'error' : 'warning',
            code: 'INVALID_SLOTS',
            line,
            path: `${nodePath}.slots`,
            message: `Sparkline "slots" must be an integer between 1 and 500.`,
          });
        }
      }

      const clickAliases = new Set(rowAliases);
      clickAliases.add('row');
      return {
        ...base,
        kind: 'sparkline',
        type: sparkType,
        fromJson,
        query,
        match,
        valueField: typeof obj.valueField === 'string' && obj.valueField.trim() ? obj.valueField.trim() : undefined,
        labelField: typeof obj.labelField === 'string' && obj.labelField.trim() ? obj.labelField.trim() : undefined,
        toneField: typeof obj.toneField === 'string' && obj.toneField.trim() ? obj.toneField.trim() : undefined,
        format: parseFormat(ctx, obj.format, `${nodePath}.format`, line),
        tone: compileTemplateField(ctx, obj.tone, `${nodePath}.tone`, rowAliases, activeOverlayBind, line),
        nullLabel: typeof obj.nullLabel === 'string' ? obj.nullLabel : undefined,
        height,
        maxBarWidth,
        slots,
        onClick: compileActions(ctx, obj.onClick, `${nodePath}.onClick`, clickAliases, activeOverlayBind, line),
      };
    }

    case 'chart': {
      checkUnknownKeys(
        ctx,
        obj,
        [
          'id', 'when', 'active', 'width', 'grow',
          'query', 'match', 'type', 'x', 'y', 'series', 'color', 'colors',
          'title', 'subtitle', 'xLabel', 'yLabel', 'yFormat', 'yPrecision', 'yDomain',
          'curve', 'dateGaps', 'referenceLines', 'referenceBands', 'height', 'grid', 'framed',
          'onClick',
        ],
        nodePath,
        line
      );
      const match = compileMatch(ctx, obj.match, `${nodePath}.match`, rowAliases, activeOverlayBind, line);
      const config = compileChartConfig(ctx, obj, nodePath, activeOverlayBind, Boolean(match), line);
      const clickAliases = new Set(rowAliases);
      clickAliases.add('row');
      return {
        ...base,
        kind: 'chart',
        config,
        match,
        onClick: compileActions(ctx, obj.onClick, `${nodePath}.onClick`, clickAliases, activeOverlayBind, line),
      };
    }

    case 'table': {
      checkUnknownKeys(
        ctx,
        obj,
        [
          'id', 'when', 'active', 'width', 'grow',
          'query', 'match', 'title', 'subtitle', 'rightLabel', 'groupBy',
          'columns', 'search', 'pageSize', 'sortBy', 'sortDir', 'framed',
          'rowKey', 'onRowClick',
        ],
        nodePath,
        line
      );
      const match = compileMatch(ctx, obj.match, `${nodePath}.match`, rowAliases, activeOverlayBind, line);
      const config = compileTableConfig(ctx, obj, nodePath, activeOverlayBind, Boolean(match), line);
      const clickAliases = new Set(rowAliases);
      clickAliases.add('row');
      const rowActive = compileExprField(ctx, obj.active, `${nodePath}.active`, clickAliases, activeOverlayBind, { line });
      if (obj.active !== undefined) {
        for (let i = ctx.diagnostics.length - 1; i >= 0; i--) {
          if (ctx.diagnostics[i].path === `${nodePath}.active` && ctx.diagnostics[i].code === 'UNKNOWN_SCOPE_ROOT') {
            ctx.diagnostics.splice(i, 1);
          }
        }
      }
      return {
        ...base,
        active: rowActive,
        kind: 'table',
        config,
        match,
        rowKey: typeof obj.rowKey === 'string' && obj.rowKey.trim() ? obj.rowKey.trim() : undefined,
        onRowClick: compileActions(ctx, obj.onRowClick, `${nodePath}.onRowClick`, clickAliases, activeOverlayBind, line),
      };
    }

    case 'kpi': {
      checkUnknownKeys(ctx, obj, ['id', 'when', 'active', 'width', 'grow', 'items', 'variant'], nodePath, line);
      const variant =
        typeof obj.variant === 'string' && VALID_KPI_VARIANTS.has(obj.variant)
          ? (obj.variant as ReportKpiVariant)
          : undefined;
      const rawItems = Array.isArray(obj.items) ? obj.items : [];
      const items: ReportKpiItem[] = [];
      const literalItems: KpiLiteralItem[] = [];

      for (let i = 0; i < rawItems.length; i++) {
        const it = rawItems[i];
        if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
        const io = it as Record<string, unknown>;
        if (typeof io.query === 'string' && io.query.trim()) {
          checkUnknownKeys(
            ctx,
            io,
            [
              'query',
              'value',
              'label',
              'format',
              'precision',
              'delta',
              'deltaFormat',
              'deltaLabel',
              'invertDelta',
              'sparklineQuery',
              'sparklineX',
              'sparklineY',
            ],
            `${nodePath}.items[${i}]`,
            line
          );
          if (typeof io.value !== 'string' || !io.value.trim()) {
            addDiag(ctx, {
              severity: 'error',
              code: 'MISSING_REQUIRED_FIELD',
              line,
              path: `${nodePath}.items[${i}].value`,
              message: 'Query-backed KPI item requires "value" naming a SQL result column.',
            });
          }
          const q = io.query.trim();
          if (!ctx.sqlNames.has(q)) {
            const available = Array.from(ctx.sqlNames);
            addDiag(ctx, {
              severity: 'error',
              code: 'UNKNOWN_QUERY',
              line,
              path: `${nodePath}.items[${i}].query`,
              message: `KPI item references unknown query "${q}".`,
              suggestion: findClosestMatch(q, available),
              available,
            });
          } else {
            const u = ensureQueryUsage(ctx, q);
            if (activeOverlayBind) u.overlayBinds.add(activeOverlayBind);
            else u.usedInTopLevel = true;
          }
          if (typeof io.sparklineQuery === 'string' && io.sparklineQuery.trim()) {
            const sq = io.sparklineQuery.trim();
            if (!ctx.sqlNames.has(sq)) {
              const available = Array.from(ctx.sqlNames);
              addDiag(ctx, {
                severity: 'error',
                code: 'UNKNOWN_QUERY',
                line,
                path: `${nodePath}.items[${i}].sparklineQuery`,
                message: `KPI item sparklineQuery references unknown query "${sq}".`,
                suggestion: findClosestMatch(sq, available),
                available,
              });
            } else {
              const u = ensureQueryUsage(ctx, sq);
              if (activeOverlayBind) u.overlayBinds.add(activeOverlayBind);
              else u.usedInTopLevel = true;
            }
          }
          items.push({
            query: q,
            value: typeof io.value === 'string' ? io.value : '',
            label: typeof io.label === 'string' ? io.label : undefined,
            format: parseFormat(ctx, io.format, `${nodePath}.items[${i}].format`, line),
            precision: typeof io.precision === 'number' ? io.precision : undefined,
            delta: typeof io.delta === 'string' ? io.delta : undefined,
            deltaFormat: parseFormat(ctx, io.deltaFormat, `${nodePath}.items[${i}].deltaFormat`, line),
            deltaLabel: typeof io.deltaLabel === 'string' ? io.deltaLabel : undefined,
            invertDelta: io.invertDelta === true ? true : undefined,
            sparklineQuery: typeof io.sparklineQuery === 'string' ? io.sparklineQuery : undefined,
            sparklineX: typeof io.sparklineX === 'string' ? io.sparklineX : undefined,
            sparklineY: typeof io.sparklineY === 'string' ? io.sparklineY : undefined,
          });
        } else {
          const valTpl = compileTemplateField(ctx, io.value ?? '', `${nodePath}.items[${i}].value`, rowAliases, activeOverlayBind, line);
          literalItems.push({
            label: compileTemplateField(ctx, io.label, `${nodePath}.items[${i}].label`, rowAliases, activeOverlayBind, line),
            value: valTpl ?? { kind: 'literal', raw: '' },
            format: parseFormat(ctx, io.format, `${nodePath}.items[${i}].format`, line),
            precision: typeof io.precision === 'number' ? io.precision : undefined,
            delta: compileTemplateField(ctx, io.delta, `${nodePath}.items[${i}].delta`, rowAliases, activeOverlayBind, line),
            deltaFormat: parseFormat(ctx, io.deltaFormat, `${nodePath}.items[${i}].deltaFormat`, line),
            deltaLabel: typeof io.deltaLabel === 'string' ? io.deltaLabel : undefined,
            invertDelta: io.invertDelta === true ? true : undefined,
          });
        }
      }
      return {
        ...base,
        kind: 'kpi',
        items,
        literalItems: literalItems.length > 0 ? literalItems : undefined,
        variant,
      };
    }
  }
}

// ==================== TOP-LEVEL DOCUMENT COMPILER ====================

interface RawFenceBlock {
  kind: 'prose' | 'sql' | 'kpi' | 'chart' | 'table' | 'controls' | 'repeat' | 'overlay' | 'view';
  name?: string;
  content: string;
  line: number;
}

function scanFences(body: string, bodyStartLine: number): RawFenceBlock[] {
  const lines = body.split(/\r?\n/);
  const out: RawFenceBlock[] = [];
  let proseLines: string[] = [];
  let proseStartLine = bodyStartLine;

  const flushProse = () => {
    const joined = proseLines.join('\n');
    if (joined.trim()) {
      out.push({ kind: 'prose', content: joined, line: proseStartLine });
    }
    proseLines = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fenceMatch = line.match(/^(`{3,}|~{3,})\s*(\S+)?(?:\s+(.*))?$/);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const lang = (fenceMatch[2] ?? '').toLowerCase();
      const rest = (fenceMatch[3] ?? '').trim();

      const isKnownFence =
        lang === 'sql' ||
        lang === 'kpi' ||
        lang === 'chart' ||
        lang === 'table' ||
        V2_FENCE_KINDS.has(lang);

      if (isKnownFence && (lang !== 'sql' || (rest && VALID_IDENT.test(rest.split(/\s+/)[0])))) {
        const blockStartLine = bodyStartLine + i + 1;
        const fenceStartIdx = i;
        i += 1;
        const inner: string[] = [];
        const closeRe = new RegExp(`^${fence[0]}{${fence.length},}\\s*$`);
        while (i < lines.length && !closeRe.test(lines[i])) {
          inner.push(lines[i]);
          i += 1;
        }
        // Only treat properly closed fences as executable report blocks; unterminated fences stay prose
        if (i < lines.length) {
          flushProse();
          i += 1;
          out.push({
            kind: lang as RawFenceBlock['kind'],
            name: lang === 'sql' ? rest.split(/\s+/)[0] : undefined,
            content: inner.join('\n'),
            line: blockStartLine,
          });
          proseStartLine = bodyStartLine + i;
          continue;
        }
        // Unterminated fence: rewind and append verbatim as prose
        i = fenceStartIdx;
      } else {
        // Opaque non-report Markdown fence (e.g. ```markdown example): consume verbatim as prose so nested ```sql blocks never execute
        if (proseLines.length === 0) proseStartLine = bodyStartLine + i;
        proseLines.push(line);
        i += 1;
        const closeRe = new RegExp(`^${fence[0]}{${fence.length},}\\s*$`);
        while (i < lines.length) {
          proseLines.push(lines[i]);
          if (closeRe.test(lines[i])) {
            i += 1;
            break;
          }
          i += 1;
        }
        continue;
      }
    }

    if (proseLines.length === 0) proseStartLine = bodyStartLine + i;
    proseLines.push(line);
    i += 1;
  }
  flushProse();
  return out;
}

/**
 * Shared authoritative compiler used by BOTH the browser runtime and `pnpm report:check`.
 * Compiles v2 interactive reports strictly while maintaining 100% backwards compatibility
 * for legacy v1 reports.
 */
export function compileReport(rawMarkdown: string, defaultRepo?: string): CompiledReport {
  const sourceText = rawMarkdown ?? '';
  const diagnostics: CompilerDiagnostic[] = [];

  if (sourceText.length > MAX_REPORT_BYTES) {
    diagnostics.push({
      severity: 'error',
      code: 'REPORT_TOO_LARGE',
      path: 'document',
      message: `Report exceeds maximum size of ${Math.round(MAX_REPORT_BYTES / 1024)} KB.`,
    });
    return {
      reportVersion: 2,
      isCubicReport: true,
      isInteractive: false,
      layout: 'report',
      headings: [],
      sources: [],
      state: {},
      sqlQueries: [],
      nodes: [],
      overlays: [],
      queryDeps: {},
      diagnostics,
      legacyParsed: {
        isCubicReport: true,
        layout: 'report',
        headings: [],
        sources: [],
        sqlQueries: [],
        blocks: [],
        warnings: [],
      },
    };
  }

  const legacyParsed = parseReportMarkdown(sourceText, defaultRepo);

  let body = sourceText;
  let bodyStartLine = 1;
  let fmRaw: string | null = null;
  const fmMatch = sourceText.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (fmMatch) {
    fmRaw = fmMatch[1];
    body = sourceText.slice(fmMatch[0].length);
    bodyStartLine = fmMatch[0].split(/\r?\n/).length;
  }

  const rawFences = scanFences(body, bodyStartLine);
  const hasV2Fence = rawFences.some((f) => V2_FENCE_KINDS.has(f.kind));

  // Parse frontmatter strictly first; fall back to legacy parsed values only if v1
  let fmObj: Record<string, unknown> | null = null;
  let declaredReportVersion: 1 | 2 | undefined;
  let hasStateSection = false;
  let fmStrictErrors: { message: string; code: string; line?: number }[] = [];

  if (fmRaw !== null) {
    const parsedFm = parseStrictYaml(fmRaw, 2);
    if (parsedFm.errors.length === 0 && parsedFm.value && typeof parsedFm.value === 'object' && !Array.isArray(parsedFm.value)) {
      fmObj = parsedFm.value as Record<string, unknown>;
      if (fmObj.reportVersion === 2 || fmObj.reportVersion === '2') declaredReportVersion = 2;
      if (fmObj.state && typeof fmObj.state === 'object' && !Array.isArray(fmObj.state)) {
        hasStateSection = true;
      }
    } else {
      fmStrictErrors = parsedFm.errors;
    }
  }

  const isV2 = declaredReportVersion === 2 || hasStateSection || hasV2Fence;
  const reportVersion: 1 | 2 = isV2 ? 2 : 1;

  if (fmStrictErrors.length > 0) {
    for (const e of fmStrictErrors) {
      diagnostics.push({
        severity: isV2 ? 'error' : 'warning',
        code: e.code,
        line: e.line,
        path: 'frontmatter',
        message: isV2
          ? `Frontmatter YAML error: ${e.message}`
          : `Frontmatter YAML warning (parsed via legacy fallback): ${e.message}`,
      });
    }
  }

  // Extract frontmatter metadata, sources, and typed state
  let title = legacyParsed.title;
  let description = legacyParsed.description;
  let layout: ReportLayoutMode = legacyParsed.layout;
  const sources: ReportSourceSpec[] = [...legacyParsed.sources];
  const state: Record<string, StateVarSpec> = {};
  const usedUrlAliases = new Set<string>();

  if (fmObj) {
    if (typeof fmObj.title === 'string') title = fmObj.title;
    if (typeof fmObj.description === 'string') description = fmObj.description;
    if (typeof fmObj.layout === 'string') {
      const l = fmObj.layout.trim().toLowerCase();
      if (l === 'dashboard' || l === 'report') layout = l;
    }

    if (isV2) {
      const allowedFm = ['reportVersion', 'title', 'description', 'layout', 'sources', 'state'];
      for (const k of Object.keys(fmObj)) {
        if (!allowedFm.includes(k)) {
          diagnostics.push({
            severity: 'error',
            code: 'UNKNOWN_FRONTMATTER_KEY',
            line: 2,
            path: `frontmatter.${k}`,
            message: `Unknown frontmatter property "${k}".`,
            suggestion: findClosestMatch(k, allowedFm),
            available: allowedFm,
          });
        }
      }
    }

    // Parse sources cleanly from strict YAML if present (handles multiline & inline objects reliably)
    if (fmObj.sources && typeof fmObj.sources === 'object' && !Array.isArray(fmObj.sources)) {
      sources.length = 0;
      for (const [tableName, rawSpec] of Object.entries(fmObj.sources as Record<string, unknown>)) {
        if (!VALID_IDENT.test(tableName)) {
          diagnostics.push({
            severity: 'error',
            code: 'INVALID_SOURCE_NAME',
            path: `frontmatter.sources.${tableName}`,
            message: `Source name "${tableName}" must be a valid SQL identifier.`,
          });
          continue;
        }
        if (!rawSpec || typeof rawSpec !== 'object' || Array.isArray(rawSpec)) continue;
        const s = rawSpec as Record<string, unknown>;
        const path = typeof s.path === 'string' ? s.path.trim() : '';
        if (!path) {
          diagnostics.push({
            severity: 'error',
            code: 'MISSING_SOURCE_PATH',
            path: `frontmatter.sources.${tableName}.path`,
            message: `Source "${tableName}" requires a "path" field.`,
          });
          continue;
        }
        const repo = typeof s.repo === 'string' && s.repo.trim() ? s.repo.trim() : defaultRepo;
        const rawFmt = typeof s.format === 'string' ? s.format.toLowerCase() : undefined;
        const format: ReportSourceFormat | undefined =
          rawFmt === 'json' || rawFmt === 'jsonl' || rawFmt === 'ndjson' || rawFmt === 'csv'
            ? rawFmt
            : undefined;
        let columns: ReportSourceColumnSchema[] | undefined;
        if (Array.isArray(s.columns)) {
          columns = [];
          for (const col of s.columns) {
            if (typeof col === 'string' && col.trim()) {
              columns.push({ name: col.trim() });
            } else if (col && typeof col === 'object' && !Array.isArray(col)) {
              const co = col as Record<string, unknown>;
              const colName = typeof co.name === 'string' ? co.name.trim() : '';
              const rawColType = typeof co.type === 'string' ? co.type.toUpperCase() : undefined;
              const colType =
                rawColType === 'INTEGER' || rawColType === 'REAL' || rawColType === 'TEXT'
                  ? rawColType
                  : undefined;
              if (colName) columns.push({ name: colName, type: colType });
            }
          }
        } else if (s.columns && typeof s.columns === 'object') {
          columns = [];
          for (const [colName, rawType] of Object.entries(s.columns as Record<string, unknown>)) {
            const trimmed = colName.trim();
            if (!trimmed) continue;
            const upper = typeof rawType === 'string' ? rawType.trim().toUpperCase() : undefined;
            const colType =
              upper === 'INTEGER' || upper === 'INT'
                ? 'INTEGER'
                : upper === 'REAL' || upper === 'FLOAT' || upper === 'NUMBER'
                  ? 'REAL'
                  : upper === 'TEXT' || upper === 'STRING'
                    ? 'TEXT'
                    : undefined;
            columns.push({ name: trimmed, type: colType });
          }
        }
        sources.push({
          name: tableName,
          repo,
          path,
          ref: typeof s.ref === 'string' && s.ref.trim() ? s.ref.trim() : undefined,
          format,
          pathKey: typeof s.pathKey === 'string' && s.pathKey.trim() ? s.pathKey.trim() : undefined,
          limit: typeof s.limit === 'number' ? Math.max(1, Math.min(200, Math.floor(s.limit))) : undefined,
          columns: columns && columns.length > 0 ? columns : undefined,
        });
      }
    }

    // Parse explicit typed `state:` declarations
    if (fmObj.state && typeof fmObj.state === 'object' && !Array.isArray(fmObj.state)) {
      for (const [varName, rawVar] of Object.entries(fmObj.state as Record<string, unknown>)) {
        const path = `frontmatter.state.${varName}`;
        if (!VALID_IDENT.test(varName)) {
          diagnostics.push({
            severity: 'error',
            code: 'INVALID_STATE_NAME',
            path,
            message: `State variable name "${varName}" must be a valid identifier.`,
          });
          continue;
        }
        if (varName === 'row' || varName === 'state' || varName === 'queries') {
          diagnostics.push({
            severity: 'error',
            code: 'RESERVED_STATE_NAME',
            path,
            message: `State variable name "${varName}" is reserved.`,
          });
          continue;
        }

        let specObj: Record<string, unknown>;
        if (rawVar && typeof rawVar === 'object' && !Array.isArray(rawVar)) {
          specObj = rawVar as Record<string, unknown>;
        } else {
          specObj = { default: rawVar };
        }

        const allowedStateKeys = ['type', 'default', 'url', 'enum', 'min', 'max', 'maxLength', 'maxItems'];
        for (const k of Object.keys(specObj)) {
          if (!allowedStateKeys.includes(k)) {
            diagnostics.push({
              severity: 'error',
              code: 'UNKNOWN_PROPERTY',
              path: `${path}.${k}`,
              message: `Unknown state property "${k}".`,
              suggestion: findClosestMatch(k, allowedStateKeys),
              available: allowedStateKeys,
            });
          }
        }

        const hasDefault = Object.prototype.hasOwnProperty.call(specObj, 'default');
        const rawDefault = hasDefault ? specObj.default : null;
        let type: StateVarType | null = null;
        if (typeof specObj.type === 'string') {
          const t = specObj.type.trim();
          if (VALID_STATE_TYPE_SET.has(t)) {
            type = t as StateVarType;
          } else {
            diagnostics.push({
              severity: 'error',
              code: 'INVALID_STATE_TYPE',
              path: `${path}.type`,
              message: `Unknown state type "${t}".`,
              suggestion: findClosestMatch(t, VALID_STATE_TYPES),
              available: [...VALID_STATE_TYPES],
            });
            continue;
          }
        } else {
          type = inferStateType(rawDefault);
          if (!type) {
            diagnostics.push({
              severity: 'error',
              code: 'MISSING_STATE_TYPE',
              path: `${path}.type`,
              message: `State "${varName}" has an ambiguous default (${JSON.stringify(rawDefault)}). Add an explicit type (e.g. type: "string?" or type: "string[]").`,
              available: [...VALID_STATE_TYPES],
            });
            continue;
          }
        }

        let urlAlias: string | undefined;
        if (specObj.url === true) {
          urlAlias = varName;
        } else if (typeof specObj.url === 'string' && specObj.url.trim()) {
          urlAlias = specObj.url.trim();
        }
        if (urlAlias) {
          if (!VALID_IDENT.test(urlAlias) || RESERVED_URL_KEYS.has(urlAlias)) {
            diagnostics.push({
              severity: 'error',
              code: 'INVALID_URL_ALIAS',
              path: `${path}.url`,
              message: `Invalid URL parameter alias "${urlAlias}".`,
            });
            urlAlias = undefined;
          } else if (usedUrlAliases.has(urlAlias)) {
            diagnostics.push({
              severity: 'error',
              code: 'DUPLICATE_URL_ALIAS',
              path: `${path}.url`,
              message: `Duplicate URL alias "${urlAlias}" across state variables.`,
            });
          } else {
            usedUrlAliases.add(urlAlias);
          }
        }

        const spec: StateVarSpec = {
          name: varName,
          type,
          default: null,
          url: urlAlias,
          enum: Array.isArray(specObj.enum)
            ? (specObj.enum as (string | number | boolean | null)[])
            : undefined,
          min: typeof specObj.min === 'number' ? specObj.min : undefined,
          max: typeof specObj.max === 'number' ? specObj.max : undefined,
          maxLength: typeof specObj.maxLength === 'number' ? specObj.maxLength : undefined,
          maxItems: typeof specObj.maxItems === 'number' ? specObj.maxItems : undefined,
        };

        const checkDef = validateValueForStateSpec(spec, rawDefault);
        if (!checkDef.valid) {
          diagnostics.push({
            severity: 'error',
            code: 'INVALID_STATE_DEFAULT',
            path: `${path}.default`,
            message: checkDef.error ?? `Invalid default for state "${varName}".`,
          });
          continue;
        }
        spec.default = checkDef.value!;
        state[varName] = spec;
      }
    }
  }

  // Pass 1: Collect & analyze all SQL blocks first so every node can validate query names
  const sqlQueries: CompiledSqlQuery[] = [];
  const sqlNames = new Set<string>();

  for (const f of rawFences) {
    if (f.kind !== 'sql' || !f.name) continue;
    const sqlText = f.content.trim();
    if (RESERVED_PROTO_NAMES.has(f.name)) {
      diagnostics.push({
        severity: 'error',
        code: 'RESERVED_IDENTIFIER',
        line: f.line,
        path: `sql.${f.name}`,
        message: `SQL query name "${f.name}" is reserved and cannot be used.`,
      });
      continue;
    }
    if (sqlNames.has(f.name)) {
      diagnostics.push({
        severity: isV2 ? 'error' : 'warning',
        code: 'DUPLICATE_SQL_QUERY',
        line: f.line,
        path: `sql.${f.name}`,
        message: `Duplicate SQL query name "${f.name}".`,
      });
    }
    sqlNames.add(f.name);

    const roErr = validateReadOnlySingleStatement(sqlText);
    if (roErr) {
      diagnostics.push({
        severity: 'error',
        code: 'SQL_FORBIDDEN',
        line: f.line,
        path: `sql.${f.name}`,
        message: roErr,
      });
    }

    const analysis = analyzeSqlQuery(sqlText, isV2 ? state : undefined);
    for (const iss of analysis.issues) {
      diagnostics.push({
        severity: iss.severity,
        code: iss.code,
        line: f.line + iss.line - 1,
        column: iss.column,
        path: `sql.${f.name}`,
        message: iss.message,
        suggestion: iss.suggestion,
      });
    }

    sqlQueries.push({
      name: f.name,
      sql: sqlText,
      line: f.line,
      params: analysis.uniqueParamNames,
    });
  }

  // Pass 2: Compile all visual / layout / interactive blocks into unified ReportNode[]
  const ctx: CompileContext = {
    strict: isV2,
    diagnostics,
    state,
    sqlNames,
    nodeCount: 0,
    idCounter: 0,
    overlays: [],
    usedStateVars: new Set(sqlQueries.flatMap((q) => q.params)),
    queryUsage: new Map(),
  };

  const nodes: ReportNode[] = [];
  const headings: ReportHeading[] = [];
  const emptyAliases = new Set<string>();

  // 100% v0.3.0 backwards compatibility: for pure v1 reports (no reportVersion: 2, no state:, no v2 fences),
  // translate `legacyParsed.blocks` directly in exact document order so legacy `span`, `width: 50%`,
  // single-object `kpi`, and numeric referenceLines preserve identical behavior!
  if (!isV2) {
    for (const b of legacyParsed.blocks) {
      if (b.kind === 'markdown') {
        nodes.push({
          id: `prose-${++ctx.idCounter}`,
          kind: 'prose',
          markdown: b.content,
          interpolate: false,
        });
      } else if (b.kind === 'kpi') {
        for (const it of b.items) {
          if (ctx.sqlNames.has(it.query)) ensureQueryUsage(ctx, it.query).usedInTopLevel = true;
          if (it.sparklineQuery && ctx.sqlNames.has(it.sparklineQuery)) {
            ensureQueryUsage(ctx, it.sparklineQuery).usedInTopLevel = true;
          }
        }
        nodes.push({
          id: `kpi-${++ctx.idCounter}`,
          kind: 'kpi',
          items: b.items,
          variant: b.variant,
          parseError: b.parseError,
        });
      } else if (b.kind === 'chart') {
        if (b.config?.query && ctx.sqlNames.has(b.config.query)) {
          ensureQueryUsage(ctx, b.config.query).usedInTopLevel = true;
        }
        nodes.push({
          id: `chart-${++ctx.idCounter}`,
          kind: 'chart',
          config: b.config,
          width: b.config?.width,
          parseError: b.parseError,
        });
      } else if (b.kind === 'table') {
        if (b.config?.query && ctx.sqlNames.has(b.config.query)) {
          ensureQueryUsage(ctx, b.config.query).usedInTopLevel = true;
        }
        nodes.push({
          id: `table-${++ctx.idCounter}`,
          kind: 'table',
          config: b.config,
          width: b.config?.width,
          parseError: b.parseError,
        });
      }
    }
    headings.push(...legacyParsed.headings);
  } else for (const f of rawFences) {
    if (f.kind === 'sql') continue;

    if (f.kind === 'prose') {
      // Extract H2/H3 headings for report outline
      for (const ln of f.content.split(/\r?\n/)) {
        const hm = ln.match(/^(#{2,3})\s+(.+?)\s*#*$/);
        if (hm) {
          const text = hm[2].replace(/[`*_~[\]]/g, '').trim();
          if (text) {
            headings.push({
              id: slugifyHeading(text),
              text,
              level: hm[1].length as 2 | 3,
            });
          }
        }
      }

      // In v2, validate any `{{ ... }}` expressions inside prose (outside inline code spans)
      if (isV2 && f.content.includes('{{')) {
        const strippedCode = f.content.replace(/`[^`]*`/g, '');
        if (strippedCode.includes('{{')) {
          compileTemplateField(ctx, strippedCode, `prose@${f.line}`, emptyAliases, null, f.line);
        }
      }

      nodes.push({
        id: `prose-${++ctx.idCounter}`,
        kind: 'prose',
        line: f.line,
        markdown: f.content,
        interpolate: isV2,
      });
      continue;
    }

    const parsedYaml = parseStrictYaml(f.content, f.line);
    if (parsedYaml.errors.length > 0) {
      if (!isV2 && (f.kind === 'chart' || f.kind === 'table' || f.kind === 'kpi')) {
        // v1 backwards-compat: fall back to legacy parsed block with a warning
        for (const e of parsedYaml.errors) {
          diagnostics.push({
            severity: 'warning',
            code: e.code,
            line: e.line,
            path: `${f.kind}@${f.line}`,
            message: `Legacy block YAML warning: ${e.message}`,
          });
        }
        const matchLegacy = legacyParsed.blocks.find((b) => b.kind === f.kind);
        if (matchLegacy && matchLegacy.kind === 'chart') {
          nodes.push({ id: `chart-${++ctx.idCounter}`, kind: 'chart', line: f.line, config: matchLegacy.config, parseError: matchLegacy.parseError });
        } else if (matchLegacy && matchLegacy.kind === 'table') {
          nodes.push({ id: `table-${++ctx.idCounter}`, kind: 'table', line: f.line, config: matchLegacy.config, parseError: matchLegacy.parseError });
        } else if (matchLegacy && matchLegacy.kind === 'kpi') {
          nodes.push({ id: `kpi-${++ctx.idCounter}`, kind: 'kpi', line: f.line, items: matchLegacy.items, variant: matchLegacy.variant, parseError: matchLegacy.parseError });
        }
        continue;
      }

      for (const e of parsedYaml.errors) {
        diagnostics.push({
          severity: 'error',
          code: e.code,
          line: e.line,
          path: `${f.kind}@${f.line}`,
          message: e.message,
        });
      }
      continue;
    }

    const val = parsedYaml.value;
    if (f.kind === 'controls') {
      if (!Array.isArray(val)) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_CONTROLS_BLOCK',
          line: f.line,
          path: `controls@${f.line}`,
          message: 'A ```controls block must be a YAML list of controls (e.g. - select: { bind: model, ... }).',
        });
        continue;
      }
      const rowNode = compileNode(
        ctx,
        { row: { gap: 'sm', align: 'center', wrap: true, children: val } },
        `controls@${f.line}`,
        0,
        emptyAliases,
        null,
        f.line
      );
      if (rowNode) nodes.push(rowNode);
      continue;
    }

    if (f.kind === 'view') {
      const node = compileNode(ctx, val, `view@${f.line}`, 0, emptyAliases, null, f.line);
      if (node) nodes.push(node);
      continue;
    }

    // Top-level `chart`, `table`, `kpi`, `repeat`, `overlay` fences wrap seamlessly into name-as-key nodes
    const wrapped = { [f.kind]: val };
    const compiled = compileNode(ctx, wrapped, `${f.kind}@${f.line}`, 0, emptyAliases, null, f.line);
    if (compiled) {
      // Top-level overlays are stored in `overlays` (rendered via portal stack, not inline in document flow)
      if (compiled.kind !== 'overlay') {
        nodes.push(compiled);
      }
    }
  }

  // Pass 3: Build query dependency & laziness map + check unused state/queries
  const queryDeps: Record<string, QueryDependencyInfo> = {};
  for (const q of sqlQueries) {
    const u = ctx.queryUsage.get(q.name);
    const usedInTopLevel = u?.usedInTopLevel ?? false;
    const usedInGuards = u?.usedInGuards ?? false;
    const overlayBinds = u ? Array.from(u.overlayBinds) : [];
    const usedWithMatch = u?.usedWithMatch ?? false;
    const lazy = !usedInTopLevel && !usedInGuards && overlayBinds.length > 0;
    queryDeps[q.name] = {
      name: q.name,
      params: q.params,
      usedInTopLevel,
      usedInGuards,
      overlayBinds,
      usedWithMatch,
      lazy,
    };
    if (isV2 && !usedInTopLevel && !usedInGuards && overlayBinds.length === 0) {
      diagnostics.push({
        severity: 'warning',
        code: 'UNUSED_QUERY',
        line: q.line,
        path: `sql.${q.name}`,
        message: `SQL query "${q.name}" is declared but never referenced by any component or expression.`,
      });
    }
  }

  if (isV2) {
    for (const [varName, spec] of Object.entries(state)) {
      if (!ctx.usedStateVars.has(varName)) {
        diagnostics.push({
          severity: 'warning',
          code: 'UNUSED_STATE_VAR',
          line: spec.line,
          path: `frontmatter.state.${varName}`,
          message: `State variable "${varName}" is declared but never bound or referenced.`,
        });
      }
    }
  }

  const isInteractive =
    isV2 ||
    Object.keys(state).length > 0 ||
    ctx.overlays.length > 0 ||
    nodes.some((n) => n.kind === 'repeat' || n.kind === 'row' || n.kind === 'stack' || n.kind === 'grid');

  const isCubicReport =
    legacyParsed.isCubicReport ||
    isInteractive ||
    sources.length > 0 ||
    sqlQueries.length > 0;

  return {
    reportVersion,
    isCubicReport,
    isInteractive,
    title,
    description,
    layout,
    headings,
    sources,
    state,
    sqlQueries,
    nodes,
    overlays: ctx.overlays,
    queryDeps,
    diagnostics,
    legacyParsed,
  };
}
