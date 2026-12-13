import {createAgentContextPlugin} from "../plugins/agent-context/agentContextPlugin";
import {createAgentToolsPlugin} from "../plugins/agent-tools/agentToolsPlugin";
import {createAgentWorkbenchPlugin} from "../plugins/agent-workbench/agentWorkbenchPlugin";
import {createAiModelRequestPlugin} from "../plugins/ai-model-request/aiModelRequestPlugin";
import type {Plugin} from "@lodestory/sdk";
import {createErrorUiPlugin} from "../plugins/error-ui";
import {createUiPlugin} from "../plugins/ui";
import {createUiInteractionPlugin} from "../plugins/ui-interaction";
import {createThemePlugin} from "../plugins/theme/themePlugin";
import {createBuiltinThemesPlugin} from "../plugins/builtin-themes";
import {createDefaultLayoutPlugin} from "../plugins/default-layout/defaultLayoutPlugin";
import {createNavigationLayoutPlugin} from "../plugins/navigation-layout/navigationLayoutPlugin";
import {createWindowShellPlugin} from "../plugins/window-shell/windowShellPlugin";
import {createContextMenuPlugin} from "../plugins/context-menu";
import {createWelcomePlugin} from "../plugins/welcome/welcomePlugin";
import {createWorkbenchPlugin} from "../plugins/workbench/workbenchPlugin";
import {createDocumentsPlugin} from "../plugins/documents/documentsPlugin";
import {createProjectStoragePlugin} from "../plugins/project-storage/projectStoragePlugin";
import {createBackgroundTasksPlugin} from "../plugins/background-tasks/backgroundTasksPlugin";
import {createNativeProcessLoaderPlugin} from "../plugins/native-process-loader/nativeProcessLoaderPlugin";
import {createNativeLibraryLoaderPlugin} from "../plugins/native-library-loader/nativeLibraryLoaderPlugin";
import {createProjectManagementPlugin} from "../plugins/project-management/projectManagementPlugin";
import {createOutlineDesignPlugin} from "../plugins/outline-design/outlineDesignPlugin";
import {createAssetManagementPlugin} from "../plugins/asset-management/assetManagementPlugin";
import {createAssetRelationsPlugin} from "../plugins/asset-relations/assetRelationsPlugin";
import {createAssetRelationGraphPlugin} from "../plugins/asset-relation-graph/assetRelationGraphPlugin";
import {createAssetFloatingCardsPlugin} from "../plugins/asset-floating-cards/assetFloatingCardsPlugin";
import {createCanvasPlugin} from "../plugins/canvas/canvasPlugin";
import {createTimelinePlugin} from "../plugins/timeline/timelinePlugin";
import {createBodyEditorPlugin} from "../plugins/body-editor/bodyEditorPlugin";
import {createPlainTextEditorPlugin} from "../plugins/plain-text-editor/plainTextEditorPlugin";
import {createAssetCompletionPlugin} from "../plugins/asset-completion/assetCompletionPlugin";
import {createWorkbenchTabsPlugin} from "../plugins/workbench-tabs/workbenchTabsPlugin";
import {createWritingStatusPlugin} from "../plugins/writing-status/writingStatusPlugin";
import {createWorkbenchToolbarPlugin} from "../plugins/workbench-toolbar/workbenchToolbarPlugin";
import {createConfigPlugin} from "../plugins/config/configPlugin";
import {createTauriInvokePlugin} from "../plugins/tauri-invoke/tauriInvokePlugin";
import {createI18nPlugin} from "../plugins/i18n/i18nPlugin";
import {withPluginCatalog} from "../plugins/i18n/withPluginCatalog";
import {createLanguageSettingsPlugin} from "../plugins/language-settings/languageSettingsPlugin";
import {createSettingsPlugin} from "../plugins/settings/settingsPlugin";
import {createAgentCorePlugin} from "../plugins/agent-core/agentCorePlugin";
import {createAgentModelSettingsPlugin} from "../plugins/agent-model-settings/agentModelSettingsPlugin";
import {createProjectSearchPlugin} from "../plugins/project-search/projectSearchPlugin";
import {createDocumentSearchPlugin} from "../plugins/document-search/documentSearchPlugin";
import {createShortcutsPlugin} from "../plugins/shortcuts";
import {createPluginPackagesPlugin} from "../plugins/plugin-packages/pluginPackagesPlugin";
import {createPluginManagementPlugin} from "../plugins/plugin-management/pluginManagementPlugin";
import {createExternalPluginsPlugin} from "../plugins/external-plugins/externalPluginsPlugin";
import {getBuiltinPluginCatalog} from "./builtinPluginCatalogs";

/** 应用选择哪些插件；启动和渲染流程不根据具体插件添加分支。 */
export function createAppPlugins(): readonly Plugin[] {
    return [
        createTauriInvokePlugin(),
        createConfigPlugin(),
        createI18nPlugin(),
        createErrorUiPlugin(),
        createPluginPackagesPlugin(),
        createUiPlugin(),
        createUiInteractionPlugin(),
        createShortcutsPlugin(),
        createThemePlugin(),
        createBuiltinThemesPlugin(),
        createContextMenuPlugin(),
        createWindowShellPlugin(),
        createNavigationLayoutPlugin(),
        createDefaultLayoutPlugin(),
        createWorkbenchPlugin(),
        createWorkbenchTabsPlugin(),
        createProjectSearchPlugin(),
        createProjectStoragePlugin(),
        createBackgroundTasksPlugin(),
        createNativeProcessLoaderPlugin(),
        createNativeLibraryLoaderPlugin(),
        createDocumentsPlugin(),
        createProjectManagementPlugin(),
        createCanvasPlugin(),
        createTimelinePlugin(),
        createOutlineDesignPlugin(),
        createAssetManagementPlugin(),
        createAssetRelationsPlugin(),
        createAssetRelationGraphPlugin(),
        createAssetFloatingCardsPlugin(),
        createBodyEditorPlugin(),
        createPlainTextEditorPlugin(),
        createAssetCompletionPlugin(),
        createDocumentSearchPlugin(),
        createWritingStatusPlugin(),
        createWorkbenchToolbarPlugin(),
        createWelcomePlugin(),
        createSettingsPlugin(),
        createLanguageSettingsPlugin(),
        createAiModelRequestPlugin(),
        createAgentToolsPlugin(),
        createAgentContextPlugin(),
        createAgentCorePlugin(),
        createAgentWorkbenchPlugin(),
        createAgentModelSettingsPlugin(),
        createExternalPluginsPlugin(),
        createPluginManagementPlugin(),
    ].map(plugin => withPluginCatalog(plugin, getBuiltinPluginCatalog(plugin.id)));
}
