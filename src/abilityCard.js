import { CLIMB_RANGE } from './climbing.js';
import { MANA_FOR_CLIMBING, MANA_FOR_FULL, MANA_FOR_HOOK } from './mana.js';
import { GRAPPLE_MAX_RANGE } from './player.js';
import { TOWER_RANGE } from './towers.js';

const DISMISS_AFTER = 0.7; // Seconds before a key closes it, or a click made while playing would

const SEEN_KEY = 'outkarst_cards_seen';

const CARDS = {
  mana: {
    label: 'FIRST MANA',
    title: 'MANA',
    lead: 'It refills your stamina and makes the bar longer for good.',
    points: () => [
      `${MANA_FOR_CLIMBING} mana unlock climbing, ${MANA_FOR_HOOK} the grappling hook, and ${MANA_FOR_FULL} give you the longest bar.`,
      'The purple marker on your screen points to the nearest one.',
      'Stuck somewhere? Hold <kbd>B</kbd> to go back to your last mana. This stops working once you have the hook.',
    ],
  },
  arbiter: {
    label: 'IT CAN SEE YOU',
    danger: true,
    title: 'THE ARBITER',
    lead: 'Get behind rock, so that it stands between you and the Arbiter.',
    points: () => [
      'In the open, the bar under the eye at the bottom of the screen fills. Once full, the beam turns towards you. Stay in the beam and you are caught.',
      'Behind cover the bar empties again.',
      'It fills more slowly when you crouch (<kbd>C</kbd>), and faster when you sprint or use the flashlight.',
    ],
  },
  tower: {
    label: 'A TOWER IS AIMING AT YOU',
    danger: true,
    title: 'LASER TOWER',
    lead: 'Get behind rock before it fires. One hit is the end.',
    points: () => [
      'The thin red line shows where you will be when it fires. When the line stops moving, dodge sideways: standing still or running straight on gets you hit.',
      `It shoots from up to ${TOWER_RANGE / 1000} km away.`,
      'To switch it off, walk up the ramp around it and press <kbd>E</kbd> at the top. It cannot hit you on the ramp.',
    ],
  },
  climb: {
    title: 'CLIMBING',
    lead: 'Hold <kbd>W</kbd> against any steep rock to climb it.',
    points: () => [
      `Climbing drains stamina. A full bar lasts about ${CLIMB_RANGE} m of straight wall: longer on leaning rock, shorter under overhangs.`,
      'Run out and you fall. Stop on ledges to get your breath back.',
      '<kbd>SPACE</kbd> jumps off the wall, <kbd>C</kbd> lets go.',
      'Laser towers cannot be climbed. Walk up the ramp around them.',
    ],
  },
  hook: {
    title: 'GRAPPLING HOOK',
    lead: 'Aim at rock and hold <kbd>LEFT CLICK</kbd> to be pulled to it.',
    points: () => [
      `It reaches ${GRAPPLE_MAX_RANGE} m and drains stamina while it pulls.`,
      'Let go, or press <kbd>SPACE</kbd>, to leap off upwards.',
    ],
    // What the crosshair shows, and what the ground under the player means for the hook
    aim: true,
    note: (ground) => ({
      rock: 'You are in the red canyons now, so keep climbing here. The hook holds again once you are out of them.',
      sand: 'You are on sand now. Aim at the rocks that stand in it.',
    })[ground],
  },
};

const AIM = `
  <div class="aim"><i class="aim-dot holds"></i><span><b>It holds</b>Most rock, and laser towers</span></div>
  <div class="aim"><i class="aim-dot soft"></i><span><b>Too soft, it breaks out</b>Red canyon rock and sand</span></div>`;

// ground: what softGround() says about where the player stands
export function cardHtml(name, ground = null) {
  const { label = 'NEW ABILITY', danger, title, lead, points, aim, note } = CARDS[name];
  const here = note?.(ground);
  return `
    <div class="eyebrow${danger ? ' danger' : ''}">${label}</div>
    <h2>${title}</h2>
    <p class="lead">${lead}</p>
    ${aim ? `<div class="aims">${AIM}</div>` : ''}
    <ul>${points().map((p) => `<li>${p}</li>`).join('')}</ul>
    ${here ? `<p class="here">${here}</p>` : ''}
    <p class="dismiss"><kbd>E</kbd> or click to continue</p>`;
}

// Explains an ability when it is unlocked, and mana, the Arbiter and laser towers when they first matter. The game stands still while it is open (main.js, state 'CARD').
export class AbilityCard {
  // storage: a function, as asking for localStorage can already throw. It remembers which cards were shown; debug
  // spawns have none and always show them.
  constructor(element, storage = () => null) {
    this.element = element;
    this.seen = new Set();
    try {
      this.storage = storage();
      this.seen = new Set(JSON.parse(this.storage?.getItem(SEEN_KEY)) ?? []);
    } catch { /* Blocked or damaged: show them again */ }
    this.pending = false; // Still to be read, also while the pause screen covers it
    this.age = 0;
  }

  open(name, ground) {
    this.seen.add(name);
    try {
      this.storage?.setItem(SEEN_KEY, JSON.stringify([...this.seen]));
    } catch { /* Then only for this visit */ }
    this.element.innerHTML = cardHtml(name, ground);
    this.pending = true;
    this.show();
  }

  show() {
    this.age = 0;
    this.element.classList.remove('hidden', 'ready');
  }

  hide() {
    this.element.classList.add('hidden');
  }

  update(dt) {
    this.age += dt;
    this.element.classList.toggle('ready', this.age >= DISMISS_AFTER);
  }

  // Returns whether it closed
  dismiss() {
    if (this.age < DISMISS_AFTER) return false;
    this.clear();
    return true;
  }

  clear() {
    this.pending = false;
    this.hide();
  }
}
