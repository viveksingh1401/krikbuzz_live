import pino from 'pino';

export function createLogger({ level = process.env.LOG_LEVEL || 'info', instanceId } = {}) {
  return pino({ level, base: instanceId ? { instance: instanceId } : undefined, timestamp: pino.stdTimeFunctions.isoTime });
}

/** A logger that discards everything; handy in tests. */
export const silentLogger = pino({ level: 'silent' });
