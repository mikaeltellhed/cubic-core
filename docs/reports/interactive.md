# Interactive Reports (v2)

Reports v2 turns static Markdown dashboards into **interactive, shareable data apps** — 100% backwards-compatible with v1 reports, zero backend, and zero `eval`.

**Mental model:** *Declare `state` → Query data with `$param` → Compose views → Change state with atomic actions.*

<figure class="cubic-shot">
  <img class="light-only" src="/images/reports/interactive-explorer-light.png" alt="Nightly Eval Explorer interactive v2 report in light mode with filter controls, KPI strip, comparison line chart, and case repeater rows" width="2560" height="1800" loading="eager" decoding="async" />
  <img class="dark-only" src="/images/reports/interactive-explorer-dark.png" alt="Nightly Eval Explorer interactive v2 report in dark mode with filter controls, KPI strip, comparison line chart, and case repeater rows" width="2560" height="1800" loading="eager" decoding="async" />
  <figcaption>The flagship <code>nightly-eval-explorer.md</code> dashboard showing reactive controls, frameless KPIs, comparison chart (<code>?r.cmp=007&amp;r.cmp=042</code>), and repeater rows with inline progress bars and sparklines.</figcaption>
</figure>

## 1. Frontmatter `state:` & Shareable URL Params (`?r.*`)

Declare page-level reactive variables under `state:` in frontmatter (`reportVersion: 2` is optional and auto-enabled whenever `state:` or v2 blocks appear). Opt any variable into the URL with `url: true` (or a shorter alias like `url: case`) — Cubic serializes non-default values under `?r.*` (e.g. `?r.case=007&r.cmp=007&r.cmp=042`), preserves leading zeros on strings, integrates with browser Back/Forward, and preserves the exact filtered/overlay state on **Copy link**.

```yaml
---
reportVersion: 2
title: Nightly Eval Explorer
layout: dashboard
sources:
  results:
    repo: your-org/eval-results
    path: nightly/results.json
state:
  model:         { type: "string?",  default: null, url: true }
  outcome:       { type: "string?",  default: null, url: true }
  search:        { type: string,     default: "",   url: q }
  selected_case: { type: "string?",  default: null, url: case }
  compare_cases: { type: "string[]", default: [],   url: cmp, maxItems: 6 }
  trend_days:    { type: number,     default: 30,   url: days, enum: [7, 30, 90] }
  only_failed:   { type: boolean,    default: false }
  from_date:     { type: "string?",  default: null }
  to_date:       { type: "string?",  default: null }
---
```

- **Supported types:** `string`, `string?`, `number`, `number?`, `boolean`, `boolean?`, `string[]`, `number[]`, `date_range`.
- **Quoting rule:** Always provide `type` when `default` is `null` or `[]`, and **always quote** `"string[]"`, `"number[]"`, and `"string?"` inside YAML flow mappings (`{ ... }`).
- **Optional constraints:** `enum`, `min`, `max`, `maxLength`, `maxItems`. Invalid URL params or actions are rejected safely without breaking the page.
- **URL sharing caps:** Only variables opted in with `url: true | <alias>` are serialized into `?r.*` links, capped at **256 characters per scalar** and **20 items per list**.
- **SQL bindings:** Bind state directly as `$var` in SQLite (see [Standard SQLite Parameterization](/reports/data-and-sql#standard-sqlite-parameterization-param-json-each)).

## 2. Top-Level Interactive Fences

Alongside `sql`, `kpi`, `chart`, and `table`, v2 adds four top-level fenced blocks:

| Fence | Top-Level Shape & Purpose |
|---|---|
| ```` ```controls ```` | YAML list of toolbar controls (`- select:`, `- search:`, `- toggle:`, `- date_range:`, `- button:`) |
| ```` ```repeat ```` | Data-driven repeater (`list` or `grid`) rendering any nested node tree per row (`query:` or `fromJson:`, `as:` alias, `rowKey:`, `pageSize:`, optional inline `expand:` with built-in row chevron) |
| ```` ```overlay ```` | Unified `<dialog>` popup (`presentation: modal \| drawer \| popover`, `size: sm \| md \| lg \| xl`, `bind: <stateVar>`) with native Escape & deep-link support |
| ```` ```view ```` | Conditional or nested layout container (`when:`, plus one name-as-key root node like `stack:`, `row:`, `grid:`, `details:`) |

Inside `controls`, `repeat`, `overlay`, and `view`, compose any of the **19 name-as-key primitives** documented in [Components & Catalog](/reports/components).

<figure class="cubic-shot">
  <img class="light-only" src="/images/reports/interactive-modal-light.png" alt="Interactive 30d Trends modal opened via ?r.case=007 URL parameter showing segmented 7d/30d/90d selector, KPIs, two side-by-side line charts, and runs table" width="2560" height="1800" loading="lazy" decoding="async" />
  <img class="dark-only" src="/images/reports/interactive-modal-dark.png" alt="Interactive 30d Trends modal in dark mode opened via ?r.case=007 URL parameter" width="2560" height="1800" loading="lazy" decoding="async" />
  <figcaption>An <code>overlay</code> modal opened via <code>?r.case=007&amp;r.cmp=007&amp;r.cmp=042</code> with lazy SQLite queries, segmented window switcher, side-by-side charts, and runs table.</figcaption>
</figure>

## 3. Icon Buttons, Tooltips & Hover-Reveal Controls

Extend `button` with curated kebab-case Lucide icons, instant dialog-aware tooltips, and hover-reveal actions inside `repeat` rows:

```yaml
- row:
    gap: xs
    align: center
    reveal: hover                 # Revealed on row hover / keyboard focus (stays visible when active)
    children:
      - button:
          id: compare
          icon: git-compare       # Literal name from curated registry (36 icons)
          iconOnly: true          # Square icon button; label becomes aria-label + hover tooltip
          label: "Compare case"
          variant: subtle
          active: "eval_case.case_id in state.compare_cases"
          onClick:
            toggle: { compare_cases: eval_case.case_id }
      - button:
          id: trends
          icon: chart-line
          iconOnly: true
          label: "Inspect 30d trends"
          tooltip: "Open multi-metric trend modal"
          variant: primary
          onClick:
            set: { selected_case: eval_case.case_id }
```

- **`reveal: hover`:** Supported on `row`, `stack`, and `button` inside a `repeat` item. Automatically stays visible whenever any contained button evaluates `active: true`, on keyboard focus, and on touch devices.
- **Curated icons:** Compile-time validated against 36 Lucide icons (see [full icon list](/reports/components#curated-icon-names-36)). Run `pnpm report:check --schema button` for live options and synonym suggestions.

::: v-pre
## 4. Expressions, Scopes & Action Cookbook

### Expression Scopes & Operators

- **Scopes:**
  - `state.<var>` — declared frontmatter state
  - `row.<col>` — current `repeat` row (or `<asAlias>.<col>` when `as:` is set), or the clicked point/row in chart `onClick` and table `onRowClick`
  - `queries.<name>.first.<col>` | `.count` | `.loading` | `.truncated`
- **Operators:** `?:`, `??`, `||`, `&&`, `!`, `==`, `!=`, `<`, `<=`, `>`, `>=`, `in` *(array membership)*, `.length`
- **Pipe formatters:** `{{row.score | percent}}`, `| number`, `| integer`, `| currency`, `| compact`, `| date`, `| duration_s`, `| bytes`, `| signed_percent`, `| percent_points`, `| signed_percent_points`, `| signed_number`

### Action Cookbook

| Pattern | YAML |
|---|---|
| Set literal string | `set: { outcome: "'Failed'" }` |
| Clear nullable state / close overlay | `set: { selected_case: null }` |
| Toggle boolean | `toggle: { only_failed: "!state.only_failed" }` *(or `set:`)* |
| Toggle array membership | `toggle: { compare_cases: row.case_id }` |
| Reset specific vars | `reset: [model, outcome, search]` |
| Reset everything | `reset: all` |
| Multi-step atomic sequence | Pass a list: `- set: { model: null }` then `- reset: [search]` |

Keys inside a single `set` / `toggle` object share a snapshot; ordered array steps see preceding updates. If any validation constraint fails (`enum`, `min`, `max`, `maxItems`), the entire action rolls back atomically.
:::

## 5. Common Pitfalls & Guardrails

::: warning Top 6 mistakes to avoid
1. **Unquoted string literals in actions:** Values in `set:` and `toggle:` are *expressions*. Write `set: { outcome: "'Failed'" }`, **not** `set: { outcome: Failed }`.
2. **Unquoted templates or `!` in YAML:** Write <code v-pre>value: "{{row.x}}"</code> and `when: "!state.flag"`, never bare <code v-pre>value: {{row.x}}</code>.
3. **Unquoted array/nullable types in flow maps:** Write `{ type: "string[]", default: [] }`, **not** `{ type: string[] }`.
4. **Using `column:` on KPI items:** Query-backed KPI items use `value: <sql_column_name>`, **not** `column:`.
5. **Forgetting `label:` on icon-only buttons:** `label` is always required (used as `aria-label` and default tooltip).
6. **Expecting an overlay to stay open on falsy state:** Overlays close whenever their bound variable is `null`, `""`, `false`, or `[]`.
:::

### Safety & Scale Limits

| Limit | Value |
|---|---|
| Max report Markdown size | `512 KB` |
| Max data sources per report | `12` |
| Max file size / aggregate data per report | `15 MB` per file · `40 MB` aggregate |
| Max directory listing size | `1,000` files (GitHub Contents API cap) |
| Max nesting depth / compiled nodes | Depth `12` · `500` nodes |
| Max rows & payload per SQL query | `10,000` rows · `~8 MB` |
| YAML anchors & aliases | Disallowed |
| `eval` / `new Function` | Never used |

## Complete Flagship Example

- Runnable v2 dashboard: [`docs/examples/nightly-eval-explorer.md`](https://github.com/mikaeltellhed/cubic-issues/blob/main/docs/examples/nightly-eval-explorer.md) *(paired with `docs/examples/nightly-eval-results.json`)*
- Compact coding-agent grammar: [`/llms-reports.txt`](https://docs.cubicissues.dev/llms-reports.txt)
- Test clicks & overlays headlessly: [CLI, Sync & Recipes](/reports/cli-and-recipes)
