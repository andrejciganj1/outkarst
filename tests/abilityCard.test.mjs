import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AbilityCard, cardHtml } from '../src/abilityCard.js';

test('the hook card says where the hook fails, and more when the player stands there', () => {
  const plain = cardHtml('hook', null);
  assert.match(plain, /Red canyon rock and sand/);
  assert.doesNotMatch(plain, /class="here"/);
  assert.match(cardHtml('hook', 'rock'), /You are in the red canyons/);
  assert.match(cardHtml('hook', 'sand'), /You are on sand/);
  assert.doesNotMatch(cardHtml('climb', 'rock'), /class="here"/);
});

test('a card stays until it was up long enough to be seen, and through a pause', () => {
  const classes = new Set(['hidden']);
  const card = new AbilityCard({
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
    },
  });
  card.open('climb', null);
  assert.ok(card.pending && !classes.has('hidden'));
  assert.equal(card.dismiss(), false);
  card.hide();
  assert.ok(card.pending && classes.has('hidden'));
  card.show();
  card.update(1);
  assert.equal(card.dismiss(), true);
  assert.ok(!card.pending && classes.has('hidden'));
});

test('cards already shown are remembered across visits, and broken storage does no harm', () => {
  const element = { classList: { add() {}, remove() {}, toggle() {} } };
  const kept = {};
  const storage = { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = v; } };
  const card = new AbilityCard(element, () => storage);
  assert.ok(!card.seen.has('tower'));
  card.open('tower');
  const next = new AbilityCard(element, () => storage);
  assert.ok(next.seen.has('tower') && !next.seen.has('arbiter'));
  const broken = { getItem: () => '{oops', setItem: () => { throw new Error('full'); } };
  assert.equal(new AbilityCard(element, () => { throw new Error('blocked'); }).seen.size, 0);
  const other = new AbilityCard(element, () => broken);
  other.open('mana');
  assert.ok(other.seen.has('mana') && other.pending);
});

test('every card has its text', () => {
  for (const name of ['mana', 'arbiter', 'tower', 'climb', 'hook']) assert.doesNotMatch(cardHtml(name), /undefined|NaN/);
});
