/**
 * One line of commentary for every ball, never blocking the feed.
 *
 * The ball is published first (commentary: null). This service then writes the line and
 * publishes it as a separate {type:"commentary", seq} message, and stores it so replays
 * include it. The LLM sees only this ball's data, and its line is checked by the grounding
 * guardrails; anything off falls back to the deterministic template, so every ball gets a
 * line within a few seconds whatever the LLM does.
 */
import { Budget } from './llm.js';
import { allowedNumbers, ungroundedNumbers, ungroundedNames, commentaryContradictions, oneLine } from './grounding.js';
import { templateCommentary } from './templates.js';

const SYSTEM = `You are a lively Indian T20 cricket commentator writing a live text feed.
Write exactly ONE line (at most 24 words) describing the single delivery in the JSON.
Rules:
- Use ONLY the facts in the JSON. Do not invent shots, fielders, speeds, records, history or statistics.
- Mention only people named in the JSON. Any number you write must appear in the JSON.
- Say FOUR or SIX only if the JSON says so. Mention a wicket only if there is one.
- No hashtags, no emojis, no quotation marks. Output only the line.`;

function outcomeText(b) {
  if (b.wicket) return `WICKET (${b.wicket.kind})`;
  if (b.extraType === 'wide') return b.extras > 1 ? `wide, ${b.extras} runs in total` : 'wide';
  if (b.extraType === 'noball') return `no-ball${b.runs ? ` plus ${b.runs} off the bat` : ''}; next ball is a free hit`;
  if (b.extraType === 'legbye') return `${b.extras} leg bye${b.extras > 1 ? 's' : ''}`;
  if (b.extraType === 'bye') return `${b.extras} bye${b.extras > 1 ? 's' : ''}`;
  if (b.runs === 6) return 'SIX';
  if (b.runs === 4) return 'FOUR';
  if (b.runs === 0) return 'dot ball, no run';
  return b.runs === 1 ? 'single' : `${b.runs} runs`;
}

/** The only thing the LLM gets to see: this ball, nothing else. */
export function commentaryFacts(b, teamNames = {}) {
  const f = {
    over: b.display,
    overNumber: b.over + 1,
    bowler: b.bowler,
    batter: b.batter,
    outcome: outcomeText(b),
    runsThisBall: b.totalRuns,
    delivery: b.deliveryType ?? undefined,
    shot: b.shot ?? undefined,
    where: b.region ?? undefined,
    batterNow: b.batterScore ? `${b.batterScore.runs} runs off ${b.batterScore.balls} balls` : undefined,
    team: `${teamNames[b.battingTeam] ?? b.battingTeam} ${b.score.runs}/${b.score.wickets} after ${b.score.overs} overs`,
  };
  if (b.wicket) {
    f.dismissal = { how: b.wicket.kind, playerOut: b.wicket.playerOut, fielder: b.wicket.fielder ?? undefined };
    if (b.wicket.playerOut !== b.batter) f.nonStriker = b.nonStriker;
  }
  if (b.score.target) f.chase = `${b.score.runsNeeded} needed from ${b.score.ballsLeft} balls`;
  const milestones = (b.events ?? []).filter((e) => ['FIFTY', 'HUNDRED', 'HAT_TRICK', 'MAIDEN', 'INNINGS_END', 'MATCH_END'].includes(e));
  if (milestones.length) f.milestones = milestones;
  if (b.freeHit) f.freeHit = true;
  if (b.matchEnd && b.result) f.result = b.result.text;
  return f;
}

export class CommentaryService {
  constructor({ llm, matches, hub, config, log }) {
    this.llm = llm;
    this.matches = matches;
    this.hub = hub;
    this.log = log;
    this.whenIdle = config.llm.commentaryWhenIdle;
    this.budget = new Budget(config.llm.commentaryRpm);
    this.inFlight = 0;
    this.stats = { ai: 0, template: 0, rejected: 0, skippedIdle: 0, skippedBudget: 0 };
  }

  attach() {
    this.matches.events.on('ball', ({ ball, meta }) => {
      this.handle(ball, meta).catch((err) => this.log.warn({ err: err.message }, 'commentary failed'));
    });
  }

  async handle(ball, meta) {
    const { text, source } = await this.generate(ball, meta);
    await this.matches.setCommentary(ball.matchId, ball.seq, text, source);
  }

  async generate(ball, meta) {
    const fallback = () => {
      this.stats.template++;
      return { text: templateCommentary(ball), source: 'template' };
    };
    if (!this.llm?.available) return fallback();
    if (!this.whenIdle && this.hub && this.hub.watching(ball.matchId) === 0) {
      this.stats.skippedIdle++; // nobody watching: save the LLM quota
      return fallback();
    }
    if (this.inFlight >= 3 || !this.budget.take()) {
      this.stats.skippedBudget++;
      return fallback();
    }
    this.inFlight++;
    try {
      const names = Object.fromEntries(Object.entries(meta?.teams ?? {}).map(([c, t]) => [c, t.name]));
      const facts = commentaryFacts(ball, names);
      const res = await this.llm.complete({
        tier: 'fast',
        task: 'commentary',
        maxTokens: 300,
        temperature: 0.8,
        timeoutMs: 3500,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: JSON.stringify(facts) },
        ],
      });
      const line = oneLine(res.text, 220);
      const problems = this.check(line, ball, facts, meta);
      if (problems.length) {
        this.stats.rejected++;
        this.log.debug({ line, problems }, 'commentary rejected by guardrails');
        return fallback();
      }
      this.stats.ai++;
      return { text: line, source: 'ai' };
    } catch {
      return fallback();
    } finally {
      this.inFlight--;
    }
  }

  check(line, ball, facts, meta) {
    const problems = [];
    if (line.length < 8) problems.push('too short');
    const badNums = ungroundedNumbers(line, allowedNumbers(facts));
    if (badNums.length) problems.push(`numbers not in data: ${badNums.join(', ')}`);
    const roster = Object.values(meta?.teams ?? {}).flatMap((t) => t.players.map((p) => p.name));
    const inFacts = [ball.batter, ball.bowler, ball.nonStriker, ball.wicket?.fielder, ball.wicket?.playerOut].filter(Boolean);
    const badNames = ungroundedNames(line, roster, inFacts);
    if (badNames.length) problems.push(`names not in data: ${badNames.join(', ')}`);
    problems.push(...commentaryContradictions(line, ball));
    return problems;
  }
}
