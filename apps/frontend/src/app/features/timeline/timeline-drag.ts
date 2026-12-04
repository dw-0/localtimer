// Vertical drag-to-move / edge-drag-to-resize for timeline blocks.
// Pure math (applyDrag/snapSec) + a pointer-state class (TimelineDrag) that
// both the day and week views share. The view renders blocks from
// `preview` while a drag is in flight and commits on release.
import { signal, type WritableSignal } from "@angular/core";
import { DAY_SECONDS } from "./timeline";

/** Snap increment for drag/resize: 5 minutes. */
export const SNAP_SEC = 300;
/** Minimum entry duration after a resize: one snap step. */
export const MIN_DUR_SEC = 300;
/** Pointer travel before a press counts as a drag (a click stays a click). */
const CLICK_SLOP_PX = 3;

export type DragMode = "move" | "resize-top" | "resize-bottom";

export interface DragPreview {
  entryId: number;
  startSec: number;
  endSec: number;
}

/** Round day-local seconds to the 5-minute grid. */
export function snapSec(sec: number): number {
  return Math.round(sec / SNAP_SEC) * SNAP_SEC;
}

/**
 * Apply a vertical drag delta to an entry's day-local start/end.
 * move: shift both edges, start clamped to the day (the end may cross
 * midnight — the timeline clamps it for display). resize-top/bottom: move
 * one edge, keeping at least MIN_DUR_SEC of duration; the bottom edge is
 * clamped to midnight.
 */
export function applyDrag(
  mode: DragMode,
  origStart: number,
  origEnd: number,
  deltaSec: number,
): { startSec: number; endSec: number } {
  if (mode === "move") {
    const start = Math.max(
      0,
      Math.min(DAY_SECONDS, snapSec(origStart + deltaSec)),
    );
    return { startSec: start, endSec: start + (origEnd - origStart) };
  }
  if (mode === "resize-top") {
    const start = Math.max(
      0,
      Math.min(origEnd - MIN_DUR_SEC, snapSec(origStart + deltaSec)),
    );
    return { startSec: start, endSec: origEnd };
  }
  const end = Math.max(
    origStart + MIN_DUR_SEC,
    Math.min(DAY_SECONDS, snapSec(origEnd + deltaSec)),
  );
  return { startSec: origStart, endSec: end };
}

/**
 * Pointer-drag state for one timeline view. `begin` captures the pointer on
 * the pressed element, `onMove` updates `preview`, `end` commits (when the
 * drag actually moved) and `cancel` discards. A press that never moved past
 * the slop suppresses nothing, so the block's click still opens the editor.
 */
export class TimelineDrag {
  readonly preview: WritableSignal<DragPreview | null> = signal(null);
  private mode: DragMode | null = null;
  private entryId: number | null = null;
  private origStart = 0;
  private origEnd = 0;
  private startY = 0;
  private hourPx = 64;
  private moved = false;
  private suppressClick = false;

  begin(
    mode: DragMode,
    el: EventTarget | null,
    entryId: number,
    startSec: number,
    endSec: number,
    hourPx: number,
    e: PointerEvent,
  ): void {
    if (!(el instanceof HTMLElement)) return;
    this.mode = mode;
    this.entryId = entryId;
    this.origStart = startSec;
    this.origEnd = endSec;
    this.startY = e.clientY;
    this.hourPx = hourPx;
    this.moved = false;
    el.setPointerCapture(e.pointerId);
  }

  onMove(e: PointerEvent): void {
    if (this.mode === null || this.entryId === null) return;
    if (Math.abs(e.clientY - this.startY) > CLICK_SLOP_PX) this.moved = true;
    const deltaSec = ((e.clientY - this.startY) / this.hourPx) * 3600;
    const { startSec, endSec } = applyDrag(
      this.mode,
      this.origStart,
      this.origEnd,
      deltaSec,
    );
    this.preview.set({ entryId: this.entryId, startSec, endSec });
  }

  /**
   * Release: suppress the block's click whenever a real drag happened (so a
   * drag that ends back at the original position doesn't open the editor),
   * and commit the preview only when the position actually changed.
   * `commit` receives the day-local start/end in seconds.
   */
  end(commit: (startSec: number, endSec: number) => void): void {
    if (this.mode === null || this.entryId === null) return;
    const p = this.preview();
    const didDrag = this.moved;
    const changed =
      p !== null &&
      (p.startSec !== this.origStart || p.endSec !== this.origEnd);
    this.mode = null;
    this.entryId = null;
    this.preview.set(null);
    if (didDrag) {
      this.suppressClick = true;
      if (changed && p) {
        commit(p.startSec, p.endSec);
      }
    }
  }

  /** Abort (pointercancel): discard the preview, never commit. */
  cancel(): void {
    this.mode = null;
    this.entryId = null;
    this.preview.set(null);
  }

  /** True once when a drag just ended, so the block's click can be dropped. */
  consumeClick(): boolean {
    const s = this.suppressClick;
    this.suppressClick = false;
    return s;
  }
}
