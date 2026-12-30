import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseReportMarkdown, type ReportSourceFormat } from '../src/services/reports/parser';
import { parseTextToRowsWithWarnings } from '../src/services/reports/dataLoader';
import { validateReportDocument } from '../src/services/reports/validator';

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
    const parsed = parseTextToRowsWithWarnings(text, inferFormat(name, format), pathKey, name);
    return parsed;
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
  pnpm report:check <report.md> [--data [source=]path ...] [--json]

Examples:
  pnpm report:check .cubic/reports/evals.md --data results=results.json
  pnpm report:check report.md --data results.json
  pnpm report:check report.md --data cases=cases.json --data history=history.jsonl
  pnpm report:check report.md --data runs=runs/ --json`);
}

export async function runCli(argv: string[]): Promise<number> {
  const args = [...argv];
  if (args[0] === 'check') args.shift();

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printUsage();
    return args.length === 0 ? 1 : 0;
  }

  let reportPath = '';
  let jsonOutput = false;
  const dataFlags: { name?: string; path: string }[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') {
      jsonOutput = true;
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
  const parsed = parseReportMarkdown(markdown);
  const specByName = new Map(parsed.sources.map((s) => [s.name, s]));
  const localTables: Record<string, Record<string, unknown>[]> = {};
  const loadWarnings: string[] = [];

  for (const df of dataFlags) {
    let targetName = df.name;
    if (!targetName) {
      if (parsed.sources.length === 1) {
        targetName = parsed.sources[0].name;
      } else {
        console.error(
          `Error: report declares ${parsed.sources.length} sources; use --data <source_name>=${df.path}`
        );
        return 1;
      }
    }
    const spec = specByName.get(targetName);
    const loaded = loadLocalDataPath(df.path, spec?.format, spec?.pathKey, spec?.limit ?? 60);
    localTables[targetName] = loaded.rows;
    for (const w of loaded.warnings) loadWarnings.push(`${targetName}: ${w}`);
  }

  const result = await validateReportDocument(markdown, localTables);
  for (const w of loadWarnings) {
    result.warnings.unshift({ severity: 'warning', block: 'data', message: w });
  }

  if (jsonOutput) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }

  console.log(`\nCubic Report Check — ${reportPath}`);
  console.log(
    `Layout: ${result.layout} · SQL: ${result.blocks.sql} · KPIs: ${result.blocks.kpi} · Charts: ${result.blocks.chart} · Tables: ${result.blocks.table}\n`
  );

  if (result.queries.length > 0) {
    console.log('Queries:');
    for (const q of result.queries) {
      if (q.error) {
        console.log(`  ✗ ${q.name} — ${q.error}`);
      } else {
        console.log(
          `  ✓ ${q.name} — ${q.rowCount.toLocaleString()} ${q.rowCount === 1 ? 'row' : 'rows'} (${q.durationMs}ms) [${q.columns.join(', ')}]`
        );
      }
    }
    console.log('');
  }

  if (result.warnings.length > 0) {
    console.log('Warnings:');
    for (const w of result.warnings) {
      console.log(`  ⚠ [${w.block}] ${w.message}`);
    }
    console.log('');
  }

  if (result.errors.length > 0) {
    console.log('Errors:');
    for (const e of result.errors) {
      console.log(`  ✗ [${e.block}] ${e.message}`);
    }
    console.log(`\nResult: FAILED (${result.errors.length} ${result.errors.length === 1 ? 'error' : 'errors'})`);
    return 1;
  }

  console.log('Result: OK (all SQL queries and component column bindings verified)');
  return 0;
}
