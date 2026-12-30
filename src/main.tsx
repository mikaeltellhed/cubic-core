import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
