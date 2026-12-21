import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowedNumbers, numbersIn, ungroundedNumbers, ungroundedNames, commentaryContradictions, oneLine } from '../../src/ai/grounding.js';

test('extracts digits, decimals, ordinals and number words', () => {
  assert.deepEqual(numbersIn('12.4 overs, the 13th over, fifty up'), ['12.4', '13', '50']);
  assert.deepEqual(numbersIn('T20 cricket'), [], 'T20 is a format, not a stat');
  assert.deepEqual(numbersIn('hits a four and a six'), [], 'four/six are shot words, checked separately');
});

test('flags numbers that are not in the facts', () => {
  const allowed = allowedNumbers({ runs: 45, balls: 30, overs: '12.4', rr: 7.25 });
  assert.deepEqual(ungroundedNumbers('45 off 30 at 7.25 after 12.4 overs', allowed), []);
  assert.deepEqual(ungroundedNumbers('his 3rd fifty, 45 off 31', allowed).sort(), ['3', '31', '50']);
});

test('flags players who are not in the facts', () => {
  const roster = ['Kabir Malhotra', 'Liam Carter', 'Arjun Venkatesh'];
  assert.deepEqual(ungroundedNames('Carter to Malhotra, FOUR', roster, ['Kabir Malhotra', 'Liam Carter']), []);
  assert.deepEqual(ungroundedNames('Venkatesh will be pleased', roster, ['Kabir Malhotra', 'Liam Carter']), ['Arjun Venkatesh']);
});

test('commentary may not contradict the ball', () => {
  assert.deepEqual(commentaryContradictions('Huge SIX over long-on', { runs: 6 }), []);
  assert.ok(commentaryContradictions('Huge SIX over long-on', { runs: 1 }).length);
  assert.ok(commentaryContradictions('FOUR through covers', { runs: 2 }).length);
  assert.ok(commentaryContradictions('Gone! Caught at slip', { runs: 0 }).length);
  assert.deepEqual(commentaryContradictions('Gone! Caught at slip', { runs: 0, wicket: { kind: 'caught' } }), []);
  assert.ok(commentaryContradictions('Lovely ball, dot', { runs: 0, wicket: { kind: 'bowled' } }).length, 'a wicket must be mentioned');
});

test('oneLine strips quotes, hashtags, emojis and extra lines', () => {
  assert.equal(oneLine('"What a shot! #KBL 🔥"\nsecond line'), 'What a shot!');
});
