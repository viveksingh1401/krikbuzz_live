/**
 * AI guardrails with a scripted fake LLM: grounded lines are used, invented numbers or
 * names are rejected, the feed never waits for the model, and Ask never invents stats.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, fakeLlm, sleep } from './helpers.js';
import { buildFacts, rosterOf } from '../src/ai/facts.js';
import { routeQuestion } from '../src/ai/ask.js';
import { commentaryFacts } from '../src/ai/commentary.js';

test('commentary: grounded AI line is used; a hallucinated stat falls back to the template', async () => {
  let mode = 'good';
  const llm = fakeLlm({
    commentary: ({ messages }) => {
      const f = JSON.parse(messages[1].content);
      return mode === 'good' ? `${f.bowler} to ${f.batter}, ${f.outcome}.` : `${f.batter} brings up his 99th career fifty!`;
    },
  });
  const s = await startTestServer({ llm, env: { COMMENTARY_WHEN_IDLE: 'true' } });
  try {
    const b1 = await s.ctx.matches.bowl('demo', { forced: '1' });
    assert.equal(b1.commentary, null, 'ball is published before commentary exists');
    await sleep(100);
    let stored = (await s.api('GET', `/api/matches/demo/balls?since=${b1.seq - 1}`)).data.balls[0];
    assert.equal(stored.commentarySource, 'ai');
    assert.ok(stored.commentary.includes(b1.batter));

    mode = 'bad';
    const b2 = await s.ctx.matches.bowl('demo', { forced: 'dot' });
    await sleep(100);
    stored = (await s.api('GET', `/api/matches/demo/balls?since=${b2.seq - 1}`)).data.balls[0];
    assert.equal(stored.commentarySource, 'template', 'invented "99th career fifty" was rejected');
    assert.ok(!stored.commentary.includes('99'));
  } finally {
    await s.close();
  }
});

test('commentary facts contain only this ball', () => {
  const f = commentaryFacts({
    display: '3.2', over: 3, bowler: 'B', batter: 'A', nonStriker: 'C', runs: 4, totalRuns: 4, extras: 0, extraType: null,
    battingTeam: 'MUM', shot: 'cover drive', region: 'through extra cover', batterScore: { runs: 12, balls: 8 },
    score: { runs: 30, wickets: 1, overs: '3.2' }, events: ['FOUR'],
  }, { MUM: 'Mumbai Monsoons' });
  assert.equal(f.outcome, 'FOUR');
  assert.equal(f.overNumber, 4);
  assert.equal(f.team, 'Mumbai Monsoons 30/1 after 3.2 overs');
});

test('the live feed never waits for a slow LLM', async () => {
  const llm = fakeLlm({ commentary: () => sleep(3000).then(() => 'late line') });
  const s = await startTestServer({ llm, env: { COMMENTARY_WHEN_IDLE: 'true' } });
  try {
    const t0 = Date.now();
    await s.ctx.matches.bowl('demo');
    assert.ok(Date.now() - t0 < 500, 'bowl() returned without waiting for the model');
  } finally {
    await sleep(3100);
    await s.close();
  }
});

test('ask: router answers match the stats engine exactly', async () => {
  const s = await startTestServer();
  try {
    for (let i = 0; i < 70; i++) await s.ctx.matches.bowl('demo');
    const { match, meta } = await s.ctx.matches.state('demo');
    const facts = buildFacts({ match, meta });
    const batting = facts.innings.flatMap((i) => i.batting);
    const best = Math.max(...batting.map((b) => b.runs));
    const top = batting.filter((b) => b.runs === best);
    const r = await s.api('POST', '/api/matches/demo/ask', { question: 'Who is the top scorer?' });
    assert.equal(r.data.source, 'stats');
    assert.ok(top.some((t) => r.data.answer.includes(t.name)), r.data.answer);
    assert.ok(r.data.answer.includes(String(best)));
    const score = await s.api('POST', '/api/matches/demo/ask', { question: "what's the score?" });
    assert.ok(score.data.answer.includes(facts.current.score));
    const rr = routeQuestion('current run rate?', facts, rosterOf(meta));
    assert.ok(rr.includes(String(facts.current.runRate)));
  } finally {
    await s.close();
  }
});

test('ask: out-of-scope and speculative questions are refused without calling the LLM', async () => {
  const llm = fakeLlm({ ask: '{"answerable": true, "answer": "should not be called"}' });
  const s = await startTestServer({ llm });
  try {
    await s.ctx.matches.bowl('demo');
    for (const q of ["What is Kabir Malhotra's career average?", 'Who will win this match?', 'What is the weather in Mumbai?']) {
      const r = await s.api('POST', '/api/matches/demo/ask', { question: q });
      assert.equal(r.data.refused, true, q);
    }
    assert.equal(llm.calls.length, 0);
  } finally {
    await s.close();
  }
});

test('ask: LLM answers with invented numbers are rejected, retried once, then refused', async () => {
  const llm = fakeLlm({ ask: '{"answerable": true, "answer": "The partnership has added 987 runs, a record."}' });
  const s = await startTestServer({ llm });
  try {
    for (let i = 0; i < 12; i++) await s.ctx.matches.bowl('demo');
    const r = await s.api('POST', '/api/matches/demo/ask', { question: 'Why did the scoring slow down in the powerplay?' });
    assert.equal(r.data.refused, true);
    assert.ok(!r.data.answer.includes('987'));
    assert.equal(llm.calls.length, 2, 'one retry with feedback');
    assert.match(llm.calls[1].messages.at(-1).content, /987/);
  } finally {
    await s.close();
  }
});

test('ask: a grounded LLM answer is returned; "answerable: false" becomes a refusal', async () => {
  let reply;
  const llm = fakeLlm({ ask: () => reply });
  const s = await startTestServer({ llm });
  try {
    for (let i = 0; i < 12; i++) await s.ctx.matches.bowl('demo');
    const { match, meta } = await s.ctx.matches.state('demo');
    const facts = buildFacts({ match, meta });
    reply = JSON.stringify({ answerable: true, answer: `In the powerplay ${facts.current.battingTeam} reached ${facts.current.score}.` });
    let r = await s.api('POST', '/api/matches/demo/ask', { question: 'How did the powerplay go?' });
    assert.equal(r.data.source, 'ai');
    assert.equal(r.data.refused, false);
    reply = '{"answerable": false, "answer": ""}';
    r = await s.api('POST', '/api/matches/demo/ask', { question: 'Compare the powerplay to the last match' });
    assert.equal(r.data.refused, true);
  } finally {
    await s.close();
  }
});

test('innings summary: three highlights stored and published when an innings ends', async () => {
  const s = await startTestServer({ env: { SIM_OVERS: '2' } });
  try {
    let ball;
    do ball = await s.ctx.matches.bowl('demo');
    while (!ball.inningsEnd);
    await sleep(200);
    const r = await s.api('GET', '/api/matches/demo/summaries');
    assert.equal(r.data.summaries.length, 1);
    const { summary } = r.data.summaries[0];
    assert.equal(summary.highlights.length, 3);
    assert.ok(summary.headline.length > 10);
  } finally {
    await s.close();
  }
});

test('chat: the LLM moderation layer blocks what rules miss (422)', async () => {
  const llm = fakeLlm({ moderation: ({ messages }) => (messages[1].content.includes('your kind') ? '{"allowed": false, "category": "hate", "reason": "Targets a group"}' : '{"allowed": true}') });
  const s = await startTestServer({ llm });
  try {
    const fan = await s.signup();
    assert.equal((await s.api('POST', '/api/matches/demo/chat', { text: 'great knock!' }, fan.token)).status, 201);
    const r = await s.api('POST', '/api/matches/demo/chat', { text: 'people of your kind should not watch cricket' }, fan.token);
    assert.equal(r.status, 422);
    assert.equal(r.data.moderatedBy, 'ai');
  } finally {
    await s.close();
  }
});
