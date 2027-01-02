import { db, getSettings, getWorkspaceEpoch } from '../../db/database';
import { ensureFreshToken, isPatAllowed, waitForAuthConfig } from '../authSession';
import { githubApi, GitHubApiError, validateRepoContentsTarget } from '../githubApi';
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
  offlineFallback?: boolean;
}

export interface MissingSourceAccess {
  sourceName: string;
  repoFullName: string;
  path: string;
  status: number;
  message: string;
  hadDedicatedToken: boolean;
}

export interface CrossRepoApprovalNeeded {
  sourceName: string;
  reportRepo: string;
  dataRepo: string;
  path: string;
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
  needsApproval: CrossRepoApprovalNeeded[];
  missingAccess: MissingSourceAccess[];
  errors: SourceLoadError[];
  warnings: string[];
}

const RESERVED_BUILTIN_TABLES = new Set(['cubic_issues', 'cubic_pull_requests']);
const MAX_SOURCES_PER_REPORT = 12;
const MAX_TOTAL_REPORT_BYTES = 40 * 1024 * 1024; // 40 MB aggregate per report execution
const LISTING_CACHE_PREFIX = 'report_meta:';

interface CachedListingMeta {
  kind: 'file' | 'dir';
  files: { name: string; path: string; sha: string }[];
  updatedAt: number;
}

/**
 * Hydrate all declared `sources:` from GitHub Contents + immutable Git Blobs API
 * (with SHA-addressed caching in Dexie, cross-repo consent enforcement, offline fallback,
 * resource budgets, and session-epoch logout guards).
 * Built-in `cubic_issues` and `cubic_pull_requests` tables are hydrated lazily when referenced
 * by SQL queries (or always when `queriesSql` is omitted).
 */
export async function loadReportSources(
  sources: ReportSourceSpec[],
  contextRepoFullName?: string,
  options: {
    signal?: AbortSignal;
    queriesSql?: string[];
  } = {}
): Promise<LoadReportSourcesResult> {
  const tables: Record<string, Record<string, unknown>[]> = {};
  const loadedMeta: LoadedSourceMeta[] = [];
  const needsApproval: CrossRepoApprovalNeeded[] = [];
  const missingAccess: MissingSourceAccess[] = [];
  const errors: SourceLoadError[] = [];
  const warnings: string[] = [];

  // Lazily populate built-in tables only when referenced by SQL (avoids cloning unused tables into the worker)
  const combinedSql = options.queriesSql ? options.queriesSql.join('\n') : null;
  const wantsIssues = combinedSql === null || /\bcubic_issues\b/i.test(combinedSql);
  const wantsPrs = combinedSql === null || /\bcubic_pull_requests\b/i.test(combinedSql);
  if (wantsIssues || wantsPrs) {
    const builtIn = await buildBuiltInTables(contextRepoFullName, {
      issues: wantsIssues,
      pullRequests: wantsPrs,
    });
    if (wantsIssues) tables.cubic_issues = builtIn.cubic_issues;
    if (wantsPrs) tables.cubic_pull_requests = builtIn.cubic_pull_requests;
  }

  if (sources.length === 0) {
    return { tables, loadedMeta, needsApproval, missingAccess, errors, warnings };
  }

  const effectiveSources = sources.slice(0, MAX_SOURCES_PER_REPORT);
  if (sources.length > MAX_SOURCES_PER_REPORT) {
    warnings.push(
      `Report declared ${sources.length} sources; capped at ${MAX_SOURCES_PER_REPORT} sources per report.`
    );
  }

  const epoch = getWorkspaceEpoch();
  const settings = await getSettings();
  const isOffline =
    Boolean(settings.offlineMode) ||
    (typeof navigator !== 'undefined' && navigator.onLine === false);
  if (!isOffline && !isPatAllowed()) {
    await waitForAuthConfig();
    if (getWorkspaceEpoch() !== epoch) {
      return { tables: {}, loadedMeta: [], needsApproval: [], missingAccess: [], errors: [], warnings: [] };
    }
  }
  const latestSettings = await getSettings();
  const sessionToken = isOffline ? '' : await ensureFreshToken(latestSettings.githubToken);
  if (getWorkspaceEpoch() !== epoch) {
    return { tables: {}, loadedMeta: [], needsApproval: [], missingAccess: [], errors: [], warnings: [] };
  }
  let totalBytesLoaded = 0;

  // Check if the report's host repository is private (trusted team members only)
  let contextRepoIsPrivate = false;
  if (contextRepoFullName) {
    const exactRepo = await db.repos.get(contextRepoFullName);
    const matchedRepo =
      exactRepo ??
      (await db.repos
        .filter((r) => r.fullName.toLowerCase() === contextRepoFullName.toLowerCase())
        .first());
    contextRepoIsPrivate = Boolean(matchedRepo?.private);
  }

  for (const spec of effectiveSources) {
    if (options.signal?.aborted) break;

    if (RESERVED_BUILTIN_TABLES.has(spec.name.toLowerCase())) {
      warnings.push(
        `Source "${spec.name}" ignored because "${spec.name.toLowerCase()}" is a reserved built-in Cubic table.`
      );
      continue;
    }

    const repoFullName = (spec.repo ?? contextRepoFullName ?? '').trim();
    const repoParts = repoFullName.split('/');
    const [owner, repo] = repoParts;
    if (repoParts.length !== 2 || !owner || !repo || !validateRepoContentsTarget(owner, repo, spec.path)) {
      errors.push({
        sourceName: spec.name,
        repoFullName,
        path: spec.path,
        message: 'Invalid repository ("owner/repo") or unsafe file path.',
      });
      continue;
    }

    if (getWorkspaceEpoch() !== epoch) break;
    const tokenRecord = isPatAllowed()
      ? await db.reportDataTokens.get(repoFullName.toLowerCase())
      : undefined;
    const usedDedicatedToken = Boolean(tokenRecord?.token);

    // Enforce explicit cross-repository approval when a report references a different repo.
    // Same-org reads are auto-approved ONLY when the report itself lives in a private repo
    // of the same organization. Public or unknown host repos and cross-org reads always
    // require explicit pair consent regardless of saved tokens.
    const contextOwner = contextRepoFullName?.split('/')[0]?.toLowerCase();
    const sameOrg = Boolean(contextOwner && contextOwner === owner.toLowerCase());
    const isCrossRepo =
      Boolean(contextRepoFullName) &&
      repoFullName.toLowerCase() !== contextRepoFullName!.toLowerCase();
    const autoApprovedSameOrg = sameOrg && contextRepoIsPrivate;
    if (isCrossRepo && !autoApprovedSameOrg) {
      const grantKey = `${contextRepoFullName!.toLowerCase()}->${repoFullName.toLowerCase()}`;
      const grant = await db.reportSourceGrants.get(grantKey);
      if (!grant) {
        needsApproval.push({
          sourceName: spec.name,
          reportRepo: contextRepoFullName!,
          dataRepo: repoFullName,
          path: spec.path,
        });
        continue;
      }
    }

    const listingCacheKey = `${LISTING_CACHE_PREFIX}${repoFullName.toLowerCase()}:${spec.ref ?? 'HEAD'}:${spec.path}:fmt=${spec.format ?? 'auto'}:lim=${spec.limit ?? 60}`;

    // Offline path: hydrate cleanly from cached listing + cached immutable SHA blobs
    if (isOffline) {
      const budgetRef = { bytes: totalBytesLoaded };
      const offlineLoaded = await loadSourceFromOfflineCache(
        listingCacheKey,
        spec,
        repoFullName,
        warnings,
        budgetRef
      );
      totalBytesLoaded = budgetRef.bytes;
      if (offlineLoaded) {
        tables[spec.name] = offlineLoaded.rows;
        loadedMeta.push(offlineLoaded.meta);
      } else {
        errors.push({
          sourceName: spec.name,
          repoFullName,
          path: spec.path,
          message: 'Offline and this source has not been cached locally yet.',
        });
      }
      continue;
    }

    const effectiveToken = tokenRecord?.token || sessionToken;

    try {
      const metaRes = await githubApi.getRepoContentMeta(owner, repo, spec.path, effectiveToken, {
        ref: spec.ref,
        signal: options.signal,
        skipGlobalBudget: usedDedicatedToken,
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
        const budgetRef = { bytes: totalBytesLoaded };
        const fallback = await loadSourceFromOfflineCache(
          listingCacheKey,
          spec,
          repoFullName,
          warnings,
          budgetRef
        );
        totalBytesLoaded = budgetRef.bytes;
        tables[spec.name] = fallback?.rows ?? [];
        if (fallback) loadedMeta.push(fallback.meta);
        continue;
      }

      if (metaRes.kind === 'file') {
        const format = inferFormat(metaRes.name, spec.format);
        let text: string | undefined;
        let fileBytes = 0;
        let cachedBlobs = 0;
        let fetchedBlobs = 0;

        const blobId = metaRes.sha ? `${repoFullName.toLowerCase()}@${metaRes.sha}` : '';
        const cached = blobId ? await db.reportBlobs.get(blobId) : undefined;

        if (cached) {
          text = cached.content;
          fileBytes = cached.sizeBytes;
          cachedBlobs = 1;
          void db.reportBlobs.update(blobId, { lastAccessedAt: Date.now() }).catch(() => {});
        } else if (metaRes.contentText !== undefined) {
          // Base64 content came directly in the same Contents response matching metaRes.sha
          text = metaRes.contentText;
          fileBytes = utf8ByteLength(text);
          fetchedBlobs = 1;
        } else if (metaRes.sha) {
          // Large file (>1 MB): fetch strictly by immutable SHA via /git/blobs/{sha}
          const raw = await githubApi.getRepoGitBlob(owner, repo, metaRes.sha, effectiveToken, {
            signal: options.signal,
            skipGlobalBudget: usedDedicatedToken,
          });
          if (options.signal?.aborted) break;
          if (!raw.ok) {
            if (!raw.isRateLimit && (raw.status === 401 || raw.status === 403 || raw.status === 404)) {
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
          fileBytes = raw.byteLength;
          fetchedBlobs = 1;
        }

        if (options.signal?.aborted) break;

        if (totalBytesLoaded + fileBytes > MAX_TOTAL_REPORT_BYTES) {
          errors.push({
            sourceName: spec.name,
            repoFullName,
            path: spec.path,
            message: 'Report exceeded the 40 MB total data budget.',
          });
          break;
        }

        totalBytesLoaded += fileBytes;
        if (fetchedBlobs > 0 && metaRes.sha && text !== undefined) {
          await cacheReportBlob(
            repoFullName,
            metaRes.sha,
            metaRes.path,
            text,
            fileBytes,
            epoch,
            options.signal
          );
        }

        await saveListingCache(
          listingCacheKey,
          repoFullName,
          { kind: 'file', files: [{ name: metaRes.name, path: metaRes.path, sha: metaRes.sha }], updatedAt: Date.now() },
          epoch,
          options.signal
        );

        const parsed = parseTextToRowsWithWarnings(text ?? '', format, spec.pathKey, metaRes.name);
        for (const w of parsed.warnings) warnings.push(`${spec.name}: ${w}`);
        tables[spec.name] = parsed.rows;
        loadedMeta.push({
          name: spec.name,
          repoFullName,
          path: spec.path,
          rowCount: parsed.rows.length,
          fileCount: 1,
          cachedBlobs,
          fetchedBlobs,
          usedDedicatedToken,
        });
      } else if (metaRes.kind === 'dir') {
        if (metaRes.entries.length >= 1000) {
          warnings.push(
            `Source "${spec.name}" directory hit GitHub's 1,000-file Contents API limit; newer files beyond 1,000 may not appear.`
          );
        }

        const limit = spec.limit ?? 60;
        const matchingFiles = metaRes.entries
          .filter((e) => e.type === 'file' && isSupportedDataFile(e.name, spec.format))
          // Code-unit descending sort (consistent across all locales for ISO date filenames)
          .sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
          .slice(0, limit);

        const allRows: Record<string, unknown>[] = [];
        let cachedBlobs = 0;
        let fetchedBlobs = 0;
        let sawAccessFailure: { status: number; message: string } | null = null;
        let firstDownloadError: string | null = null;
        let skippedFiles = 0;
        let budgetExceeded = false;
        const loadedFileEntries: { name: string; path: string; sha: string }[] = [];

        const concurrency = 6;
        for (let i = 0; i < matchingFiles.length; i += concurrency) {
          if (options.signal?.aborted || budgetExceeded) break;
          const batch = matchingFiles.slice(i, i + concurrency);
          const settled = await Promise.allSettled(
            batch.map(async (entry) => {
              const blobId = entry.sha ? `${repoFullName.toLowerCase()}@${entry.sha}` : '';
              const cached = blobId ? await db.reportBlobs.get(blobId) : undefined;
              if (cached) {
                void db.reportBlobs.update(blobId, { lastAccessedAt: Date.now() }).catch(() => {});
                return { entry, text: cached.content, byteLength: cached.sizeBytes, fromCache: true };
              }
              // Fetch strictly by immutable SHA via /git/blobs/{sha} (never races with branch pushes!)
              const raw = entry.sha
                ? await githubApi.getRepoGitBlob(owner, repo, entry.sha, effectiveToken, {
                    signal: options.signal,
                    skipGlobalBudget: usedDedicatedToken,
                  })
                : await githubApi.getRepoRawBlob(owner, repo, entry.path, effectiveToken, {
                    ref: spec.ref,
                    signal: options.signal,
                    skipGlobalBudget: usedDedicatedToken,
                  });
              if (!raw.ok) {
                if (!raw.isRateLimit && (raw.status === 401 || raw.status === 403 || raw.status === 404)) {
                  sawAccessFailure = { status: raw.status, message: raw.message };
                }
                throw new Error(`${entry.name}: ${raw.message}`);
              }
              return { entry, text: raw.text, byteLength: raw.byteLength, fromCache: false };
            })
          );

          if (options.signal?.aborted) break;

          for (const outcome of settled) {
            if (outcome.status === 'rejected') {
              skippedFiles += 1;
              if (!firstDownloadError) {
                firstDownloadError =
                  outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
              }
              continue;
            }
            const { entry, text, byteLength, fromCache } = outcome.value;
            if (totalBytesLoaded + byteLength > MAX_TOTAL_REPORT_BYTES) {
              budgetExceeded = true;
              warnings.push(
                `Source "${spec.name}" stopped early after reaching the 40 MB report data budget.`
              );
              break;
            }
            totalBytesLoaded += byteLength;
            if (fromCache) {
              cachedBlobs += 1;
            } else {
              fetchedBlobs += 1;
              if (entry.sha) {
                await cacheReportBlob(
                  repoFullName,
                  entry.sha,
                  entry.path,
                  text,
                  byteLength,
                  epoch,
                  options.signal
                );
              }
            }
            try {
              const fmt = inferFormat(entry.name, spec.format);
              const parsed = parseTextToRowsWithWarnings(text, fmt, spec.pathKey, entry.name);
              for (const w of parsed.warnings) warnings.push(`${spec.name}/${entry.name}: ${w}`);
              for (const r of parsed.rows) allRows.push(r);
              loadedFileEntries.push({ name: entry.name, path: entry.path, sha: entry.sha });
            } catch (parseErr) {
              skippedFiles += 1;
              warnings.push(
                `Skipped malformed file ${entry.name} in "${spec.name}": ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`
              );
            }
          }
        }

        // Never commit partial/empty results or overwrite the offline cache on cancellation
        if (options.signal?.aborted) break;

        if (sawAccessFailure && loadedFileEntries.length === 0) {
          const fail = sawAccessFailure as { status: number; message: string };
          missingAccess.push({
            sourceName: spec.name,
            repoFullName,
            path: spec.path,
            status: fail.status,
            message: fail.message,
            hadDedicatedToken: usedDedicatedToken,
          });
          continue;
        }

        if (matchingFiles.length > 0 && loadedFileEntries.length === 0) {
          errors.push({
            sourceName: spec.name,
            repoFullName,
            path: spec.path,
            message: firstDownloadError
              ? `Failed to load files in "${spec.path}" (${firstDownloadError}).`
              : `All ${matchingFiles.length} matching files in "${spec.path}" failed to load.`,
          });
          continue;
        }

        if (skippedFiles > 0) {
          warnings.push(
            `Source "${spec.name}" skipped ${skippedFiles} unreadable or malformed ${skippedFiles === 1 ? 'file' : 'files'}.`
          );
        }

        // Persist offline listing cache only after a complete, uninterrupted directory load
        if (!budgetExceeded && skippedFiles === 0) {
          await saveListingCache(
            listingCacheKey,
            repoFullName,
            { kind: 'dir', files: loadedFileEntries, updatedAt: Date.now() },
            epoch,
            options.signal
          );
        }

        tables[spec.name] = allRows;
        loadedMeta.push({
          name: spec.name,
          repoFullName,
          path: spec.path,
          rowCount: allRows.length,
          fileCount: loadedFileEntries.length,
          cachedBlobs,
          fetchedBlobs,
          usedDedicatedToken,
        });
      }
    } catch (err) {
      if (err instanceof GitHubApiError && err.isRateLimit) {
        errors.push({
          sourceName: spec.name,
          repoFullName,
          path: spec.path,
          message: `GitHub API rate limit reached: ${err.message}`,
        });
      } else {
        errors.push({
          sourceName: spec.name,
          repoFullName,
          path: spec.path,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  return { tables, loadedMeta, needsApproval, missingAccess, errors, warnings };
}

function utf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).byteLength;
}

async function saveListingCache(
  key: string,
  repoFullName: string,
  meta: CachedListingMeta,
  epoch: number,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted || getWorkspaceEpoch() !== epoch) return;
  try {
    await db.httpCache.put({
      key,
      scope: 'repo_contents',
      url: key,
      repoFullName: repoFullName.toLowerCase(),
      etag: JSON.stringify(meta),
      checkedAt: Date.now(),
    });
  } catch {
    // non-fatal offline hint
  }
}

async function loadSourceFromOfflineCache(
  listingCacheKey: string,
  spec: ReportSourceSpec,
  repoFullName: string,
  warnings: string[],
  budgetRef: { bytes: number }
): Promise<{ rows: Record<string, unknown>[]; meta: LoadedSourceMeta } | null> {
  const rec = await db.httpCache.get(listingCacheKey);
  if (!rec?.etag) return null;
  let meta: CachedListingMeta;
  try {
    meta = JSON.parse(rec.etag) as CachedListingMeta;
  } catch {
    return null;
  }
  const allRows: Record<string, unknown>[] = [];
  let cachedBlobs = 0;
  let missingBlobs = 0;
  for (const f of meta.files) {
    if (!f.sha) continue;
    const blob = await db.reportBlobs.get(`${repoFullName.toLowerCase()}@${f.sha}`);
    if (!blob) {
      missingBlobs += 1;
      continue;
    }
    if (budgetRef.bytes + blob.sizeBytes > MAX_TOTAL_REPORT_BYTES) {
      warnings.push(
        `Offline source "${spec.name}" stopped early after reaching the 40 MB report data budget.`
      );
      break;
    }
    budgetRef.bytes += blob.sizeBytes;
    cachedBlobs += 1;
    const fmt = inferFormat(f.name, spec.format);
    const parsed = parseTextToRowsWithWarnings(blob.content, fmt, spec.pathKey, f.name);
    for (const w of parsed.warnings) warnings.push(`${spec.name}/${f.name}: ${w}`);
    for (const r of parsed.rows) allRows.push(r);
  }
  if (cachedBlobs === 0 && meta.files.length > 0) return null;
  if (missingBlobs > 0) {
    warnings.push(
      `Offline source "${spec.name}" is missing ${missingBlobs} cached ${missingBlobs === 1 ? 'file' : 'files'} that were evicted locally; reconnect to reload complete data.`
    );
  }
  return {
    rows: allRows,
    meta: {
      name: spec.name,
      repoFullName,
      path: spec.path,
      rowCount: allRows.length,
      fileCount: cachedBlobs,
      cachedBlobs,
      fetchedBlobs: 0,
      usedDedicatedToken: false,
      offlineFallback: true,
    },
  };
}

async function cacheReportBlob(
  repoFullName: string,
  sha: string,
  path: string,
  content: string,
  sizeBytes: number,
  epoch: number,
  signal?: AbortSignal
): Promise<void> {
  if (!sha || signal?.aborted || getWorkspaceEpoch() !== epoch) return;
  const now = Date.now();
  await db.reportBlobs.put({
    id: `${repoFullName.toLowerCase()}@${sha}`,
    repoFullName: repoFullName.toLowerCase(),
    sha,
    path,
    content,
    sizeBytes,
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
  return parseTextToRowsWithWarnings(text, format, pathKey, sourceFileName).rows;
}

export function parseTextToRowsWithWarnings(
  text: string,
  format: ReportSourceFormat,
  pathKey?: string,
  sourceFileName?: string
): { rows: Record<string, unknown>[]; warnings: string[] } {
  const warnings: string[] = [];
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return { rows: [], warnings };

  if (format === 'csv') {
    return { rows: parseCsv(trimmed, sourceFileName), warnings };
  }

  if (format === 'jsonl' || format === 'ndjson') {
    const rows: Record<string, unknown>[] = [];
    const lines = trimmed.split(/\r?\n/);
    let badLines = 0;
    for (let idx = 0; idx < lines.length; idx++) {
      const l = lines[idx].trim();
      if (!l) continue;
      try {
        const parsed = JSON.parse(l);
        rows.push(normalizeRowObject(parsed, sourceFileName));
      } catch (err) {
        badLines += 1;
        if (badLines <= 3) {
          warnings.push(
            `Skipped malformed JSONL at line ${idx + 1}: ${err instanceof Error ? err.message : 'invalid JSON'}`
          );
        }
      }
    }
    if (badLines > 3) {
      warnings.push(`Skipped ${badLines - 3} additional malformed JSONL lines.`);
    }
    return { rows, warnings };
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
    return {
      rows: parsed.map((item) => normalizeRowObject(item, sourceFileName)),
      warnings,
    };
  }
  if (parsed && typeof parsed === 'object') {
    return { rows: [normalizeRowObject(parsed, sourceFileName)], warnings };
  }
  return { rows: [], warnings };
}

function normalizeRowObject(
  val: unknown,
  sourceFileName?: string
): Record<string, unknown> {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const obj: Record<string, unknown> = Object.assign(Object.create(null), val);
    if (sourceFileName && !('_source_file' in obj)) {
      obj._source_file = sourceFileName;
    }
    return obj;
  }
  const obj: Record<string, unknown> = Object.create(null);
  obj.value = val;
  if (sourceFileName) obj._source_file = sourceFileName;
  return obj;
}

interface CsvCell {
  value: string;
  quoted: boolean;
}

/**
 * RFC-4180 aware CSV parser with safe type coercion:
 * - Strips UTF-8 BOM (`\uFEFF`)
 * - Preserves quoted fields as strings (so `"02134"` and `"1.10"` stay strings)
 * - Never corrupts leading-zero IDs (`007`) or >53-bit integers outside `Number.isSafeInteger`
 * - Disambiguates duplicate header names cleanly
 */
export function parseCsv(text: string, sourceFileName?: string): Record<string, unknown>[] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: CsvCell[][] = [];
  let row: CsvCell[] = [];
  let field = '';
  let inQuotes = false;
  let wasQuoted = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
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

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      wasQuoted = true;
    } else if (ch === ',') {
      row.push({ value: field, quoted: wasQuoted });
      field = '';
      wasQuoted = false;
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      row.push({ value: field, quoted: wasQuoted });
      rows.push(row);
      row = [];
      field = '';
      wasQuoted = false;
    } else if (ch === '\n') {
      row.push({ value: field, quoted: wasQuoted });
      rows.push(row);
      row = [];
      field = '';
      wasQuoted = false;
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push({ value: field, quoted: wasQuoted });
    rows.push(row);
  }

  if (rows.length < 2) return [];
  const usedHeaders = new Set<string>();
  const headers = rows[0].map((h, idx) => {
    const base = h.value.trim() || `col_${idx + 1}`;
    let candidate = base;
    let suffix = 2;
    while (usedHeaders.has(candidate.toLowerCase())) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    usedHeaders.add(candidate.toLowerCase());
    return candidate;
  });

  const out: Record<string, unknown>[] = [];
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r];
    if (cells.length === 1 && !cells[0].quoted && cells[0].value.trim() === '') continue;
    const obj: Record<string, unknown> = Object.create(null);
    for (let c = 0; c < headers.length; c++) {
      const cell = cells[c];
      obj[headers[c]] = cell ? coerceCsvCell(cell.value, cell.quoted) : null;
    }
    if (sourceFileName && !('_source_file' in obj)) {
      obj._source_file = sourceFileName;
    }
    out.push(obj);
  }
  return out;
}

function coerceCsvCell(raw: string, quoted: boolean): unknown {
  if (quoted) {
    return raw;
  }
  const s = raw.trim();
  if (s === '') return null;
  if (s === 'true' || s === 'TRUE' || s === 'True') return 1;
  if (s === 'false' || s === 'FALSE' || s === 'False') return 0;
  // Preserve leading-zero multi-digit IDs / zip codes (e.g. "007", "02134") as strings
  if (/^-?0\d+$/.test(s)) return s;
  if (/^-?\d+$/.test(s)) {
    const n = Number(s);
    // Preserve >53-bit IDs as exact strings instead of silently rounding
    return Number.isSafeInteger(n) ? n : s;
  }
  if (/^-?\d+\.\d+$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  return s;
}

/** Build built-in `cubic_issues` and `cubic_pull_requests` SQLite tables from local IndexedDB */
export async function buildBuiltInTables(
  repoFullName?: string,
  which: { issues?: boolean; pullRequests?: boolean } = { issues: true, pullRequests: true }
): Promise<{
  cubic_issues: Record<string, unknown>[];
  cubic_pull_requests: Record<string, unknown>[];
}> {
  const lowerTarget = repoFullName?.toLowerCase();
  const [issues, pulls] = await Promise.all([
    which.issues
      ? lowerTarget
        ? db.issues.filter((i) => i.repoFullName.toLowerCase() === lowerTarget).toArray()
        : db.issues.toArray()
      : Promise.resolve([]),
    which.pullRequests
      ? lowerTarget
        ? db.pullRequests.filter((p) => p.repoFullName.toLowerCase() === lowerTarget).toArray()
        : db.pullRequests.toArray()
      : Promise.resolve([]),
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
