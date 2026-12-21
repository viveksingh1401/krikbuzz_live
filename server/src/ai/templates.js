/**
 * Deterministic commentary from the ball data alone. Used when no LLM is configured,
 * when the LLM budget is spent, when the LLM is slow, or when its line fails grounding.
 * Variation is picked by seq, so a replayed ball always reads the same.
 */
const surname = (n) => (n ? n.split(' ').slice(-1)[0] : n);
const choose = (arr, seq) => arr[Math.abs(seq ?? 0) % arr.length];

export function templateCommentary(b) {
  const bw = b.bowler;
  const bt = b.batter;
  const lead = `${b.display ?? ''} ${surname(bw)} to ${surname(bt)},`.trim();
  const shot = b.shot ? `${b.shot}${b.region ? ` ${b.region}` : ''}` : null;
  const del = b.deliveryType;
  const seq = b.seq;
  let line;

  if (b.wicket) {
    const w = b.wicket;
    const out = w.playerOut;
    const score = b.batterScore && w.playerOut === b.batter ? ` for ${b.batterScore.runs} (${b.batterScore.balls})` : '';
    switch (w.kind) {
      case 'caught':
        line = choose([
          `${lead} OUT! ${shot ?? 'In the air'} and ${w.fielder === bw ? 'the bowler takes it himself' : `${w.fielder} holds on`}. ${out} goes${score}.`,
          `${lead} OUT! Caught by ${w.fielder}${b.region ? ` ${b.region}` : ''}. ${out} departs${score}.`,
        ], seq);
        break;
      case 'bowled':
        line = choose([`${lead} BOWLED! ${del ? `The ${del}` : 'That one'} crashes into the stumps. ${out} is gone${score}.`, `${lead} OUT, bowled! ${b.shot ?? 'Through the gate'} and the timber is disturbed. ${out} walks back${score}.`], seq);
        break;
      case 'lbw':
        line = `${lead} OUT, LBW! ${b.shot ?? 'Struck on the pads'} and the finger goes up. ${out} has to go${score}.`;
        break;
      case 'stumped':
        line = `${lead} STUMPED! ${out} ${b.shot ?? 'comes down the track'} and ${w.fielder} whips the bails off${score}.`;
        break;
      case 'run out':
        line = `${lead} RUN OUT! ${b.shot ?? 'A risky single'}, ${w.fielder} hits the stumps and ${out} is short of the crease.`;
        break;
      default:
        line = `${lead} OUT! ${out} is dismissed.`;
    }
    if (b.events?.includes('HAT_TRICK')) line += ` HAT-TRICK for ${surname(bw)}!`;
  } else if (b.extraType === 'wide') {
    line = b.extras > 1 ? `${lead} wide, and it beats the keeper too. ${b.extras} wides added.` : choose([`${lead} wide${del ? `, ${del}` : ''}. An extra run.`, `${lead} that's called wide. ${del ? `${del[0].toUpperCase()}${del.slice(1)}.` : ''}`], seq);
  } else if (b.extraType === 'noball') {
    line = `${lead} NO-BALL${del ? `, ${del}` : ''}! ${b.runs ? `${b.runs} off the bat as well.` : 'A run added.'} Free hit coming up.`;
  } else if (b.extraType === 'legbye' || b.extraType === 'bye') {
    line = `${lead} ${b.extras} ${b.extraType === 'legbye' ? 'leg bye' : 'bye'}${b.extras > 1 ? 's' : ''}${b.region ? `, ${b.region}` : ''}.`;
  } else if (b.runs === 6) {
    line = choose([`${lead} SIX! ${shot ? `${shot[0].toUpperCase()}${shot.slice(1)}` : 'Launched'}, all the way!`, `${lead} SIX! ${del ? `The ${del}` : 'That one'} disappears ${b.region ?? 'into the stands'}.`, `${lead} that's huge! ${b.shot ?? 'Big hit'} ${b.region ?? ''} for SIX.`], seq);
  } else if (b.runs === 4) {
    line = choose([`${lead} FOUR! ${shot ? `${shot[0].toUpperCase()}${shot.slice(1)}` : 'Finds the gap'}.`, `${lead} FOUR! ${del ? `${del[0].toUpperCase()}${del.slice(1)}` : 'Loose ball'} and ${surname(bt)} puts it away ${b.region ?? 'to the fence'}.`, `${lead} cracking shot, FOUR runs ${b.region ?? 'to the rope'}.`], seq);
  } else if (b.runs === 0) {
    line = choose([`${lead} no run. ${b.shot ? `${b.shot[0].toUpperCase()}${b.shot.slice(1)}` : 'Dot ball'}${b.region ? ` ${b.region}` : ''}.`, `${lead} ${del ?? 'good ball'}, ${b.shot ?? 'defended'}. Dot.`, `${lead} dot ball. ${del ? `${del[0].toUpperCase()}${del.slice(1)}` : 'Tight line'}.`], seq);
  } else {
    const word = b.runs === 1 ? 'single' : `${b.runs} runs`;
    line = choose([`${lead} ${b.shot ?? 'worked away'}${b.region ? ` ${b.region}` : ''} for a ${word === 'single' ? 'single' : word}.`, `${lead} ${word}, ${b.shot ?? 'pushed'}${b.region ? ` ${b.region}` : ''}.`], seq);
    line = line.replace('for a 2 runs', 'for 2').replace('for a 3 runs', 'for 3');
  }

  if (b.events?.includes('FIFTY')) line += ` FIFTY for ${surname(bt)}!`;
  if (b.events?.includes('HUNDRED')) line += ` HUNDRED for ${surname(bt)}!`;
  if (b.freeHit && !b.wicket) line += ' (free hit)';
  if (b.matchEnd && b.result) line += ` ${b.result.text}.`;
  else if (b.inningsEnd) line += ` End of the innings: ${b.score.runs}/${b.score.wickets}.`;
  return line.replace(/\s+/g, ' ').trim();
}
