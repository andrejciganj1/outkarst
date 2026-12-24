import { CLIMB_RANGE } from './climbing.js';
import { GRAPPLE_MAX_RANGE } from './player.js';

const DISMISS_AFTER = 0.7; // Seconds before a key closes it, or a click made while playing would

const CARDS = {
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
export function cardHtml(ability, ground = null) {
  const { title, lead, points, aim, note } = CARDS[ability];
  const here = note?.(ground);
  return `
    <div class="eyebrow">NEW ABILITY</div>
    <h2>${title}</h2>
    <p class="lead">${lead}</p>
    ${aim ? `<div class="aims">${AIM}</div>` : ''}
    <ul>${points().map((p) => `<li>${p}</li>`).join('')}</ul>
    ${here ? `<p class="here">${here}</p>` : ''}
    <p class="dismiss"><kbd>E</kbd> or click to continue</p>`;
}

// Explains an ability at the moment it is unlocked. The game stands still while it is open (main.js, state 'CARD').
export class AbilityCard {
  constructor(element) {
    this.element = element;
    this.pending = false; // Still to be read, also while the pause screen covers it
    this.age = 0;
  }

  open(ability, ground) {
    this.element.innerHTML = cardHtml(ability, ground);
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
