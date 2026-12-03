import type {ComponentType} from "react";
import {createServiceKey} from "./ServiceKey.js";

export type FloatingCardInfoSection = Readonly<{
  id: string;
  title?: string;
  fields: readonly Readonly<{id: string; label: string; value: string}>[];
}>;

export type FloatingCardInfo = Readonly<{
  id: string;
  title: string;
  subtitle?: string;
  description?: string;
  sections?: readonly FloatingCardInfoSection[];
}>;

export type FloatingCardPreview = Readonly<{
  key: string;
  /** Stable IDs that the scope can resolve when restoring a saved card. */
  targetIds?: readonly string[];
  /** Return a stable snapshot until the data changes, and an empty list when it is unavailable. */
  getSnapshot(): readonly FloatingCardInfo[];
  subscribe(listener: () => void): () => void;
}>;

/** Anchor in window client coordinates. Without an anchor, the card opens at the layer's upper left. */
export type FloatingCardAnchor = Readonly<{left: number; top: number; bottom: number}>;
export type FloatingCardInspection = Readonly<{preview: FloatingCardPreview; anchor?: FloatingCardAnchor}>;

export type FloatingCardScope = Readonly<{
  /** Unique, namespaced surface or document ID within the current project session. */
  id: string;
  /** Optional canonical UUID for saving and restoring cards across project sessions. */
  persistentId?: string;
}>;

export type FloatingCardLayerProps = Readonly<{
  sessionId: string;
  scope: FloatingCardScope;
  active: boolean;
  /** Portal into a layout-provided layer, or render locally inside a positioned container. */
  floatingLayer?: HTMLElement;
  /** Override catalog-based restoration for caller-supplied previews. */
  source?: Readonly<{
    isAvailable(): boolean;
    subscribe(listener: () => void): () => void;
    restorePreview?(targetIds: readonly string[]): FloatingCardPreview | undefined;
  }>;
  onClose?(): void;
}>;

export type FloatingCardsService = Readonly<{
  /** Mount one layer per scope. Setting active to false hides the cards while retaining their positions. */
  Layer: ComponentType<FloatingCardLayerProps>;
  open(sessionId: string, scope: FloatingCardScope, inspection: FloatingCardInspection): boolean;
  /** Open the catalog's live preview by ID. Reopening the same set in a scope raises its existing card. */
  openAssets(sessionId: string, scope: FloatingCardScope, assetIds: readonly string[], anchor?: FloatingCardAnchor): boolean;
}>;

export const floatingCardsExternalCapability = Object.freeze({id: "lodestory/floating-cards@0", version: "0.1.0"});
export const floatingCardsKey = createServiceKey<FloatingCardsService>(floatingCardsExternalCapability.id);
