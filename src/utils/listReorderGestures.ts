import type {ResumeTouchMenu} from "@lodestory/sdk/context-menu";
import {watchListTouchHold} from "./listTouchHold";

type Insertion = {row: HTMLElement; edge: "before" | "after"};
type GestureResult = {kind: "click" | "cancel"} | {kind: "drop"; id: string; beforeId: string | null};
type PressPointer = Pick<PointerEvent, "pointerId" | "pointerType">;
type ListPress = {
  cancel(): void;
  layoutChanged(): void;
  touchMove(event: TouchEvent): void;
  deferTouchMenu(resume?: ResumeTouchMenu): void;
};
type DropRow = (id: string, beforeId: string | null) => void;
type ListSelectors = Readonly<{button: string; list: string; rowAttribute: string}>;
const tapSlop = 10;
const touchMenuHoldMs = 500;

export function createListReorderGestures(selectors: ListSelectors) {
  // Mouse, pen and touch can each have a primary pointer at the same time.
  const presses = new Map<string, ListPress>();
  const suppressed = new Map<string, number>();
  const cancelledTouchStarts = new WeakSet<Event>();
  let sortingPointer: number | undefined;
  let lastRelease: PressPointer | undefined;
  const isSuppressed = (pointer: PressPointer | undefined) =>
    pointer !== undefined && suppressed.get(pointer.pointerType) === pointer.pointerId;
  const hasPointer = (event: Event): event is PointerEvent => "pointerId" in event && "pointerType" in event;
  const cancelAll = () => { for (const press of presses.values()) press.cancel(); };

  return {
    cancelAll,
    listen(viewport: HTMLElement) {
      const listeners = new AbortController();
      const {signal} = listeners;
      // Install before the first touch so a held drag can intercept the browser's first pan event.
      viewport.addEventListener("touchmove", event => presses.get("touch")?.touchMove(event), {signal, passive: false});
      window.addEventListener("blur", cancelAll, {signal});
      window.addEventListener("keydown", event => {
        if (event.key !== "Escape" || !presses.size) return;
        event.preventDefault();
        event.stopPropagation();
        cancelAll();
      }, {signal, capture: true});
      return () => { listeners.abort(); cancelAll(); };
    },
    layoutChanged() {
      for (const press of presses.values()) press.layoutChanged();
    },
    handleButton(pointer: PointerEvent, viewport: HTMLElement, canStart: () => boolean, onDrop: DropRow) {
      // Chording the left button with another mouse button reports its transitions as pointermove.
      if (!pointer.isPrimary || pointer.button !== 0) return;
      const {pointerType, pointerId} = pointer;
      if ((pointer.buttons & 1) === 0) {
        // Older WebViews deliver click as a MouseEvent without a pointer ID.
        lastRelease = {pointerId, pointerType};
        return;
      }
      if (isSuppressed(pointer)) suppressed.delete(pointerType);
      if (pointer.ctrlKey || presses.has(pointerType) || !canStart()) return;
      const claimDrag = () => {
        if (sortingPointer !== undefined) return false;
        sortingPointer = pointerId;
        return true;
      };
      const press = startListPress(pointer, viewport, selectors, claimDrag, (result, touchStart) => {
        presses.delete(pointerType);
        if (sortingPointer === pointerId) sortingPointer = undefined;
        if (result.kind !== "click") {
          suppressed.set(pointerType, pointerId);
          if (touchStart) cancelledTouchStarts.add(touchStart);
        }
        if (result.kind === "drop") onDrop(result.id, result.beforeId);
      });
      if (press) presses.set(pointerType, press);
    },
    blocksClick(event: MouseEvent) {
      return event.detail > 0 && isSuppressed(hasPointer(event) && event.pointerType ? event : lastRelease);
    },
    beforeMenuOpen(_context: unknown, event: Event, resume?: ResumeTouchMenu) {
      if (cancelledTouchStarts.has(event)) return false;
      const pointer = hasPointer(event) ? event : undefined;
      if (pointer?.pointerType === "touch" && isSuppressed(pointer)) return false;
      const fromTouch = event.type === "touchstart" || pointer?.pointerType === "touch";
      const press = fromTouch && presses.get("touch");
      if (press) {
        const resumeWhenIdle: ResumeTouchMenu | undefined = sortingPointer === undefined && resume
          ? position => { if (sortingPointer === undefined) resume(position); }
          : undefined;
        press.deferTouchMenu(resumeWhenIdle);
        return false;
      }
      return sortingPointer === undefined;
    },
  };
}

function startListPress(
  down: PointerEvent, viewport: HTMLElement, selectors: ListSelectors, claimDrag: () => boolean,
  onEnd: (result: GestureResult, touchStart?: TouchEvent) => void,
): ListPress | undefined {
  const entry = down.target instanceof Element ? down.target.closest<HTMLButtonElement>(selectors.button) : null;
  const source = entry?.parentElement;
  const list = source?.parentElement;
  if (!entry || !source || !list?.matches(selectors.list) || !viewport.contains(list)) return;
  const rowSelector = `[${selectors.rowAttribute}]`;
  const id = entry.hasAttribute("data-sortable") ? source.getAttribute(selectors.rowAttribute) : null;
  const {pointerId, clientX: startX, clientY: startY} = down;
  try { entry.setPointerCapture(pointerId); }
  catch { return; }
  const mouseSortPress = down.pointerType === "mouse" && id !== undefined;
  if (mouseSortPress) list.dataset.mouseSortPressed = "true";

  const listeners = new AbortController();
  const {signal} = listeners;
  const isTouch = down.pointerType === "touch";
  let x = startX;
  let y = startY;
  let lastSample = down.timeStamp;
  let phase: "pressed" | "dragging" | "consumed" = "pressed";
  let touchMenuRequested = false;
  let touchStart: TouchEvent | undefined;
  let rows: HTMLElement[] = [];
  let following: HTMLElement | undefined;
  let scrollFrame = 0;
  let marker: Insertion | undefined;

  const hitAtPointer = () => entry.ownerDocument.elementFromPoint(x, y);
  const isDropTarget = (hit: Element | null) => hit === list || hit?.closest(rowSelector)?.parentElement === list;
  const hold = isTouch ? watchListTouchHold(down) : undefined;

  function insertion(): Insertion | undefined {
    let first = 0;
    let end = rows.length;
    while (first < end) {
      const middle = Math.floor((first + end) / 2);
      const rect = rows[middle].getBoundingClientRect();
      if (y < rect.top + rect.height / 2) end = middle;
      else first = middle + 1;
    }
    const before = rows[first];
    if (before === source || before === following) return;
    return before ? {row: before, edge: "before"} : {row: rows[rows.length - 1], edge: "after"};
  }

  function mark(target?: Insertion) {
    if (marker && marker.row !== target?.row) delete marker.row.dataset.dropEdge;
    if (target) target.row.dataset.dropEdge = target.edge;
    marker = target;
  }

  // Only the owner's movement and its edge scrolling choose a new insertion.
  // An independent swipe can scroll the list while the marker stays with its row.
  const preview = () => {
    mark(isDropTarget(hitAtPointer()) ? insertion() : undefined);
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      if (!list.contains(hitAtPointer())) return;
      const bounds = viewport.getBoundingClientRect();
      const edge = Math.min(40, bounds.height / 4);
      const delta = Math.max(0, y - (bounds.bottom - edge)) - Math.max(0, bounds.top + edge - y);
      if (!delta) return;
      const previous = viewport.scrollTop;
      viewport.scrollTop += Math.sign(delta) * Math.ceil(Math.abs(delta) / 3);
      if (viewport.scrollTop !== previous) preview();
    });
  };

  const finish = (result: GestureResult) => {
    if (signal.aborted) return;
    listeners.abort();
    hold?.stop();
    cancelAnimationFrame(scrollFrame);
    mark();
    if (mouseSortPress) delete list.dataset.mouseSortPressed;
    if (entry.hasPointerCapture(pointerId)) entry.releasePointerCapture(pointerId);
    onEnd(result, touchStart);
  };
  const cancel = () => finish({kind: "cancel"});
  function cancelPointer(event: PointerEvent) {
    if (event.pointerId === pointerId) cancel();
  }

  if (isTouch) {
    // The second contact can start outside the sidebar and lift without a touchmove.
    entry.ownerDocument.addEventListener("touchstart", event => {
      if (event.touches.length === 1) touchStart = event;
      else cancel();
    }, {signal, capture: true, passive: true});
  }
  const trackMovement = (clientX: number, clientY: number, timeStamp: number, hasOriginalSample = false) => {
    if (signal.aborted || timeStamp < lastSample || x === clientX && y === clientY) return;
    x = clientX;
    y = clientY;
    lastSample = timeStamp;
    if (phase !== "pressed") return;
    const wantsDrag = hold ? hold.moved(x, y, timeStamp, hasOriginalSample) : Math.hypot(x - startX, y - startY) >= 4;
    if (wantsDrag && id && entry.hasAttribute("data-sortable")) {
      hold?.stop();
      phase = claimDrag() ? "dragging" : "consumed";
      if (phase === "dragging") {
        rows = Array.from(list.querySelectorAll<HTMLElement>(`:scope > ${rowSelector}`));
        following = rows[rows.indexOf(source) + 1];
      }
    } else if (Math.max(Math.abs(x - startX), Math.abs(y - startY)) > tapSlop) cancel();
  };
  function touchMove(event: TouchEvent) {
    if (event.touches.length !== 1) { cancel(); return; }
    const contact = event.touches[0];
    const moved = x !== contact.clientX || y !== contact.clientY;
    trackMovement(contact.clientX, contact.clientY, event.timeStamp);
    if (moved && phase === "dragging") preview();
    if (phase !== "pressed" && event.cancelable) event.preventDefault();
  }
  const handlePointer = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    // Releasing the primary button while another remains down is reported as pointermove.
    const primaryHeld = (event.buttons & 1) !== 0;
    if (!primaryHeld && event.button !== 0) { cancel(); return; }
    const previousPhase = phase, previousX = x, previousY = y;
    if (primaryHeld) {
      const samples = event.getCoalescedEvents?.();
      if (samples?.length) {
        for (const sample of samples) trackMovement(sample.clientX, sample.clientY, sample.timeStamp, true);
      } else {
        trackMovement(event.clientX, event.clientY, event.timeStamp);
      }
    } else {
      x = event.clientX;
      y = event.clientY;
    }
    if (signal.aborted) return;
    if (primaryHeld) {
      if (phase === "dragging" && (previousPhase !== phase || previousX !== x || previousY !== y)) preview();
      return;
    }
    if (phase !== "dragging") {
      // The menu timer can run before a queued release from an earlier short tap.
      const releasedBeforeMenu = !touchMenuRequested || event.timeStamp - down.timeStamp < touchMenuHoldMs;
      const stayedInTapRange = id && !isTouch
        ? Math.hypot(x - startX, y - startY) < 4
        : Math.max(Math.abs(x - startX), Math.abs(y - startY)) <= tapSlop;
      finish({kind: phase === "pressed" && releasedBeforeMenu && stayedInTapRange && entry.contains(hitAtPointer()) ? "click" : "cancel"});
      return;
    }
    // Release validates the bounds. The latest drag preview owns the insertion.
    if (marker && id && isDropTarget(hitAtPointer())) {
      finish({kind: "drop", id, beforeId: marker.edge === "after" ? null : marker.row.getAttribute(selectors.rowAttribute)});
    } else cancel();
  };
  const doc = entry.ownerDocument;
  doc.addEventListener("pointermove", handlePointer, {signal, capture: true});
  doc.addEventListener("pointerup", handlePointer, {signal, capture: true});
  doc.addEventListener("pointercancel", cancelPointer, {signal, capture: true});
  doc.addEventListener("lostpointercapture", cancelPointer, {signal, capture: true});
  if (isTouch) {
    viewport.addEventListener("scroll", () => {
      // The browser cancels the pointer for a native swipe. Independent wheel
      // scrolling only invalidates the hold if it moves the row away from the finger.
      if (phase === "pressed" && !entry.contains(hitAtPointer())) cancel();
    }, {signal, passive: true});
  }
  return {
    cancel, touchMove,
    deferTouchMenu(resume) {
      // A recognized long press cannot become a tap, even if a drag owns the menu's focus.
      touchMenuRequested = true;
      if (phase === "pressed" && resume) hold?.deferMenu(() => {
        if (entry.contains(hitAtPointer())) resume({x, y});
        else cancel();
      });
    },
    layoutChanged() {
      if (!viewport.contains(entry) || phase === "dragging" || phase === "pressed" && !entry.contains(hitAtPointer())) cancel();
    },
  };
}
