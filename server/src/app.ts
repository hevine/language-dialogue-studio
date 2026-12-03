import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import { env } from './config/env';
import { api } from './routes';
import { toErrorPayload } from './lib/errors';
import { logger } from './lib/logger';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  const allowed = [
    'http://localhost:5277', 'http://127.0.0.1:5277',
    // 生产模式自身的 origin：module script 带 crossorigin，浏览器请求会带
    // Origin 头，同源也必须放行，否则静态资源全部 500 白屏。
    `http://localhost:${env.port}`, `http://127.0.0.1:${env.port}`,
    ...env.corsAllowedOrigins,
  ];
  app.use(cors({ origin: (origin, cb) => {
    if (!origin || allowed.includes(origin)) cb(null, true);
    else cb(new Error('CORS origin not allowed'));
  } }));
  app.use(express.json({ limit: '2mb' }));

  app.use((req, res, next) => {
    const requestId = (req.header('x-request-id') ?? crypto.randomUUID()).slice(0, 64);
    res.setHeader('X-Request-Id', requestId);
    const start = Date.now();
    res.on('finish', () => {
      if (req.path.startsWith('/api/audio')) return;
      logger.info('request', { requestId, method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - start });
    });
    (req as express.Request & { requestId: string }).requestId = requestId;
    next();
  });

  app.use('/api', api);

  if (fs.existsSync(env.publicDir)) {
    app.use(express.static(env.publicDir, { index: false, maxAge: '1h' }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(env.publicDir, 'index.html'));
    });
  }

  app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const requestId = (req as express.Request & { requestId?: string }).requestId ?? crypto.randomUUID();
    const { status, payload } = toErrorPayload(err, requestId);
    if (status >= 500) logger.error('request failed', { requestId, path: req.path, err: String(err) });
    if (res.headersSent) { res.end(); return; }
    res.status(status).json(payload);
  });
  return app;
}
