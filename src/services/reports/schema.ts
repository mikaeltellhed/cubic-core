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
export type NodeRevealMode = 'always' | 'hover';

/**
 * Curated kebab-case icon registry backed by `lucide-react`.
 * Literal-only at compile time so agents never hallucinate unknown icon names.
 */
export const REPORT_ICON_NAMES = [
  'chart-line',
  'bar-chart',
  'trending-up',
  'trending-down',
  'activity',
  'git-compare',
  'layers',
  'sparkles',
  'table',
  'eye',
  'external-link',
  'arrow-up-right',
  'chevron-right',
  'chevron-down',
  'filter',
  'sliders',
  'search',
  'refresh',
  'rotate-ccw',
  'copy',
  'download',
  'plus',
  'minus',
  'check',
  'x',
  'info',
  'alert-triangle',
  'alert-circle',
  'check-circle',
  'x-circle',
  'clock',
  'calendar',
  'code',
  'link',
  'star',
  'pin',
] as const;

export type ReportIconName = (typeof REPORT_ICON_NAMES)[number];

/** Synonym hints when an agent guesses a natural alias not in `REPORT_ICON_NAMES`. */
export const REPORT_ICON_ALIASES: Record<string, ReportIconName> = {
  close: 'x',
  clear: 'x',
  dismiss: 'x',
  reset: 'rotate-ccw',
  undo: 'rotate-ccw',
  reload: 'refresh',
  sync: 'refresh',
  compare: 'git-compare',
  diff: 'git-compare',
  trends: 'chart-line',
  trend: 'chart-line',
  chart: 'chart-line',
  graph: 'chart-line',
  line: 'chart-line',
  bars: 'bar-chart',
  launch: 'external-link',
  open: 'external-link',
  inspect: 'eye',
  view: 'eye',
  details: 'eye',
  preview: 'eye',
  settings: 'sliders',
  tune: 'sliders',
  warning: 'alert-triangle',
  warn: 'alert-triangle',
  error: 'x-circle',
  fail: 'x-circle',
  success: 'check-circle',
  pass: 'check-circle',
  add: 'plus',
  remove: 'minus',
  delete: 'x',
};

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
  reveal?: NodeRevealMode;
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
  /** Optional inline expandable detail node toggled by a built-in row chevron */
  expand?: ReportNode;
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
  icon?: ReportIconName;
  iconOnly?: boolean;
  tooltip?: ParsedTemplate;
  onClick?: StateAction[];
  href?: ParsedTemplate;
}

export interface TextNode extends ReportNodeBase {
  kind: 'text';
  value: ParsedTemplate;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  weight?: 'normal' | 'medium' | 'semibold';
  tone?: ParsedTemplate;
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
  type?: 'line' | 'bar';
  fromJson?: ParsedExpression;
  query?: string;
  match?: Record<string, ParsedExpression>;
  valueField?: string;
  labelField?: string;
  toneField?: string;
  format?: ReportValueFormat;
  tone?: ParsedTemplate;
  nullLabel?: string;
  height?: number;
  maxBarWidth?: number;
  slots?: number;
  onClick?: StateAction[];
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

const SCHEMA_NODES_SPEC: Record<string, Record<string, unknown>> = {
  row: {
    category: 'layout',
    description: 'Horizontal flex container.',
    props: {
      children: 'ReportNode[] (required)',
      gap: { enum: ['none', 'xs', 'sm', 'md', 'lg'], default: 'sm' },
      justify: { enum: ['start', 'between', 'end', 'center'], default: 'start' },
      align: { enum: ['start', 'center', 'end', 'stretch'], default: 'center' },
      wrap: { type: 'boolean', default: false },
      reveal: { enum: ['always', 'hover'], default: 'always', note: 'Inside a repeat item, reveal: hover reveals on row hover/focus (stays visible when any child button is active).' },
      width: 'number (px) | string',
      grow: 'number',
      when: 'expression',
      id: 'string',
    },
    example: 'row: { justify: between, align: center, gap: sm, children: [ { text: "{{row.name}}" } ] }',
  },
  stack: {
    category: 'layout',
    description: 'Vertical flex container (optionally framed card or clickable).',
    props: {
      children: 'ReportNode[] (required)',
      gap: { enum: ['none', 'xs', 'sm', 'md', 'lg'], default: 'sm' },
      align: { enum: ['start', 'center', 'end', 'stretch'], default: 'stretch' },
      framed: { type: 'boolean', default: false },
      divided: { type: 'boolean', default: false },
      tone: { enum: ['default', 'muted', 'info', 'success', 'warning', 'danger'], default: 'default' },
      reveal: { enum: ['always', 'hover'], default: 'always' },
      onClick: 'StateAction | StateAction[]',
      active: 'expression',
      width: 'number (px) | string',
      grow: 'number',
      when: 'expression',
      id: 'string',
    },
    example: 'stack: { gap: sm, framed: true, children: [ { text: { value: "Title", weight: semibold } } ] }',
  },
  grid: {
    category: 'layout',
    description: 'Responsive 1–4 column grid.',
    props: {
      columns: { type: 'integer', enum: [1, 2, 3, 4], default: 2 },
      gap: { enum: ['none', 'xs', 'sm', 'md', 'lg'], default: 'md' },
      children: 'ReportNode[] (required)',
      when: 'expression',
      id: 'string',
    },
    example: 'grid: { columns: 2, gap: md, children: [ { chart: ... }, { chart: ... } ] }',
  },
  details: {
    category: 'layout',
    description: 'Collapsible disclosure section.',
    props: {
      label: 'template (required)',
      defaultOpen: { type: 'boolean', default: false },
      children: 'ReportNode[] (required)',
      when: 'expression',
      id: 'string',
    },
    example: 'details: { label: "Raw run payload", defaultOpen: false, children: [ { text: { value: "{{row.log}}", block: true } } ] }',
  },
  repeat: {
    category: 'layout',
    description: 'Data-driven repeater rendering `item` once per row from `query` or `fromJson`. Supports `reveal: hover` on child rows/buttons.',
    props: {
      query: 'sql query name (required unless fromJson is set)',
      fromJson: 'expression resolving to a JSON array (scalar items become { value, index })',
      match: 'Record<columnName, expression> (O(1) row partitioning for small multiples)',
      as: 'identifier alias for current row alongside `row`',
      rowKey: 'column name for stable React keys & --click targeting',
      layout: { enum: ['list', 'grid'], default: 'list' },
      columns: { enum: [2, 3, 4], default: 2, note: 'Used when layout: grid' },
      gap: { enum: ['none', 'xs', 'sm', 'md', 'lg'], default: 'xs' },
      divided: { type: 'boolean', default: true },
      pageSize: { type: 'integer', default: 25, range: '1..200' },
      emptyText: 'string',
      onClick: 'StateAction | StateAction[]',
      active: 'expression',
      href: 'template (https://)',
      item: 'ReportNode (required)',
      expand: 'ReportNode (optional inline detail toggled by a built-in chevron on the row itself; clicking the row toggles unless repeat onClick/href is set. Recommended with rowKey; expanded state is local UI state and not saved in the URL)',
      when: 'expression',
      id: 'string',
    },
    example: 'repeat: { query: case_cards, rowKey: case_id, as: c, layout: list, item: { row: { ... } }, expand: { text: "{{c.error_log}}", block: true } }',
  },
  overlay: {
    category: 'overlay',
    description: 'Unified top-layer overlay opened whenever its bound state variable is non-empty (not null, "", false, or []).',
    props: {
      bind: 'declared state variable name (required; string? or boolean recommended)',
      presentation: { enum: ['modal', 'drawer', 'popover'], default: 'modal' },
      size: { enum: ['sm', 'md', 'lg', 'xl'], default: 'lg' },
      title: 'template',
      subtitle: 'template',
      children: 'ReportNode[] (required)',
      id: 'string',
    },
    example: 'overlay: { bind: selected_case, presentation: modal, size: xl, title: "{{state.selected_case}}", children: [ ... ] }',
  },
  select: {
    category: 'controls',
    description: 'Dropdown, segmented switcher, or multi-select (automatic when bound to string[] / number[]).',
    props: {
      bind: 'declared state variable name (required)',
      as: { enum: ['dropdown', 'segmented'], default: 'dropdown' },
      label: 'string',
      placeholder: 'string',
      options: 'Array<string | number | { label, value }>',
      optionsQuery: 'sql query name',
      valueField: 'column name (defaults to first query column)',
      labelField: 'column name (defaults to valueField)',
      clearable: { type: 'boolean', default: false },
      when: 'expression',
      id: 'string',
    },
    example: 'select: { bind: outcome, as: segmented, options: [{ label: All, value: null }, { label: Failed, value: Failed }] }',
  },
  search: {
    category: 'controls',
    description: 'Debounced text search input (bind must be string or string?).',
    props: {
      bind: 'declared string/string? state variable (required)',
      label: 'string',
      placeholder: 'string',
      debounce: { type: 'integer (ms)', default: 180 },
      when: 'expression',
      id: 'string',
    },
    example: 'search: { bind: search, placeholder: "Filter cases..." }',
  },
  toggle: {
    category: 'controls',
    description: 'Boolean switch control (bind must be boolean or boolean?).',
    props: {
      bind: 'declared boolean/boolean? state variable (required)',
      label: 'string (required)',
      when: 'expression',
      id: 'string',
    },
    example: 'toggle: { bind: only_failed, label: "Only failed" }',
  },
  date_range: {
    category: 'controls',
    description: 'Start/end date picker binding either a `date_range` state var or `[fromVar, toVar]` pair of string? vars.',
    props: {
      bind: 'stateVarName | [fromVar, toVar] (required)',
      label: 'string',
      when: 'expression',
      id: 'string',
    },
    example: 'date_range: { bind: [from_date, to_date], label: "Window" }',
  },
  button: {
    category: 'controls',
    description: 'Action or link button supporting curated Lucide icons, icon-only mode, custom tooltips, and hover-reveal.',
    props: {
      label: 'template (required; becomes aria-label and default tooltip when iconOnly: true)',
      variant: { enum: ['primary', 'subtle', 'ghost'], default: 'subtle' },
      icon: { enum: REPORT_ICON_NAMES, note: 'Literal icon name only (compile-time checked).' },
      iconOnly: { type: 'boolean', default: false, note: 'Requires `icon`. Renders a compact square icon button with tooltip.' },
      tooltip: 'template (hover & focus tooltip; optional for labeled buttons, defaults to label for iconOnly)',
      reveal: { enum: ['always', 'hover'], default: 'always', note: 'Inside a repeat item, reveals on row hover/focus unless active.' },
      active: 'expression (sets visual active style and aria-pressed)',
      onClick: 'StateAction | StateAction[]',
      href: 'template (renders as <a> when no onClick)',
      when: 'expression',
      width: 'number (px) | string',
      grow: 'number',
      id: 'string',
    },
    example: 'button: { icon: chart-line, label: "Inspect trends", iconOnly: true, variant: ghost, onClick: { set: { selected_case: row.case_id } } }',
  },
  text: {
    category: 'display',
    description: 'Inline text, monospace code block, or external link.',
    props: {
      value: 'template (or shorthand: `text: "{{row.name}}"`)',
      size: { enum: ['xs', 'sm', 'md', 'lg'], default: 'md' },
      weight: { enum: ['normal', 'medium', 'semibold'], default: 'normal' },
      tone: 'template resolving to default|muted|info|success|warning|danger (static literals are validated strictly; dynamic templates e.g. "{{row.tone}}" normalize at runtime)',
      mono: { type: 'boolean', default: false },
      block: { type: 'boolean', default: false, note: 'Renders scrollable <pre> block' },
      maxHeight: 'number (px, used with block: true)',
      href: 'template',
      width: 'number (px) | string',
      grow: 'number',
      when: 'expression',
      id: 'string',
    },
    example: 'text: { value: "{{row.score | percent}}", mono: true, tone: muted, size: sm }',
  },
  markdown: {
    category: 'display',
    description: 'Sanitized Markdown block with post-parse expression interpolation.',
    props: {
      value: 'template (or shorthand: `markdown: "**{{row.title}}**"`)',
      when: 'expression',
      id: 'string',
    },
  },
  badge: {
    category: 'display',
    description: 'Semantic status pill (accepts tone names or color aliases green/yellow/red/blue/gray).',
    props: {
      value: 'template (or shorthand: `badge: "{{row.outcome}}"`)',
      tone: 'template resolving to default|muted|info|success|warning|danger|green|yellow|red|blue|gray',
      when: 'expression',
      id: 'string',
    },
    example: 'badge: { value: "{{row.outcome}}", tone: "{{row.outcome_tone}}" }',
  },
  progress: {
    category: 'display',
    description: 'Compact horizontal progress bar with formatted label.',
    props: {
      value: 'template/number (required)',
      max: { type: 'number', default: 1 },
      format: { enum: VALID_VALUE_FORMATS, default: 'percent' },
      tone: 'template resolving to semantic tone',
      label: 'template',
      width: 'number (px) | string',
      when: 'expression',
      id: 'string',
    },
    example: 'progress: { value: "{{row.pass_rate}}", max: 1, label: "30d pass", format: percent, tone: success, width: 110 }',
  },
  sparkline: {
    category: 'display',
    description: 'Compact inline SVG line or bar sparkline (capped at 500 points) from `fromJson` (scalar array -> `{ value, index }` or `{ value, label?, tone?, ... }` objects) or `query` (+ optional `match:`), with per-point/bar tone, hover/focus tooltip, and optional `onClick`.',
    props: {
      type: { enum: ['line', 'bar'], default: 'line' },
      fromJson: 'expression resolving to a JSON array of numbers/nulls or `{ value, label?, tone?, ... }` objects (required unless `query` is set)',
      query: 'sql query name (required unless `fromJson` is set; supports `match:` for O(1) partitioning)',
      match: 'Record<columnName, expression> (used with `query` for small multiples inside repeat)',
      valueField: 'column/object key for bar/point numeric value (default "value")',
      labelField: 'column/object key for hover tooltip label (default "label")',
      toneField: 'column/object key for per-point/bar semantic tone (default "tone")',
      format: { enum: VALID_VALUE_FORMATS },
      tone: 'template resolving to default/fallback semantic tone (used when an item has no per-point tone)',
      nullLabel: { type: 'string', default: 'No run' },
      width: { type: 'number (px)', default: '104 (line) | 120 (bar)' },
      height: { type: 'integer (px)', default: '22 (line) | 30 (bar)', range: '16..120' },
      maxBarWidth: { type: 'number (px)', default: '12 (when `slots` is unset)', range: '2..64', note: 'Caps bar width on `type: bar` so sparse rows stay uniform and right-aligned.' },
      slots: { type: 'integer', range: '1..500', note: 'Fixed minimum bar slots on `type: bar` (filled from the right so latest runs align across rows).' },
      onClick: 'StateAction | StateAction[] (`row` is shadowed by the clicked datum object; use `as:` on enclosing `repeat` to also read the repeat row)',
      when: 'expression',
      id: 'string',
    },
    example: 'sparkline: { type: bar, fromJson: row.runs_json, format: duration_s, width: 120, height: 30, onClick: { set: { selected_run: row.run_id } } }',
  },
  chart: {
    category: 'display',
    description: 'Observable Plot SVG chart with interactive tooltips and optional click-to-crossfilter. Categorical bar, stacked_bar, and bar_horizontal charts preserve SQL query row order by default.',
    props: {
      query: 'sql query name (required)',
      match: 'Record<columnName, expression> (for small multiples inside repeat)',
      type: { enum: ['line', 'area', 'bar', 'bar_horizontal', 'scatter', 'stacked_bar'], default: 'line' },
      x: 'column name (required)',
      y: 'column name (required)',
      series: 'column name for multi-series color grouping',
      color: 'single series color name or hex',
      colors: 'Record<seriesValue, colorNameOrHex>',
      title: 'string',
      subtitle: 'string',
      xLabel: 'string',
      yLabel: 'string',
      yFormat: { enum: VALID_VALUE_FORMATS },
      yPrecision: 'integer (0..20)',
      yDomain: '[min, max]',
      curve: { enum: ['monotone', 'straight', 'step'], default: 'monotone' },
      dateGaps: { type: 'boolean', default: false },
      height: { type: 'integer (px)', default: 240, range: '120..720' },
      framed: { type: 'boolean', default: false },
      width: { enum: ['full', 'half'], default: 'full' },
      referenceLines: 'Array<{ y: number, label?: string, color?: string, dashed?: boolean }>',
      referenceBands: 'Array<{ y1: number, y2: number, label?: string, color?: string }>',
      onClick: 'StateAction | StateAction[] (`row` is the clicked data point)',
      active: 'expression',
      when: 'expression',
      id: 'string',
    },
  },
  table: {
    category: 'display',
    description: 'Sortable, searchable, optionally grouped analytical data grid with inline sparklines & row click actions.',
    props: {
      query: 'sql query name (required)',
      match: 'Record<columnName, expression>',
      title: 'string',
      subtitle: 'string',
      rightLabel: 'string',
      groupBy: 'column name',
      columns: 'Array<string | { key, label?, type? (text|badge|sparkline), format?, precision?, align? (left|center|right), bold?, width? (px|css), nowrap?, subtextColumn?, tagColumn?, toneColumn?, sparklineLabelsColumn?, nullLabel?, linkColumn? }>',
      search: { type: 'boolean', default: true },
      pageSize: { type: 'integer', default: 25 },
      sortBy: 'column name',
      sortDir: { enum: ['asc', 'desc'], default: 'asc' },
      rowKey: 'column name',
      onRowClick: 'StateAction | StateAction[] (`row` is the clicked table row)',
      active: 'expression (`row` is each table row)',
      framed: { type: 'boolean', default: false },
      width: { enum: ['full', 'half'], default: 'full' },
      when: 'expression',
      id: 'string',
    },
  },
  kpi: {
    category: 'display',
    description: 'Frameless, minimal, or card KPI strip (query-backed items, literal template items, or both).',
    props: {
      variant: { enum: ['frameless', 'cards', 'minimal'], default: 'frameless' },
      items: 'Array<{ query, value (column), label?, format?, precision?, delta?, deltaFormat?, deltaLabel?, invertDelta?, sparklineQuery?, sparklineX?, sparklineY? } | { label?, value (template), format?, precision?, delta?, deltaFormat?, deltaLabel?, invertDelta? }>',
      when: 'expression',
      id: 'string',
    },
  },
};

/**
 * Authoritative machine-readable schema & concise syntax reference emitted by
 * `pnpm report:check --schema [nodeKind]` so coding agents always target the exact compiler grammar.
 */
export function getReportSchemaDoc(nodeFilter?: string): Record<string, unknown> {
  if (nodeFilter) {
    const key = nodeFilter.trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(SCHEMA_NODES_SPEC, key)) {
      return {
        version: 2,
        node: key,
        ...SCHEMA_NODES_SPEC[key],
      };
    }
    return {
      version: 2,
      error: `Unknown node kind "${nodeFilter}".`,
      availableNodes: Object.keys(SCHEMA_NODES_SPEC),
    };
  }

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
          'Map of page-level reactive variables. Required `type` whenever default is null or []. Always quote "string[]", "number[]", "string?" inside YAML flow maps.',
        types: VALID_STATE_TYPES,
        fields: ['type', 'default', 'url (true | alias)', 'enum', 'min', 'max', 'maxLength', 'maxItems'],
      },
      sources: {
        description: 'Map of SQLite table name -> GitHub data source spec.',
        fields: ['repo', 'path', 'ref', 'format', 'pathKey', 'limit', 'columns (list of names, [{name, type}], or {col: type} map)'],
      },
    },
    sql: {
      syntax: 'Pure standard SQLite SELECT/WITH/EXPLAIN with native $param bindings.',
      lists: 'Bound as JSON text; query with `col IN (SELECT value FROM json_each($list))` and `json_array_length($list) = 0`.',
      dateRange: 'Bind `[from, to]` scalar variables (`($from IS NULL OR d >= $from)`) or use `json_extract($dates, "$.start")`.',
      smallMultiples: 'Run one partitioned query and slice per repeat item with `match: { col: row.col }`.',
      forbidden: ['Dotted params ($row.x)', 'ORDER BY $param', 'Nullable LIMIT $param', 'Undeclared $param', 'Write/DDL/PRAGMA'],
    },
    expressions: {
      scopes: [
        'state.<var>',
        'row.<col> (or <asAlias>.<col> inside repeat; clicked row in chart onClick & table onRowClick)',
        'queries.<name>.first.<col> | .count | .loading | .truncated',
      ],
      operators: ['?:', '??', '||', '&&', '!', '==', '!=', '<', '<=', '>', '>=', 'in (array-only)', '.length'],
      formats: VALID_VALUE_FORMATS,
      yamlRule: 'Always quote strings starting with {{ or ! in YAML (e.g. value: "{{row.x}}", when: "!state.flag").',
    },
    actions: {
      description: 'Pure state operations (keys inside one set/toggle share a snapshot; ordered array steps see preceding updates; errors roll back atomically).',
      stringLiteralRule: 'Values in set/toggle are expressions — wrap string literals in nested quotes, e.g. set: { outcome: "\'Failed\'" }.',
      ops: {
        set: '{ varName: expr }',
        toggle: '{ varName: expr } (list membership toggle for arrays; set/reset to default for scalars)',
        reset: '"all" | ["var1", "var2"]',
      },
    },
    fences: {
      'sql <name>': 'Single read-only SQLite query',
      controls: 'YAML list of control nodes (`- select:`, `- search:`, `- toggle:`, `- date_range:`, `- button:`)',
      repeat: 'YAML object with `query` or `fromJson` plus `item:`',
      overlay: 'YAML object with `bind`, `presentation`, `size`, and `children:`',
      view: 'YAML object with optional `when:` and one name-as-key root node (`stack:`, `row:`, `grid:`, etc.)',
      chart: 'Top-level chart config object',
      table: 'Top-level table config object',
      kpi: 'Top-level KPI strip config object',
    },
    icons: REPORT_ICON_NAMES,
    limits: {
      maxReportBytes: 512 * 1024,
      maxNestingDepth: 12,
      maxNodes: 500,
      maxRowsPerQuery: 10000,
      yamlAnchors: 'disallowed',
    },
    nodes: SCHEMA_NODES_SPEC,
  };
}
