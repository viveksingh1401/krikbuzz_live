/** Tiny key/value store in Postgres, used for secrets that every instance must share. */
export class Settings {
  constructor(db) {
    this.db = db;
  }

  async get(key) {
    const { rows } = await this.db.query('SELECT value FROM settings WHERE key = $1', [key]);
    return rows[0]?.value ?? null;
  }

  async getOrCreate(key, make) {
    const existing = await this.get(key);
    if (existing != null) return existing;
    await this.db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [key, String(make())]);
    return this.get(key); // whoever won the race, everyone reads the same value
  }
}
