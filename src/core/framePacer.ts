// Frame pacing for both floors. While nothing crosses the screen and nobody touches it, a frame runs 30 times a
// second instead of at the display's refresh rate. Pure: the caller passes the time.
export const CALM_FPS = 30;
/** How long one wake-up keeps the full refresh rate. */
export const WAKE_MS = 1200;
/** How long the full refresh rate lasts after the last movement, for what settles once it stops. */
export const SETTLE_MS = 600;

/** Display refreshes jitter: without this slack a calm 60 Hz display would drop to 20 fps. */
const SLACK_MS = 4;

export class FramePacer {
  /** Whether the last frame that ran was a calm one. */
  calm = false;
  private lastRun = -Infinity;
  private wakeUntil = -Infinity;

  /** Run at the refresh rate for `ms` from now. Only a later deadline counts. */
  wake(now: number, ms = WAKE_MS) {
    this.wakeUntil = Math.max(this.wakeUntil, now + ms);
  }

  /** Whether this display refresh runs a frame. `moving`: something is crossing the screen. */
  due(now: number, moving: boolean) {
    const full = moving || now < this.wakeUntil;
    if (!full && now - this.lastRun < 1000 / CALM_FPS - SLACK_MS) return false;
    this.lastRun = now;
    this.calm = !full;
    return true;
  }
}
