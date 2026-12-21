/**
 * The fact sheet: everything "Ask the match" and innings summaries may say, computed by
 * the deterministic scorecard engine from stored balls. The LLM is handed this object and
 * nothing else; the grounding checks compare its answers against this same object.
 */
import { inningsView, scoreSummary, strikeRate } from '@krikbuzz/shared/cricket';

const byDesc = (key, tie) => (a, b) => b[key] - a[key] || (tie ? tie(a, b) : 0);

export function buildFacts({ match, meta }) {
  const teamName = (code) => meta?.teams?.[code]?.name ?? code;
  const innings = match.innings.map((inn) => {
    const v = inningsView(inn, match.maxOvers);
    return {
      number: v.number,
      battingTeam: teamName(v.battingTeam),
      bowlingTeam: teamName(v.bowlingTeam),
      total: `${v.runs}/${v.wickets}`,
      runs: v.runs,
      wickets: v.wickets,
      overs: v.overs,
      runRate: v.runRate,
      complete: v.complete,
      endReason: v.endReason ?? undefined,
      extras: v.extras,
      fours: v.fours,
      sixes: v.sixes,
      batting: v.batting.map((b) => ({ name: b.name, runs: b.runs, balls: b.balls, fours: b.fours, sixes: b.sixes, strikeRate: b.strikeRate, dismissal: b.dismissal })),
      bowling: v.bowling.map((b) => ({ name: b.name, overs: b.overs, maidens: b.maidens, runs: b.runs, wickets: b.wickets, economy: b.economy, wides: b.wides, noBalls: b.noballs, dotBalls: b.dots })),
      fallOfWickets: v.fallOfWickets.map((f) => ({ wicket: f.wicket, score: `${f.runs}/${f.wicket}`, overs: f.overs, player: f.player })),
      partnerships: v.partnerships.map((p) => ({ batters: p.batters, runs: p.runs, balls: p.balls, unbroken: Boolean(p.unbroken || p.current) })),
      // human over numbers start at 1
      runsPerOver: inn.overs.filter(Boolean).map((o) => ({ over: o.over + 1, bowler: o.bowler, runs: o.runs, wickets: o.wickets })),
    };
  });

  // Leaders across the whole match
  const allBatting = innings.flatMap((i) => i.batting.map((b) => ({ ...b, team: i.battingTeam })));
  const allBowling = innings.flatMap((i) => i.bowling.map((b) => ({ ...b, team: i.bowlingTeam })));
  const top = (arr, key, tie) => {
    const sorted = [...arr].sort(byDesc(key, tie));
    if (!sorted.length || sorted[0][key] === 0) return [];
    return sorted.filter((x) => x[key] === sorted[0][key] && (!tie || tie(x, sorted[0]) === 0));
  };
  const fewerBalls = (a, b) => a.balls - b.balls;
  const fewerRuns = (a, b) => a.runs - b.runs;
  const leaders = {
    topScorer: top(allBatting, 'runs', fewerBalls).map((b) => ({ name: b.name, team: b.team, runs: b.runs, balls: b.balls })),
    bestBowling: top(allBowling, 'wickets', fewerRuns).map((b) => ({ name: b.name, team: b.team, wickets: b.wickets, runs: b.runs, overs: b.overs })),
    mostSixes: top(allBatting, 'sixes').map((b) => ({ name: b.name, team: b.team, sixes: b.sixes })),
    mostFours: top(allBatting, 'fours').map((b) => ({ name: b.name, team: b.team, fours: b.fours })),
    highestPartnership: (() => {
      const all = innings.flatMap((i) => i.partnerships.map((p) => ({ ...p, team: i.battingTeam })));
      const best = top(all, 'runs');
      return best.map((p) => ({ batters: p.batters, runs: p.runs, balls: p.balls, team: p.team }));
    })(),
    mostEconomical: (() => {
      const q = allBowling.filter((b) => Number(b.overs.split('.')[0]) >= 2);
      if (!q.length) return [];
      const min = Math.min(...q.map((b) => b.economy));
      return q.filter((b) => b.economy === min).map((b) => ({ name: b.name, team: b.team, economy: b.economy, overs: b.overs }));
    })(),
  };

  const cur = match.innings[match.innings.length - 1];
  let current = null;
  if (cur) {
    const s = scoreSummary(match, cur);
    const v = inningsView(cur, match.maxOvers);
    const bat = (n) => {
      const b = n && cur.batters[n];
      return b ? { name: b.name, runs: b.runs, balls: b.balls, strikeRate: strikeRate(b.runs, b.balls) } : null;
    };
    const lastWicket = cur.fow[cur.fow.length - 1];
    const lastOut = lastWicket ? cur.batters[lastWicket.player] : null;
    current = {
      innings: cur.number,
      battingTeam: teamName(cur.battingTeam),
      bowlingTeam: teamName(cur.bowlingTeam),
      score: `${s.runs}/${s.wickets}`,
      runs: s.runs,
      wickets: s.wickets,
      overs: s.overs,
      runRate: s.runRate,
      target: s.target ?? undefined,
      runsNeeded: s.runsNeeded ?? undefined,
      ballsLeft: s.ballsLeft ?? undefined,
      requiredRunRate: s.requiredRunRate ?? undefined,
      inningsComplete: cur.complete,
      striker: cur.complete ? null : bat(cur.striker),
      nonStriker: cur.complete ? null : bat(cur.nonStriker),
      currentBowler: cur.currentBowler ? v.bowling.find((b) => b.name === cur.currentBowler) ?? null : null,
      currentPartnership: cur.partnership ? { batters: cur.partnership.batters, runs: cur.partnership.runs, balls: cur.partnership.balls } : null,
      lastWicket: lastWicket
        ? { player: lastWicket.player, dismissal: lastOut?.out?.text ?? null, runs: lastOut?.runs ?? null, balls: lastOut?.balls ?? null, teamScore: `${lastWicket.runs}/${lastWicket.wicket}`, overs: lastWicket.overs }
        : null,
      thisOver: cur.overs[cur.overs.length - 1]?.labels ?? [],
    };
  }

  const yetToBat = {};
  for (const inn of match.innings) {
    const squad = meta?.teams?.[inn.battingTeam]?.players ?? [];
    yetToBat[teamName(inn.battingTeam)] = squad.map((p) => p.name).filter((n) => !inn.batters[n]);
  }

  return {
    match: {
      title: meta?.title ?? null,
      venue: meta?.venue ?? null,
      format: `${match.maxOvers} overs per side`,
      matchNumber: meta?.matchNo ?? match.cycle,
      toss: meta?.toss ? `${teamName(meta.toss.winner)} won the toss and chose to ${meta.toss.decision}` : null,
      status: match.status,
      result: match.result?.text ?? null,
      squads: Object.fromEntries(Object.values(meta?.teams ?? {}).map((t) => [t.name, t.players.map((p) => p.name)])),
    },
    current,
    innings,
    leaders,
    yetToBat,
    asOf: { seq: match.lastSeq, overs: current?.overs ?? '0.0', innings: current?.innings ?? 0 },
  };
}

export function rosterOf(meta) {
  return Object.values(meta?.teams ?? {}).flatMap((t) => t.players.map((p) => p.name));
}
