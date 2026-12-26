import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createContext } from './context.js';
import { createServer } from './app.js';

// Local convenience: read a .env file from the project root if there is one.
// Real environment variables win, so hosting platforms are unaffected.
const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const config = loadConfig();
if (config.nodeEnv === 'production' && !process.env.ADMIN_PASSWORD) {
  console.error('ADMIN_PASSWORD must be set in production');
  process.exit(1);
}
const log = createLogger({ instanceId: config.instanceId });

const ctx = await createContext(config, { log });
const server = createServer(ctx);
server.listen(config.port, () => {
  log.info(
    { port: config.port, db: ctx.db.kind, bus: ctx.bus.kind, ai: ctx.llm.configured ? ctx.llm.describe().map((p) => p.name) : 'deterministic' },
    `Krikbuzz Live listening on http://localhost:${config.port}`,
  );
  ctx.start();
});

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  log.info({ signal }, 'shutting down');
  server.close();
  const force = setTimeout(() => process.exit(1), 8000);
  force.unref();
  try {
    await ctx.stop();
  } finally {
    process.exit(0);
  }
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (err) => log.error({ err }, 'unhandled rejection'));
