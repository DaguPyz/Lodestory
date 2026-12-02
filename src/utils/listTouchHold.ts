const holdMs = 250;
const jitterRadius = 2;
const jitterAnchorSlop = 1 / 3;
const jitterCenterTravel = 0.45;
const jitterCenterSlop = 0.5;
const jitterExitMargin = 1;
const jitterRebound = 0.5;
const subpixelSlop = 1 / 64;
type TurningPoint = {position: number; shift?: number};
type Point = {x: number; y: number};

function observeAxis(start: number, startedAt: number) {
  let position = start;
  let changedAt = startedAt;
  let returnedAt = startedAt;
  let min = start, max = start;
  let direction = 0;
  let upper: TurningPoint | undefined;
  let lower: TurningPoint | undefined;
  let turns = 0;
  let movedAway = false;
  let minCenter = Infinity, maxCenter = -Infinity;

  function recordTurn() {
    turns++;
    const previous = direction > 0 ? upper : lower;
    const current = {position, shift: previous && position - previous.position};
    if (direction > 0) upper = current;
    else lower = current;

    if (!upper || !lower) return;
    // Track coherent drift of both edges and movement of their center.
    const center = (upper.position + lower.position) / 2;
    minCenter = Math.min(minCenter, center);
    maxCenter = Math.max(maxCenter, center);
    const {shift: high} = upper;
    const {shift: low} = lower;
    movedAway = maxCenter - minCenter > jitterCenterTravel
      || (high !== undefined && low !== undefined
        && (Math.min(high, low) > subpixelSlop || Math.max(high, low) < -subpixelSlop));
  }

  const bandCenter = () => (min + max) / 2;
  const stationaryJitter = () => !movedAway && turns >= 2 && Math.abs(bandCenter() - start) <= jitterAnchorSlop;

  return {
    get position() { return position; },
    get changedAt() { return changedAt; },
    get center() { return stationaryJitter() ? bandCenter() : position; },
    get quietSince() { return stationaryJitter() ? startedAt : changedAt; },
    get stayedNearContact() { return min >= start - jitterCenterSlop && max <= start + jitterCenterSlop; },
    edge(value: number) {
      return value > bandCenter() ? max : min;
    },
    move(value: number, at: number) {
      if (value === position) return;
      const step = Math.sign(value - position);
      const offset = value - start;
      if (Math.abs(offset) <= jitterCenterSlop || offset * (position - start) <= 0) returnedAt = at;
      min = Math.min(min, value);
      max = Math.max(max, value);
      // Oscillation around a moving center can reverse direction without ever
      // coming back to its starting point. Keep the band anchored to that point.
      if (Math.abs(offset) > jitterRadius || at - returnedAt > holdMs / 2) movedAway = true;
      if (!movedAway && direction && direction !== step) recordTurn();
      direction = step;
      position = value;
      changedAt = at;
    },
  };
}

/** Observe a quiet finger before letting a list drag claim the browser's pan gesture. */
export function watchListTouchHold(down: PointerEvent) {
  const horizontal = observeAxis(down.clientX, down.timeStamp);
  const vertical = observeAxis(down.clientY, down.timeStamp);
  let dragOrigin: Point | undefined;
  let departure: {origin: Point; axis: keyof Point; furthest: number; direction: number} | undefined;
  let returnedToBand = false;
  let quietSince = down.timeStamp;
  let observedRestAt = Infinity;
  let resumeMenu: (() => void) | undefined;
  let timer = 0;
  let frame = 0;

  function stop() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
  }
  function observeRest() {
    stop();
    timer = window.setTimeout(() => {
      // A dispatched event without its original samples cannot establish when motion
      // began during a stall. Observe a frame at rest before accepting that input.
      frame = requestAnimationFrame(() => {
        observedRestAt = performance.now();
        if (!resumeMenu) return;
        // A long-press timer may run before the browser delivers queued input.
        // Give that input a frame to claim the drag or release the press.
        frame = requestAnimationFrame(() => {
          const resume = resumeMenu;
          resumeMenu = undefined;
          resume?.();
        });
      });
    }, Math.max(0, quietSince + holdMs - performance.now()));
  }
  observeRest();

  return {
    stop,
    moved(x: number, y: number, timeStamp: number, hasOriginalSample: boolean) {
      if (!dragOrigin && (hasOriginalSample || timeStamp >= observedRestAt)) {
        // Use input time for a stationary pause, even when delivery missed frames.
        const lastMotion = Math.max(horizontal.changedAt, vertical.changedAt);
        if (timeStamp - lastMotion >= holdMs) {
          dragOrigin = {x: horizontal.position, y: vertical.position};
        } else if (departure) {
          const coordinate = departure.axis === "x" ? x : y;
          const advance = (coordinate - departure.furthest) * departure.direction;
          if (advance < -jitterRebound) {
            // A meaningful reversal is still oscillation, even outside the old
            // band. Require a measured pause before trying to drag again.
            departure = undefined;
            returnedToBand = true;
          } else {
            if (advance > 0) departure.furthest = coordinate;
            if (Math.hypot(x - departure.origin.x, y - departure.origin.y) >= 4) return true;
          }
        } else if (!returnedToBand) {
          const origin = {x: horizontal.center, y: vertical.center};
          const dx = x - origin.x, dy = y - origin.y;
          const axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
          const alongDrag = axis === "x" ? horizontal : vertical;
          const acrossDrag = axis === "x" ? vertical : horizontal;
          if (timeStamp - alongDrag.quietSince >= holdMs
            && (acrossDrag.stayedNearContact || timeStamp - acrossDrag.quietSince >= holdMs)) {
            // Fractional movement across the drag direction does not cancel a hold.
            if (Math.hypot(dx, dy) >= 4) return true;
            const coordinate = axis === "x" ? x : y;
            const direction = Math.sign(axis === "x" ? dx : dy);
            if ((coordinate - alongDrag.edge(coordinate)) * direction >= jitterExitMargin) {
              departure = {origin, axis, furthest: coordinate, direction};
            }
          }
        }
      }
      if (dragOrigin) return Math.hypot(x - dragOrigin.x, y - dragOrigin.y) >= 4;
      horizontal.move(x, timeStamp);
      vertical.move(y, timeStamp);
      const since = Math.max(horizontal.quietSince, vertical.quietSince);
      if (since !== quietSince) {
        quietSince = since;
        observedRestAt = Infinity;
        observeRest();
      }
      return false;
    },
    deferMenu(resume: () => void) {
      if (resumeMenu) return;
      resumeMenu = resume;
      observeRest();
    },
  };
}
