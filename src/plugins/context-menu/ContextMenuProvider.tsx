import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createMenuCoordinator } from "./menuCoordinator";

type MenuCoordinator = ReturnType<typeof createMenuCoordinator>;
const MenuContext = createContext<MenuCoordinator | null>(null);

export function ContextMenuProvider({children, coordinator: supplied}: {children: ReactNode; coordinator?: MenuCoordinator}) {
  const [coordinator] = useState(() => supplied ?? createMenuCoordinator());
  useEffect(() => {
    const listeners = new AbortController();
    const {signal} = listeners;
    const close = () => coordinator.closeAll();
    const visibility = () => { if (document.hidden) close(); };
    window.addEventListener("blur", close, {signal});
    window.addEventListener("resize", close, {signal});
    document.addEventListener("visibilitychange", visibility, {signal});
    window.addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.isComposing) coordinator.cancelTouch();
    }, {signal, capture: true});
    window.addEventListener("touchstart", coordinator.startTouch, {signal, capture: true, passive: true});
    window.addEventListener("touchmove", coordinator.moveTouch, {signal, capture: true, passive: true});
    window.addEventListener("touchend", coordinator.endTouch, {signal, capture: true, passive: false});
    window.addEventListener("touchcancel", coordinator.endTouch, {signal, capture: true, passive: true});
    return () => {
      listeners.abort();
      close();
    };
  }, [coordinator]);
  return <MenuContext.Provider value={coordinator}>{children}</MenuContext.Provider>;
}

export function useContextMenus() {
  const value = useContext(MenuContext);
  if (!value) throw new Error("ContextMenuRegion requires ContextMenuProvider at the window root.");
  return value;
}
