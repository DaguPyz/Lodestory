import {useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode} from "react";
import {createPortal} from "react-dom";
import type {ConfigItem, ConfigService} from "@lodestory/sdk/config";

type Box = {left: number; top: number; width: number; height: number};
export const windowConfig: ConfigItem<Box> = {
  id: "agent.window", effect: "live", defaultValue: {left: -1, top: 58, width: 450, height: 620},
  validate: (v): v is Box => !!v && typeof v === "object" && ["left", "top", "width", "height"]
    .every(k => Number.isFinite((v as Record<string, unknown>)[k])),
};

export function fit(box: Box, w: number, h: number): Box {
  const width = Math.min(w, Math.max(340, box.width));
  const height = Math.min(h, Math.max(340, box.height));
  return {width, height, left: Math.max(0, Math.min(w - width, box.left === -1 ? w - width - 16 : box.left)),
    top: Math.max(0, Math.min(h - height, box.top))};
}

export function FloatingWindow({config, layer, header, children, onError}: {
  config: ConfigService; layer: HTMLElement; header: ReactNode; children: ReactNode; onError(): void;
}) {
  const clamp = (b: Box) => fit(b, layer.clientWidth, layer.clientHeight);
  const [box, setBox] = useState(() => clamp(config.getSnapshot(windowConfig)));
  const dragging = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => setBox(previous => fit(previous, layer.clientWidth, layer.clientHeight)));
    observer.observe(layer);
    return () => {
      observer.disconnect();
      dragging.current?.abort();
      dragging.current = null;
    };
  }, [layer]);
  const persist = (b: Box) => void config.set(windowConfig, b).catch(onError);
  function drag(event: PointerEvent<HTMLElement>, edge = "") {
    if (dragging.current || event.button !== 0 || (event.target as Element).closest("button, input")) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const {clientX, clientY, pointerId} = event;
    // WebKit can retarget a fast drag to the underlying workbench panel.
    const controller = new AbortController();
    dragging.current = controller;
    const options = {capture: true, signal: controller.signal};
    if (event.isTrusted) handle.setPointerCapture(pointerId);
    let next = box;
    window.addEventListener("pointermove", e => {
      if (e.pointerId !== pointerId) return;
      const dx = e.clientX - clientX, dy = e.clientY - clientY;
      const x = edge.includes("w") ? Math.max(-box.left, Math.min(dx, box.width - 340)) : 0;
      const y = edge.includes("n") ? Math.max(-box.top, Math.min(dy, box.height - 340)) : 0;
      next = clamp(edge ? {left: box.left + x, top: box.top + y,
        width: edge.includes("e") ? Math.min(layer.clientWidth - box.left, box.width + dx) : box.width - x,
        height: edge.includes("s") ? Math.min(layer.clientHeight - box.top, box.height + dy) : box.height - y}
        : {...box, left: Math.max(0, box.left + dx), top: box.top + dy});
      setBox(next);
    }, options);
    function finish(e: Event) {
      if ("pointerId" in e && e.pointerId !== pointerId) return;
      controller.abort();
      dragging.current = null;
      if (next !== box) persist(next);
    }
    window.addEventListener("pointerup", finish, options);
    window.addEventListener("pointercancel", finish, options);
    handle.addEventListener("lostpointercapture", finish, options);
    window.addEventListener("blur", finish, {signal: controller.signal});
  }
  return createPortal(<section role="dialog" aria-label="Agent 工作台" className="agent-window" data-ui-density="compact" style={box}>
    <header tabIndex={0} title="拖动移动窗口，可用方向键移动，按住 Shift 调整尺寸" onPointerDown={e => drag(e)}
      onKeyDown={e => {
        if (e.target !== e.currentTarget || !e.key.startsWith("Arrow")) return;
        e.preventDefault();
        const x = e.key === "ArrowLeft" ? -12 : e.key === "ArrowRight" ? 12 : 0;
        const y = e.key === "ArrowUp" ? -12 : e.key === "ArrowDown" ? 12 : 0;
        const next = clamp(e.shiftKey ? {...box, width: box.width + x, height: box.height + y}
          : {...box, left: Math.max(0, box.left + x), top: box.top + y});
        setBox(next);
        persist(next);
      }}>{header}</header>
    {children}
    {["n","s","e","w","ne","nw","se","sw"].map(edge => <div key={edge} className="agent-edge" data-edge={edge}
      style={{cursor: edge + "-resize"}} onPointerDown={e => drag(e, edge)}/>)}
  </section>, layer);
}
