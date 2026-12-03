# 资产悬浮卡片插件

`asset-floating-cards` 管理卡片的显示、置顶、拖动和位置恢复。资产数据通过 `assetCatalogKey` 只读查询。文稿内按住 ⌘ 或 Ctrl 点击高亮资产，仍可打开卡片。

需要卡片的插件声明 `floatingCardsKey` 依赖，在自己的界面挂载一层卡片，同一作用域使用一致的 `scope`。`floatingLayer` 可用时传入布局提供的浮层，省略时把卡片层放在有尺寸的定位容器内。

```tsx
import {floatingCardsKey} from "@lodestory/sdk/floating-cards";

// In activate(context), after declaring floatingCardsKey in requires.
const cards = context.get(floatingCardsKey);
const scope = {id: "my-plugin.asset-preview"};

// In the owning view, with its current session and layout state.
<cards.Layer sessionId={sessionId} scope={scope} active={active} floatingLayer={floatingLayer}/>;

// In the view's event handler.
const {left, top, bottom} = trigger.getBoundingClientRect();
cards.openAssets(sessionId, scope, [assetId], {left, top, bottom});
```

自定义预览可调用 `open` 并传入带快照和订阅的 `preview`。希望跨会话恢复时，给作用域传入稳定的 `persistentId`，并提供解析自定义目标 ID 的 `source.restorePreview`。资产 ID 默认由目录解析。文稿的既有位置文件继续通过项目存储服务读写，格式和路径沿用原记录。

纯文本编辑器在 `requires` 声明 `floatingCardsKey`，并通过 `context.get` 取得卡片服务。运行时要求提供者先激活，并在依赖方运行期间阻止停用卡片插件。
