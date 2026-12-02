import { createApp } from './app';
import { env } from './config/env';
import { logger } from './lib/logger';

const app = createApp();
const server = app.listen(env.port, env.host, () => {
  logger.info('studio ready', { url: `http://${env.host}:${env.port}`, dataDir: env.dataDir });
});

const shutdown = () => {
  logger.info('shutting down');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (reason) => logger.error('unhandled rejection', { reason: String(reason) }));
