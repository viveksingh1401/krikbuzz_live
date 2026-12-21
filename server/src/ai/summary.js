/**
 * AI innings summary with exactly three highlights, generated when an innings ends.
 * The LLM sees only that innings' fact sheet; every highlight must pass the grounding
 * check or the whole summary falls back to a deterministic one built from the same facts.
 */
import { buildFacts, rosterOf } from './facts.js';
import { allowedNumbers, ungroundedNumbers, ungroundedNames, oneLine } from './grounding.js';
import { parseJsonObject } from './llm.js';

const SYSTEM = `You write the innings break summary for a live cricket app.
Using ONLY the JSON facts, return JSON: {"headline": "...", "highlights": ["...", "...", "..."]}
- headline: one punchy sentence (max 16 words) with the innings total.
- exactly 3 highlights, each one sentence (max 22 words), each about a different moment or player.
- Every number and name must appear in the facts. No outside knowledge, no predictions.`;

export function deterministicSummary(facts, inningsNo) {
  const inn = facts.innings.find((i) => i.number === inningsNo);
  const highlights = [];
  const topBat = [...inn.batting].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  if (topBat) highlights.push(`${topBat.name} top-scored with ${topBat.runs} off ${topBat.balls} balls (${topBat.fours} fours, ${topBat.sixes} sixes).`);
  const topBowl = [...inn.bowling].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  if (topBowl) highlights.push(`${topBowl.name} led the ${inn.bowlingTeam} attack with ${topBowl.wickets}/${topBowl.runs} from ${topBowl.overs} overs.`);
  const bigOver = inn.runsPerOver.reduce((a, b) => (b.runs > (a?.runs ?? -1) ? b : a), null);
  const bestP = inn.partnerships.reduce((a, b) => (b.runs > (a?.runs ?? -1) ? b : a), null);
  if (bestP && bestP.runs >= (bigOver?.runs ?? 0) * 2) highlights.push(`The best partnership was ${bestP.runs} off ${bestP.balls} balls between ${bestP.batters.join(' and ')}.`);
  else if (bigOver) highlights.push(`Over ${bigOver.over}, bowled by ${bigOver.bowler}, went for ${bigOver.runs} runs, the most expensive of the innings.`);
  while (highlights.length < 3) highlights.push(`${inn.battingTeam} hit ${inn.fours} fours and ${inn.sixes} sixes.`);
  let headline = `${inn.battingTeam} finish on ${inn.total} in ${inn.overs} overs.`;
  if (inningsNo === 2 && facts.match.result) headline = `${facts.match.result}: ${inn.battingTeam} ${inn.total} in ${inn.overs} overs.`;
  else if (inningsNo === 1) headline = `${inn.battingTeam} post ${inn.total}; ${inn.bowlingTeam} need ${inn.runs + 1} to win.`;
  return { headline, highlights: highlights.slice(0, 3) };
}

export class SummaryService {
  constructor({ db, llm, matches, log }) {
    this.db = db;
    this.llm = llm;
    this.matches = matches;
    this.log = log;
  }

  attach() {
    this.matches.events.on('innings_end', (e) => {
      this.generate(e).catch((err) => this.log.warn({ err: err.message }, 'innings summary failed'));
    });
  }

  async generate({ matchId, cycle, innings, match, meta }) {
    const facts = buildFacts({ match, meta });
    const inn = facts.innings.find((i) => i.number === innings);
    const scoped = { match: facts.match, innings: [inn], target: innings === 1 ? inn.runs + 1 : undefined };
    let summary = null;
    let source = 'template';
    if (this.llm?.available) {
      try {
        const res = await this.llm.complete({
          tier: 'smart',
          task: 'summary',
          json: true,
          maxTokens: 300,
          temperature: 0.5,
          timeoutMs: 9000,
          messages: [
            { role: 'system', content: SYSTEM },
            { role: 'user', content: JSON.stringify(scoped) },
          ],
        });
        const v = parseJsonObject(res.text);
        if (v && typeof v.headline === 'string' && Array.isArray(v.highlights) && v.highlights.length >= 3) {
          const candidate = { headline: oneLine(v.headline, 160), highlights: v.highlights.slice(0, 3).map((h) => oneLine(String(h), 220)) };
          const allowed = allowedNumbers(scoped);
          const roster = rosterOf(meta);
          const names = new Set([...inn.batting.map((b) => b.name), ...inn.bowling.map((b) => b.name)]);
          const text = [candidate.headline, ...candidate.highlights].join(' ');
          if (!ungroundedNumbers(text, allowed).length && !ungroundedNames(text, roster, names).length) {
            summary = candidate;
            source = 'ai';
          } else {
            this.log.info({ candidate }, 'innings summary rejected by grounding check');
          }
        }
      } catch {
        /* fall back */
      }
    }
    summary ??= deterministicSummary(facts, innings);
    summary = { ...summary, innings, battingTeam: inn.battingTeam, total: inn.total, overs: inn.overs };
    await this.db.query(
      `INSERT INTO innings_summaries (match_id, cycle, innings, summary, source) VALUES ($1, $2, $3, $4::jsonb, $5)
       ON CONFLICT (match_id, cycle, innings) DO UPDATE SET summary = EXCLUDED.summary, source = EXCLUDED.source`,
      [matchId, cycle, innings, JSON.stringify(summary), source],
    );
    await this.matches.publish(matchId, { type: 'innings_summary', matchId, cycle, innings, summary, source });
    return { summary, source };
  }

  async list(matchId, cycle) {
    const { rows } = await this.db.query(
      'SELECT cycle, innings, summary, source, created_at FROM innings_summaries WHERE match_id = $1 AND ($2::int IS NULL OR cycle = $2) ORDER BY cycle DESC, innings DESC LIMIT 20',
      [matchId, cycle ?? null],
    );
    return rows.map((r) => ({ cycle: r.cycle, innings: r.innings, summary: r.summary, source: r.source, createdAt: r.created_at }));
  }
}
