import crypto from 'node:crypto';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { unauthorized, forbidden, conflict } from '../http/errors.js';

const scrypt = promisify(crypto.scrypt);
const KEYLEN = 64;

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const [alg, saltB64, keyB64] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(key, expected);
}

export function publicUser(row) {
  if (!row) return null;
  return { id: row.id, email: row.email, name: row.name, role: row.role, createdAt: row.created_at };
}

// A real hash of a random password: lets failed logins for unknown emails take the same time.
const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString('hex'));

export class AuthService {
  constructor({ db, config, log }) {
    this.db = db;
    this.config = config;
    this.log = log;
    this.secret = null;
    this.userCache = new Map(); // id -> { user, at }
  }

  async init(settings) {
    this.secret = this.config.jwtSecret || (await settings.getOrCreate('jwt_secret', () => crypto.randomBytes(48).toString('base64url')));
    await this.ensureAdmin();
  }

  /** Seed (or promote) the configured admin account. Roles are never accepted from clients. */
  async ensureAdmin() {
    const { email, password, name } = this.config.admin;
    const existing = await this.db.query('SELECT id, role, password_hash FROM users WHERE email = $1', [email]);
    if (existing.rows.length === 0) {
      await this.db.query(
        `INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, 'admin') ON CONFLICT (email) DO NOTHING`,
        [email, name, await hashPassword(password)],
      );
      this.log.info({ email }, 'seeded admin account');
    } else {
      // Keep the account in step with the configured credentials, so changing
      // ADMIN_PASSWORD and restarting is all it takes to rotate it.
      const row = existing.rows[0];
      if (row.role !== 'admin') await this.db.query(`UPDATE users SET role = 'admin' WHERE email = $1`, [email]);
      if (!(await verifyPassword(password, row.password_hash))) {
        await this.db.query('UPDATE users SET password_hash = $2 WHERE email = $1', [email, await hashPassword(password)]);
        this.log.info({ email }, 'admin password updated from configuration');
      }
    }
  }

  sign(user) {
    return jwt.sign({ sub: String(user.id), role: user.role, name: user.name }, this.secret, {
      expiresIn: this.config.jwtTtl,
      issuer: 'krikbuzz-live',
    });
  }

  async signup({ email, password, name }) {
    const hash = await hashPassword(password);
    const { rows } = await this.db.query(
      `INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, 'fan')
       ON CONFLICT (email) DO NOTHING RETURNING *`,
      [email.toLowerCase(), name, hash],
    );
    if (rows.length === 0) throw conflict('email_taken', 'An account with this email already exists');
    const user = publicUser(rows[0]);
    return { token: this.sign(user), user };
  }

  async login({ email, password }) {
    const { rows } = await this.db.query('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
    const row = rows[0];
    const ok = row ? await verifyPassword(password, row.password_hash) : (await verifyPassword(password, await DUMMY_HASH), false);
    if (!row || !ok) throw unauthorized('Email or password is incorrect');
    const user = publicUser(row);
    return { token: this.sign(user), user };
  }

  /** Verify a bearer token and load the user. The role always comes from the DB, not the token. */
  async authenticate(token) {
    let payload;
    try {
      payload = jwt.verify(token, this.secret, { issuer: 'krikbuzz-live' });
    } catch {
      throw unauthorized('Invalid or expired token');
    }
    const id = Number(payload.sub);
    const cached = this.userCache.get(id);
    if (cached && Date.now() - cached.at < 30_000) return cached.user;
    const { rows } = await this.db.query('SELECT * FROM users WHERE id = $1', [id]);
    if (!rows[0]) throw unauthorized('Account no longer exists');
    const user = publicUser(rows[0]);
    this.userCache.set(id, { user, at: Date.now() });
    if (this.userCache.size > 50_000) this.userCache.clear();
    return user;
  }

  /** Express middleware factory. `required: false` attaches req.user when a valid token is present. */
  middleware({ required = true, role = null } = {}) {
    return async (req, _res, next) => {
      try {
        const header = req.get('authorization') || '';
        const match = /^Bearer\s+(.+)$/i.exec(header);
        if (!match) {
          if (required) throw unauthorized();
          return next();
        }
        try {
          req.user = await this.authenticate(match[1].trim());
        } catch (err) {
          if (required) throw err;
        }
        if (role && req.user?.role !== role) throw forbidden(role === 'admin' ? 'Admin only' : undefined);
        next();
      } catch (err) {
        next(err);
      }
    };
  }
}
