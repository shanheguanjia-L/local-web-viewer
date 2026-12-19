import { ui, setLanguage } from "./i18n";
import { Plugin, TFile, Platform, FileSystemAdapter, Notice, getLanguage, moment } from "obsidian";
import { WebFileView, VIEW_TYPE_WEB_FILE, openInDefaultApp, handleForeignOpen, guardWindowMessages, allWebViews, setOwnCopyHook, setFrameLoadHook, notify } from "./WebFileView";
import { NativeGuard } from "./nativeguard";
import { OpenGuard } from "./openguard";
import { initCrashGuard, markCleanExit, renameInGuard } from "./crashguard";
import { initPageStore, flushPageStore, renamePages } from "./pagestore";
import { WEB_EXTENSIONS } from "./sandbox";
import { LocalFileServer } from "./server";
import { DEFAULT_SETTINGS, LwvSettings, LwvSettingTab } from "./settings";

export default class LocalWebViewerPlugin extends Plugin {
  settings: LwvSettings = { ...DEFAULT_SETTINGS };
  private server: LocalFileServer | null = null;
  private serverStart: Promise<LocalFileServer | null> | null = null;
  nativeGuard: NativeGuard | null = null;

  async onload(): Promise<void> {
    setLanguage(typeof getLanguage === "function" ? getLanguage() : window.document.documentElement.lang || moment.locale());
    const desktop = Platform.isDesktopApp && !Platform.isMobile && typeof FileSystemAdapter === "function"
      && this.app.vault.adapter instanceof FileSystemAdapter && typeof window.require === "function";
    if (desktop) await this.initDesktop();
    this.registerView(VIEW_TYPE_WEB_FILE, (leaf) => new WebFileView(leaf, () => desktop ? this.getServer() : Promise.resolve(null), () => this.settings, desktop));
    try {
      this.registerExtensions([...WEB_EXTENSIONS], VIEW_TYPE_WEB_FILE);
    } catch (e) {
      console.error("[網頁檔檢視] 無法接手 .html／.htm／.xhtml", e);
      new Notice(ui.inUse, 10000);
    }
  }

  private async initDesktop(): Promise<void> {
    const saved: unknown = await this.loadData();
    if (saved && typeof saved === "object") {
      for (const key of ["confirmExternal", "allowExternalResources"] as const) {
        const value = (saved as Partial<LwvSettings>)[key];
        if (typeof value === "boolean") this.settings[key] = value;
      }
    }
    this.addSettingTab(new LwvSettingTab(this.app, this, this.settings, async () => {
      await this.saveData(this.settings);
      // 規則是載入頁面時給的：切換後重新整理已開的網頁分頁，新設定才會套用到它們
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WEB_FILE)) {
        if (leaf.view instanceof WebFileView) await leaf.view.reload();
      }
    }));

    // 開新視窗關卡（主程序）＋訊息洪水防護：主視窗和之後拖出的每個視窗都裝
    const guard = new OpenGuard((url) => handleForeignOpen(this.app, url));
    if (Platform.isDesktopApp && guard.install()) {
      guard.patchWindow(window);
      this.register(() => guard.uninstall());
    } else if (Platform.isDesktopApp) {
      new Notice(ui.guardUnavailable, 10000);
    }
    this.register(guardWindowMessages(window));
    // 選檔視窗／剪貼簿關卡（第 16 輪）：報表卡住、或在失去焦點的瞬間動手也擋得住
    const native = new NativeGuard(allWebViews, notify);
    if (Platform.isDesktopApp && native.install()) {
      native.attachWindow(window);
      setOwnCopyHook(() => native.markOwnCopy());
      setFrameLoadHook((origin) => { void native.watchFrame(origin); });
      // 外掛啟用時已經開著的報表：接上
      for (const v of allWebViews()) void native.watchFrame(v.pageOrigin());
      this.register(() => { native.uninstall(); setOwnCopyHook(null); setFrameLoadHook(null); });
    }
    if (native.firstError) new Notice(ui.guardLimited, 10000);
    this.nativeGuard = native;
    // 外掛啟用時已經開著的獨立視窗也要裝（第 10 輪：停用再啟用後，原本拖出的視窗沒有防護，洪水讓主畫面卡 5 秒）
    const wins = new Set<Window>();
    this.app.workspace.iterateAllLeaves((l) => { const w = (l.view.containerEl as unknown as { win?: Window }).win; if (w) wins.add(w); });
    for (const w of wins) {
      if (w === window) continue;
      if (Platform.isDesktopApp) { guard.patchWindow(w); native.attachWindow(w); }
      this.register(guardWindowMessages(w));
    }
    if (wins.size > 1) guard.refresh();
    this.registerEvent(this.app.workspace.on("window-open", (_ww, win) => {
      guard.refresh();
      guard.patchWindow(win);
      native.attachWindow(win);
      this.register(guardWindowMessages(win));
    }));

    // 「重開又當掉」防護：記錄開著的網頁檔，正常關閉時清空
    const adapter0 = this.app.vault.adapter;
    if (Platform.isDesktopApp && adapter0 instanceof FileSystemAdapter) {
      initCrashGuard(adapter0.getBasePath());
      initPageStore(adapter0.getBasePath());
      // 改檔名、改資料夾名：擋著的名單和報表存的資料都跟著搬
      this.registerEvent(this.app.vault.on("rename", (f, oldPath) => { renameInGuard(oldPath, f.path); renamePages(oldPath, f.path); }));
      this.registerDomEvent(window, "beforeunload", () => { flushPageStore(); markCleanExit(); });
      this.register(() => { flushPageStore(); markCleanExit(); });
    }

    this.addCommand({
      id: "open-in-browser",
      name: ui.openCurrent,
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const ok = file instanceof TFile && (WEB_EXTENSIONS as readonly string[]).includes(file.extension.toLowerCase());
        if (ok && !checking) openInDefaultApp(this.app, file);
        return ok;
      },
    });
  }

  onunload(): void {
    this.server?.close();
    this.server = null;
    this.serverStart = null;
  }

  /** 第一次需要時才啟動本機小伺服器；手機版或啟動失敗回 null（改用退路）。 */
  getServer(): Promise<LocalFileServer | null> {
    if (this.serverStart) return this.serverStart;
    this.serverStart = (async () => {
      const adapter = this.app.vault.adapter;
      if (!Platform.isDesktopApp || !(adapter instanceof FileSystemAdapter)) return null;
      const server = new LocalFileServer(adapter.getBasePath(), () => this.settings.allowExternalResources);
      try {
        await server.start();
        this.server = server;
        return server;
      } catch (e) {
        console.error("[網頁檔檢視] 本機伺服器啟動失敗，改用輕量預覽", e);
        new Notice(ui.serverFailed, 10000);
        return null;
      }
    })();
    return this.serverStart;
  }
}
