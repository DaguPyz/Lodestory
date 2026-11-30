export type MenuCloseReason = "dismiss" | "switch" | "action" | "lifecycle";

/** Owns the open menu and the current touch contact in this window. */
export function createMenuCoordinator() {
  let active: { id: string; close: (reason: MenuCloseReason) => void } | null = null;
  let touch: {start: TouchEvent; identifier: number; status: "pending" | "cancelled" | "opened"} | null = null;
  const openListeners = new Set<() => void>();
  function cancelTouch(start?: TouchEvent) {
    if (touch?.status === "pending" && (!start || touch.start === start)) touch.status = "cancelled";
  }
  return {
    cancelTouch,
    startTouch(event: TouchEvent) {
      if (event.touches.length === 1) {
        touch = {start: event, identifier: event.touches[0].identifier, status: "pending"};
      } else cancelTouch();
    },
    moveTouch(event: TouchEvent) {
      if (touch?.status !== "pending") return;
      const contact = event.touches[0];
      const start = touch.start.touches[0];
      if (event.touches.length !== 1 || contact.identifier !== touch.identifier
        || Math.max(Math.abs(contact.clientX - start.clientX), Math.abs(contact.clientY - start.clientY)) > 10) cancelTouch();
    },
    endTouch(event: TouchEvent) {
      const current = touch;
      if (!current || !Array.from(event.changedTouches).some(contact => contact.identifier === current.identifier)) return;
      // Turning a long press into a menu consumes just that contact's release.
      // Its compatibility mouse events would dismiss the menu or activate the row below.
      if (current.status === "opened" && event.type === "touchend" && event.cancelable) event.preventDefault();
      touch = null;
    },
    isPendingTouch(start: TouchEvent) {
      return touch?.start === start && touch.status === "pending";
    },
    consumeTouch(start: TouchEvent) {
      if (touch?.start === start && touch.status === "pending") touch.status = "opened";
    },
    activate(id: string, close: (reason: MenuCloseReason) => void) {
      cancelTouch();
      if (active?.id === id) return;
      const previous = active;
      active = { id, close };
      previous?.close("switch");
      for (const listener of [...openListeners]) listener();
    },
    subscribeToOpen(listener: () => void) {
      openListeners.add(listener);
      return () => { openListeners.delete(listener); };
    },
    release(id: string) {
      if (active?.id === id) active = null;
    },
    closeAll(reason: MenuCloseReason = "lifecycle") {
      cancelTouch();
      const previous = active;
      active = null;
      previous?.close(reason);
    },
  };
}
