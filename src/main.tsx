import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
const port = typeof window !== 'undefined' ? window.location.port : '';
const isLocalDesktopHost = hostname === '127.0.0.1' || (hostname === 'localhost' && port === '41937');

function handleHashMigration(): void {
  if (typeof window === 'undefined') return;
  const hash = window.location.hash || '';
  if (!hash.startsWith('#lg_migrate=')) return;
  try {
    const raw = decodeURIComponent(hash.slice('#lg_migrate='.length));
    const data = JSON.parse(raw) as Record<string, string>;
    if (data && typeof data === 'object' && !localStorage.getItem('ledgergrid_offline_companies_v1')) {
      for (const [k, v] of Object.entries(data)) {
        if (k.startsWith('ledgergrid_') && typeof v === 'string') {
          localStorage.setItem(k, v);
        }
      }
    }
    localStorage.setItem('lg_migrated_127_done', '1');
  } catch {
    // ignore malformed hash
  }
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
}

async function maybeMigrateFromLoopback(): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  if (hostname === '127.0.0.1' && window.location.search.includes('lg_export_to_localhost=1')) {
    const payload: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('ledgergrid_')) {
        const val = localStorage.getItem(k);
        if (val !== null) payload[k] = val;
      }
    }
    const targetPort = port ? `:${port}` : '';
    window.location.replace(
      `http://localhost${targetPort}/#lg_migrate=${encodeURIComponent(JSON.stringify(payload))}`,
    );
    return true;
  }

  handleHashMigration();

  if (
    hostname === 'localhost' &&
    port === '41937' &&
    !localStorage.getItem('lg_migrated_127_done') &&
    !localStorage.getItem('ledgergrid_offline_companies_v1')
  ) {
    localStorage.setItem('lg_migrated_127_done', '1');
    try {
      const ctrl = new AbortController();
      const t = window.setTimeout(() => ctrl.abort(), 180);
      const res = await fetch('http://127.0.0.1:41937/__lg_version', {
        cache: 'no-store',
        signal: ctrl.signal,
      });
      window.clearTimeout(t);
      if (res.ok) {
        window.location.replace('http://127.0.0.1:41937/?lg_export_to_localhost=1');
        return true;
      }
    } catch {
      // 127.0.0.1 not bound or unreachable; proceed cleanly on localhost
    }
  }

  return false;
}

if (isLocalDesktopHost) {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .getRegistrations()
      .then((registrations) => {
        const hadActive = registrations.length > 0;
        Promise.all(registrations.map((reg) => reg.unregister())).then(async () => {
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k)));
          }
          if (hadActive && !sessionStorage.getItem('lg_sw_cleaned')) {
            sessionStorage.setItem('lg_sw_cleaned', '1');
            window.location.reload();
          }
        });
      })
      .catch(() => {});
  }
} else {
  registerSW({ immediate: true });
}

maybeMigrateFromLoopback().then((redirecting) => {
  if (!redirecting) {
    createRoot(document.getElementById('root')!).render(<App />);
  }
});
