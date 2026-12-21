export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message ?? code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const badRequest = (message, extra) => new HttpError(400, 'bad_request', message, extra);
export const unauthorized = (message = 'Authentication required') => new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'You do not have permission to do that') => new HttpError(403, 'forbidden', message);
export const notFound = (message = 'Not found') => new HttpError(404, 'not_found', message);
export const conflict = (code, message, extra) => new HttpError(409, code, message, extra);
export const unprocessable = (code, message, extra) => new HttpError(422, code, message, extra);
export const tooManyRequests = (message, retryAfterMs) =>
  new HttpError(429, 'rate_limited', message, { retryAfterMs, retryAfter: Math.ceil(retryAfterMs / 1000) });

/** Wrap an async route handler so rejections reach the error middleware. */
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function errorMiddleware(log) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'bad_request', message: 'Body is not valid JSON' });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'payload_too_large', message: 'Request body too large' });
    }
    if (err instanceof HttpError) {
      if (err.status === 429 && err.extra?.retryAfter) res.set('Retry-After', String(err.extra.retryAfter));
      return res.status(err.status).json({ error: err.code, message: err.message, ...err.extra });
    }
    log.error({ err, path: req.path }, 'unhandled error');
    return res.status(500).json({ error: 'internal', message: 'Something went wrong on our side' });
  };
}
