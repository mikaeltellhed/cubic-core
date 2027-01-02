import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Database, Moon, RefreshCw, Sun } from 'lucide-react';
import { extractReportStateSearch } from '../../utils/router';
import { ReportRenderer, type ReportEngineStatus } from './ReportRenderer';

interface PreviewPayload {
  fileName: string;
  filePath: string;
  markdown: string;
  tables: Record<string, Record<string, unknown>[]>;
  warnings?: string[];
  error?: string;
  loadedAt: string;
}

export const LocalReportPreview: React.FC = () => {
  const [payload, setPayload] = useState<PreviewPayload | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [engineStatus, setEngineStatus] = useState<ReportEngineStatus | null>(null);
  const [copied, setCopied] = useState(false);

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = window.localStorage.getItem('cubic_preview_theme');
    if (saved === 'dark' || saved === 'light') return saved;
    return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
  });

  const [reportStateSearch, setReportStateSearch] = useState<string>(() =>
    extractReportStateSearch(window.location.search)
  );

  // Sync theme to document root
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
      root.setAttribute('data-theme', 'dark');
    } else {
      root.classList.remove('dark');
      root.setAttribute('data-theme', 'light');
    }
    window.localStorage.setItem('cubic_preview_theme', theme);
  }, [theme]);

  // Keep reportStateSearch synced on browser Back / Forward
  useEffect(() => {
    const onPopState = () => {
      setReportStateSearch(extractReportStateSearch(window.location.search));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleStateSearchChange = useCallback(
    (nextSearch: string, mode: 'replace' | 'push' = 'replace') => {
      const normalized = nextSearch.startsWith('?')
        ? nextSearch
        : nextSearch
          ? `?${nextSearch}`
          : '';
      const current = extractReportStateSearch(window.location.search);
      if (normalized === current) return;
      const nextUrl = `${window.location.pathname}${normalized}`;
      if (mode === 'push') {
        window.history.pushState(null, '', nextUrl);
      } else {
        window.history.replaceState(null, '', nextUrl);
      }
      setReportStateSearch(normalized);
    },
    []
  );

  const loadSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const loadPreview = useCallback(async (bumpNonce = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++loadSeqRef.current;

    setLoading(true);
    setFetchError(null);
    try {
      const res = await fetch('/__cubic-preview-data', {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Preview endpoint returned HTTP ${res.status}`);
      }
      const data = (await res.json()) as PreviewPayload;
      if (seq !== loadSeqRef.current) return;
      setPayload(data);
      if (bumpNonce) setReloadNonce((n) => n + 1);
    } catch (err) {
      if (controller.signal.aborted || seq !== loadSeqRef.current) return;
      setFetchError(err instanceof Error ? err.message : 'Failed to load local preview data.');
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPreview(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [loadPreview]);

  // Instant live reload when watched report or fixture files change on disk
  useEffect(() => {
    if (import.meta.hot) {
      const handler = () => {
        void loadPreview(true);
      };
      import.meta.hot.on('cubic-preview:update', handler);
      return () => {
        import.meta.hot?.off('cubic-preview:update', handler);
      };
    }
    return undefined;
  }, [loadPreview]);

  const handleCopyLink = () => {
    void navigator.clipboard?.writeText(window.location.href).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col">
      {/* Compact Preview Toolbar */}
      <header className="sticky top-0 z-30 h-12 px-4 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-fg)] shrink-0">
            <Database className="w-3 h-3" />
            Local Preview
          </span>
          <span
            className="text-[13px] font-medium text-[var(--text-primary)] truncate font-mono-tabular"
            title={payload?.filePath}
          >
            {payload?.fileName ?? 'Loading…'}
          </span>
          {engineStatus && (
            <span className="hidden sm:inline text-[11.5px] font-mono-tabular text-[var(--text-muted)] shrink-0">
              {engineStatus.loading
                ? 'Running SQLite…'
                : `${engineStatus.queriesCount} ${engineStatus.queriesCount === 1 ? 'query' : 'queries'} · ${engineStatus.totalDurationMs}ms`}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {reportStateSearch && (
            <span
              className="hidden md:inline-block max-w-[260px] truncate text-[11px] font-mono-tabular px-2 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]"
              title={reportStateSearch}
            >
              {reportStateSearch}
            </span>
          )}

          <button
            type="button"
            onClick={handleCopyLink}
            title="Copy shareable URL with current ?r.* state"
            className="h-7 px-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-[var(--success-fg)]" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copy link</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void loadPreview(true)}
            title="Reload report & fixture files from disk"
            className="h-7 w-7 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center cursor-pointer"
            aria-label="Reload report"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={theme === 'dark' ? 'Switch to Light mode' : 'Switch to Dark mode'}
            className="h-7 px-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer"
            aria-label={theme === 'dark' ? 'Switch to Light mode' : 'Switch to Dark mode'}
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>
        </div>
      </header>

      {/* Main Report Canvas */}
      <main className="flex-1 w-full max-w-[960px] mx-auto px-6 py-8">
        {fetchError && (
          <div className="rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-soft)] p-4 text-[13px] text-[var(--danger-fg)]">
            {fetchError}
          </div>
        )}

        {payload?.error && (
          <div className="rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-soft)] p-4 text-[13px] text-[var(--danger-fg)] mb-4">
            {payload.error}
          </div>
        )}

        {payload?.warnings && payload.warnings.length > 0 && (
          <div className="rounded-lg border border-[var(--warning)]/35 bg-[var(--warning-soft)] p-3 text-[12px] text-[var(--warning-fg)] mb-4 space-y-1">
            {payload.warnings.map((w, i) => (
              <div key={i}>{w}</div>
            ))}
          </div>
        )}

        {payload && !payload.error && (
          <ReportRenderer
            markdown={payload.markdown}
            overrideTables={payload.tables}
            refreshNonce={reloadNonce}
            reportStateSearch={reportStateSearch}
            onReportStateSearchChange={handleStateSearchChange}
            onEngineStatus={setEngineStatus}
          />
        )}
      </main>
    </div>
  );
};
