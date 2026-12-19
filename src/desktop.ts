// Obsidian 桌面版提供的模組。只列外掛實際使用的介面，建置時不打包 Electron。
interface FrameId { processId: number; routingId: number }
interface Contents {
  id: number;
  mainFrame: FrameId;
  opener?: FrameId;
  getType(): string;
}

export interface DesktopRemote {
  require(name: "vm"): { runInThisContext(code: string): unknown };
  getCurrentWebContents(): Contents;
  webContents: { getAllWebContents(): Contents[] };
  getCurrentWindow(): unknown;
  BrowserWindow: { fromWebContents(contents: Contents): unknown };
  app: { getPath(name: "downloads"): string };
  dialog: {
    showSaveDialog(parent: unknown, options: { defaultPath: string }): Promise<{ canceled: boolean; filePath?: string }>;
    showOpenDialog(parent: unknown, options: Record<string, unknown>): Promise<{ canceled: boolean; filePaths: string[] }>;
  };
}

export interface DesktopClipboard {
  availableFormats(): string[];
  readText(): string;
  readHTML(): string;
  readRTF(): string;
  readImage(): { isEmpty(): boolean };
  clear(): void;
  write(data: Record<string, unknown>): void;
}

interface Modules {
  "@electron/remote": DesktopRemote;
  electron: {
    shell: { openExternal(url: string): Promise<void> };
    clipboard: DesktopClipboard;
    remote?: DesktopRemote;
  };
  http: typeof import("http");
  timers: typeof import("timers");
  fs: typeof import("fs");
  os: typeof import("os");
  path: typeof import("path");
  crypto: typeof import("crypto");
  child_process: typeof import("child_process");
}

export function desktopModule<K extends keyof Modules>(name: K, win: Window = window): Modules[K] {
  const host = win as Window & { require?: (id: string) => unknown };
  if (!host.require) throw new Error("Desktop module loader unavailable");
  return host.require(name) as Modules[K];
}
