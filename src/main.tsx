import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

const LocalReportPreview = import.meta.env.DEV
  ? lazy(() =>
      import('./components/reports/LocalReportPreview').then((m) => ({
        default: m.LocalReportPreview,
      }))
    )
  : null;

// Recover cleanly if a long-lived tab tries to load a hashed chunk replaced by a new deploy
window.addEventListener('vite:preloadError', (event) => {
  const key = 'cubic_chunk_reload_at';
  const lastReload = Number(sessionStorage.getItem(key) ?? '0');
  if (Date.now() - lastReload > 15_000) {
    event.preventDefault();
    sessionStorage.setItem(key, String(Date.now()));
    window.location.reload();
  }
});

const isLocalReportPreview =
  import.meta.env.DEV &&
  LocalReportPreview !== null &&
  window.location.pathname === '/__preview';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isLocalReportPreview && LocalReportPreview ? (
      <Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-[var(--bg-primary)] text-[var(--text-muted)] text-[13px]">
            Loading local report preview…
          </div>
        }
      >
        <LocalReportPreview />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>
);
