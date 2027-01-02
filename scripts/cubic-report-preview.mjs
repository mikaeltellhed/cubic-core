#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');

function printUsage() {
  console.log(`Usage:
  pnpm report:preview <report.md> [--data [source=]path ...] [--port 5175]

Options:
  --data [source=]path    Bind a local JSON/JSONL/CSV file or directory to a report source
  --port <port>           Port for the local preview dev server (default: 5175)

Example:
  pnpm report:preview .cubic/reports/evals.md --data results=results.json`);
}

function inferFormat(fileName, override) {
  if (override) return override;
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.jsonl') || lower.endsWith('.ndjson')) return 'jsonl';
  return 'json';
}

function isSupportedDataFile(name, override) {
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

function parseArgs(argv) {
  let reportPath = '';
  let port = 5175;
  const dataFlags = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    }
    if (arg === '--port') {
      const next = Number(argv[++i]);
      if (!Number.isInteger(next) || next <= 0 || next > 65535) {
        throw new Error('Invalid --port value');
      }
      port = next;
      continue;
    }
    if (arg === '--data' || arg === '-d') {
      const next = argv[++i];
      if (!next) throw new Error('--data requires a value like name=path.json');
      const eq = next.indexOf('=');
      if (eq > 0) {
        dataFlags.push({ name: next.slice(0, eq).trim(), path: resolve(next.slice(eq + 1).trim()) });
      } else {
        dataFlags.push({ path: resolve(next.trim()) });
      }
      continue;
    }
    if (!arg.startsWith('-') && !reportPath) {
      reportPath = resolve(arg);
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  if (!reportPath) {
    printUsage();
    process.exit(1);
  }

  return { reportPath, port, dataFlags };
}

async function main() {
  const { reportPath, port, dataFlags } = parseArgs(process.argv.slice(2));
  const watchedPaths = [reportPath, ...dataFlags.map((d) => d.path)];

  let server;
  const loadPayload = async () => {
    try {
      const { compileReport } = await server.ssrLoadModule('/src/services/reports/compiler.ts');
      const { parseTextToRowsWithWarnings } = await server.ssrLoadModule(
        '/src/services/reports/dataLoader.ts'
      );

      const markdown = readFileSync(reportPath, 'utf8');
      const compiled = compileReport(markdown);
      const tables = {};
      const warnings = [];

      const loadPath = (targetPath, format, pathKey, limit = 60) => {
        const st = statSync(targetPath);
        if (st.isFile()) {
          const name = basename(targetPath);
          const text = readFileSync(targetPath, 'utf8');
          return parseTextToRowsWithWarnings(text, inferFormat(name, format), pathKey, name);
        }
        if (st.isDirectory()) {
          const entries = readdirSync(targetPath)
            .filter((name) => {
              try {
                return statSync(join(targetPath, name)).isFile() && isSupportedDataFile(name, format);
              } catch {
                return false;
              }
            })
            .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
            .slice(0, limit);
          const allRows = [];
          const w = [];
          for (const name of entries) {
            const text = readFileSync(join(targetPath, name), 'utf8');
            const parsed = parseTextToRowsWithWarnings(
              text,
              inferFormat(name, format),
              pathKey,
              name
            );
            w.push(...parsed.warnings.map((msg) => `${name}: ${msg}`));
            allRows.push(...parsed.rows);
          }
          return { rows: allRows, warnings: w };
        }
        throw new Error(`Unsupported path: ${targetPath}`);
      };

      const specByName = new Map(compiled.sources.map((s) => [s.name, s]));
      for (const df of dataFlags) {
        let sourceName = df.name;
        if (!sourceName) {
          if (compiled.sources.length === 1) {
            sourceName = compiled.sources[0].name;
          } else {
            sourceName = basename(df.path).replace(/\.[^.]+$/, '');
          }
        }
        const spec = specByName.get(sourceName);
        const loaded = loadPath(df.path, spec?.format, spec?.pathKey, spec?.limit ?? 60);
        tables[sourceName] = loaded.rows;
        warnings.push(...loaded.warnings.map((w) => `[${sourceName}] ${w}`));
      }

      return {
        fileName: basename(reportPath),
        filePath: basename(reportPath),
        markdown,
        tables,
        warnings,
        loadedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        fileName: basename(reportPath),
        filePath: basename(reportPath),
        markdown: '',
        tables: {},
        error: err instanceof Error ? err.message : String(err),
        loadedAt: new Date().toISOString(),
      };
    }
  };

  const isLoopbackHostHeader = (hostHeader) => {
    if (!hostHeader || typeof hostHeader !== 'string') return false;
    const h = hostHeader.trim().toLowerCase();
    return (
      /^localhost(:\d+)?$/.test(h) ||
      /^127\.0\.0\.1(:\d+)?$/.test(h) ||
      /^\[::1\](:\d+)?$/.test(h)
    );
  };

  server = await createServer({
    root: rootDir,
    server: {
      host: '127.0.0.1',
      port,
      strictPort: false,
    },
    plugins: [
      {
        name: 'cubic-local-report-preview',
        configureServer(devServer) {
          for (const p of watchedPaths) {
            devServer.watcher.add(p);
          }
          const notifyIfWatched = (changedPath) => {
            const abs = resolve(changedPath);
            if (watchedPaths.some((p) => abs === p || abs.startsWith(p + '/'))) {
              devServer.ws.send({ type: 'custom', event: 'cubic-preview:update', data: { path: basename(abs) } });
            }
          };
          devServer.watcher.on('change', notifyIfWatched);
          devServer.watcher.on('add', notifyIfWatched);
          devServer.watcher.on('unlink', notifyIfWatched);

          devServer.middlewares.use('/__cubic-preview-data', async (req, res) => {
            // Strict loopback Host & Origin check to prevent DNS-rebinding / cross-site fixture reads
            if (!isLoopbackHostHeader(req.headers.host)) {
              res.statusCode = 403;
              res.end('Forbidden host');
              return;
            }
            const origin = req.headers.origin;
            if (origin) {
              try {
                const u = new URL(origin);
                if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname.toLowerCase())) {
                  res.statusCode = 403;
                  res.end('Forbidden origin');
                  return;
                }
              } catch {
                res.statusCode = 403;
                res.end('Forbidden origin');
                return;
              }
            }
            const secFetchSite = req.headers['sec-fetch-site'];
            if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
              res.statusCode = 403;
              res.end('Forbidden cross-site request');
              return;
            }

            const payload = await loadPayload();
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(JSON.stringify(payload));
          });
        },
      },
    ],
  });

  await server.listen();
  const address = server.httpServer?.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  console.log(`\nCubic Report Local Preview ready:\n  http://localhost:${actualPort}/__preview\n`);
  console.log(`Watching:\n${watchedPaths.map((p) => `  - ${p}`).join('\n')}\n`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
