/**
 * Grounding guardrails for everything an LLM writes.
 *
 * The model only ever sees facts we computed (one ball for commentary, the scorecard for
 * Ask and summaries). After it answers we check the output against those same facts:
 *
 *   - every number in the text must appear in the facts   ("ungroundedNumbers")
 *   - every player named must be in the facts             ("ungroundedNames")
 *   - commentary must agree with the ball: no "SIX" on a single, no wicket on a dot ball
 *
 * Anything that fails is rejected and replaced by a deterministic answer or a refusal.
 * The LLM writes the words; it never gets to be the source of a statistic.
 */

const NUMBER_WORDS = {
  two: 2, three: 3, five: 5, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, century: 100,
};
// "one", "four" and "six" are left out on purpose: "one of the best", "hit a four", "a six".

function normalizeNumber(s) {
  const n = Number(s);
  if (!Number.isFinite(n)) return s;
  return String(Math.round(n * 100) / 100);
}

/** All numbers that appear anywhere in a facts object (values and inside strings). */
export function allowedNumbers(facts, extra = []) {
  const out = new Set(['0', '1']);
  const add = (n) => {
    out.add(normalizeNumber(n));
  };
  const walk = (v) => {
    if (v == null) return;
    if (typeof v === 'number') {
      add(v);
      if (!Number.isInteger(v)) {
        add(v.toFixed(1));
        add(Math.trunc(v));
      }
    } else if (typeof v === 'string') {
      for (const m of v.matchAll(/\d+(?:\.\d+)?/g)) {
        add(m[0]);
        if (m[0].includes('.')) for (const part of m[0].split('.')) add(part);
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(facts);
  extra.forEach(add);
  return out;
}

/** Numbers mentioned in text: digits (incl. "12.4", "13th", "50-run") and number words. */
export function numbersIn(text) {
  const found = [];
  for (const m of String(text).matchAll(/(?<![A-Za-z0-9.])\d+(?:\.\d+)?/g)) found.push(normalizeNumber(m[0]));
  for (const m of String(text).toLowerCase().matchAll(/\b([a-z]+)\b/g)) {
    if (NUMBER_WORDS[m[1]] != null) found.push(String(NUMBER_WORDS[m[1]]));
  }
  return found;
}

export function ungroundedNumbers(text, allowed) {
  const bad = [];
  for (const n of numbersIn(text)) {
    if (allowed.has(n)) continue;
    // "12.4 overs" -> also fine if both halves are allowed
    if (n.includes('.') && n.split('.').every((p) => allowed.has(p)) && allowed.has(n.split('.')[0])) continue;
    bad.push(n);
  }
  return [...new Set(bad)];
}

/** Names from the roster mentioned in text but absent from the facts. */
export function ungroundedNames(text, roster, factNames) {
  const lower = String(text).toLowerCase();
  const allowed = new Set([...factNames].map((n) => n.toLowerCase()));
  const allowedParts = new Set();
  for (const n of allowed) n.split(/\s+/).forEach((p) => allowedParts.add(p));
  const bad = [];
  for (const name of roster) {
    const full = name.toLowerCase();
    if (allowed.has(full)) continue;
    const parts = full.split(/\s+/);
    const surname = parts[parts.length - 1];
    const mentionsFull = lower.includes(full);
    const mentionsSurname = surname.length > 3 && new RegExp(`\\b${surname}\\b`).test(lower) && !allowedParts.has(surname);
    if (mentionsFull || mentionsSurname) bad.push(name);
  }
  return bad;
}

/** Commentary must not contradict the ball it describes. */
export function commentaryContradictions(text, ball) {
  const t = String(text).toLowerCase();
  const problems = [];
  const runs = ball.runs ?? 0;
  if (/\b(six|maximum|sixer)\b/.test(t) && runs !== 6) problems.push('mentions a six');
  if (/\b(four|fourer)\b/.test(t) && runs !== 4 && !/\bfour\s+(wides|byes|leg[- ]?byes)\b/.test(t)) problems.push('mentions a four');
  if (/\bboundary\b/.test(t) && runs !== 4 && runs !== 6 && (ball.extras ?? 0) < 4) problems.push('mentions a boundary');
  if (!ball.wicket && /\b(wicket|dismissed|gone|stumped|lbw|run out|walks back|departs|caught)\b/.test(t)) problems.push('mentions a wicket');
  if (ball.wicket && !/\b(out|wicket|gone|dismissed|bowled|caught|lbw|stumped|run out|departs|walks|falls|fall|taken|castled|cleaned|timber|edge|holds|pouch|end)\b/.test(t)) problems.push('misses the wicket');
  return problems;
}

/** Collapse to one tidy line: no quotes, no hashtags, no emojis, bounded length. */
export function oneLine(text, max = 200) {
  let s = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] ?? '';
  s = s.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').replace(/#[\w]+/g, '').replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').replace(/\s+/g, ' ').trim();
  if (s.length > max) s = `${s.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
  return s;
}
