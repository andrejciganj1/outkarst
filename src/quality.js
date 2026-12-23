// Lowers the resolution a step when frames come too slowly (a weak or busy GPU), and carefully raises it again.
const SLOW_MS = 21; // Below about 48 fps
const FAST_MS = 17.6; // A steady 60 fps
const WINDOW = 90; // Frames per judgement
const FIRST_RETRY = 10; // Good windows in a row before trying a higher step; doubles whenever that fails

export class ResolutionControl {
  constructor(steps, apply) {
    this.steps = steps;
    this.apply = apply;
    this.level = 0;
    this.times = [];
    this.slow = 0;
    this.good = 0;
    this.retry = FIRST_RETRY;
    this.justRaised = false;
  }

  _set(level) {
    this.level = level;
    this.slow = this.good = 0;
    this.apply(this.steps[level]);
  }

  // ms: time since the previous displayed frame
  frame(ms) {
    if (ms > 250) { this.times.length = 0; return; } // The tab was hidden, or the world was loading
    this.times.push(ms);
    if (this.times.length < WINDOW) return;
    const median = this.times.sort((a, b) => a - b)[WINDOW >> 1];
    this.times.length = 0;
    this.slow = median > SLOW_MS ? this.slow + 1 : 0;
    this.good = median < FAST_MS ? this.good + 1 : 0;
    if (this.slow >= 2 && this.level < this.steps.length - 1) {
      if (this.justRaised) this.retry *= 2;
      this.justRaised = false;
      this._set(this.level + 1);
    } else if (this.good >= this.retry && this.level > 0) {
      this.justRaised = true;
      this._set(this.level - 1);
    } else if (this.good >= 4) {
      this.justRaised = false;
    }
  }
}
