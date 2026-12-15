import { isTauri } from "@tauri-apps/api/core";

export const isDesktop = () => isTauri();
// macOS keeps AppKit's own traffic lights inside the custom titlebar.
export const usesNativeMacTitlebar = () => isDesktop() && navigator.platform.startsWith("Mac");
