import type {AssetCatalog, AssetCatalogAssetDetails, AssetCatalogSnapshot} from "@lodestory/sdk/asset-catalog";
import type {FloatingCardInfo, FloatingCardInfoSection, FloatingCardPreview} from "@lodestory/sdk/floating-cards";

const empty: readonly FloatingCardInfo[] = [];

export function indexAssetPreviewMetadata(snapshot: AssetCatalogSnapshot) {
  return {assets: new Map(snapshot.assets.map(asset => [asset.id, asset])),
    types: new Map(snapshot.types.map(type => [type.id, type.name]))};
}

/** Creates live read-only previews from the same directory and detail snapshots used by both entry points. */
export function createAssetPreviewFactory(catalog: AssetCatalog, {
  getSnapshot = () => catalog.getSnapshot(),
  subscribe = listener => catalog.subscribe(listener),
}: {
  getSnapshot?(): AssetCatalogSnapshot | null;
  subscribe?(listener: () => void): () => void;
} = {}) {
  const details = catalog.details;
  let indexed: AssetCatalogSnapshot | undefined;
  let lookup: ReturnType<typeof indexAssetPreviewMetadata>;

  return (ids: readonly string[]): FloatingCardPreview => {
    const targetIds = Object.freeze([...ids]);
    let last: AssetCatalogSnapshot | undefined;
    let lastDetails: readonly (AssetCatalogAssetDetails | null)[] | undefined;
    let info = empty;
    return {
      key: targetIds.join(","),
      targetIds,
      subscribe(listener) {
        const unsubscribe = subscribe(listener);
        try {
          const unsubscribeDetails = details?.subscribe(listener);
          return () => {
            try { unsubscribeDetails?.(); } finally { unsubscribe(); }
          };
        } catch (cause) {
          unsubscribe();
          throw cause;
        }
      },
      getSnapshot() {
        const snapshot = getSnapshot();
        if (!snapshot?.loaded || snapshot.blocked) return empty;
        const currentDetails = details && targetIds.map(id => details.getSnapshot(id));
        if (last === snapshot && !currentDetails?.some((value, index) => value !== lastDetails?.[index])) return info;
        if (indexed?.assets !== snapshot.assets || indexed.types !== snapshot.types) {
          lookup = indexAssetPreviewMetadata(snapshot);
          indexed = snapshot;
        }
        info = targetIds.flatMap((id, index) => {
          const asset = lookup.assets.get(id);
          if (!asset) return [];
          const fields = currentDetails?.[index];
          const sections: FloatingCardInfoSection[] = [{id: "color", fields: [
            {id: "color", label: "颜色标记", value: asset.color?.toUpperCase() ?? "默认"},
          ]}];
          if (fields?.templateFields.length) sections.push({id: "template", title: "模板字段", fields: fields.templateFields});
          if (fields?.customFields.length) sections.push({id: "custom", title: "专属属性", fields: fields.customFields});
          return [{id, title: asset.name, description: asset.description,
            subtitle: (asset.typeId && lookup.types.get(asset.typeId)) || "未分类", sections}];
        });
        last = snapshot;
        lastDetails = currentDetails;
        return info;
      },
    };
  };
}
