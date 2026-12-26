/**
 * Chat moderation in two layers.
 *
 * 1. Rules (microseconds, always on): profanity and abuse in English and Hindi/Hinglish,
 *    threats, slurs, spam links and phone numbers, with leetspeak and s.p.a.c.i.n.g undone.
 * 2. LLM classifier for what rules can't see: harassment phrased politely, hate without
 *    keywords, sexual content. It is told that cricket banter ("our bowling is garbage")
 *    is fine; abuse aimed at people is not.
 *
 * If the LLM is down or slow the rules verdict stands (fail-open on the AI layer only),
 * so chat never stops and the obvious abuse is still blocked.
 */
import { parseJsonObject } from './llm.js';

const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', '!': 'i', '|': 'i', '+': 't' };

/** Lowercase, undo leetspeak, squash separators between single letters ("f.u.c.k"). */
export function normalizeForModeration(text) {
  let s = String(text).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  s = s.replace(/[0134578@$!|+]/g, (c) => LEET[c] ?? c);
  s = s.replace(/\b([a-z])[\s._*-]+(?=[a-z]\b)/g, '$1'); // f u c k -> fuck
  s = s.replace(/(.)\1{2,}/g, '$1$1'); // fuuuuck -> fuuck
  return s;
}

// Each stem is matched with letter repetition allowed (f+u+c+k+), so "fuuck" still hits.
const ABUSE_STEMS = [
  // English
  'fuck', 'fck', 'fuk', 'motherfucker', 'shit', 'bitch', 'bastard', 'cunt', 'dick', 'asshole', 'slut', 'whore', 'retard', 'faggot', 'fag', 'nigger', 'nigga', 'wanker', 'twat', 'prick', 'douche',
  // Hindi / Hinglish
  'madarchod', 'maderchod', 'mc', 'bhenchod', 'behenchod', 'bhencho', 'bc', 'chutiya', 'chutiye', 'chutia', 'gandu', 'gaandu', 'bhosdike', 'bhosdi', 'bhosda', 'randi', 'harami', 'haramkhor', 'lavde', 'lawde', 'laude', 'lund', 'lodu', 'jhatu', 'jhaatu', 'kutti', 'kamine', 'kamina', 'chodu', 'tatti', 'suar',
];
const stemRegex = (stem) => new RegExp(`\\b${stem.split('').map((c) => `${c}+`).join('')}(?:s|es|ing|ed|er|ers|e|i|a|o)?\\b`, 'i');
const ABUSE = ABUSE_STEMS.map((s) => [s, stemRegex(s)]);

const THREATS = [
  /\b(i'?ll|i will|gonna|going to|will)\s+(kill|murder|stab|shoot|rape|beat|hurt|find)\s+(you|u|him|her|them|your)\b/i,
  /\bkill\s+(yourself|urself|you)\b/i,
  /\b(kys|go die|hope you die|die in a)\b/i,
  /\b(jaan se maar|maar dalunga|maar dunga)\b/i,
  /\brape\b/i,
];

const INSULTS_AT_PEOPLE = /\b(you|u|ur|you'?re|youre|tum|tu|tera|teri)\b.{0,20}\b(idiot|stupid|moron|loser|dumb|ugly|pathetic|trash|garbage|worthless|clown|scum|pig|dog|donkey|gadha|ullu|pagal|bewakoof|kutta)\b/i;
const HATE = /\b(go back to (pakistan|bangladesh|china|africa)|(all|these) (muslims|hindus|sikhs|christians|biharis|madrasis|northies|southies) are|terrorist (nation|people)|anti[- ]national)\b/i;
const LINK = /\b(https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(com|net|org|in|io|xyz|ly|me|co|app|link|bet|live)\b(\/\S*)?/i;
const PHONE = /(?:\+?91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b/;
const PROMO = /\b(whats ?app|telegram|dm me|join (my|our) (channel|group)|free (tips|prediction)|betting tips|earn \d+|paytm)\b/i;

export function ruleCheck(text) {
  const raw = String(text);
  const n = normalizeForModeration(raw);
  for (const [stem, re] of ABUSE) {
    // "bc"/"mc" are abusive in Indian chat but also appear inside normal words; whole-word only.
    if ((stem === 'bc' || stem === 'mc') && !new RegExp(`(^|\\s)${stem}(\\s|$|[!?.])`).test(n)) continue;
    if (re.test(n)) return { allowed: false, category: 'profanity', reason: 'Message contains abusive language', source: 'rules' };
  }
  for (const re of THREATS) if (re.test(n) || re.test(raw)) return { allowed: false, category: 'threat', reason: 'Message contains a threat of violence', source: 'rules' };
  if (HATE.test(n)) return { allowed: false, category: 'hate', reason: 'Message targets a group of people', source: 'rules' };
  if (INSULTS_AT_PEOPLE.test(n)) return { allowed: false, category: 'harassment', reason: 'Message insults another person', source: 'rules' };
  if (LINK.test(raw)) return { allowed: false, category: 'spam', reason: 'Links are not allowed in match chat', source: 'rules' };
  if (PHONE.test(raw)) return { allowed: false, category: 'personal_info', reason: 'Please do not share phone numbers', source: 'rules' };
  if (PROMO.test(n)) return { allowed: false, category: 'spam', reason: 'Promotions are not allowed in match chat', source: 'rules' };
  if (/(.)\1{14,}/.test(raw) || (raw.length > 20 && raw === raw.toUpperCase() && /[A-Z]{20,}/.test(raw.replace(/\s/g, '')))) {
    return { allowed: false, category: 'spam', reason: 'Please do not spam or shout', source: 'rules' };
  }
  return { allowed: true, category: null, reason: null, source: 'rules' };
}

const SYSTEM = `You moderate a live cricket fan chat in India. Messages may be English, Hindi or Hinglish.
BLOCK: insults or harassment aimed at a person (fans, players, umpires), slurs, hate against any group (religion, caste, region, nationality, gender), threats, sexual content, self-harm encouragement, doxxing, spam.
ALLOW: passionate cricket talk, criticism of performance ("our bowling is garbage today", "umpire got that one wrong"), team rivalry banter, mild slang, celebration.
Return JSON only: {"allowed": true|false, "category": "harassment|hate|threat|sexual|spam|profanity|self_harm|none", "reason": "short reason"}`;

export class ModerationService {
  constructor({ llm, log }) {
    this.llm = llm;
    this.log = log;
    this.cache = new Map();
    this.stats = { checked: 0, blockedRules: 0, blockedAi: 0, aiErrors: 0 };
  }

  async check(text) {
    this.stats.checked++;
    const rules = ruleCheck(text);
    if (!rules.allowed) {
      this.stats.blockedRules++;
      return rules;
    }
    const key = normalizeForModeration(text).trim();
    if (this.cache.has(key)) return this.cache.get(key);
    if (!this.llm?.available) return rules;
    try {
      const res = await this.llm.complete({
        tier: 'fast',
        task: 'moderation',
        json: true,
        maxTokens: 300,
        temperature: 0,
        timeoutMs: 2500,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: `Message: ${JSON.stringify(String(text).slice(0, 500))}` },
        ],
      });
      const v = parseJsonObject(res.text);
      if (!v || typeof v.allowed !== 'boolean') return rules;
      const verdict = v.allowed
        ? { allowed: true, category: null, reason: null, source: 'ai' }
        : { allowed: false, category: v.category && v.category !== 'none' ? v.category : 'harassment', reason: String(v.reason || 'Message breaks the chat rules').slice(0, 140), source: 'ai' };
      if (!verdict.allowed) this.stats.blockedAi++;
      this.cache.set(key, verdict);
      if (this.cache.size > 10_000) this.cache.delete(this.cache.keys().next().value);
      return verdict;
    } catch {
      this.stats.aiErrors++;
      return rules;
    }
  }
}
