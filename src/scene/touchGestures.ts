import type { Pinch } from './viewportNavigation';
export type TouchTool = 'pose' | 'fine' | 'orbit';
export type TouchPoint = { id: number; x: number; y: number; kind: 'touch' | 'pen' | 'mouse' };
export interface TouchActions {
  beginPose(point: TouchPoint): boolean;
  startPose(point: TouchPoint): void;
  movePose(point: TouchPoint): void;
  finishPose(cancel: boolean): void;
  tap(point: TouchPoint): void;
  orbit(dx: number, dy: number): void;
  panZoom(pinch: Pinch): void;
}
// Own a gesture from first contact to final lift. A second finger always wins
// navigation and rolls back any tentative pose, so pinching never creates keys.
export class TouchGestures {
  private points = new Map<number, TouchPoint>();
  private start?: TouchPoint;
  private previous?: TouchPoint;
  private tool: TouchTool = 'pose';
  private anchor?: TouchPoint;
  private picker = false;
  setTool(tool: TouchTool) {
    if (this.tool === tool) return;
    if (this.active) this.cancel();
    this.tool = tool;
  }
  private pose = false;
  private moved = false;
  private multi = false;
  // CSS pixels keep the tap tolerance independent of render resolution/DPI.
  constructor(
    private actions: TouchActions,
    private slop = 7,
    private poseSlop = { touch: 14, pen: 10 },
  ) {}
  get active() {
    return this.points.size > 0;
  }
  down(point: TouchPoint, picker = false) {
    if (point.kind === 'touch' && [...this.points.values()].some((p) => p.kind === 'pen')) return;
    if (point.kind === 'pen' && this.points.size) this.cancel();
    this.points.set(point.id, point);
    if (this.points.size === 1) {
      this.start = this.previous = point;
      this.moved = this.multi = false;
      this.anchor = undefined;
      this.picker = picker;
      this.pose = this.tool !== 'orbit' && this.actions.beginPose(point);
    } else {
      if (this.pose) this.actions.finishPose(true);
      this.pose = false;
      this.multi = true;
    }
  }
  private firstPair() {
    if (this.points.size < 2) return null;
    const touches = this.points.values();
    return [touches.next().value!, touches.next().value!] as const;
  }
  move(point: TouchPoint) {
    if (!this.points.has(point.id)) return;
    const before = this.multi ? this.firstPair() : null;
    this.points.set(point.id, point);
    if (this.multi) {
      if (!before) return;
      const [a, b] = before;
      if (point.id !== a.id && point.id !== b.id) return;
      const other = point.id === a.id ? b : a,
        previous = point.id === a.id ? a : b;
      const distance = (p: TouchPoint) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
      this.actions.panZoom({
        x: (point.x + other.x) / 2,
        y: (point.y + other.y) / 2,
        dx: (point.x - previous.x) / 2,
        dy: (point.y - previous.y) / 2,
        scale: distance(previous) / distance(point),
      });
      return;
    }
    if (!this.start || !this.previous) return;
    if (!this.moved) {
      const dx = point.x - this.start.x,
        dy = point.y - this.start.y,
        distance = Math.hypot(dx, dy),
        threshold = this.pose
          ? this.tool === 'fine'
            ? 8
            : this.start.kind === 'mouse'
              ? 3
              : this.poseSlop[this.start.kind]
          : this.slop;
      if (distance <= threshold) return;
      this.moved = true;
      // Consume the deadzone once, then keep this anchor even when reversing.
      // The first visible movement is only the distance beyond the threshold.
      if (this.pose) {
        this.anchor = {
          ...this.start,
          x: this.start.x + (dx * threshold) / distance,
          y: this.start.y + (dy * threshold) / distance,
        };
        this.actions.startPose(this.anchor);
      }
    }
    if (this.pose) {
      const anchor = this.anchor;
      // Scale from a stable post-deadzone anchor so direction reversals
      // and coalesced pointer samples do not accumulate rounding errors.
      this.actions.movePose(
        this.tool === 'fine' && anchor
          ? {
              ...point,
              x: anchor.x + (point.x - anchor.x) / 4,
              y: anchor.y + (point.y - anchor.y) / 4,
            }
          : point,
      );
    } else this.actions.orbit(point.x - this.previous.x, point.y - this.previous.y);
    this.previous = point;
  }
  up(point: TouchPoint) {
    if (!this.points.has(point.id)) return;
    if (!this.multi) {
      if (this.pose) this.actions.finishPose(false);
      else if (!this.moved && (this.tool !== 'orbit' || this.picker)) this.actions.tap(point);
    }
    this.points.delete(point.id);
    if (!this.points.size) {
      this.start = this.previous = undefined;
      this.pose = this.moved = this.multi = false;
    }
  }
  cancel(pointerId?: number) {
    if (pointerId !== undefined && !this.points.has(pointerId)) return;
    if (this.pose) this.actions.finishPose(true);
    this.points.clear();
    this.start = this.previous = undefined;
    this.pose = this.moved = this.multi = false;
  }
}
