import {isTauri} from "@tauri-apps/api/core";
import {createAppPlugins} from "./app/appPlugins";
import {revealDesktopWindow, startApplication} from "./app/startApplication";
import {showUiShutdownError, showUiStartupError} from "./plugins/ui";

async function start() {
    if (!isTauri()) {
        showUiStartupError(new Error("Lodestory requires the Tauri desktop runtime."), undefined, {
            description: "请通过 Lodestory 桌面应用打开。",
            allowReload: false,
        });
        return;
    }
    try {
        await startApplication(createAppPlugins(), showUiShutdownError);
    } catch (error) {
        // The core has already rolled back plugins when startup fails.
        showUiStartupError(error);
        await revealDesktopWindow();
    }
}

void start();
