import { desktopModule } from "./desktop";
import { ui } from "./i18n";
import { PAGE_LIMIT, portablePage } from "./portable";
import { FocusGate, loadGrace, shouldPull } from "./focus";
import { FileView, TFile, TAbstractFile, WorkspaceLeaf, Modal, App, Notice, FileSystemAdapter, Platform } from "obsidian";
import {
  SANDBOX_FLAGS, WEB_EXTENSIONS, shouldReload, createDebouncer, externalUrlOrNull,
  obsidianOpenTarget, servedUrlToVaultPath, safeDownloadName,
} from "./sandbox";
import { buildViewUrl, scopeOf, originFor, WRAP_PREFIX } from "./serve-rules";
import { killFramesUnder, consumeActivation, CONSUME_URL } from "./openguard";
import { heldReason, hold, release, markOpen, markClosed } from "./crashguard";
import { savePageData } from "./pagestore";
import type { LocalFileServer } from "./server";
import type { LwvSettings } from "./settings";

export const VIEW_TYPE_WEB_FILE = "local-web-viewer";

/** 用預設程式（瀏覽器）開檔；openWithDefaultApp 是 Obsidian 內部函式，沒有就退回開資源網址。 */
export function openInDefaultApp(app: App & { openWithDefaultApp?: (path: string) => void }, file: TFile): void {
  if (typeof app.openWithDefaultApp === "function") {
    app.openWithDefaultApp(file.path);
  } else {
    window.open(app.vault.getResourcePath(file));
  }
}

/** 用系統預設瀏覽器開外部網址（不經 Obsidian，所以開了 Web viewer 也一樣進瀏覽器）。網址須先過 externalUrlOrNull。 */
function openExternalUrl(url: string): void {
  try {
    const shell = desktopModule("electron").shell;
    if (shell && typeof shell.openExternal === "function") { void shell.openExternal(url); return; }
  } catch { /* 手機版沒有 electron，走下面 */ }
  window.open(url, "_blank");
}

/** 全外掛共用一則提示：頁面再怎麼洗，畫面上同時只有一則，避免大量提示卡死 Obsidian。 */
let lastNotice: Notice | null = null;
let lastNoticeAt = 0;
export function notify(text: string): void {
  const now = Date.now();
  // 4 秒內的下一則沿用同一個提示框；但你已經把它點掉（不在畫面上）就要開新的
  if (lastNotice && now - lastNoticeAt < 4000 && (lastNotice as unknown as { noticeEl?: HTMLElement }).noticeEl?.isConnected) {
    lastNotice.setMessage(text);
  } else {
    lastNotice?.hide();
    lastNotice = new Notice(text, 4000);
  }
  lastNoticeAt = now;
}

/** 開外部網址前的確認框：顯示完整網址。 */
class ConfirmOpenModal extends Modal {
  private decided = false;
  constructor(app: App, private url: string, private done: (ok: boolean) => void, private lead = ui.confirmLead) { super(app); }
  onOpen(): void {
    this.titleEl.setText(ui.confirmTitle);
    this.contentEl.createEl("p", { text: this.lead });
    this.contentEl.createEl("code", { text: this.url, cls: "lwv-url" });
    const row = this.contentEl.createDiv({ cls: "modal-button-container" });
    row.createEl("button", { text: ui.cancel }).addEventListener("click", () => this.finish(false));
    const ok = row.createEl("button", { text: ui.open, cls: "mod-cta" }); // 文字不變：0.8 秒後按鈕不會變窄移位（第 15 輪建議）
    // 先停用 0.8 秒：避免使用者原本的連點（第二下）剛好落在「開啟」上，等於沒看就同意
    ok.disabled = true;
    window.setTimeout(() => { ok.disabled = false; }, 800);
    ok.addEventListener("click", () => { if (!ok.disabled) this.finish(true); });
  }
  private finish(ok: boolean): void { this.decided = true; this.close(); this.done(ok); }
  onClose(): void { this.contentEl.empty(); if (!this.decided) this.done(false); }
}

/**
 * 主程序關卡擋下的開窗要求（來自某個內嵌網頁，分不出是哪一個、也不知道使用者有沒有點）：
 * obsidian:// 一律不執行；http／https／mailto 在角落提示、要你按「在瀏覽器開」才開（不跳彈出視窗、不搶鍵盤）；其他一律不開。
 */
let lastConsume = 0;
function consumeOnce(w: Window): void {
  const now = Date.now();
  if (now - lastConsume < 100) return; // 好幾個分頁同時收到同一個焦點事件：做一次就好
  // 只在這個視窗的開窗關卡裝好時才做：關卡會擋下這個開窗要求；沒裝的話 Obsidian 可能真的開出空白視窗
  if (typeof (w as Window & { __lwvForeignOpen?: unknown }).__lwvForeignOpen !== "function") return;
  lastConsume = now;
  consumeActivation(w);
}

let foreignNotice: Notice | null = null;
export function handleForeignOpen(app: App, raw: string): void {
  if (raw === CONSUME_URL) return; // 外掛自己用掉點擊效力的開窗（見 consumeActivation）
  if (/^obsidian:/i.test(raw)) {
    notify(ui.blockedUri);
    return;
  }
  const url = externalUrlOrNull(raw);
  if (!url) { notify(ui.blockedUrl); return; }
  // 不用彈出視窗問：彈出視窗會搶走鍵盤（第 10 輪：背景報表沒被點就跳框，你在筆記打的字一半跑進框裡）。
  // 改成角落一則提示，裡面有「在瀏覽器開」按鈕，要你自己去按才開；提示還在的時候，後來的要求一律不理（網址不會被偷換）。
  if (foreignNotice && (foreignNotice as unknown as { noticeEl?: HTMLElement }).noticeEl?.isConnected) return;
  const frag = createFragment();
  frag.createSpan({ text: ui.foreignLink });
  frag.createEl("code", { text: url, cls: "lwv-url lwv-url-notice" });
  const btn = frag.createEl("button", { text: ui.openExternal });
  const shownAt = Date.now();
  const n = new Notice(frag, 15000);
  foreignNotice = n;
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (Date.now() - shownAt < 800) return; // 剛跳出來 0.8 秒內的點擊不算（可能是本來就要點那裡）
    n.hide(); foreignNotice = null;
    openExternalUrl(url);
  });
}

/**
 * 報表（或它的子框）直接對 Obsidian 主畫面送訊息：正常報表不會這樣做（小程式只送給外框）。
 * 洪水能把整個 Obsidian 拖垮（第 6 輪驗收：崩潰、重開又崩），所以第一則就停止顯示那一頁，之後同來源的訊息直接丟掉。
 */
const liveViews = new Set<WebFileView>();
/** 原生功能關卡（nativeguard）要看的分頁：目前開著的網頁分頁。 */
export function allWebViews(): Iterable<WebFileView> { return liveViews; }
let ownCopyHook: (() => void) | null = null;
export function setOwnCopyHook(fn: (() => void) | null): void { ownCopyHook = fn; }
let frameLoadHook: ((origin: string | null) => void) | null = null;
/** 報表框（外框）載入完成時通知原生功能關卡接上它。 */
export function setFrameLoadHook(fn: ((origin: string | null) => void) | null): void { frameLoadHook = fn; }
const badSources = new WeakSet<object>();
/** 外掛建過的每一個外框（包含已經被換掉的舊框）：報表重新顯示時舊框還有排隊中的訊息，也要認得出來。 */
const ourWraps = new WeakSet<object>();
export function rememberWrapper(w: Window | null): void { if (w) ourWraps.add(w); }

/** 分頁目前的外框（分頁被移到新視窗或別的分割時，框會重新載入、換成新的視窗物件，第 13 輪）。 */
function isLiveWrap(w: Window): boolean {
  for (const v of liveViews) if (v.frameWindow() === w) return true;
  return false;
}

/** 往上追父框（跨來源也讀得到 parent）：回傳第一個是外框的祖先；不在任何外框底下回 null。 */
function wrapperOf(src: Window): Window | null {
  let w: Window = src;
  for (let i = 0; i < 1000; i++) {
    let p: Window;
    try { p = w.parent; } catch { return null; }
    if (!p || p === w) return null;
    if (ourWraps.has(p) || isLiveWrap(p)) return p;
    w = p;
  }
  return null;
}

/** 本機伺服器的來源（外框）：http://<通行碼>.localhost:<埠> */
const LOCAL_ORIGIN = /^http:\/\/[0-9a-f]{36}\.localhost(:\d+)?$/;

export function guardWindowMessages(win: Window): () => void {
  const onMsg = (e: MessageEvent) => {
    const src = e.source as Window | null;
    // 來源已經不在（框被移除後才送到的排隊訊息）：隔離框（origin 為 null）或本機外框送的，一律丟掉
    if (!src) { if (e.origin === "null" || LOCAL_ORIGIN.test(e.origin)) e.stopImmediatePropagation(); return; }
    if (src === win || ourWraps.has(src)) return; // Obsidian 自己、外掛的外框：照常
    if (badSources.has(src)) { e.stopImmediatePropagation(); return; }
    const wrap = wrapperOf(src);
    if (!wrap) return; // 不是網頁檔檢視的頁面（例如別的外掛）：不管
    badSources.add(src);
    e.stopImmediatePropagation();
    for (const v of liveViews) {
      if (v.frameWindow() === wrap) {
        v.stopForAbuse(ui.blockedMessages);
      }
    }
  };
  win.addEventListener("message", onMsg, true);
  const mark = win as Window & { __lwvMsgGuards?: number };
  mark.__lwvMsgGuards = (mark.__lwvMsgGuards ?? 0) + 1; // 檢查用：這個視窗裝了幾份洪水防護
  return () => { win.removeEventListener("message", onMsg, true); mark.__lwvMsgGuards = (mark.__lwvMsgGuards ?? 1) - 1; };
}

function isTypingTarget(el: HTMLElement): boolean {
  return el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}

export class WebFileView extends FileView {
  private frameEl: HTMLIFrameElement | null = null;
  private startupTimer: number | null = null;
  private waitingHint: HTMLElement | null = null;
  private hostEl: HTMLElement | null = null; // 報表框放在封閉的 shadow root 裡：別的網頁不能用 top[i] 找到它（第 8 輪驗收）
  private version = 0;
  private scrollY = 0;
  private token: string | null = null;
  private origin: string | null = null; // 目前這頁的本機來源 http://<通行碼>.localhost:<埠>
  private reloadDebounce = createDebouncer(300, 1000);
  private renderSeq = 0;
  private listenWin: Window | null = null;
  private missing = false;          // 目前檔案已被刪除（分頁保留，等同名檔回來）
  private confirming = false;       // 確認框開著時，其他開網址要求一律忽略
  private openQuietUntil = 0;       // 取消或剛開過之後的冷卻時間
  private blockedJumps: number[] = []; // 最近被擋下的跳轉時間（頁面一直跳時停止重載，避免無限循環）
  private actionQuietUntil = 0;     // 開筆記、換頁：一次點擊只處理一個
  private msgWindowStart = 0;       // 訊息限流：每秒最多處理 30 則，其餘丟掉
  private msgCount = 0;

  constructor(
    leaf: WorkspaceLeaf,
    private getServer: () => Promise<LocalFileServer | null>,
    private getSettings: () => LwvSettings,
    private desktop: boolean,
  ) {
    super(leaf);
  }

  getViewType(): string { return VIEW_TYPE_WEB_FILE; }
  getIcon(): string { return "globe"; }
  getDisplayText(): string { return this.file ? this.file.basename : ui.page; }

  canAcceptExtension(extension: string): boolean {
    return (WEB_EXTENSIONS as readonly string[]).includes(extension.toLowerCase());
  }

  async onOpen(): Promise<void> {
    liveViews.add(this);
    this.contentEl.addClass("lwv-container");
    if (this.desktop) this.addAction("external-link", ui.openBrowser, () => {
      if (this.file && !this.missing) openInDefaultApp(this.app, this.file);
    });
    this.addAction("refresh-cw", ui.refresh, () => this.userReload());
    // 分頁被拖到獨立視窗（或拖回來）時，頁面訊息會改送到新視窗，監聽要跟過去
    const el = this.contentEl as HTMLElement & { onWindowMigrated?: (cb: (win: Window) => void) => () => void };
    if (this.desktop) {
      if (typeof el.onWindowMigrated === "function") this.register(el.onWindowMigrated((win) => this.listenOn(win)));
      this.listenOn(this.contentEl.ownerDocument.defaultView);
    }

    this.registerEvent(this.app.vault.on("modify", (f: TAbstractFile) => {
      if (!this.missing && shouldReload("modify", this.file?.path ?? null, f.path)) {
        this.reloadDebounce.run(() => { void this.reload(); });
      }
    }));
    // 檔案被刪後，同名檔又出現（新建或別的檔改成這個名字）→ 用新檔恢復顯示
    const restore = (f: TAbstractFile) => {
      if (this.missing && this.file && f.path === this.file.path && f instanceof TFile) {
        this.missing = false;
        void this.leaf.openFile(f, { active: false });
      }
    };
    this.registerEvent(this.app.vault.on("create", restore));
    // 不是目前作用中的分頁時，報表框設成「不可互動」：頁面就搶不到鍵盤焦點（例如你在旁邊筆記打字時報表被更新）
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.updateInert()));
    this.registerEvent(this.app.vault.on("rename", (f: TAbstractFile) => restore(f)));
  }

  frameWindow(): Window | null { return this.frameEl?.contentWindow ?? null; }

  // ---- 給原生功能關卡（nativeguard）用 ----
  pageOrigin(): string | null { return this.frameEl ? this.origin : null; }
  frameDoc(): Document | null { return this.frameEl?.ownerDocument ?? null; }
  userHere(): boolean { return this.userStillHere(); }
  frameElement(): HTMLIFrameElement | null { return this.frameEl; }
  lastHeartbeat(): number { return this.lastHb; }
  consumeActivation(): void { this.consumeFrameActivation(); }
  focusInFrame(): boolean {
    const doc = this.frameEl?.ownerDocument;
    return !!doc && doc.hasFocus() && this.isMine(doc.activeElement);
  }
  contains(el: EventTarget | null): boolean {
    return !!el && el instanceof Node && (el === this.hostEl || el === this.frameEl || !!this.hostEl?.contains(el));
  }

  stopForAbuse(text: string): void {
    if (!this.frameEl) return;
    // 先在主程序直接結束這頁的程序（移除框之後程序還會跑一下，這段時間的洪水就能拖垮 Obsidian）
    if (this.origin) killFramesUnder(this.origin + WRAP_PREFIX + "/");
    this.stopAndHold(text);
  }

  async onClose(): Promise<void> {
    this.renderSeq++;
    liveViews.delete(this);
    this.reloadDebounce.cancel();
    this.listenOn(null);
    await this.dropToken();
    this.removeFrame();
    this.contentEl.empty();
  }

  async onLoadFile(file: TFile): Promise<void> {
    this.heldNow = false;
    this.missing = false;
    this.scrollY = 0;
    this.blockedJumps = [];
    this.focusSteals = [];
    await this.render(file);
  }

  async onUnloadFile(_file: TFile): Promise<void> {
    this.reloadDebounce.cancel();
    this.renderSeq++;
    await this.dropToken();
    this.removeFrame();
    this.contentEl.empty();
  }

  async onRename(file: TFile): Promise<void> {
    await super.onRename(file); // 更新分頁標題、標題列、麵包屑
    if (file !== this.file) return;
    if (!this.canAcceptExtension(file.extension)) {
      this.showMessage(ui.renamed(file.name));
      return;
    }
    // 擋著的頁改名（或上層資料夾改名）後仍要擋著：外掛層也會把名單搬過去，這裡再保險一次
    if (this.heldNow && !heldReason(file.path)) hold(file.path, this.heldKind);
    await this.render(file); // 可讀範圍可能變了，重新發通行碼
  }

  /** Obsidian 預設刪檔時會把分頁退回上一頁或清空；這裡改成保留分頁並說明，同名檔回來就自動恢復。 */
  async onDelete(file: TFile): Promise<void> {
    if (file !== this.file) return;
    this.missing = true;
    this.showMessage(ui.missing(file.path));
  }

  /** 重新整理目前檔案，保留捲動位置。 */
  /** 你按了「重新整理」：解除這頁的「先擋著」，再顯示。 */
  userReload(): void {
    this.blockedJumps = [];
    this.focusSteals = [];
    this.heldNow = false;
    if (this.file) release(this.file.path);
    void this.reload();
  }

  /** 自動更新（檔案改了、設定改了）：被停止或先擋著的頁不會因此重新顯示，只有你按「重新整理」才會。 */
  async reload(): Promise<void> {
    if (this.heldNow) return;
    if (!this.file || this.missing) return;
    if (!this.canAcceptExtension(this.file.extension)) return;
    await this.render(this.file);
  }

  // ───────── 頁面訊息（只收外框發的；外框是外掛自己的程式，報表頁的程式改不了它） ─────────

  private onMessage = (e: MessageEvent<Record<string, unknown>>): void => {
    if (!this.frameEl || e.source !== this.frameEl.contentWindow) return;
    const d = e.data;
    if (!d || typeof d !== "object" || typeof d.lwv !== "string") return;
    if (d.lwv === "ready") { this.clearStartupWait(); return; }
    const now = Date.now();
    if (d.lwv === "hb" || d.lwv === "left" || d.lwv === "focused") this.lastHb = now; // 外框還會回訊息＝報表沒卡住
    if (d.lwv === "hb") return;
    if (d.lwv === "pointer") { if (typeof d.at === "number") this.trustedPointer(d.at); return; }
    if (d.lwv === "act") { this.frameActive = d.v === true; if (d.v === true && this.gate.approved) this.userTouchedAt = now; this.lastHb = now; return; }
    if (d.lwv === "focused" && d.act === true) this.frameActive = true;
    if (d.lwv === "left" && this.pulling()) return; // 是外掛把焦點拉回去造成的，不是你離開
    if (d.lwv === "left") {
      // 報表失去焦點（去了筆記、獨立視窗、狀態列、別的程式…）時還有效力：用掉，報表就不能在你離開後用原生功能換剪貼簿、叫出選檔視窗（第 15 輪）
      if (d.act === true || this.frameActive) this.consumeFrameActivation();
      // 報表剛失去焦點：要是主畫面也沒有焦點、而焦點還停在這個報表上，代表整個 Obsidian 視窗被切走了（不是你點了別處）
      const doc = this.frameEl?.ownerDocument;
      this.awayWithFrame = !!doc && !doc.hasFocus() && this.isMine(doc.activeElement);
      return;
    }
    if (d.lwv === "focused") {
      // 視窗切回來，系統把焦點還給原本就在用的報表：不算搶（第 11 輪：切走超過 5 秒再回來被誤判、焦點被搬到筆記）
      if (this.awayWithFrame && this.gate.approved) {
        this.awayWithFrame = false;
        const doc = this.frameEl?.ownerDocument;
        if (doc && this.isMine(doc.activeElement)) {
          // 焦點本來就在這裡：把它設回作用中分頁（Obsidian 切視窗時可能把作用中分頁換到別的視窗），並告訴外框「同意」
          if (this.app.workspace.getActiveViewOfType(WebFileView) !== this) this.app.workspace.setActiveLeaf(this.leaf, { focus: false });
          try { this.frameEl?.contentWindow?.postMessage({ lwv: "focus-ok" }, "*"); } catch { /* 略過 */ }
          return;
        }
      }
      // 過時的訊息：報表一點就要開網址，外掛的確認框跳出來時，外框在那之前送出的「拿到焦點」才送到。
      // 不能當成「確認框開著時被搶」（v1.8：約 1/5 被誤停）。只略過確認框跳出後 0.2 秒內的；
      // 報表真的去搶，外框會一直重送（每 20 毫秒），0.2 秒後照樣抓到。（不能看主畫面的焦點：子框搶焦點時主畫面看到的焦點還在筆記上）
      if (d.probe !== 1 && Date.now() - this.confirmOpenedAt < 200) return;
      if (d.probe === 1 && d.seq !== this.sequence) return;
      if (this.gate.approved && this.isMine(this.frameEl.ownerDocument.activeElement)) {
        this.acknowledge();
      } else if (this.app.workspace.getActiveViewOfType(WebFileView) !== this || this.frameEl.ownerDocument.querySelector(".modal-container")) {
        this.guardFocus(true, true);
      } else if (d.probe === 1 || !this.pending) {
        this.beginEntry();
        this.answered = true;
        this.finishEntry();
        // 原生點擊與外框回覆走不同通道，兩者到達順序不定。
        if (this.pending) {
          const seq = this.sequence;
          window.setTimeout(() => this.denyEntry(seq), 40);
        }
      }
      return;
    }
    if (now - this.msgWindowStart > 1000) { this.msgWindowStart = now; this.msgCount = 0; }
    if (++this.msgCount > 30) return; // 頁面洗訊息：直接丟掉，不讓它拖垮 Obsidian
    if (["open", "note", "nav", "download"].includes(d.lwv) || (d.lwv === "say" && d.copy)) {
      if (!this.gate.approved) {
        if (this.pending && !this.deferred) this.deferred = e;
        return;
      }
    }
    if (d.lwv === "scroll") {
      if (typeof d.y === "number" && isFinite(d.y) && d.y >= 0) this.scrollY = d.y;
    } else if (d.lwv === "open") {
      if (typeof d.url !== "string" || d.url.length > 8000) return;
      this.requestExternalOpen(d.url, d.act === true);
    } else if (d.lwv === "say") {
      if (typeof d.text !== "string") return;
      // 頁面用 prompt 給一段文字要你複製（例如「複製失敗，請手動複製」）：使用者剛點過報表才替他放進剪貼簿
      if (typeof d.copy === "string" && d.copy && d.copy.length <= 1000000) {
        if (!this.userStillHere()) { notify(ui.copyBlocked); return; }
        const lead = d.text ? ui.pageSays(d.text.slice(0, 100)) + " " : "";
        const copy = d.copy;
        ownCopyHook?.();
        void navigator.clipboard.writeText(copy).then(
          () => notify(lead + ui.copied(String(copy.length))),
          () => notify(lead + ui.copyFailed));
      } else if (d.text) {
        notify(ui.pageSays(d.text.slice(0, 300)));
      }
    } else if (d.lwv === "download") {
      if (d.act !== true || now < this.actionQuietUntil || !(d.data instanceof ArrayBuffer)) return;
      this.actionQuietUntil = now + 5000; // 使用者的一次點擊在瀏覽器裡約 5 秒有效：5 秒內只處理一個
      if (!this.userStillHere()) { notify(ui.downloadBlocked); return; }
      void this.saveDownload(typeof d.name === "string" ? d.name : "", typeof d.url === "string" ? d.url : "", d.data);
    } else if (d.lwv === "note" || d.lwv === "nav") {
      // 都要使用者真的點了報表，而且一次點擊只處理一個（頁面一次送很多也只算第一個）
      if (d.act !== true || now < this.actionQuietUntil || typeof d.url !== "string" || d.url.length > 8000) return;
      this.actionQuietUntil = now + (d.lwv === "note" ? 5000 : 1500); // 換頁後舊頁就沒了，不必等 5 秒
      if (!this.userStillHere()) { notify(d.lwv === "note" ? ui.noteBlocked : ui.navBlocked); return; }
      if (d.lwv === "note") this.openNoteLink(d.url, true); else this.openSibling(d.url);
    } else if (d.lwv === "store") {
      // 報表的 localStorage：外掛替這個檔記著（外框已限成最多每 0.5 秒一份、最大 512KB）
      // 記在「送出的那一頁」名下（報表用程式換到同資料夾另一頁時，不能寫進原本那個檔）；只收這個分頁範圍內、真的存在的網頁檔
      if (!this.file || !this.origin || typeof d.data !== "string" || typeof d.p !== "string") return;
      const vp = servedUrlToVaultPath(this.origin + d.p, this.origin);
      const scope = scopeOf(this.file.path);
      const f = vp ? this.app.vault.getAbstractFileByPath(vp) : null;
      if (vp && (scope === "" || vp.startsWith(scope + "/")) && f instanceof TFile && /^x?html?$/i.test(f.extension)) savePageData(vp, d.data);
    } else if (d.lwv === "blocked") {
      this.onJumpBlocked();
    }
  };

  /** 報表裡的 obsidian:// 連結：只做「開啟本庫的檔案」，而且要使用者真的點了報表。開在新分頁，報表留著。 */
  private openNoteLink(raw: unknown, act: boolean): void {
    if (!act) return;
    const adapter = this.app.vault.adapter;
    const base = adapter instanceof FileSystemAdapter ? adapter.getBasePath() : "";
    const t = obsidianOpenTarget(raw, this.app.vault.getName(), base);
    if (!t) { notify(ui.noteOutside); return; }
    // 一定先找到「已存在的檔案」才開：openLinkText 遇到不存在的連結會新建筆記，不能交給它
    const find = (x: string) => "path" in t
      ? this.app.vault.getAbstractFileByPath(x)
      : (this.app.vault.getAbstractFileByPath(x) ?? this.app.metadataCache.getFirstLinkpathDest(x, this.file?.path ?? ""));
    const name = "path" in t ? t.path : t.linktext;
    // 帶段落的連結（file=首頁#標題）：找不到整串就去掉 # 後面再找（開到那個檔，不跳段落）
    const f = find(name) ?? (name.includes("#") ? find(name.slice(0, name.indexOf("#"))) : null);
    // 只開 Obsidian 自己能顯示的類型（筆記、圖片、PDF、網頁檔…），不開 .command、.app 這類會交給系統執行的檔
    const shown = (this.app as unknown as { viewRegistry?: { isExtensionRegistered?: (e: string) => boolean } }).viewRegistry?.isExtensionRegistered?.(f instanceof TFile ? f.extension : "");
    if (f instanceof TFile && shown !== true) { notify(ui.unsupported(f.path)); return; }
    if (f instanceof TFile) void this.app.workspace.getLeaf("tab").openFile(f);
    else notify(ui.notInVault(name));
  }

  /** 頁面的下載（例如「匯出 CSV」）：使用者點了才跳系統存檔視窗，由使用者選位置。 */
  private async saveDownload(rawName: string, url: string, data: ArrayBuffer): Promise<void> {
    if (data.byteLength > 200 * 1024 * 1024) { notify(ui.downloadSize); return; }
    const remote = (() => {
      try { return desktopModule("electron").remote ?? desktopModule("@electron/remote"); }
      catch { return null; }
    })();
    if (!remote?.dialog) { notify(ui.noDownloads); return; }
    const path = desktopModule("path");
    const fs = desktopModule("fs");
    const name = safeDownloadName(rawName, url);
    const r = await remote.dialog.showSaveDialog(remote.getCurrentWindow(), { defaultPath: path.join(remote.app.getPath("downloads"), name) });
    if (r.canceled || !r.filePath) return;
    try {
      await fs.promises.writeFile(r.filePath, Buffer.from(data));
      // Mac：標成「從網路下載」，打開時系統會多一層警告（跟用瀏覽器下載一樣）
      if (Platform.isMacOS) {
        const flag = `0083;${Math.floor(Date.now() / 1000).toString(16)};Obsidian;`;
        desktopModule("child_process").execFile("xattr", ["-w", "com.apple.quarantine", flag, r.filePath], () => {});
      }
      notify(ui.saved(r.filePath));
    } catch (e) {
      notify(ui.saveError((e as Error).message));
    }
  }

  /** 報表連到同資料夾的另一個網頁檔：由 Obsidian 在同一分頁正式打開（標題、自動更新、上一頁都跟著對）。 */
  private openSibling(raw: unknown): void {
    if (typeof raw !== "string" || !this.origin) return;
    const p = servedUrlToVaultPath(raw, this.origin);
    // 只換到這個分頁範圍（同資料夾與底下）裡的網頁檔：範圍外的網頁本來就讀不到，也不能用換頁的方式叫外掛打開（第 10 輪）
    const scope = this.file ? scopeOf(this.file.path) : null;
    if (p && scope !== null && scope !== "" && !p.startsWith(scope + "/")) { notify(ui.outside(p)); return; }
    const f = p ? this.app.vault.getAbstractFileByPath(p) : null;
    if (f instanceof TFile && this.canAcceptExtension(f.extension)) void this.leaf.openFile(f);
    else notify(ui.notFound(p ?? ui.page));
  }

  /** 報表想跳到本機以外的地方，已被瀏覽器擋下（請求沒送出）。回到原檔；30 秒內第二次就停止顯示。 */
  private onJumpBlocked(): void {
    if (!this.file || this.missing) return;
    const now = Date.now();
    this.blockedJumps = this.blockedJumps.filter((t) => now - t < 30000);
    this.blockedJumps.push(now);
    if (this.blockedJumps.length >= 2) {
      this.stopAndHold(ui.jumps);
      return;
    }
    notify(ui.jump);
    void this.render(this.file);
  }

  /**
   * 報表頁要開外部網址：
   * - 只放行 http／https／mailto
   * - 外框必須回報「使用者剛點過報表本身」（act；點 Obsidian 的檔案總管等介面不算）
   * - 預設跳確認框顯示完整網址；同一時間只有一個確認框
   * - 開過或取消後 5 秒內的要求忽略（「剛點過」的效期約 5 秒，所以一次點擊最多開一個）
   */
  /** 用掉報表所在視窗的點擊效力（同一個視窗裡的框一起失效；你在報表裡點擊時，主畫面也會拿到效力，所以主畫面用得掉）。 */
  private consumeFrameActivation(): void {
    this.frameActive = false;
    const w = this.frameEl?.ownerDocument.defaultView;
    if (w) consumeOnce(w);
  }

  /** 你還在這個報表上：它是作用中分頁、焦點在報表裡、沒有彈出視窗開著。「剛點過報表」不夠（點完就去筆記打字，晚到的動作會搶鍵盤，第 12、13 輪）。 */
  private userStillHere(): boolean {
    const doc = this.frameEl?.ownerDocument;
    return this.gate.approved && !!doc && doc.hasFocus() && this.isMine(doc.activeElement) &&
      this.app.workspace.getActiveViewOfType(WebFileView) === this && !doc.querySelector(".modal-container");
  }

  private requestExternalOpen(raw: unknown, act: boolean): void {
    const url = externalUrlOrNull(raw);
    if (!url) return;
    if (!act) return;
    if (this.confirming || Date.now() < this.openQuietUntil) return;
    // 「剛點過報表」還不夠：你已經去筆記打字時跳確認框（或直接開瀏覽器），一樣會搶走鍵盤（第 12 輪：點完按鈕馬上去筆記，40 字只收到 25，按 Tab＋Enter 還會直接開出去）。
    // 只有報表還是作用中分頁、焦點也還在報表上，才跳確認框；否則改成角落提示，要你自己按才開。
    if (!this.userStillHere()) { handleForeignOpen(this.app, url); return; }
    const go = () => { this.openQuietUntil = Date.now() + 5000; openExternalUrl(url); };
    if (!this.getSettings().confirmExternal) { go(); return; }
    this.confirming = true;
    this.confirmOpenedAt = Date.now();
    new ConfirmOpenModal(this.app, url, (ok) => {
      this.confirming = false;
      this.confirmClosedAt = Date.now();
      if (ok) go(); else this.openQuietUntil = Date.now() + 5000;
    }).open();
  }

  private listenOn(win: Window | null): void {
    if (win === this.listenWin) return;
    const old = this.listenWin;
    old?.removeEventListener("message", this.onMessage);
    old?.removeEventListener("blur", this.onWinBlur);
    old?.document.removeEventListener("focusin", this.onFocusIn, true);
    old?.document.removeEventListener("pointerdown", this.onOutside, true);
    old?.document.removeEventListener("focusout", this.onFocusOut, true);
    win?.document.addEventListener("pointerdown", this.onOutside, true);
    win?.document.addEventListener("focusout", this.onFocusOut, true);
    old?.document.removeEventListener("keydown", this.onKeyDown, true);
    win?.document.addEventListener("keydown", this.onKeyDown, true);
    win?.addEventListener("message", this.onMessage);
    win?.addEventListener("blur", this.onWinBlur);
    win?.document.addEventListener("focusin", this.onFocusIn, true);
    this.listenWin = win;
  }

  // ───────── 防搶焦點 ─────────
  // 不是作用中的分頁，報表框設成不可互動（使用者點不進去）；但頁面自己呼叫 focus() 仍可能把鍵盤搶走（實測）。
  // 所以：焦點跑進「非作用中」分頁的報表框，一定是頁面自己搶的 → 立刻還給原本的位置。

  private lastFocus: HTMLElement | null = null;
  private focusSteals: number[] = []; // 背景時頁面搶焦點的時間；10 秒內 3 次就停止顯示

  private onFocusIn = (e: FocusEvent): void => {
    const t = e.target as HTMLElement | null;
    if (t && !this.isMine(t) && !this.pulling()) this.onOutside(e);
    if (t && !this.isMine(t) && t.tagName !== "IFRAME" && !t.classList.contains("lwv-frame-host")) this.lastFocus = t;
    if (t && !this.isMine(t)) this.awayWithFrame = false; // 回來時你點了別處：下次報表拿焦點就照常檢查
    // 你從這個報表（它還有「你剛點過」的效力）移到同視窗別處：立刻把效力用掉（第 14、15 輪）
    if (t && !this.isMine(t) && this.frameActive && !this.pulling()) this.consumeFrameActivation();
  };

  private gate = new FocusGate();
  private interrupted: HTMLElement | null = null;
  private pending = false;
  private pulled = false;
  private answered = false;
  private sequence = 0;
  private deferred: MessageEvent<Record<string, unknown>> | null = null;
  private pointerAt = 0;
  private entryStarted = 0;
  private deadline = 0;

  private onFocusOut = (e: FocusEvent): void => {
    const t = e.target as HTMLElement;
    this.interrupted = t;
    window.setTimeout(() => { if (this.interrupted === t) this.interrupted = null; }, 0);
  };

  private onOutside = (e: Event): void => {
    if (!e.isTrusted || this.contains(e.target)) return;
    this.gate.leave(this.eventTime(e));
    this.awayWithFrame = false;
    if (this.pending && e.type === "pointerdown") this.cancelEntry();
    else if (this.pending) this.scheduleDeadline();
  };

  private eventTime(e: Event): number {
    return (this.listenWin ?? window).performance.timeOrigin + e.timeStamp;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!e.isTrusted) return;
    this.gate.leave(this.eventTime(e), e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey);
    if (this.pending) this.scheduleDeadline();
  };

  trustedPointer(at: number): void {
    if (!this.gate.pointer(at, Date.now())) return;
    this.pointerAt = at;
    if (this.pending) this.scheduleDeadline();
    this.finishEntry();
  }

  private pulling(): boolean { return this.pending && this.pulled; }

  private cancelEntry(): void {
    window.clearTimeout(this.deadline);
    this.sequence++;
    this.pending = this.pulled = this.answered = false;
    this.deferred = null;
  }

  private beginEntry(): void {
    if (this.pending) return;
    this.pending = true;
    this.sequence++;
    this.entryStarted = Date.now();
    this.scheduleDeadline();
  }

  private scheduleDeadline(): void {
    // 點擊可能比主畫面的 blur 先到。外部操作讓點擊失效時，回到原本的期限。
    const seq = this.sequence;
    const until = Math.max(this.entryStarted + 800, this.gate.pointerDeadline(this.entryStarted));
    window.clearTimeout(this.deadline);
    this.deadline = window.setTimeout(() => this.denyEntry(seq), Math.ceil(until - Date.now()));
  }

  private denyEntry(seq: number): void {
    if (seq !== this.sequence) return;
    this.cancelEntry();
    this.guardFocus(true, true);
  }

  private acknowledge(restore = false): void {
    this.frameWindow()?.postMessage({ lwv: "focus-ok", restore, at: this.pointerAt }, "*");
  }

  private finishEntry(): void {
    const f = this.frameEl;
    if (!f || !this.pending || !this.answered) return;
    const doc = f.ownerDocument;
    const now = Date.now();
    if (this.app.workspace.getActiveViewOfType(WebFileView) !== this || doc.querySelector(".modal-container") ||
        !this.gate.approve(now, this.entryStarted)) return;
    const restore = this.pulled;
    const action = this.deferred;
    this.cancelEntry();
    this.userTouchedAt = now;
    if (restore) f.focus({ preventScroll: true });
    this.acknowledge(restore);
    if (action) this.onMessage(action);
  }

  async waitForEntry(): Promise<boolean> {
    const seq = this.sequence;
    if (!this.gate.approved && this.pending) {
      while (this.pending && this.sequence === seq) await new Promise(resolve => window.setTimeout(resolve, 10));
    }
    return this.gate.approved;
  }

  private frameActive = false; // 外框回報：報表現在有沒有「你剛點過」的效力
  private confirmClosedAt = 0; // 外掛的確認框關掉的時間
  private confirmOpenedAt = 0; // 外掛的確認框跳出的時間
  private lastHb = 0; // 外框最近一次報平安（有焦點時每 60 毫秒一次；報表卡住時外框也跟著卡住）
  private awayWithFrame = false; // 焦點在這個報表上時，整個 Obsidian 視窗被切走

  /**
   * 主視窗失去焦點的當下，如果焦點落在這個報表框上，就是報表（或它的子框）拿到了焦點。
   * 第 7 輪驗收：子框搶 3～6 毫秒就還回去，外框輪詢看不到；這個事件每次都有，而且當下就知道是哪一框。
   */
  private onWinBlur = (): void => {
    const f = this.frameEl;
    if (!f) return;
    const doc = f.ownerDocument;
    if (!this.isMine(doc.activeElement)) { window.setTimeout(() => this.guardFocus(), 0); return; }
    if (this.gate.approved) return;
    const prev = this.interrupted;
    this.interrupted = null;
    if (doc.querySelector(".modal-container") || this.app.workspace.getActiveViewOfType(WebFileView) !== this) {
      this.guardFocus(true, true);
      return;
    }
    // 筆記即使已切走也可能仍連在 DOM。只拉回這次失焦、且不屬於任何分頁的輸入格。
    this.beginEntry();
    const seq = this.sequence;
    if (prev && shouldPull(prev.isConnected, !!prev.closest(".workspace-leaf"), isTypingTarget(prev))) {
      this.pulled = true;
      window.setTimeout(() => {
        if (seq !== this.sequence || !prev.isConnected || !this.isMine(doc.activeElement)) return;
        prev.blur();
        prev.focus({ preventScroll: true });
      }, 0);
    }
    f.contentWindow?.postMessage({ lwv: "probe", seq }, "*");
  };

  /**
   * frameHasFocus：外框回報報表拿到焦點（這時主畫面的 activeElement 往往還是原本的編輯器，看不出來）。
   * 只有「使用者點了作用中的報表、而且沒有開著的彈出視窗（快速切換器、命令面板…）」才讓報表留著焦點，其餘一律還回去。
   */
  private guardFocus(frameHasFocus = false, forceSevere = false): void {
    const f = this.frameEl;
    if (!f) return;
    const doc = f.ownerDocument;
    if (!frameHasFocus && !this.isMine(doc.activeElement)) return;
    const active = this.app.workspace.getActiveViewOfType(WebFileView) === this;
    const cur = doc.activeElement as HTMLElement | null;
    // 外掛自己的確認框剛關掉（1 秒內）：它可能還在關閉動畫、還留在畫面上，Obsidian 把焦點還給報表不算搶（v1.8：按「取消」後約 1/10 被誤停）
    const justClosed = Date.now() - this.confirmClosedAt < 1000;
    const modalOpen = !justClosed && !!doc.querySelector(".modal-container");
    const typingElsewhere = !!cur && !this.isMine(cur) && cur !== doc.body && !this.contentEl.contains(cur) &&
      (cur.isContentEditable || cur.tagName === "INPUT" || cur.tagName === "TEXTAREA" || cur.tagName === "SELECT");
    const hostGave = this.isMine(cur) && this.gate.approved;
    if (active && hostGave && !modalOpen && !typingElsewhere && !forceSevere) return;
    if (active && !frameHasFocus) return; // 主畫面自己的焦點事件：作用中分頁不處理
    // 你正在彈出視窗或別的輸入格打字時被搶 → 立刻停止顯示；但頁面剛載入 3 秒內（例如輸入框 autofocus）只把焦點還回去、照次數算
    // 寬限期只給「你還沒碰過這份報表」的時候（第 20 輪：載入 2 秒時點過報表再去筆記，報表用忙迴圈＋選取輸入框搶鍵盤，
    // 寬限期讓第一次搶不算嚴重，之後外框又被忙迴圈卡住回報不了，你打的字幾乎全被報表收走）
    const grace = loadGrace(Date.now(), this.renderedAt, this.userTouchedAt);
    // 不是作用中的分頁卻拿到焦點：你點報表時它一定會先變成作用中分頁（非作用中的報表框點不進去），所以一定是報表自己搶的
    // （第 21 輪：在畫布卡片、檔案總管改名格打字，這兩種一失焦就結束編輯，看起來像「你沒在打字」，報表只被記次數、字被整段收走）
    const backgroundSteal = !active && !hostGave;
    const severe = frameHasFocus && (modalOpen || typingElsewhere || forceSevere || backgroundSteal) && !grace;
    const hadFocus = doc.hasFocus(); // 拿掉報表框之前先記下：框拿掉後 hasFocus 會變成 false（第 13 輪）
    const back = cur && !this.isMine(cur) && cur !== doc.body && cur.tagName !== "IFRAME" ? cur : this.lastFocus;
    if (back && back.isConnected) {
      back.blur();
      back.focus({ preventScroll: true });
    } else {
      const ed = this.app.workspace.activeEditor?.editor;
      if (ed && !active) ed.focus(); else f.blur();
    }
    const now = Date.now();
    // 剛載入（寬限期）時的第一次搶焦點不記次數：很多正常報表一載入就選取搜尋框或跳說明框，檔案每更新一次就重載一次，
    // 原本每次載入記 1～2 次，AI 連改兩、三次就被當成惡意停掉（第 22 輪必修 2）。
    // 只放過每次載入的第一下（同一下會觸發好幾個事件，0.3 秒內、最多 3 個都算同一下）；之後再搶照常記次數。
    // 載入時間只在外掛自己重載時才更新，報表自己重新整理不算，所以報表沒辦法自己一直拿到這個免記次數。
    if (grace && this.graceRender !== this.renderedAt) { this.graceRender = this.renderedAt; this.graceFreeUntil = now + 300; this.graceFree = 3; }
    const free = grace && now < this.graceFreeUntil && this.graceFree-- > 0;
    this.focusSteals = this.focusSteals.filter((t) => now - t < 10000);
    if (!free) this.focusSteals.push(now);
    if (severe || this.focusSteals.length >= 3) {
      this.focusSteals = [];
      this.stopAndHold(ui.focus);
      // 報表框是在搶著焦點時被拿掉的：輸入法（中文）會卡在已經不存在的框，打不出字（第 13 輪，6/6）。
      // 視窗本來就在前面時，把焦點重新交給這個視窗、再放回你原本的位置。
      const w = doc.defaultView;
      if (w && hadFocus && !doc.hasFocus()) {
        w.focus();
        const again = back && back.isConnected ? back : (this.app.workspace.activeEditor?.editor ?? null);
        if (again) again.focus();
      }
    }
  }

  // ───────── 畫面 ─────────

  private async dropToken(): Promise<void> {
    if (!this.token) return;
    const server = await this.getServer();
    server?.unregister(this.token);
    this.token = null;
    this.origin = null;
  }

  private async urlFor(file: TFile): Promise<string | null> {
    this.version += 1;
    const server = await this.getServer();
    if (server) {
      await this.dropToken();
      this.token = server.register(scopeOf(file.path));
      this.origin = originFor(server.port, this.token);
      return buildViewUrl(server.port, this.token, file.path, this.version, this.scrollY);
    }
    return null;
  }

  /** 行動裝置或桌面伺服器不可用時，只透過 Vault 讀取，不建立桌面訊息橋。 */
  private async preview(file: TFile, seq: number, scripts = false): Promise<void> {
    const vault = this.app.vault;
    const path = file.path;
    const current = () => this.renderSeq === seq && this.file === file && file.path === path && !this.missing;
    if (file.stat.size > PAGE_LIMIT) { this.showMessage(ui.portableLarge); return; }
    try {
      const source = await vault.read(file);
      if (!current()) return;
      if (source.length > PAGE_LIMIT) { this.showMessage(ui.portableLarge); return; }
      const page = await portablePage(path, source, async (name, remaining) => {
        if (!current()) return null;
        const resource = vault.getAbstractFileByPath(name);
        if (!(resource instanceof TFile) || resource.path !== name || resource.stat.size > remaining) return null;
        return vault.readBinary(resource);
      }, scripts);
      if (!current()) return;
      this.removeFrame();
      this.contentEl.empty();
      if (page.missed) this.contentEl.createDiv({ cls: "lwv-hint", text: ui.portableMissing });
      if (page.hasScripts || scripts) {
        const bar = this.contentEl.createDiv({ cls: "lwv-hint" });
        bar.createSpan({ text: scripts ? ui.scriptsOn : ui.scriptsOff });
        const button = bar.createEl("button", { text: scripts ? ui.stop : ui.run });
        button.addEventListener("click", () => {
          if (!current()) return;
          button.disabled = true;
          if (scripts) this.contentEl.empty();
          void this.preview(file, ++this.renderSeq, !scripts);
        });
      }
      const frame = this.contentEl.ownerDocument.adoptNode(createEl("iframe"));
      frame.className = "lwv-frame";
      frame.setAttribute("title", file.name);
      frame.setAttribute("sandbox", scripts ? "allow-scripts" : "");
      frame.setAttribute("referrerpolicy", "no-referrer");
      frame.srcdoc = page.source;
      this.contentEl.appendChild(frame);
    } catch (e) {
      if (current()) this.showMessage(e instanceof Error && e.message === ui.portableLarge ? ui.portableLarge : ui.unreadable);
    }
  }

  private renderedAt = 0;
  private graceRender = 0; // 已經給過「載入時第一下不記次數」的那次載入
  private graceFreeUntil = 0;
  private graceFree = 0;
  private userTouchedAt = 0; // 你最近一次點或按這份報表的時間
  private heldNow = false; // 這頁被停止或先擋著：自動更新不重新顯示
  private heldKind: "crash" | "abuse" = "abuse";
  private openedPath: string | null = null; // 記在「開著的網頁檔」紀錄裡的路徑

  /** 主畫面的焦點在這個報表上？（主畫面看得到的是 shadow 宿主元素） */
  private isMine(el: Element | null): boolean {
    return !!el && (el === this.frameEl || el === this.hostEl);
  }

  private clearStartupWait(): void {
    if (this.startupTimer !== null) window.clearTimeout(this.startupTimer);
    this.startupTimer = null;
    this.waitingHint?.remove();
    this.waitingHint = null;
  }

  private removeFrame(): void {
    this.clearStartupWait();
    this.cancelEntry();
    this.gate = new FocusGate();
    this.interrupted = null;
    this.awayWithFrame = false;
    if (this.frameEl) { this.frameEl.src = "about:blank"; this.frameEl.remove(); }
    this.hostEl?.remove();
    this.frameEl = null;
    this.hostEl = null;
    if (this.openedPath) { markClosed(this); this.openedPath = null; }
  }

  /** 每次都換一個新的 iframe：舊頁面的「離開前確認」等程式擋不住重新整理；舊的那頁（含卡死的）會被回收。 */
  private async render(file: TFile): Promise<void> {
    const seq = ++this.renderSeq;
    if (!this.desktop) return this.preview(file, seq);
    const why = heldReason(file.path);
    if (why) {
      this.heldNow = true;
      this.heldKind = why;
      this.showMessage(why === "crash"
        ? ui.crash
        : ui.held);
      return;
    }
    if (file.stat.size > 200 * 1024 * 1024) {
      this.showMessage(ui.large(String(Math.round(file.stat.size / 1048576))));
      return;
    }
    const url = await this.urlFor(file);
    if (seq !== this.renderSeq || this.file?.path !== file.path || this.missing) return; // 期間換了檔，放棄這次
    if (!url) return this.preview(file, seq);
    this.removeFrame();
    this.contentEl.empty();
    const frame = this.contentEl.ownerDocument.adoptNode(createEl("iframe"));
    frame.className = "lwv-frame";
    // 隔離框：一定要在設定 src 之前設 sandbox
    frame.setAttribute("sandbox", SANDBOX_FLAGS);
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.setAttribute("allow", "clipboard-write");
    frame.setAttribute("title", file.name);
    frame.src = url;
    this.frameEl = frame;
    this.updateInert(); // 放進畫面前就決定，避免頁面一載入就搶焦點
    frame.addEventListener("focus", () => this.guardFocus());
    frame.addEventListener("load", () => {
      // 分頁被移到新視窗或別的分割：框會重新載入成新的外框，要重新記下、改聽新視窗的訊息（第 13 輪：移到新視窗後洪水防護失效）
      rememberWrapper(frame.contentWindow);
      this.listenOn(frame.ownerDocument.defaultView);
      this.guardFocus();
      if (this.frameEl === frame) frameLoadHook?.(this.origin);
    });
    const host = this.contentEl.createDiv({ cls: "lwv-frame-host" });
    const shadow = host.attachShadow({ mode: "closed" });
    frame.setAttribute("part", "preview");
    shadow.append(frame);
    this.hostEl = host;
    this.updateInert();
    rememberWrapper(frame.contentWindow);
    this.openedPath = file.path;
    this.renderedAt = Date.now();
    markOpen(this, file.path);
    this.listenOn(frame.ownerDocument.defaultView);
    // 只等本機外框啟動。內頁可能含大型圖表或影片，不能用整頁的 load 時間判斷失敗。
    this.startupTimer = window.setTimeout(() => {
      if (this.frameEl !== frame || seq !== this.renderSeq || this.file !== file || this.missing || this.heldNow) return;
      this.startupTimer = null;
      if (file.stat.size > PAGE_LIMIT) {
        this.waitingHint = this.contentEl.createDiv({ cls: "lwv-hint", text: ui.previewWaiting });
        this.contentEl.prepend(this.waitingHint);
        return;
      }
      this.removeFrame();
      void this.dropToken();
      notify(ui.previewTimeout);
      void this.preview(file, seq);
    }, 5000);
  }

  /** 作用中才可互動；不是作用中時點一下分頁即可恢復（Obsidian 會把它設為作用中）。 */
  private updateInert(): void {
    if (!this.frameEl) return;
    const active = this.app.workspace.getActiveViewOfType(WebFileView) === this;
    if (!active) { this.cancelEntry(); this.gate.leave(Date.now()); }
    this.frameEl.inert = !active;
    if (this.hostEl) this.hostEl.inert = !active;
    this.contentEl.toggleClass("lwv-inactive", !active);
  }

  /** 因行為異常停止顯示：記下來（重開 Obsidian 也先擋著），旁邊檔案更新也不會自動重新顯示，只有按「重新整理」才會。 */
  private stopAndHold(text: string): void {
    this.heldNow = true;
    this.heldKind = "abuse";
    if (this.file) hold(this.file.path, "abuse");
    // 焦點在報表上時拿掉框，視窗會失去焦點、輸入法打不出中文（第 13 輪）：拿掉後把焦點交回這個視窗
    const doc = this.frameEl?.ownerDocument;
    const had = !!doc && doc.hasFocus() && this.isMine(doc.activeElement);
    this.showMessage(text);
    if (had && doc && !doc.hasFocus()) doc.defaultView?.focus();
  }

  private showMessage(text: string): void {
    this.reloadDebounce.cancel();
    this.renderSeq++;
    void this.dropToken();
    this.removeFrame();
    this.contentEl.empty();
    const box = this.contentEl.createDiv({ cls: "lwv-message" });
    for (const line of text.split("\n")) box.createDiv({ text: line });
  }
}
