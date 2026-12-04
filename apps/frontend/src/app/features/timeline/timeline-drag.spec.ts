import { applyDrag, snapSec, TimelineDrag } from "./timeline-drag";
import { DAY_SECONDS } from "./timeline";

function pointerEvent(clientY: number, pointerId = 1): PointerEvent {
  return { clientY, pointerId } as PointerEvent;
}
function captureEl(): HTMLElement {
  const el = document.createElement("div");
  if (!el.setPointerCapture) {
    el.setPointerCapture = () => {};
    el.releasePointerCapture = () => {};
  }
  return el;
}

describe("snapSec", () => {
  it("rounds to the 5-minute grid", () => {
    expect(snapSec(0)).toBe(0);
    expect(snapSec(299)).toBe(300);
    expect(snapSec(301)).toBe(300);
    expect(snapSec(900)).toBe(900);
    expect(snapSec(3600 + 120)).toBe(3600);
    expect(snapSec(3600 + 330)).toBe(3900);
  });
});

describe("applyDrag", () => {
  const start = 9 * 3600; // 09:00
  const end = 10 * 3600; // 10:00

  it("move shifts both edges, snapped", () => {
    // 64px/hour: 16px down = 15 min.
    expect(applyDrag("move", start, end, 900)).toEqual({
      startSec: start + 900,
      endSec: end + 900,
    });
    // Snap: 12.5 min of travel lands on the 15-min grid.
    expect(applyDrag("move", start, end, 750)).toEqual({
      startSec: start + 900,
      endSec: end + 900,
    });
  });

  it("move clamps the start to the day", () => {
    expect(applyDrag("move", start, end, -10 * 3600).startSec).toBe(0);
    expect(applyDrag("move", start, end, 100 * 3600).startSec).toBe(
      DAY_SECONDS,
    );
  });

  it("move lets the end cross midnight (duration preserved)", () => {
    const r = applyDrag("move", 23 * 3600, 24 * 3600, 3600);
    expect(r.startSec).toBe(DAY_SECONDS);
    expect(r.endSec).toBe(DAY_SECONDS + 3600);
  });

  it("resize-top moves only the start edge", () => {
    expect(applyDrag("resize-top", start, end, 900)).toEqual({
      startSec: start + 900,
      endSec: end,
    });
  });

  it("resize-top keeps a minimum duration", () => {
    // Dragging the top edge past end - 5min stops at the minimum.
    expect(applyDrag("resize-top", start, end, 2 * 3600)).toEqual({
      startSec: end - 300,
      endSec: end,
    });
    expect(applyDrag("resize-top", start, end, -10 * 3600).startSec).toBe(0);
  });

  it("resize-bottom moves only the end edge", () => {
    expect(applyDrag("resize-bottom", start, end, 900)).toEqual({
      startSec: start,
      endSec: end + 900,
    });
  });

  it("resize-bottom keeps a minimum duration and stops at midnight", () => {
    expect(applyDrag("resize-bottom", start, end, -2 * 3600)).toEqual({
      startSec: start,
      endSec: start + 300,
    });
    expect(
      applyDrag("resize-bottom", 23 * 3600, 23 * 3600 + 600, 10 * 3600).endSec,
    ).toBe(DAY_SECONDS);
  });
});

describe("TimelineDrag", () => {
  const HOUR_PX = 64;
  const start = 9 * 3600;
  const end = 10 * 3600;

  function begin(drag: TimelineDrag, mode: "move" | "resize-top" | "resize-bottom") {
    drag.begin(mode, captureEl(), 7, start, end, HOUR_PX, pointerEvent(100));
  }

  it("a press without movement commits nothing and keeps the click", () => {
    const drag = new TimelineDrag();
    begin(drag, "move");
    drag.onMove(pointerEvent(102)); // within slop
    const commits: unknown[] = [];
    drag.end((s, e) => commits.push([s, e]));
    expect(commits).toEqual([]);
    expect(drag.preview()).toBeNull();
    expect(drag.consumeClick()).toBe(false);
  });

  it("a move drag previews snapped positions and commits on release", () => {
    const drag = new TimelineDrag();
    begin(drag, "move");
    // 16px down at 64px/hour = 15 min.
    drag.onMove(pointerEvent(116));
    expect(drag.preview()).toEqual({
      entryId: 7,
      startSec: start + 900,
      endSec: end + 900,
    });
    const commits: [number, number][] = [];
    drag.end((s, e) => commits.push([s, e]));
    expect(commits).toEqual([[start + 900, end + 900]]);
    expect(drag.preview()).toBeNull();
    expect(drag.consumeClick()).toBe(true);
  });

  it("a drag that snaps back to the original position commits nothing but still suppresses the click", () => {
    const drag = new TimelineDrag();
    begin(drag, "move");
    drag.onMove(pointerEvent(108)); // 7.5 min -> snaps to 5 min
    drag.onMove(pointerEvent(100)); // back to the start
    const commits: unknown[] = [];
    drag.end((s, e) => commits.push([s, e]));
    expect(commits).toEqual([]);
    expect(drag.consumeClick()).toBe(true);
  });

  it("resize-bottom commits the new duration", () => {
    const drag = new TimelineDrag();
    begin(drag, "resize-bottom");
    drag.onMove(pointerEvent(116)); // +15 min
    const commits: [number, number][] = [];
    drag.end((s, e) => commits.push([s, e]));
    expect(commits).toEqual([[start, end + 900]]);
  });

  it("cancel discards the preview without committing", () => {
    const drag = new TimelineDrag();
    begin(drag, "move");
    drag.onMove(pointerEvent(116));
    const commits: unknown[] = [];
    drag.cancel();
    drag.end((s, e) => commits.push([s, e]));
    expect(commits).toEqual([]);
    expect(drag.preview()).toBeNull();
  });

  it("ignores moves before begin", () => {
    const drag = new TimelineDrag();
    drag.onMove(pointerEvent(116));
    expect(drag.preview()).toBeNull();
  });
});
