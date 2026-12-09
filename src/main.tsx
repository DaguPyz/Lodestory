import {createAppPlugins} from "./app/appPlugins";
import {revealDesktopWindow, startApplication} from "./app/startApplication";
import {showUiShutdownError, showUiStartupError} from "./plugins/ui";

async function start() {
    try {
        await startApplication(createAppPlugins(), showUiShutdownError);
    } catch (error) {
        // The core has already rolled back plugins when startup fails.
        showUiStartupError(error);
        await revealDesktopWindow();
    }
}

void start();
