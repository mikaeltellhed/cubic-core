import { db, getSettings } from '../../db/database';
import { ensureFreshToken } from '../authSession';
import { githubApi } from '../githubApi';
import type { ReportSourceFormat, ReportSourceSpec } from './parser';

export interface LoadedSourceMeta {
  name: string;
  repoFullName: string;
  path: string;
  rowCount: number;
  fileCount: number;
  cachedBlobs: number;
  fetchedBlobs: number;
  usedDedicatedToken: boolean;
}

export interface MissingSourceAccess {
  sourceName: string;
  repoFullName: string;
  path: string;
  status: number;
  message: string;
  hadDedicatedToken: boolean;
}

export interface SourceLoadError {
  sourceName: string;
  repoFullName: string;
  path: string;
  message: string;
}

export interface LoadReportSourcesResult {
  tables: Record<string, Record<string, unknown>[]>;
  loadedMeta: LoadedSourceMeta[];
  missingAccess: MissingSourceAccess[];
  errors: SourceLoadError[];
}

/**
 * Hydrate all declared `sources:` from GitHub Contents API (with permanent Git-SHA blob caching in Dexie)
 * and always attach built-in `cubic_issues` and `cubic_pull_requests` tables from local IndexedDB.
 */
export async function loadReportSources(
  sources: ReportSourceSpec[],
  contextRepoFullName?: string,
  options: { signal?: AbortSignal; forceRefresh?: boolean } = {}
): Promise<LoadReportSourcesResult> {
  const tables: Record<string, Record<string, unknown>[]> = {};
  const loadedMeta: LoadedSourceMeta[] = [];
  const missingAccess: MissingSourceAccess[] = [];
  const errors: SourceLoadError[] = [];

  // Always populate built-in Cubic workspace tables so reports work with zero external repos too
  const builtIn = await buildBuiltInTables(contextRepoFullName);
  tables.cubic_issues = builtIn.cubic_issues;
  tables.cubic_pull_requests = builtIn.cubic_pull_requests;

  if (sources.length === 0) {
    return { tables, loadedMeta, missingAccess, errors };
  }

  const settings = await getSettings();
  const sessionToken = await ensureFreshToken(settings.githubToken);

  for (const spec of sources) {
    const repoFullName = (spec.repo ?? contextRepoFullName ?? '').trim();
    const [owner, repo] = repoFullName.split('/');
    if (!owner || !repo) {
      errors.push({
        sourceName: spec.name,
        repoFullName,
        path: spec.path,
        message: 'Invalid repository name. Expected "owner/repo".',
      });
      continue;
    }

    const tokenRecord = await db.reportDataTokens.get(repoFullName.toLowerCase());
    const effectiveToken = tokenRecord?.token || sessionToken;
    const usedDedicatedToken = Boolean(tokenRecord?.token);

    try {
      const metaRes = await githubApi.getRepoContentMeta(owner, repo, spec.path, effectiveToken, {
        ref: spec.ref,
        signal: options.signal,
      });

      if (metaRes.kind === 'forbidden') {
        missingAccess.push({
          sourceName: spec.name,
          repoFullName,
          path: spec.path,
          status: metaRes.status,
          message: metaRes.message,
          hadDedicatedToken: usedDedicatedToken,
        });
        continue;
      }

      if (metaRes.kind === 'not_modified') {
        // Not expected when no ETag passed, skip gracefully
        tables[spec.name] = [];
        continue;
      }

      if (metaRes.kind === 'file') {
        const format = inferFormat(metaRes.name, spec.format);
        let text = metaRes.contentText;
        let cachedBlobs = 0;
        let fetchedBlobs = 0;

        if (!text && metaRes.sha) {
          const blobId = `${repoFullName.toLowerCase()}@${metaRes.sha}`;
          const cached = !options.forceRefresh ? await db.reportBlobs.get(blobId) : undefined;
          if (cached) {
            text = cached.content;
            cachedBlobs = 1;
            void db.reportBlobs.update(blobId, { lastAccessedAt: Date.now() });
          } else {
            const raw = await githubApi.getRepoRawBlob(owner, repo, metaRes.path, effectiveToken, {
              ref: spec.ref,
              signal: options.signal,
            });
            if (!raw.ok) {
              if (raw.status === 401 || raw.status === 403 || raw.status === 404) {
                missingAccess.push({
                  sourceName: spec.name,
                  repoFullName,
                  path: metaRes.path,
                  status: raw.status,
                  message: raw.message,
                  hadDedicatedToken: usedDedicatedToken,
                });
              } else {
                errors.push({
                  sourceName: spec.name,
                  repoFullName,
                  path: metaRes.path,
                  message: raw.message,
                });
              }
              continue;
            }
            text = raw.text;
            fetchedBlobs = 1;
            await cacheReportBlob(repoFullName, metaRes.sha, metaRes.path, text);
          }
        } else if (text && metaRes.sha) {
          fetchedBlobs = 1;
          await cacheReportBlob(repoFullName, metaRes.sha, metaRes.path, text);
        }

        const rows = parseTextToRows(text ?? '', format, spec.pathKey, metaRes.name);
        tables[spec.name] = rows;
        loadedMeta.push({
          name: spec.name,
          repoFullName,
          path: spec.path,
          rowCount: rows.length,
          fileCount: 1,
          cachedBlobs,
          fetchedBlobs,
          usedDedicatedToken,
        });
      } else if (metaRes.kind === 'dir') {
        const limit = spec.limit ?? 60;
        const matchingFiles = metaRes.entries
          .filter((e) => e.type === 'file' && isSupportedDataFile(e.name, spec.format))
          .sort((a, b) => b.name.localeCompare(a.name))
          .slice(0, limit);

        const allRows: Record<string, unknown>[] = [];
        let cachedBlobs = 0;
        let fetchedBlobs = 0;

        // Fetch blobs with modest concurrency (6 at a time)
        const concurrency = 6;
        for (let i = 0; i < matchingFiles.length; i += concurrency) {
          const batch = matchingFiles.slice(i, i + concurrency);
          const batchResults = await Promise.all(
            batch.map(async (entry) => {
              const blobId = `${repoFullName.toLowerCase()}@${entry.sha}`;
              const cached =
                !options.forceRefresh && entry.sha ? await db.reportBlobs.get(blobId) : undefined;
              if (cached) {
                cachedBlobs += 1;
                void db.reportBlobs.update(blobId, { lastAccessedAt: Date.now() });
                return { entry, text: cached.content };
              }
              const raw = await githubApi.getRepoRawBlob(owner, repo, entry.path, effectiveToken, {
                ref: spec.ref,
                signal: options.signal,
              });
              if (!raw.ok) {
                throw new Error(`Failed to fetch ${entry.path}: ${raw.message}`);
              }
              fetchedBlobs += 1;
              if (entry.sha) {
                await cacheReportBlob(repoFullName, entry.sha, entry.path, raw.text);
              }
              return { entry, text: raw.text };
            })
          );

          for (const { entry, text } of batchResults) {
            const fmt = inferFormat(entry.name, spec.format);
            const rows = parseTextToRows(text, fmt, spec.pathKey, entry.name);
            for (const r of rows) allRows.push(r);
          }
        }

        tables[spec.name] = allRows;
        loadedMeta.push({
          name: spec.name,
          repoFullName,
          path: spec.path,
          rowCount: allRows.length,
          fileCount: matchingFiles.length,
          cachedBlobs,
          fetchedBlobs,
          usedDedicatedToken,
        });
      }
    } catch (err) {
      errors.push({
        sourceName: spec.name,
        repoFullName,
        path: spec.path,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { tables, loadedMeta, missingAccess, errors };
}

async function cacheReportBlob(
  repoFullName: string,
  sha: string,
  path: string,
  content: string
): Promise<void> {
  if (!sha) return;
  const now = Date.now();
  await db.reportBlobs.put({
    id: `${repoFullName.toLowerCase()}@${sha}`,
    repoFullName: repoFullName.toLowerCase(),
    sha,
    path,
    content,
    sizeBytes: content.length,
    fetchedAt: now,
    lastAccessedAt: now,
  });
}

function inferFormat(fileName: string, override?: ReportSourceFormat): ReportSourceFormat {
  if (override) return override;
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.jsonl') || lower.endsWith('.ndjson')) return 'jsonl';
  return 'json';
}

function isSupportedDataFile(fileName: string, override?: ReportSourceFormat): boolean {
  const lower = fileName.toLowerCase();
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

/** Parse raw JSON, JSONL/NDJSON, or CSV text into an array of row objects */
export function parseTextToRows(
  text: string,
  format: ReportSourceFormat,
  pathKey?: string,
  sourceFileName?: string
): Record<string, unknown>[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  if (format === 'csv') {
    return parseCsv(trimmed, sourceFileName);
  }

  if (format === 'jsonl' || format === 'ndjson') {
    const rows: Record<string, unknown>[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const l = line.trim();
      if (!l) continue;
      const parsed = JSON.parse(l);
      rows.push(normalizeRowObject(parsed, sourceFileName));
    }
    return rows;
  }

  // JSON format
  let parsed: unknown = JSON.parse(trimmed);
  if (pathKey && parsed && typeof parsed === 'object') {
    for (const segment of pathKey.split('.')) {
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsed = (parsed as Record<string, unknown>)[segment];
      } else {
        parsed = undefined;
        break;
      }
    }
  }

  if (Array.isArray(parsed)) {
    return parsed.map((item) => normalizeRowObject(item, sourceFileName));
  }
  if (parsed && typeof parsed === 'object') {
    return [normalizeRowObject(parsed, sourceFileName)];
  }
  return [];
}

function normalizeRowObject(
  val: unknown,
  sourceFileName?: string
): Record<string, unknown> {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const obj = { ...(val as Record<string, unknown>) };
    if (sourceFileName && !('_source_file' in obj)) {
      obj._source_file = sourceFileName;
    }
    return obj;
  }
  return {
    value: val,
    ...(sourceFileName ? { _source_file: sourceFileName } : {}),
  };
}

/** RFC-4180 aware CSV parser with lightweight number/boolean coercion */
export function parseCsv(text: string, sourceFileName?: string): Record<string, unknown>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  if (rows.length < 2) return [];
  const headers = rows[0].map((h, idx) => h.trim() || `col_${idx + 1}`);
  const out: Record<string, unknown>[] = [];
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r];
    if (cells.length === 1 && cells[0].trim() === '') continue;
    const obj: Record<string, unknown> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = coerceCsvCell(cells[c] ?? '');
    }
    if (sourceFileName && !('_source_file' in obj)) {
      obj._source_file = sourceFileName;
    }
    out.push(obj);
  }
  return out;
}

function coerceCsvCell(raw: string): unknown {
  const s = raw.trim();
  if (s === '') return null;
  if (s === 'true' || s === 'TRUE') return 1;
  if (s === 'false' || s === 'FALSE') return 0;
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  return s;
}

/** Build built-in `cubic_issues` and `cubic_pull_requests` SQLite tables from local IndexedDB */
export async function buildBuiltInTables(repoFullName?: string): Promise<{
  cubic_issues: Record<string, unknown>[];
  cubic_pull_requests: Record<string, unknown>[];
}> {
  const [issues, pulls] = await Promise.all([
    repoFullName
      ? db.issues.where('repoFullName').equals(repoFullName).toArray()
      : db.issues.toArray(),
    repoFullName
      ? db.pullRequests.where('repoFullName').equals(repoFullName).toArray()
      : db.pullRequests.toArray(),
  ]);

  const cubic_issues = issues.map((i) => ({
    repo: i.repoFullName,
    number: i.number,
    title: i.title,
    state: i.state,
    state_reason: i.state_reason ?? null,
    status: i.issueStatus?.name ?? (i.state === 'closed' ? 'Done' : 'Open'),
    status_category: i.issueStatus?.category ?? null,
    type: i.issueType?.name ?? null,
    author: i.user?.login ?? null,
    assignees: i.assignees.map((a) => a.login).join(', '),
    labels: i.labels.join(', '),
    milestone: i.milestoneNumber ?? null,
    comments: i.commentsCount,
    created_at: i.created_at,
    updated_at: i.updated_at,
    closed_at: i.closed_at ?? null,
    url: i.html_url,
  }));

  const cubic_pull_requests = pulls.map((p) => {
    const isMerged = p.state === 'merged' || Boolean(p.mergedAt);
    return {
      repo: p.repoFullName,
      number: p.number,
      title: p.title,
      state: isMerged ? 'merged' : p.state,
      draft: p.isDraft ? 1 : 0,
      merged: isMerged ? 1 : 0,
      author: p.user?.login ?? null,
      assignees: p.assignees.map((a) => a.login).join(', '),
      labels: p.labels.join(', '),
      head_ref: p.headRef,
      base_ref: p.baseRef,
      additions: p.additions ?? null,
      deletions: p.deletions ?? null,
      changed_files: p.changedFiles ?? null,
      comments: p.commentsCount,
      created_at: p.created_at,
      updated_at: p.updated_at,
      merged_at: p.mergedAt ?? null,
      closed_at: p.closed_at ?? null,
      url: p.html_url,
    };
  });

  return { cubic_issues, cubic_pull_requests };
}
