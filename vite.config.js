import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { proxyYahoo } from './api/yahoo.js';
import { fetchLogo, fetchLogoUrl } from './api/logo.js';
import { fetchNews } from './api/news.js';
import newsSummary from './api/news-summary.js';
import inflationApi from './api/inflation.js';
import inflationSync from './api/inflation-sync.js';

// /api/yahoo?path=…, /api/news?q=…, /api/news-summary (POST) i /api/logo?domain=… lokalnie (dev i preview) – ta sama logika co funkcje serwerowe Vercel w api/
function yahooApi() {
  const middleware = async (req, res, next) => {
    if (req.url.startsWith('/api/logo')) {
      const params = new URL(req.url, 'http://localhost').searchParams;
      const logo = params.get('url') ? await fetchLogoUrl(params.get('url')) : await fetchLogo(params.get('domain') || '');
      res.statusCode = logo.status;
      res.setHeader('Content-Type', logo.type);
      res.end(logo.body);
      return;
    }
    // Podsumowania AI (POST) – ta sama funkcja co na Vercel; klucz GEMINI_API_KEY z otoczenia procesu
    // Inflacja CPI (GUS): odczyt z tabeli inflation_rates i synchronizacja – jak funkcje Vercel
    if (req.url.startsWith('/api/inflation-sync')) {
      await inflationSync(req, res);
      return;
    }
    if (req.url.startsWith('/api/inflation')) {
      await inflationApi(req, res);
      return;
    }
    if (req.url.startsWith('/api/news-summary')) {
      await newsSummary(req, res);
      return;
    }
    if (req.url.startsWith('/api/news')) {
      const params = new URL(req.url, 'http://localhost').searchParams;
      const news = await fetchNews(params.get('q'), params.get('symbol'));
      res.statusCode = news.status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(news.body));
      return;
    }
    if (!req.url.startsWith('/api/yahoo')) return next();
    const path = new URL(req.url, 'http://localhost').searchParams.get('path') || '';
    const result = await proxyYahoo(path);
    res.statusCode = result.status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(result.body);
  };
  return {
    name: 'yahoo-api',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

// Identyfikator wersji (commit na Vercel, lokalnie – czas budowania): wbudowany w aplikację i zapisany w /version.json.
// Otwarta aplikacja porównuje oba – różne = wdrożono nowszą wersję (okienko „Odśwież”, src/lib/appUpdate.js)
const BUILD_ID = (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 12) || `b${Date.now().toString(36)}`;
function appVersion() {
  return {
    name: 'app-version',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD_ID }) });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), yahooApi(), appVersion()],
  define: { 'import.meta.env.VITE_APP_BUILD': JSON.stringify(BUILD_ID) },
  build: {
    rollupOptions: {
      output: {
        manualChunks: { recharts: ['recharts'], react: ['react', 'react-dom'] },
      },
    },
  },
});
