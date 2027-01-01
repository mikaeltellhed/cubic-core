import type {
  ParsedReport,
  ReportBlockWidth,
  ReportChartConfig,
  ReportHeading,
  ReportKpiItem,
  ReportKpiVariant,
  ReportLayoutMode,
  ReportSourceSpec,
  ReportTableConfig,
  ReportValueFormat,
} from './parser';
import type { ParsedExpression, ParsedTemplate } from './expr';
import { VALID_VALUE_FORMATS } from './expr';

export type StateVarType =
  | 'string'
  | 'string?'
  | 'number'
  | 'number?'
  | 'boolean'
  | 'boolean?'
  | 'string[]'
  | 'number[]'
  | 'date_range';

export interface DateRangeValue {
  start: string | null;
  end: string | null;
}

export type StateValue =
  | string
  | number
  | boolean
  | null
  | string[]
  | number[]
  | DateRangeValue;

export interface StateVarSpec {
  name: string;
  type: StateVarType;
  default: StateValue;
  /** Optional URL query-param name (`true` uses `name`, string uses custom alias; serialized as `?r.<alias>=...`) */
  url?: string;
  enum?: (string | number | boolean | null)[];
  min?: number;
  max?: number;
  maxLength?: number;
  maxItems?: number;
  line?: number;
}

export type StateAction =
  | { kind: 'set'; values: Record<string, ParsedExpression> }
  | { kind: 'toggle'; values: Record<string, ParsedExpression> }
  | { kind: 'reset'; targets: 'all' | string[] };

export type SemanticTone = 'default' | 'muted' | 'info' | 'success' | 'warning' | 'danger';
export type LayoutGap = 'none' | 'xs' | 'sm' | 'md' | 'lg';
export type OverlayPresentation = 'modal' | 'drawer' | 'popover';
export type OverlaySize = 'sm' | 'md' | 'lg' | 'xl';

export interface SelectOptionSpec {
  label: string;
  value: string | number | boolean | null;
}

export interface ReportNodeBase {
  id: string;
  line?: number;
  when?: ParsedExpression;
  active?: ParsedExpression;
  width?: ReportBlockWidth | number | string;
  grow?: number;
}

export interface ProseNode extends ReportNodeBase {
  kind: 'prose';
  markdown: string;
  /** Whether post-parse `{{ ... }}` text-node interpolation is active (v2 reports) */
  interpolate: boolean;
}

export interface RowNode extends ReportNodeBase {
  kind: 'row';
  gap?: LayoutGap;
  justify?: 'start' | 'between' | 'end' | 'center';
  align?: 'start' | 'center' | 'end' | 'stretch';
  wrap?: boolean;
  children: ReportNode[];
}

export interface StackNode extends ReportNodeBase {
  kind: 'stack';
  gap?: LayoutGap;
  align?: 'start' | 'center' | 'end' | 'stretch';
  framed?: boolean;
  divided?: boolean;
  tone?: SemanticTone;
  onClick?: StateAction[];
  children: ReportNode[];
}

export interface GridNode extends ReportNodeBase {
  kind: 'grid';
  columns: 1 | 2 | 3 | 4;
  gap?: LayoutGap;
  children: ReportNode[];
}

export interface DetailsNode extends ReportNodeBase {
  kind: 'details';
  label: ParsedTemplate;
  defaultOpen?: boolean;
  children: ReportNode[];
}

export interface RepeatNode extends ReportNodeBase {
  kind: 'repeat';
  query?: string;
  match?: Record<string, ParsedExpression>;
  fromJson?: ParsedExpression;
  as?: string;
  rowKey?: string;
  layout: 'list' | 'grid';
  columns?: 2 | 3 | 4;
  gap?: LayoutGap;
  divided?: boolean;
  pageSize?: number;
  emptyText?: string;
  onClick?: StateAction[];
  href?: ParsedTemplate;
  item: ReportNode;
}

export interface OverlayNode extends ReportNodeBase {
  kind: 'overlay';
  presentation: OverlayPresentation;
  bind: string;
  size: OverlaySize;
  title?: ParsedTemplate;
  subtitle?: ParsedTemplate;
  children: ReportNode[];
}

export interface SelectNode extends ReportNodeBase {
  kind: 'select';
  bind: string;
  as: 'dropdown' | 'segmented';
  label?: string;
  placeholder?: string;
  options?: SelectOptionSpec[];
  optionsQuery?: string;
  labelField?: string;
  valueField?: string;
  clearable?: boolean;
}

export interface SearchNode extends ReportNodeBase {
  kind: 'search';
  bind: string;
  label?: string;
  placeholder?: string;
  debounce?: number;
}

export interface ToggleNode extends ReportNodeBase {
  kind: 'toggle';
  bind: string;
  label: string;
}

export interface DateRangeNode extends ReportNodeBase {
  kind: 'date_range';
  /** Single `date_range` state var or `[fromVar, toVar]` pair of scalar string? vars */
  bind: string | [string, string];
  label?: string;
}

export interface ButtonNode extends ReportNodeBase {
  kind: 'button';
  label: ParsedTemplate;
  variant: 'primary' | 'subtle' | 'ghost';
  onClick?: StateAction[];
  href?: ParsedTemplate;
}

export interface TextNode extends ReportNodeBase {
  kind: 'text';
  value: ParsedTemplate;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  weight?: 'normal' | 'medium' | 'semibold';
  tone?: SemanticTone;
  mono?: boolean;
  block?: boolean;
  maxHeight?: number;
  href?: ParsedTemplate;
}

export interface MarkdownDisplayNode extends ReportNodeBase {
  kind: 'markdown';
  value: ParsedTemplate;
}

export interface BadgeNode extends ReportNodeBase {
  kind: 'badge';
  value: ParsedTemplate;
  tone?: ParsedTemplate;
}

export interface ProgressNode extends ReportNodeBase {
  kind: 'progress';
  value: ParsedTemplate;
  max?: number;
  format?: ReportValueFormat;
  tone?: ParsedTemplate;
  label?: ParsedTemplate;
}

export interface SparklineNode extends ReportNodeBase {
  kind: 'sparkline';
  fromJson: ParsedExpression;
  format?: ReportValueFormat;
  tone?: ParsedTemplate;
  nullLabel?: string;
}

export interface ChartNode extends ReportNodeBase {
  kind: 'chart';
  config: ReportChartConfig | null;
  match?: Record<string, ParsedExpression>;
  onClick?: StateAction[];
  parseError?: string;
}

export interface TableNode extends ReportNodeBase {
  kind: 'table';
  config: ReportTableConfig | null;
  match?: Record<string, ParsedExpression>;
  onRowClick?: StateAction[];
  rowKey?: string;
  parseError?: string;
}

export interface KpiLiteralItem {
  label?: ParsedTemplate;
  value: ParsedTemplate;
  format?: ReportValueFormat;
  precision?: number;
  delta?: ParsedTemplate;
  deltaFormat?: ReportValueFormat;
  deltaLabel?: string;
  invertDelta?: boolean;
}

export interface KpiNode extends ReportNodeBase {
  kind: 'kpi';
  items: ReportKpiItem[];
  literalItems?: KpiLiteralItem[];
  variant?: ReportKpiVariant;
  parseError?: string;
}

export type ReportNode =
  | ProseNode
  | RowNode
  | StackNode
  | GridNode
  | DetailsNode
  | RepeatNode
  | OverlayNode
  | SelectNode
  | SearchNode
  | ToggleNode
  | DateRangeNode
  | ButtonNode
  | TextNode
  | MarkdownDisplayNode
  | BadgeNode
  | ProgressNode
  | SparklineNode
  | ChartNode
  | TableNode
  | KpiNode;

export interface CompiledSqlQuery {
  name: string;
  sql: string;
  line: number;
  params: string[];
}

export interface QueryDependencyInfo {
  name: string;
  params: string[];
  usedInTopLevel: boolean;
  usedInGuards: boolean;
  overlayBinds: string[];
  usedWithMatch: boolean;
  lazy: boolean;
}

export interface CompilerDiagnostic {
  severity: 'error' | 'warning';
  code: string;
  line?: number;
  column?: number;
  path: string;
  message: string;
  suggestion?: string;
  available?: string[];
}

export interface CompiledReport {
  reportVersion: 1 | 2;
  isCubicReport: boolean;
  isInteractive: boolean;
  title?: string;
  description?: string;
  layout: ReportLayoutMode;
  headings: ReportHeading[];
  sources: ReportSourceSpec[];
  state: Record<string, StateVarSpec>;
  sqlQueries: CompiledSqlQuery[];
  nodes: ReportNode[];
  overlays: OverlayNode[];
  queryDeps: Record<string, QueryDependencyInfo>;
  diagnostics: CompilerDiagnostic[];
  /** Legacy parsed structure kept for 100% v1 fallback compatibility */
  legacyParsed: ParsedReport;
}

export const NODE_KINDS = [
  'row',
  'stack',
  'grid',
  'details',
  'repeat',
  'overlay',
  'select',
  'search',
  'toggle',
  'date_range',
  'button',
  'text',
  'markdown',
  'badge',
  'progress',
  'sparkline',
  'chart',
  'table',
  'kpi',
] as const;

export const VALID_STATE_TYPES: readonly StateVarType[] = [
  'string',
  'string?',
  'number',
  'number?',
  'boolean',
  'boolean?',
  'string[]',
  'number[]',
  'date_range',
] as const;

/**
 * Authoritative machine-readable schema & concise syntax reference emitted by
 * `pnpm report:check --schema` so coding agents always target the exact compiler grammar.
 */
export function getReportSchemaDoc(): Record<string, unknown> {
  return {
    version: 2,
    mentalModel: 'Declare state. Query data. Compose views. Change state.',
    frontmatter: {
      reportVersion: '2 (optional; auto-enabled when state or v2 blocks are present)',
      title: 'string',
      description: 'string',
      layout: ['report', 'dashboard'],
      state: {
        description:
          'Map of page-level reactive variables. Required `type` whenever default is null or [].',
        types: VALID_STATE_TYPES,
        fields: ['type', 'default', 'url (true | alias)', 'enum', 'min', 'max', 'maxLength', 'maxItems'],
      },
      sources: {
        description: 'Map of SQLite table name -> GitHub data source spec.',
        fields: ['repo', 'path', 'ref', 'format', 'pathKey', 'limit', 'columns'],
      },
    },
    sql: {
      syntax: 'Pure standard SQLite SELECT/WITH/EXPLAIN with native $param bindings.',
      lists: 'Bound as JSON text; query with `col IN (SELECT value FROM json_each($list))` and `json_array_length($list) = 0`.',
      dateRange: 'Bind `[from, to]` scalar variables or use `json_extract($dates, "$.start")`.',
      smallMultiples: 'Run one partitioned query and slice per repeat item with `match: { col: row.col }`.',
      forbidden: ['Dotted params ($row.x)', 'ORDER BY $param', 'Undeclared $param', 'Write/DDL/PRAGMA'],
    },
    expressions: {
      scopes: ['state.<var>', 'row.<col> (or <asAlias>.<col>)', 'queries.<name>.first.<col> | .count | .loading | .truncated'],
      operators: ['?:', '??', '||', '&&', '!', '==', '!=', '<', '<=', '>', '>=', 'in (array-only)', '.length'],
      formats: VALID_VALUE_FORMATS,
      yamlRule: 'Always quote strings starting with {{ or ! in YAML (e.g. value: "{{row.x}}", when: "!state.flag").',
    },
    actions: {
      description: 'Pure atomic state operations (all expressions evaluated against snapshot, committed once).',
      ops: {
        set: '{ varName: expr }',
        toggle: '{ varName: expr } (list membership toggle for arrays; set/reset for scalars)',
        reset: '"all" | ["var1", "var2"]',
      },
    },
    fences: ['sql <name>', 'controls', 'repeat', 'overlay', 'view', 'chart', 'table', 'kpi'],
    nodes: {
      layout: {
        row: ['children', 'gap', 'justify', 'align', 'wrap', 'when', 'width', 'grow'],
        stack: ['children', 'gap', 'align', 'framed', 'divided', 'tone', 'onClick', 'when', 'active', 'width', 'grow'],
        grid: ['columns (1..4)', 'gap', 'children', 'when'],
        details: ['label', 'defaultOpen', 'children', 'when'],
        repeat: ['query | fromJson', 'match', 'as', 'rowKey', 'layout (list|grid)', 'columns', 'gap', 'divided', 'pageSize', 'emptyText', 'onClick', 'active', 'href', 'item', 'when'],
      },
      overlay: {
        overlay: ['presentation (modal|drawer|popover)', 'bind', 'size (sm|md|lg|xl)', 'title', 'subtitle', 'children'],
      },
      controls: {
        select: ['bind', 'as (dropdown|segmented)', 'label', 'placeholder', 'options', 'optionsQuery', 'labelField', 'valueField', 'clearable', 'when'],
        search: ['bind', 'label', 'placeholder', 'debounce', 'when'],
        toggle: ['bind', 'label', 'when'],
        date_range: ['bind (var | [from, to])', 'label', 'when'],
        button: ['label', 'variant (primary|subtle|ghost)', 'active', 'onClick', 'href', 'when'],
      },
      display: {
        text: ['value (or string shorthand)', 'size', 'weight', 'tone', 'mono', 'block', 'maxHeight', 'href', 'when'],
        markdown: ['value (or string shorthand)', 'when'],
        badge: ['value (or string shorthand)', 'tone', 'when'],
        progress: ['value', 'max', 'format', 'tone', 'label', 'width', 'when'],
        sparkline: ['fromJson', 'format', 'tone', 'nullLabel', 'width', 'when'],
        chart: ['query', 'match', 'type', 'x', 'y', 'series', 'colors', 'title', 'yFormat', 'curve', 'dateGaps', 'referenceLines', 'referenceBands', 'onClick', 'active', 'when'],
        table: ['query', 'match', 'title', 'groupBy', 'columns', 'search', 'pageSize', 'sortBy', 'sortDir', 'rowKey', 'onRowClick', 'active', 'when'],
        kpi: ['items (query-backed or literal)', 'variant (frameless|cards|minimal)', 'when'],
      },
    },
  };
}
