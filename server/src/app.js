import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cors from 'cors';
import { apiRouter } from './routes/api.js';
import { errorMiddleware } from './http/errors.js';

export function createApp(ctx) {
  const { config, log } = ctx;
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', true);

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'", "'unsafe-inline'"],
          'img-src': ["'self'", 'data:', 'blob:'],
          'connect-src': ["'self'", 'ws:', 'wss:'],
          'worker-src': ["'self'"],
          'manifest-src': ["'self'"],
          'media-src': ["'self'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use(cors({ origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(','), maxAge: 600 }));
  app.use(compression({ threshold: 1024 }));
  app.use(express.json({ limit: '16kb' }));

  app.use('/api', apiRouter(ctx));

  // The built web client (single deploy: API + WebSocket + SPA on one origin).
  const dist = config.staticDir;
  if (fs.existsSync(path.join(dist, 'index.html'))) {
    app.use(
      express.static(dist, {
        index: false,
        setHeaders(res, file) {
          if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          else res.setHeader('Cache-Control', 'no-cache');
          if (file.endsWith('sw.js')) res.setHeader('Service-Worker-Allowed', '/');
        },
      }),
    );
    app.get(/^\/(?!api\/|ws).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(dist, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => res.type('text').send('Krikbuzz Live API is running. Build the web client with `npm run build`.'));
  }

  app.use(errorMiddleware(log));
  return app;
}

/** HTTP server + WebSocket upgrade handling at /ws?matchId=<id>&since=<seq>. */
export function createServer(ctx) {
  const app = createApp(ctx);
  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  server.on('upgrade', async (req, socket, head) => {
    const reject = (code, msg) => {
      socket.write(`HTTP/1.1 ${code} ${msg}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n${JSON.stringify({ error: msg })}`);
      socket.destroy();
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname !== '/ws' && url.pathname !== '/ws/') return reject(404, 'Not Found');
      const matchId = url.searchParams.get('matchId') || ctx.config.sim.demoMatchId;
      const sinceRaw = url.searchParams.get('since');
      let since = null;
      if (sinceRaw != null && sinceRaw !== '') {
        if (!/^\d+$/.test(sinceRaw)) return reject(400, 'since must be a non-negative integer');
        since = Number(sinceRaw);
      }
      if (!(await ctx.matches.exists(matchId))) return reject(404, 'Match not found');
      ctx.hub.handleUpgrade(req, socket, head, { matchId, since });
    } catch (err) {
      ctx.log.warn({ err: err.message }, 'upgrade failed');
      reject(500, 'Internal Server Error');
    }
  });
  return server;
}
