import {createServiceKey} from "./ServiceKey.js";
import type {ComponentType, ReactNode} from "react";
import type {AssetCatalog} from "./asset-catalog.js";
import type {PluginContribution} from "./Plugin.js";

export type AssetRelationEndpoint = Readonly<{
  /** The canonical asset UUID from the project asset catalog. */
  assetsId: string;
  /** Optional free text describing this asset in this relationship. */
  tag?: string;
}>;

export type AssetRelation = Readonly<{
  /** Two distinct endpoints. Tuple order carries no direction or presentation meaning. */
  assets: readonly [AssetRelationEndpoint, AssetRelationEndpoint];
  label: string;
}>;

export type AssetRelationSnapshot = Readonly<{
  loaded: boolean;
  loading: boolean;
  saving: boolean;
  pending: boolean;
  error: string | null;
}>;

export type AssetRelationNetwork = Readonly<{
  getSnapshot(): AssetRelationSnapshot;
  /** Return every stored relation containing the asset, including relations with an unavailable peer. */
  getRelations(assetId: string): readonly AssetRelation[];
  subscribe(listener: () => void): () => void;
  retryLoad?(): Promise<boolean>;
}>;

export type AssetGraphFocus = Readonly<{id: string; previous: AssetGraphFocus | null}>;
export type AssetGraphOrigin = Readonly<{x: number; y: number; width: number}>;

/** Browse a relationship network, optionally preceded by a collection supplied by the host. */
export type AssetRelationGraphProps = Readonly<{
  active: boolean;
  catalog: AssetCatalog | null;
  network: AssetRelationNetwork | null;
  size: Readonly<{width: number; height: number}>;
  focusedAsset: AssetGraphFocus | null;
  origin?: AssetGraphOrigin | null;
  collection?: Readonly<{assetIds: readonly string[]; content: ReactNode}>;
  breadcrumbs?: readonly Readonly<{label: string; onNavigate(): void}>[];
  breadcrumbLabel?: string;
  closing?: boolean;
  onFocusAsset(id: string, origin: AssetGraphOrigin | null): void;
  onNavigate(target: AssetGraphFocus): void;
  onBack?(): void;
  onExited?(): void;
}>;

export type AssetRelationGraphView = ComponentType<AssetRelationGraphProps>;

export type AssetRelationGraphRegistration = Readonly<{
  /** One optional graph presentation. Track the handle so hosts stop rendering it before disposal. */
  register(View: AssetRelationGraphView): PluginContribution;
  getSnapshot(): AssetRelationGraphView | null;
  subscribe(listener: () => void): () => void;
}>;

export type AssetRelationsService = Readonly<{
  /** The network is scoped to one workbench session, and becomes unavailable when it ends. */
  getNetwork(sessionId: string): AssetRelationNetwork | null;
  graphView?: AssetRelationGraphRegistration;
}>;

export const assetRelationsKey = createServiceKey<AssetRelationsService>("app/asset-relations");
