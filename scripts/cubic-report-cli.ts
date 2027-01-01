import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { compileReport } from '../src/services/reports/compiler';
import { parseTextToRowsWithWarnings } from '../src/services/reports/dataLoader';
import type { ReportSourceFormat } from '../src/services/reports/parser';
import { getReportSchemaDoc } from '../src/services/reports/schema';
import {
  formatRenderSnapshotText,
  validateReportDocument,
} from '../src/services/reports/validator';

function inferFormat(fileName: string, override?: ReportSourceFormat): ReportSourceFormat {
  if (override) return override;
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.jsonl') || lower.endsWith('.ndjson')) return 'jsonl';
  return 'json';
}

function isSupportedDataFile(name: string, override?: ReportSourceFormat): boolean {
  const lower = name.toLowerCase();
  if (override === 'csv') return lower.endsWith('.csv');
  if (override === 'jsonl' || override === 'ndjson') {
    return lower.endsWith('.jsonl') || lower.endsWith('.ndjson');
  }
  if (override === 'json') return lower.endsWith('.json');
  return (
    lower.endsWith('.json') ||
    lower.endsWith('.jsonl') ||
    lower.endsWith('.ndjson') ||
    lower.endsWith('.csv')
  );
}

function loadLocalDataPath(
  targetPath: string,
  format?: ReportSourceFormat,
  pathKey?: string,
  limit = 60
): { rows: Record<string, unknown>[]; warnings: string[] } {
  const abs = resolve(targetPath);
  const st = statSync(abs);
  const warnings: string[] = [];

  if (st.isFile()) {
    const name = basename(abs);
    const text = readFileSync(abs, 'utf8');
    return parseTextToRowsWithWarnings(text, inferFormat(name, format), pathKey, name);
  }

  if (st.isDirectory()) {
    const entries = readdirSync(abs)
      .filter((name) => {
        try {
          return statSync(join(abs, name)).isFile() && isSupportedDataFile(name, format);
        } catch {
          return false;
        }
      })
      .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
      .slice(0, limit);

    const allRows: Record<string, unknown>[] = [];
    for (const name of entries) {
      const text = readFileSync(join(abs, name), 'utf8');
      const parsed = parseTextToRowsWithWarnings(text, inferFormat(name, format), pathKey, name);
      for (const w of parsed.warnings) warnings.push(`${name}: ${w}`);
      for (const r of parsed.rows) allRows.push(r);
    }
    return { rows: allRows, warnings };
  }

  throw new Error(`Unsupported path: ${targetPath}`);
}

function printUsage(): void {
  console.log(`Usage:
  pnpm report:check --schema [nodeKind]
  pnpm report:check <report.md> [--data [source=]path ...] [--state key=value ...] [--click target ...] [--rows query[:N] ...] [--render] [--json]

Options:
  --schema [nodeKind]     Print the authoritative v2 schema as JSON (or filter to one node, e.g. --schema button)
  --data [source=]path    Bind a local JSON/JSONL/CSV file or directory to a report source
  --state key=value       Override a declared page state variable (repeatable for lists/states)
  --click target          Simulate clicking a control (e.g. "Reset", "eval_cases@007.Trends", "eval_cases[0].Compare")
  --rows query[:N]        Print sample rows, column types, and null counts for a SQL query (default N=5)
  --render                Headless test-render the resolved component tree & open overlays
  --json                  Output machine-readable JSON diagnostics (and render/rows/clickTrace)

Examples:
  pnpm report:check --schema
  pnpm report:check --schema button
  pnpm report:check docs/examples/nightly-eval-explorer.md --data results=docs/examples/nightly-eval-results.json --rows case_cards:3
  pnpm report:check docs/examples/nightly-eval-explorer.md --data results=docs/examples/nightly-eval-results.json --click eval_cases@007.Compare --click eval_cases@007.Trends --render`);
}

export async function runCli(argv: string[]): Promise<number> {
  const args = [...argv];
  if (args[0] === 'check') args.shift();

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printUsage();
    return args.length === 0 ? 1 : 0;
  }

  const schemaIdx = args.findIndex((a) => a === '--schema' || a.startsWith('--schema='));
  if (schemaIdx >= 0) {
    let filter: string | undefined;
    if (args[schemaIdx].startsWith('--schema=')) {
      filter = args[schemaIdx].slice('--schema='.length).trim() || undefined;
    } else if (args[schemaIdx + 1] && !args[schemaIdx + 1].startsWith('-')) {
      filter = args[schemaIdx + 1].trim();
    }
    const doc = getReportSchemaDoc(filter);
    console.log(JSON.stringify(doc, null, 2));
    return 'error' in doc ? 1 : 0;
  }

  let reportPath = '';
  let jsonOutput = false;
  let renderOutput = false;
  const dataFlags: { name?: string; path: string }[] = [];
  const stateOverrides: Record<string, string[]> = {};
  const clicks: string[] = [];
  const sampleRows: { query: string; limit: number }[] = [];

  const pushRowsFlag = (raw: string) => {
    const colon = raw.lastIndexOf(':');
    if (colon > 0) {
      const q = raw.slice(0, colon).trim();
      const lim = Number(raw.slice(colon + 1).trim());
      sampleRows.push({ query: q, limit: Number.isInteger(lim) && lim > 0 ? lim : 5 });
    } else {
      sampleRows.push({ query: raw.trim(), limit: 5 });
    }
  };

  const pushStateFlag = (raw: string) => {
    const eqIdx = raw.indexOf('=');
    if (eqIdx <= 0) {
      throw new Error(`--state expects key=value (got "${raw}")`);
    }
    const k = raw.slice(0, eqIdx).trim();
    const v = raw.slice(eqIdx + 1);
    if (!stateOverrides[k]) stateOverrides[k] = [];
    stateOverrides[k].push(v);
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') {
      jsonOutput = true;
    } else if (arg === '--render') {
      renderOutput = true;
    } else if (arg === '--data' || arg === '-d') {
      const val = args[++i];
      if (!val) {
        console.error('Error: --data requires a value (e.g. --data results=results.json)');
        return 1;
      }
      const eqIdx = val.indexOf('=');
      if (eqIdx > 0) {
        dataFlags.push({ name: val.slice(0, eqIdx).trim(), path: val.slice(eqIdx + 1).trim() });
      } else {
        dataFlags.push({ path: val.trim() });
      }
    } else if (arg.startsWith('--data=')) {
      const val = arg.slice('--data='.length);
      const eqIdx = val.indexOf('=');
      if (eqIdx > 0) {
        dataFlags.push({ name: val.slice(0, eqIdx).trim(), path: val.slice(eqIdx + 1).trim() });
      } else {
        dataFlags.push({ path: val.trim() });
      }
    } else if (arg === '--state' || arg === '-s') {
      const val = args[++i];
      if (!val) {
        console.error('Error: --state requires key=value');
        return 1;
      }
      try {
        pushStateFlag(val);
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        return 1;
      }
    } else if (arg.startsWith('--state=')) {
      try {
        pushStateFlag(arg.slice('--state='.length));
      } catch (err) {
        console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
        return 1;
      }
    } else if (arg === '--click') {
      const val = args[++i];
      if (!val) {
        console.error('Error: --click requires a target (e.g. eval_cases@007.Trends)');
        return 1;
      }
      clicks.push(val);
    } else if (arg.startsWith('--click=')) {
      clicks.push(arg.slice('--click='.length));
    } else if (arg === '--rows') {
      const val = args[++i];
      if (!val) {
        console.error('Error: --rows requires a query name (e.g. --rows case_cards:5)');
        return 1;
      }
      pushRowsFlag(val);
    } else if (arg.startsWith('--rows=')) {
      pushRowsFlag(arg.slice('--rows='.length));
    } else if (!arg.startsWith('-') && !reportPath) {
      reportPath = arg;
    } else {
      console.error(`Unknown argument: ${arg}`);
      return 1;
    }
  }

  if (!reportPath) {
    console.error('Error: missing path to report Markdown file.');
    printUsage();
    return 1;
  }

  const markdown = readFileSync(resolve(reportPath), 'utf8');
  const compiled = compileReport(markdown);
  const specByName = new Map(compiled.sources.map((s) => [s.name, s]));
  const localTables: Record<string, Record<string, unknown>[]> = {};
  const loadWarnings: string[] = [];

  for (const df of dataFlags) {
    let targetName = df.name;
    if (!targetName) {
      if (compiled.sources.length === 1) {
        targetName = compiled.sources[0].name;
      } else {
        console.error(
          `Error: report declares ${compiled.sources.length} sources; use --data <source_name>=${df.path}`
        );
        return 1;
      }
    }
    const spec = specByName.get(targetName);
    const loaded = loadLocalDataPath(df.path, spec?.format, spec?.pathKey, spec?.limit ?? 60);
    localTables[targetName] = loaded.rows;
    for (const w of loaded.warnings) loadWarnings.push(`${targetName}: ${w}`);
  }

  const result = await validateReportDocument(markdown, localTables, {
    stateOverrides,
    clicks,
    sampleRows,
    render: renderOutput,
  });
  for (const w of loadWarnings) {
    result.warnings.unshift({ severity: 'warning', block: 'data', message: w });
  }

  if (jsonOutput) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }

  console.log(`\nCubic Report Check (v${result.reportVersion}) — ${reportPath}`);
  console.log(
    `Layout: ${result.layout} · SQL: ${result.blocks.sql} · Controls: ${result.blocks.controls} · Repeaters: ${result.blocks.repeat} · Overlays: ${result.blocks.overlay} · KPIs: ${result.blocks.kpi} · Charts: ${result.blocks.chart} · Tables: ${result.blocks.table}\n`
  );

  if (result.queries.length > 0) {
    console.log('Queries:');
    for (const q of result.queries) {
      if (q.error) {
        console.log(`  ✗ ${q.name} — ${q.error}`);
      } else {
        const lazyNote = q.lazy ? ' (lazy overlay)' : '';
        console.log(
          `  ✓ ${q.name}${lazyNote} — ${q.rowCount.toLocaleString()} ${q.rowCount === 1 ? 'row' : 'rows'} (${q.durationMs}ms) [${q.columns.join(', ')}]`
        );
      }
    }
    console.log('');
  }

  if (result.warnings.length > 0) {
    console.log('Warnings:');
    for (const w of result.warnings) {
      const loc = w.line ? `:${w.line}` : '';
      const hint = w.suggestion ? ` (did you mean "${w.suggestion}"?)` : '';
      console.log(`  ⚠ [${w.block}${loc}] ${w.message}${hint}`);
    }
    console.log('');
  }

  if (result.errors.length > 0) {
    console.log('Errors:');
    for (const e of result.errors) {
      const loc = e.line ? `:${e.line}` : '';
      const hint = e.suggestion ? ` (did you mean "${e.suggestion}"?)` : '';
      console.log(`  ✗ [${e.block}${loc}] ${e.message}${hint}`);
    }
    console.log(`\nResult: FAILED (${result.errors.length} ${result.errors.length === 1 ? 'error' : 'errors'})`);
    return 1;
  }

  if (result.clickTrace && result.clickTrace.length > 0) {
    console.log('Simulated Clicks:');
    for (const step of result.clickTrace) {
      if (step.error) {
        console.log(`  ✗ click "${step.target}" — ${step.error}`);
      } else {
        const diffParts = Object.entries(step.stateDiff).map(
          ([k, d]) => `${k}: ${JSON.stringify(d.before)} → ${JSON.stringify(d.after)}`
        );
        console.log(
          `  ✓ click "${step.target}" (${step.matchedId}) — ${
            diffParts.length > 0 ? diffParts.join(', ') : 'no state change'
          }${step.shareUrlQuery ? ` [${step.shareUrlQuery}]` : ''}`
        );
      }
    }
    console.log('');
  }

  if (result.sampleRows && Object.keys(result.sampleRows).length > 0) {
    console.log('Sample Query Rows:');
    for (const [qName, snap] of Object.entries(result.sampleRows)) {
      const colInfo = snap.columns
        .map((c) => `${c.name}(${c.types.join('|') || 'null'}${c.nulls > 0 ? `, ${c.nulls} null` : ''})`)
        .join(', ');
      console.log(`  ${qName} (${snap.totalRows} total rows): ${colInfo}`);
      for (const row of snap.rows) {
        console.log(`    ${JSON.stringify(row)}`);
      }
    }
    console.log('');
  }

  if (result.render) {
    console.log('Test Render Snapshot:');
    console.log(formatRenderSnapshotText(result.render));
    console.log('');
  }

  const unverifiedNote = result.warnings.some((w) => w.code === 'UNVERIFIED_EXTERNAL_SOURCES')
    ? ' (note: external sources were not supplied via --data)'
    : '';
  console.log(`Result: OK (all SQL queries, state bindings, and component references verified)${unverifiedNote}`);
  return 0;
}
