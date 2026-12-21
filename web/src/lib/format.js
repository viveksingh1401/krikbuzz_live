export const surname = (n) => (n ? n.split(' ').slice(-1)[0] : '');

export function teamOf(meta, code) {
  return meta?.teams?.[code] ?? { code, name: code, color: '#64748b', players: [] };
}

export const overNumber = (overIdx) => overIdx + 1;

export function chipKind(label) {
  if (!label) return 'dot';
  if (label.includes('W')) return 'wicket';
  if (label === '6') return 'six';
  if (label === '4') return 'four';
  if (/wd|nb|lb|b$/.test(label)) return 'extra';
  if (label === '•') return 'dot';
  return 'run';
}

export function chipLabelForSR(label) {
  const k = chipKind(label);
  if (label === '•') return 'dot ball';
  if (k === 'wicket') return 'wicket';
  if (/wd/.test(label)) return 'wide';
  if (/nb/.test(label)) return 'no ball';
  if (/lb/.test(label)) return 'leg bye';
  if (/b$/.test(label)) return 'bye';
  return `${label} run${label === '1' ? '' : 's'}`;
}

export function timeAgo(iso) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

export const compact = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

/** The over fans can predict now: the first over of the innings that has not started. */
export function nextPredictableOver(view) {
  if (!view || view.status === 'completed') return null;
  const inns = view.innings;
  if (!inns.length) return { innings: 1, over: 0 };
  const cur = inns[inns.length - 1];
  if (cur.complete) return cur.number === 1 ? { innings: 2, over: 0 } : null;
  const next = cur.overList.length;
  if (next >= view.maxOvers) return cur.number === 1 ? { innings: 2, over: 0 } : null;
  return { innings: cur.number, over: next };
}
