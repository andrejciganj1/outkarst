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
