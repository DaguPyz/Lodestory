import type {Translate} from "@lodestory/sdk/i18n";
import type {FloatingCardInfo, FloatingCardLayerProps, FloatingCardPreview} from "@lodestory/sdk/floating-cards";
import {useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent} from "react";
import {Icon, IconButton, Select} from "@lodestory/ui";
import {createDialogDragController} from "@lodestory/ui/pointer-drag";
import type {FloatingCard as Card, Point} from "./floatingCardStore";

const keyboardMoves: Partial<Record<string, Point>> = {
  ArrowLeft: {x: -1, y: 0}, ArrowRight: {x: 1, y: 0}, ArrowUp: {x: 0, y: -1}, ArrowDown: {x: 0, y: 1},
};
const inset = 8;
const empty: readonly FloatingCardInfo[] = [];
const noEntries = () => empty;
const noSubscription = () => () => {};
const availableByDefault = () => true;

export function FloatingCard({t, data, source, restoreAssets, front, onRaise, onMove, onClose}: {
  t: Translate;
  data: Card;
  source?: FloatingCardLayerProps["source"];
  restoreAssets?(assetIds: readonly string[]): FloatingCardPreview;
  front: boolean;
  onRaise(): void;
  onMove(point: Point): void;
  onClose(): void;
}) {
  const {assetIds, inspection} = data;
  const sourceAvailable = useSyncExternalStore(source?.subscribe ?? noSubscription, source?.isAvailable ?? availableByDefault);
  const preview = useMemo(() => {
    if (!sourceAvailable) return undefined;
    return (assetIds && source?.restorePreview?.(assetIds)) ?? inspection?.preview ?? (!source && assetIds ? restoreAssets?.(assetIds) : undefined);
  }, [sourceAvailable, source, restoreAssets, assetIds, inspection]);
  const entries = useSyncExternalStore(preview?.subscribe ?? noSubscription, preview?.getSnapshot ?? noEntries);
  const anchor = inspection?.anchor;
  const [selected, setSelected] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const entry = entries.find(value => value.id === selected) ?? entries[0];
  const distinct = entries.length > 1;
  const available = entry !== undefined;
  const titleId = useId();
  const detailsId = useId();
  const card = useRef<HTMLElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const placement = useRef({position: data.position, onMove});
  placement.current = {position: data.position, onMove};
  const movement = useRef<{
    drag: ReturnType<typeof createDialogDragController>;
    pointerDown(event: PointerEvent<HTMLDivElement>): void;
    pointerUp(event: PointerEvent<HTMLDivElement>): void;
    moveBy(x: number, y: number): void;
    reset(): void;
  } | undefined>(undefined);

  useLayoutEffect(() => {
    const panel = card.current;
    const handle = header.current;
    const layer = panel?.parentElement;
    if (!available || !panel || !handle || !layer) return;

    const constrain = ({x, y}: Point) => {
      const bounds = layer.getBoundingClientRect();
      const size = panel.getBoundingClientRect();
      return {
        x: Math.max(bounds.left + inset, Math.min(x, bounds.right - size.width - inset)),
        y: Math.max(bounds.top + inset, Math.min(y, bounds.bottom - size.height - inset)),
      };
    };
    const initialPosition = () => {
      const bounds = layer.getBoundingClientRect();
      if (!anchor) return preferredAtOpen ?? {x: bounds.left + inset, y: bounds.top + inset};
      const height = panel.getBoundingClientRect().height;
      const below = anchor.bottom + inset;
      const above = anchor.top - height - inset;
      return {x: anchor.left, y: below + height + inset > bounds.bottom && above >= bounds.top + inset ? above : below};
    };
    const preferredAtOpen = placement.current.position;
    let preferred = preferredAtOpen ?? initialPosition();
    let displayed = preferred;
    const place = (point: Point) => {
      displayed = point;
      const bounds = layer.getBoundingClientRect();
      const scale = layer.clientWidth && bounds.width ? bounds.width / layer.clientWidth : 1;
      panel.style.left = `${(point.x - bounds.left) / scale}px`;
      panel.style.top = `${(point.y - bounds.top) / scale}px`;
    };
    const commit = () => {
      preferred = displayed;
      placement.current.onMove(preferred);
    };
    let moved = false;
    const drag = createDialogDragController({target: handle, getPosition: () => displayed,
      constrain, setPosition: place, onDraggingChange: dragging => {
        if (dragging) moved = true;
        panel.toggleAttribute("data-dragging", dragging);
      }});
    const fit = () => {
      if (layer.clientWidth && layer.clientHeight) place(constrain(drag.isActive() ? displayed : preferred));
    };
    fit();
    if (!preferredAtOpen && layer.clientWidth && layer.clientHeight) commit();
    movement.current = {
      drag,
      pointerDown(event) {
        if (!drag.isActive()) moved = false;
        drag.pointerDown(event);
      },
      pointerUp(event) {
        const captured = drag.isActive();
        drag.pointerUp(event);
        if (captured && !drag.isActive() && moved) commit();
      },
      moveBy(x, y) {
        place(constrain({x: displayed.x + x, y: displayed.y + y}));
        commit();
      },
      reset() { place(constrain(initialPosition())); commit(); },
    };
    const observer = new ResizeObserver(fit);
    observer.observe(layer);
    observer.observe(panel);
    const cancel = () => { drag.cancel(); };
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      observer.disconnect();
      drag.dispose();
      panel.removeAttribute("data-dragging");
      movement.current = undefined;
    };
  }, [anchor, available]);

  if (!entry) return null;
  const summary = entry.description?.trim()
    ? <p className="asset-floating-card-description">{entry.description}</p> : null;
  return <section className="asset-floating-card" role="dialog" aria-labelledby={titleId} ref={card}
    data-front={front || undefined} onPointerDownCapture={onRaise} onFocusCapture={onRaise} onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (!movement.current?.drag.cancel()) onClose();
    }}>
    <header>
      <div className="asset-floating-card-handle" ref={header} tabIndex={0} role="group"
        title={t("拖动标题移动卡片")} aria-label={t("移动卡片 {title}，使用方向键", {values: {title: entry.title}})}
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.currentTarget.focus({preventScroll: true});
          movement.current?.pointerDown(event);
        }}
        onPointerMove={event => movement.current?.drag.pointerMove(event)}
        onPointerUp={event => movement.current?.pointerUp(event)}
        onPointerCancel={event => movement.current?.drag.pointerCancel(event)}
        onLostPointerCapture={event => movement.current?.drag.lostPointerCapture(event)}
        onKeyDown={event => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || movement.current?.drag.isActive()) return;
          if (event.key === "Home") {
            event.preventDefault();
            movement.current?.reset();
            return;
          }
          const direction = keyboardMoves[event.key];
          if (!direction) return;
          event.preventDefault();
          const step = event.shiftKey ? 24 : 8;
          movement.current?.moveBy(direction.x * step, direction.y * step);
        }}>
        <h2 id={titleId}>{entry.title}</h2>
      </div>
      <IconButton label={expanded ? t("收起详情") : t("展开详情")} aria-expanded={expanded} aria-controls={detailsId}
        onClick={() => setExpanded(value => !value)}>
        <Icon name={expanded ? "chevronUp" : "chevronDown"} size="small" />
      </IconButton>
      <IconButton label={t("关闭卡片 {title}", {values: {title: entry.title}})} onClick={onClose}><Icon name="close" size="small" /></IconButton>
    </header>
    {!expanded && summary && <div className="asset-floating-card-body" role="region" aria-label={t("资产简介")} tabIndex={0}>
      {summary}
    </div>}
    <div id={detailsId} hidden={!expanded} className="asset-floating-card-body" role="region" aria-label={t("卡片详情")} tabIndex={0}>
      {expanded && <>
        {distinct ? <Select aria-label={t("选择同名资产")} value={entry.id} onValueChange={setSelected}
          options={entries.map(item => ({value: item.id, label: item.subtitle ? `${item.title} · ${item.subtitle}` : item.title}))} />
          : entry.subtitle && <p className="asset-floating-card-category">{entry.subtitle}</p>}
        {summary}
        {entry.sections?.map(section => <div className="asset-floating-card-section" key={section.id}>
          {section.title && <h3>{section.title}</h3>}
          <dl>{section.fields.map(field => <div key={field.id}>
            <dt>{field.label}</dt><dd>{field.value}</dd>
          </div>)}</dl>
        </div>)}
      </>}
    </div>
  </section>;
}
