/**
 * A raise counts as failed when frames turn slow again within this many frames, and as
 * held once it outlasts them. Counted in frames, not time, because calm frames are not
 * fed here: a minute of stillness says nothing about whether the new level is affordable.
 */
export const PROBE_FRAMES = 600;
/** How long a failed level stays off limits. Doubles on each repeat, up to MAX_HOLD_MS. */
export const HOLD_MS = 30_000;
export const MAX_HOLD_MS = 5 * 60_000;
export const MIN_RATIO = 0.75;
const STEP = 0.25;
const SLOW_FRAMES = 40;
const FAST_FRAMES = 300;

/**
 * Dynamic resolution: fewer pixels when frames run long, more when there is headroom.
 * A machine that is slow at one level and fast one step below would bounce between
 * the two every few seconds, reallocating render targets each time. So a level that
 * just failed is held off limits for a while, longer every time it fails again.
 */
export class ResolutionScaler {
  private slow = 0;
  private fast = 0;
  /** Frames fed since the last raise; Infinity when no raise is on probation. */
  private sinceRaise = Infinity;
  private ceiling = Infinity;
  private holdUntil = -Infinity;
  private hold = HOLD_MS;

  constructor(public ratio: number) {}

  /** Feed one frame. Returns the ratio to render at, which changes at most one step. */
  frame(dt: number, now: number, cap: number) {
    if (dt > 1 / 40) this.slow++;
    else if (dt < 1 / 55) this.fast++;
    this.sinceRaise++;
    if (this.slow > SLOW_FRAMES) {
      this.slow = this.fast = 0;
      if (this.sinceRaise < PROBE_FRAMES) {
        this.ceiling = this.ratio;
        this.holdUntil = now + this.hold;
        this.hold = Math.min(MAX_HOLD_MS, this.hold * 2);
      }
      this.sinceRaise = Infinity;
      this.ratio = Math.max(MIN_RATIO, this.ratio - STEP);
    } else if (this.fast > FAST_FRAMES) {
      this.slow = this.fast = 0;
      const next = Math.min(cap, this.ratio + STEP);
      if (next > this.ratio && !(next >= this.ceiling && now < this.holdUntil)) {
        this.ratio = next;
        this.sinceRaise = 0;
      }
    }
    // The last raise held, so the machine has more room than we feared.
    if (this.sinceRaise >= PROBE_FRAMES && this.sinceRaise !== Infinity) {
      this.sinceRaise = Infinity;
      this.ceiling = Infinity;
      this.hold = HOLD_MS;
    }
    return this.ratio;
  }
}
