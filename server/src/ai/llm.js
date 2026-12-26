/**
 * One small client for every OpenAI-compatible chat API (Groq, Gemini, OpenRouter, OpenAI,
 * or any self-hosted endpoint). Providers form a failover chain: a provider that returns
 * 429/5xx or times out is put on cooldown and the next one is tried. If every provider is
 * unavailable the caller gets an error and falls back to its deterministic path, so the
 * product keeps working with no LLM at all.
 */
const PRESETS = {
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
   fast: ['openai/gpt-oss-20b'],
   smart: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
  },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    fast: ['gemini-2.5-flash-lite', 'gemini-2.0-flash-lite', 'gemini-2.0-flash', 'gemini-2.5-flash'],
    smart: ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.5-flash-lite'],
  },
  openrouter: {
    baseUrl: 'https://openrouter.ai/api/v1',
    fast: ['meta-llama/llama-3.3-70b-instruct:free', 'google/gemini-2.0-flash-exp:free'],
    smart: ['meta-llama/llama-3.3-70b-instruct:free', 'google/gemini-2.0-flash-exp:free'],
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    fast: ['gpt-4o-mini', 'gpt-4.1-mini'],
    smart: ['gpt-4o-mini', 'gpt-4.1-mini'],
  },
};

export class LlmUnavailable extends Error {
  constructor(message = 'no LLM provider available') {
    super(message);
    this.code = 'llm_unavailable';
  }
}

export class LlmClient {
  constructor({ config, log, fetchImpl = globalThis.fetch }) {
    this.log = log;
    this.fetch = fetchImpl;
    this.timeoutMs = config.llm.timeoutMs;
    this.providers = [];
    this.stats = { calls: 0, ok: 0, failed: 0, byTask: {} };
    const c = config.llm;
    const add = (name, key, baseUrl = PRESETS[name].baseUrl) => {
      if (!key) return;
      this.providers.push({
        name,
        key,
        baseUrl: baseUrl.replace(/\/$/, ''),
        fast: c.fastModel ? [c.fastModel] : [...PRESETS[name].fast],
        smart: c.smartModel ? [c.smartModel] : [...PRESETS[name].smart],
        cooldownUntil: 0,
        resolved: false,
      });
    };
    if (c.provider === 'none') return;
    const order = ['groq', 'gemini', 'openrouter', 'openai'];
    if (c.provider && order.includes(c.provider)) order.splice(order.indexOf(c.provider), 1), order.unshift(c.provider);
    for (const name of order) {
      if (name === 'groq') add('groq', c.groqKey);
      if (name === 'gemini') add('gemini', c.geminiKey);
      if (name === 'openrouter') add('openrouter', c.openrouterKey);
      if (name === 'openai') add('openai', c.openaiKey, c.openaiBaseUrl || PRESETS.openai.baseUrl);
    }
  }

  get available() {
    return this.providers.some((p) => p.cooldownUntil <= Date.now());
  }

  get configured() {
    return this.providers.length > 0;
  }

  describe() {
    return this.providers.map((p) => ({ name: p.name, fast: p.fast[0], smart: p.smart[0], coolingDown: p.cooldownUntil > Date.now() }));
  }

  /** Ask the provider which models exist and keep only those, so retired model ids never break us. */
  async resolveModels() {
    await Promise.all(
      this.providers.map(async (p) => {
        try {
          const res = await this.#request(p, '/models', null, 5000);
          const ids = new Set((res.data ?? []).map((m) => String(m.id).replace(/^models\//, '')));
          if (!ids.size) return;
          for (const tier of ['fast', 'smart']) {
            const keep = p[tier].filter((m) => ids.has(m));
            if (keep.length) p[tier] = keep;
            else {
              const guess = [...ids].find((id) => /llama|gemini|gpt|mistral|qwen/i.test(id) && !/embed|vision|whisper|guard|tts|image/i.test(id));
              if (guess) p[tier] = [guess];
            }
          }
          p.resolved = true;
          this.log.info({ provider: p.name, fast: p.fast[0], smart: p.smart[0] }, 'LLM provider ready');
        } catch (err) {
          this.log.warn({ provider: p.name, err: err.message }, 'could not list models; using defaults');
        }
      }),
    );
  }

  async #request(p, path, body, timeoutMs) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await this.fetch(`${p.baseUrl}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${p.key}`, 'content-type': 'application/json', 'HTTP-Referer': 'https://krikbuzz.live', 'X-Title': 'Krikbuzz Live' },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const err = new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
        err.status = res.status;
        err.retryAfter = Number(res.headers.get('retry-after')) || null;
        throw err;
      }
      return await res.json();
    } finally {
      clearTimeout(t);
    }
  }

  /**
   * @param {object} o
   * @param {'fast'|'smart'} o.tier
   * @param {string} o.task       label for stats
   * @param {Array} o.messages    chat messages
   * @param {boolean} o.json      ask for a JSON object
   */
  async complete({ tier = 'fast', task = 'general', messages, json = false, maxTokens = 200, temperature = 0.6, timeoutMs = this.timeoutMs }) {
    const t = (this.stats.byTask[task] ??= { calls: 0, ok: 0, failed: 0, avgMs: 0 });
    let lastErr = new LlmUnavailable();
    for (const p of this.providers) {
      if (p.cooldownUntil > Date.now()) continue;
      const model = p[tier][0];
      const started = Date.now();
      this.stats.calls++;
      t.calls++;
      try {
        const body = { model, messages, max_tokens: maxTokens, temperature };
        if (json) body.response_format = { type: 'json_object' };
        if (/gpt-oss/.test(model)) body.reasoning_effort = 'low';
        const data = await this.#request(p, '/chat/completions', body, timeoutMs);
        const text = data?.choices?.[0]?.message?.content ?? '';
        if (!text.trim()) throw new Error('empty completion');
        const ms = Date.now() - started;
        this.stats.ok++;
        t.ok++;
        t.avgMs = Math.round(t.avgMs + (ms - t.avgMs) / t.ok);
        return { text: text.trim(), provider: p.name, model, ms };
      } catch (err) {
        this.stats.failed++;
        t.failed++;
        lastErr = err;
        const status = err.status ?? 0;
        if ((status === 404 || /decommissioned|model_not_found/i.test(err.message)) && p[tier].length > 1) {
        p[tier].shift();
          return this.complete({ tier, task, messages, json, maxTokens, temperature, timeoutMs });}
        if (status === 429 || status >= 500 || err.name === 'AbortError' || status === 0) {
          p.cooldownUntil = Date.now() + (err.retryAfter ? err.retryAfter * 1000 : status === 429 ? 30_000 : 10_000);
        } else if (status === 400 && json) {
          // Some models reject response_format; retry once without it.
          try {
            const data = await this.#request(p, '/chat/completions', { model, messages, max_tokens: maxTokens, temperature }, timeoutMs);
            const text = data?.choices?.[0]?.message?.content ?? '';
            if (text.trim()) return { text: text.trim(), provider: p.name, model, ms: Date.now() - started };
          } catch {
            /* fall through */
          }
        } else if (status === 401 || status === 403 || status === 404) {
          p.cooldownUntil = Date.now() + 300_000;
        }
        this.log.warn({ provider: p.name, model, task, err: err.message }, 'LLM call failed');
      }
    }
    throw lastErr instanceof LlmUnavailable ? lastErr : new LlmUnavailable(lastErr.message);
  }
}

/** Pull the first JSON object out of a completion, tolerating code fences and chatter. */
export function parseJsonObject(text) {
  if (!text) return null;
  const cleaned = text.replace(/```(?:json)?/gi, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** Simple token bucket: `perMinute` calls per minute. */
export class Budget {
  constructor(perMinute) {
    this.capacity = Math.max(1, perMinute);
    this.tokens = this.capacity;
    this.last = Date.now();
  }

  take() {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 60_000) * this.capacity);
    this.last = now;
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }
}
