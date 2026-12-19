import { desktopModule } from "./desktop";
/**
 * 「開新視窗」關卡（第 6 輪驗收必修 1）。
 *
 * 實測：報表（或報表裡的子框）用程式送一個「按住 Cmd／Shift／中鍵」的點擊，瀏覽器會把連結當成「開新分頁」，
 * 直接交給 Obsidian 主程序處理（隔離框擋不住、頁面也取消不了這種事件），
 * 結果是 http 網址被交給系統瀏覽器、obsidian:// 網址被執行（能改寫筆記）。主程序收到時分不出是哪個框送的。
 *
 * 做法：在主程序的「開新視窗」處理函式前面加一道關卡。Obsidian 自己（主畫面的 window.open、主畫面裡的連結點擊）
 * 開窗前，外掛先登記那個網址；沒登記的開窗要求（一定來自某個內嵌網頁）一律擋下，交給外掛：
 * http／https／mailto 跳確認框，obsidian:// 一律不執行。外掛停用時把原本的處理函式裝回去。
 */

/**
 * 在主程序執行的程式（經 @electron/remote 的 vm 建立）。狀態放在主程序的 globalThis，只有一份：
 * 同一個 Obsidian 開好幾個庫、外掛重新載入、Obsidian「重新載入」都共用，不會一層包一層（第 7 輪驗收必修 1）。
 * 視窗開始換頁（例如 Obsidian 重新載入）就自動裝回原本的處理函式，等新載入的外掛再裝。
 */
const MAIN_CODE = `(function () {
  const G = globalThis.__lwvOpenGuard || (globalThis.__lwvOpenGuard = { allowed: new Map(), wcs: new Map(), watched: new Set() });
  function norm(u) { let k = String(u); try { k = new URL(k).href; } catch (e) {} return k; }
  function restore(id) {
    const e = G.wcs.get(id);
    if (!e) return;
    G.wcs.delete(id);
    try {
      if (!e.wc.isDestroyed() && e.wc._windowOpenHandler === e.handler) {
        e.wc.setWindowOpenHandler(e.orig || function () { return { action: "allow" }; });
      }
    } catch (err) {}
  }
  function watch(wc) {
    if (G.watched.has(wc.id)) return;
    G.watched.add(wc.id);
    const id = wc.id;
    // 主框真的換了頁（Obsidian 重新載入）才拆：用「換頁完成」，不用「開始換頁」——
    // 主畫面被導到 obsidian:// 這類網址時換頁會開始、然後被取消，頁面還是原本那頁（第 9 輪：關卡被拆掉後就不見了）
    wc.on("did-navigate", function () { restore(id); });
    wc.once("destroyed", function () { G.wcs.delete(id); G.watched.delete(id); });
  }
  return {
    allow(u) { G.allowed.set(norm(u), Date.now() + 3000); },
    hook(wc) {
      const cur = wc._windowOpenHandler;
      const old = G.wcs.get(wc.id);
      if (old && cur === old.handler) return false;
      if (cur && cur.__lwvGuard) return false; // 別份程式裝的關卡（理論上不會發生）：不再包一層
      const handler = function (d) {
        const now = Date.now();
        for (const [u, t] of G.allowed) if (t < now) G.allowed.delete(u);
        const k = norm(d.url);
        if (G.allowed.has(k)) { G.allowed.delete(k); return cur ? cur(d) : { action: "allow" }; }
        const js = "window.__lwvForeignOpen && window.__lwvForeignOpen(" + JSON.stringify(String(d.url).slice(0, 8000)) + ")";
        try { wc.executeJavaScript(js).catch(function () {}); } catch (e) {}
        return { action: "deny" };
      };
      handler.__lwvGuard = true;
      wc.setWindowOpenHandler(handler);
      G.wcs.set(wc.id, { wc: wc, orig: cur, handler: handler });
      watch(wc);
      return true;
    },
    restore(ids) { for (const id of ids) restore(id); },
    hooked(id) { return G.wcs.has(id); },
  };
})()`;

interface MainCtl {
  allow(url: string): void;
  hook(wc: unknown): boolean;
  restore(ids: number[]): void;
  hooked(id: number): boolean;
}

type ForeignOpen = (url: string) => void;

/**
 * 你離開報表時，用掉整個頁面的「使用者剛點過」效力（第 14 輪）。
 * 瀏覽器規定：任何一個框用掉點擊效力（例如開窗），同一個視窗裡所有的框（包含報表）都一起失效。
 * 這樣報表在你點過它、你又去筆記打字之後，就不能再用原生功能（execCommand 複製、叫出選檔視窗）搶鍵盤或換掉剪貼簿。
 * 開窗要求會被主程序關卡擋下（沒登記），什麼都不會開。
 */
export const CONSUME_URL = "about:blank#lwv-consume";
export function consumeActivation(win: Window): void {
  try { win.open(CONSUME_URL, "_blank"); } catch { /* 略過 */ }
}

export class OpenGuard {
  private ctl: MainCtl | null = null;
  private undo: Array<() => void> = [];
  private patched = new WeakSet<Window>();

  constructor(private onForeign: ForeignOpen) {}

  /** 裝上關卡：主程序的處理函式＋每個 Obsidian 視窗的登記。失敗就回 false（例如手機版）。 */
  install(): boolean {
    try {
      const remote = desktopModule("@electron/remote");
      if (!remote?.require || !remote?.webContents) return false;
      this.ctl = remote.require("vm").runInThisContext(MAIN_CODE) as MainCtl;
      this.refresh();
      return true;
    } catch (e) {
      console.error("[網頁檔檢視] 開新視窗關卡裝不上", e);
      this.ctl = null;
      return false;
    }
  }

  private mine = new Set<number>();

  /** 裝到「這個庫」的視窗：主視窗，和從它拖出的視窗（opener 是主視窗）。別的庫的視窗不碰。 */
  refresh(): void {
    if (!this.ctl) return;
    try {
      const remote = desktopModule("@electron/remote");
      const me = remote.getCurrentWebContents();
      const mf = me.mainFrame;
      const targets = [me];
      for (const wc of remote.webContents.getAllWebContents()) {
        if (wc.id === me.id || String(wc.getType()) !== "window") continue;
        const op = wc.opener;
        if (op && op.processId === mf.processId && op.routingId === mf.routingId) targets.push(wc);
      }
      for (const wc of targets) { this.ctl.hook(wc); this.mine.add(wc.id); }
    } catch (e) {
      console.error("[網頁檔檢視] 開新視窗關卡更新失敗", e);
    }
  }

  /** 讓某個 Obsidian 視窗（主視窗或拖出的視窗）自己的開窗照常運作。 */
  patchWindow(win: Window): void {
    if (!this.ctl || this.patched.has(win)) return;
    this.patched.add(win);
    const ctl = this.ctl;
    const w = win as Window & { __lwvForeignOpen?: ForeignOpen };
    // 保存原始參照以便停用時還原，呼叫時明確帶入同一個視窗。
    const origOpen = (w as { open: Window["open"] }).open;
    w.open = function (this: Window, url?: string | URL, ...rest: unknown[]) {
      // 「用掉點擊效力」專用的開窗：不登記，讓關卡擋下（見 consumeActivation）
      if (String(url ?? "") === CONSUME_URL) return (origOpen as (...a: unknown[]) => Window | null).call(w, url, ...rest);
      try { ctl.allow(new URL(String(url ?? ""), w.location.href).href); } catch { /* 交給原本的 open */ }
      return (origOpen as (...a: unknown[]) => Window | null).call(w, url, ...rest);
    };
    // Obsidian 畫面裡的連結（例如設定頁、外掛說明裡的網址）被點：先登記
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href],area[href]") as HTMLAnchorElement | null;
      if (a?.href) { try { ctl.allow(a.href); } catch { /* 忽略 */ } }
    };
    w.document.addEventListener("click", onClick, true);
    w.document.addEventListener("auxclick", onClick, true);
    w.__lwvForeignOpen = (url: string) => this.onForeign(String(url));
    this.undo.push(() => {
      w.open = origOpen;
      w.document.removeEventListener("click", onClick, true);
      w.document.removeEventListener("auxclick", onClick, true);
      delete w.__lwvForeignOpen;
    });
  }

  uninstall(): void {
    for (const u of this.undo.splice(0)) { try { u(); } catch { /* 視窗可能已關 */ } }
    try { this.ctl?.restore([...this.mine]); } catch { /* 主程序可能已結束 */ }
    this.mine.clear();
    this.ctl = null;
  }
}

/**
 * 在主程序直接結束某個報表（外框以下所有框）的程序。
 * 第 7 輪驗收後實測：報表狂送訊息時，就算外掛馬上移除報表框，它的程序也要一點時間才結束，
 * 這段時間每秒可以塞進上百 MB 的訊息，同時好幾頁一起來就會把 Obsidian 拖垮。所以發現時直接結束它的程序。
 * 絕不結束任何 Obsidian 視窗本身的程序。
 */
const KILL_CODE = `(function (wcs, prefix) {
  const protect = new Set();
  for (const wc of wcs) { try { protect.add(wc.getOSProcessId()); } catch (e) {} }
  const pids = new Set();
  for (const wc of wcs) {
    let frames = [];
    try { frames = wc.mainFrame.framesInSubtree; } catch (e) {}
    for (const f of frames) {
      if (!String(f.url).startsWith(prefix)) continue;
      for (const g of f.framesInSubtree) { try { pids.add(g.osProcessId); } catch (e) {} }
    }
  }
  let n = 0;
  for (const pid of pids) {
    if (!pid || protect.has(pid) || pid === process.pid) continue;
    try { process.kill(pid, "SIGKILL"); n++; } catch (e) {}
  }
  return n;
})`;

let killFn: ((wcs: unknown[], prefix: string) => number) | null = null;

/** prefix：外框網址開頭（http://<通行碼>.localhost:<埠>/.lwv-wrap/）。回傳結束了幾個程序；做不到回 0。 */
export function killFramesUnder(prefix: string): number {
  try {
    const remote = desktopModule("@electron/remote");
    if (!remote?.webContents) return 0;
    killFn ??= remote.require("vm").runInThisContext(KILL_CODE) as NonNullable<typeof killFn>;
    const wcs = remote.webContents.getAllWebContents().filter((wc) => String(wc.getType()) === "window");
    return killFn(wcs, prefix);
  } catch (e) {
    console.error("[網頁檔檢視] 結束報表程序失敗", e);
    return 0;
  }
}
