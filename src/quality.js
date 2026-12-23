// Lowers the resolution a step when frames come too slowly (a weak or busy GPU), and carefully raises it again.
const SLOW_MS = 21; // Below about 48 fps
const FAST_MS = 17.6; // A steady 60 fps
const WINDOW = 90; // Frames per judgement
const FIRST_RETRY = 10; // Good windows in a row before trying a higher step; doubles whenever that fails

const HOLD = 200; // About 10 minutes at 30 fps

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
    this.before = 0; // Frame time that led to the first step down
    this.hold = 0; // Windows to leave things alone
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
    if (this.hold > 0) { this.hold--; return; }
    this.slow = median > SLOW_MS ? this.slow + 1 : 0;
    this.good = median < FAST_MS ? this.good + 1 : 0;
    if (this.slow >= 2 && this.level === this.steps.length - 1 && median > this.before * 0.93) {
      // Fewer pixels did not help: a frame limit or a busy CPU. Then rather have them all
      this.hold = HOLD;
      this._set(0);
    } else if (this.slow >= 2 && this.level < this.steps.length - 1) {
      if (this.level === 0) this.before = median;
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
