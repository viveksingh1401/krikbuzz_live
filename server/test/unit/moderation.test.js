import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ruleCheck, normalizeForModeration, ModerationService } from '../../src/ai/moderation.js';
import { fakeLlm } from '../helpers.js';
import { silentLogger } from '../../src/logger.js';

const blocked = [
  'you are an idiot',
  'f.u.c.k this umpire',
  'fuuuuck off',
  'sh1t team',
  'madarchod',
  'Bhenchod kya khel raha hai',
  'chutiya umpire',
  'i will kill you',
  'kys',
  'tu pagal hai kya',
  'join my telegram for betting tips',
  'call me on 98765 43210',
  'visit www.cheap-tickets.xyz now',
];
const allowed = [
  'What a shot!',
  'Our bowling is garbage today lol',
  'That was clearly not out, umpire got it wrong',
  'Kabir is batting like a tortoise',
  'Chod do yaar, next over will be better',
  'Scunthorpe is a town, and Dickinson bowled well',
  'Need 45 off 30, very gettable',
  'ABC news says the pitch is flat',
];

test('rules block abuse in English and Hinglish, threats, spam and PII', () => {
  for (const t of blocked) assert.equal(ruleCheck(t).allowed, false, `should block: ${t}`);
});

test('rules allow normal cricket talk and banter', () => {
  for (const t of allowed) assert.equal(ruleCheck(t).allowed, true, `should allow: ${t} (${JSON.stringify(ruleCheck(t))})`);
});

test('normalization undoes leetspeak and spacing', () => {
  assert.equal(normalizeForModeration('f u c k'), 'fuck');
  assert.equal(normalizeForModeration('$h1t'), 'shit');
});

test('LLM layer catches what rules miss; LLM failure falls back to rules', async () => {
  const llm = fakeLlm({ moderation: '{"allowed": false, "category": "harassment", "reason": "Targets another fan"}' });
  const m = new ModerationService({ llm, log: silentLogger });
  const v = await m.check('people from your city should all leave this chat');
  assert.equal(v.allowed, false);
  assert.equal(v.source, 'ai');
  const broken = new ModerationService({ llm: fakeLlm({ moderation: () => new Error('timeout') }), log: silentLogger });
  assert.equal((await broken.check('nice shot')).allowed, true);
  assert.equal((await broken.check('you idiot')).allowed, false);
});
