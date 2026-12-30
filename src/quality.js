// Lowers the resolution a step when frames come too slowly (a weak or busy GPU), and carefully raises it again. On sharp
// screens it also tries more than the normal resolution, and keeps that only while frames stay as fast as before.
// How fast the GPU is at first is measured while the game loads (frameCost), so that a weak one need not stutter through
// all the steps.
const SLOW_MS = 21; // Below about 48 fps
const FAST_MS = 17.6; // A steady 60 fps
const WINDOW = 90; // Frames per judgement
const FIRST_RETRY = 10; // Good windows in a row before trying a higher step; doubles whenever that fails

const HOLD = 200; // About 10 minutes at 30 fps

const LOWER = [1, 0.8, 0.64, 0.5]; // Of the normal resolution
const SPARE_BELOW = 0.7; // From here on extras are left out too (main.js)
const GOAL_MS = 14; // Leaves some room below 60 fps, for places that cost more than the start
const FIXED = 0.25; // Share of a frame's cost that stays when there are fewer pixels

const SHARPEST = 2;
const MAX_PIXELS = 6e6; // More takes too much graphics memory; a 14 inch laptop at a ratio of 2 stays just below

// The pixel ratios to choose from, best first, and which one to start with. pixels: of the screen, at a ratio of 1
export function resolutionSteps(deviceRatio, pixels) {
  const normal = Math.min(deviceRatio, 1.25);
  const sharpest = Math.min(deviceRatio, SHARPEST, Math.sqrt(MAX_PIXELS / pixels));
  const extra = sharpest < normal * 1.15 ? [] : sharpest < normal * 1.4 ? [sharpest] : [sharpest, (sharpest + normal) / 2];
  return { steps: [...extra, ...LOWER.map((s) => s * normal)], start: extra.length };
}

// Whether to leave out extras at this ratio, and how much coarser its pixels are than normal
export function savings(ratio, normal) {
  return { spare: ratio < normal * SPARE_BELOW, coarse: Math.max(1, normal / ratio) };
}

// Milliseconds the GPU takes for a frame. draw: hands it one; done: resolves when it has finished all; now: the time
export async function frameCost(draw, done, now = () => performance.now()) {
  for (let i = 0; i < 2; i++) { // The first ones compile shaders, draw the shadows and wake the GPU
    draw();
    await done();
  }
  const start = now();
  let frames = 0;
  do {
    for (let i = 0; i < 3; i++, frames++) draw(); // Together, or it would idle in between
    await done();
  } while (frames < 12 && now() - start < 250);
  return (now() - start) / frames;
}

// The step to begin with, if a frame takes ms at the normal one. Never one of the extra ones: those have to be earned
export function firstStep({ steps, start }, ms) {
  const cost = (ratio) => ms * (FIXED + (1 - FIXED) * (ratio / steps[start]) ** 2);
  const step = steps.findIndex((ratio, i) => i >= start && cost(ratio) <= (i === start ? FAST_MS : GOAL_MS));
  return step < 0 ? steps.length - 1 : step;
}

export class ResolutionControl {
  // start: the normal step; the ones before it are extra
  constructor(steps, apply, start = 0) {
    this.steps = steps;
    this.apply = apply;
    this.start = start;
    this.level = start;
    this.usual = 0; // Frame time at the last step before an extra one
    this.times = [];
    this.slow = 0;
    this.good = 0;
    this.retry = FIRST_RETRY;
    this.justRaised = false;
    this.before = 0; // Frame time that led to the first step down
    this.hold = 0; // Windows to leave things alone
  }

  _set(level) {
    this.level = level;
    this.slow = this.good = 0;
    this.apply(this.steps[level]);
  }

  // Begins at a lower step (firstStep). ms: what a frame took at the normal one
  begin(level, ms) {
    if (level === this.level) return;
    this.before = ms;
    this._set(level);
  }

  // ms: time since the previous displayed frame
  frame(ms) {
    if (ms > 250) { this.times.length = 0; return; } // The tab was hidden, or the world was loading
    this.times.push(ms);
    if (this.times.length < WINDOW) return;
    const sorted = this.times.sort((a, b) => a - b);
    const median = sorted[WINDOW >> 1];
    const uneven = sorted[Math.floor(WINDOW * 0.85)] > median * 1.5; // Every seventh frame comes late
    this.times.length = 0;
    if (this.hold > 0) { this.hold--; return; }
    const extra = this.level < this.start;
    // On a 120 Hz screen 60 fps is a loss too, so an extra step has to keep up with what came before it
    this.slow = median > SLOW_MS || (extra && (uneven || median > this.usual * 1.15)) ? this.slow + 1 : 0;
    this.good = median < FAST_MS && !(this.level <= this.start && uneven) ? this.good + 1 : 0;
    if (this.slow >= 2 && this.level === this.steps.length - 1 && median > this.before * 0.93) {
      // Fewer pixels did not help: a frame limit or a busy CPU. Then rather have them all
      this.hold = HOLD;
      this._set(this.start);
    } else if (this.slow >= 2 && this.level < this.steps.length - 1) {
      if (this.level === this.start) this.before = median;
      if (this.justRaised) this.retry *= 2;
      this.justRaised = false;
      this._set(this.level + 1);
    } else if (this.good >= this.retry && this.level > 0) {
      this.justRaised = true;
      if (this.level === this.start) this.usual = median;
      this._set(this.level - 1);
    } else if (this.good >= 4) {
      this.justRaised = false;
    }
  }
}
