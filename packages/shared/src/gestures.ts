/**
 * Mouse gestures: hold the right button, draw one or two strokes, release.
 * A stroke is a movement of at least STROKE_PX in one main direction.
 */
export type GestureDirection = 'L' | 'R' | 'U' | 'D';
export type GestureAction = 'back' | 'forward' | 'new-tab' | 'close-tab' | 'reload';

export const GESTURES: readonly { pattern: string; action: GestureAction }[] = [
  { pattern: 'L', action: 'back' },
  { pattern: 'R', action: 'forward' },
  { pattern: 'D', action: 'new-tab' },
  { pattern: 'DR', action: 'close-tab' },
  { pattern: 'UD', action: 'reload' },
];

export const STROKE_PX = 30;
/** Longer patterns are never valid; drawing on cancels the gesture. */
const MAX_STROKES = 4;

export class GestureTracker {
  private anchorX = 0;
  private anchorY = 0;
  private strokes: GestureDirection[] = [];
  private tracking = false;

  start(x: number, y: number): void {
    this.anchorX = x;
    this.anchorY = y;
    this.strokes = [];
    this.tracking = true;
  }

  get active(): boolean {
    return this.tracking;
  }

  /** True once the movement counts as a gesture (at least one stroke drawn). */
  get drawing(): boolean {
    return this.tracking && this.strokes.length > 0;
  }

  get pattern(): string {
    return this.strokes.join('');
  }

  move(x: number, y: number): void {
    if (!this.tracking) return;
    const dx = x - this.anchorX;
    const dy = y - this.anchorY;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < STROKE_PX) return;
    const direction: GestureDirection = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'L' : 'R') : dy < 0 ? 'U' : 'D';
    if (this.strokes[this.strokes.length - 1] !== direction && this.strokes.length <= MAX_STROKES) this.strokes.push(direction);
    this.anchorX = x;
    this.anchorY = y;
  }

  /** Ends the gesture; returns the action, or null when nothing (or nothing known) was drawn. */
  end(): GestureAction | null {
    const pattern = this.pattern;
    this.cancel();
    return GESTURES.find((g) => g.pattern === pattern)?.action ?? null;
  }

  cancel(): void {
    this.tracking = false;
    this.strokes = [];
  }
}
