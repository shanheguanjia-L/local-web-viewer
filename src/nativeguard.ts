import { desktopModule, type DesktopClipboard, type DesktopRemote } from "./desktop";
import { ui } from "./i18n";
/**
 * 瀏覽器原生功能關卡（第 16 輪驗收必修 1）。
 *
 * 問題：你點過報表後 5 秒內，報表有「你剛點過」的效力，可以叫出系統選檔視窗、用 execCommand('copy') 換掉剪貼簿。
 * v1.6／v1.7 在你離開報表時從主畫面「用掉」效力，但報表要是 ①在自己失去焦點的那一瞬間動手，或 ②故意卡住自己
 * （忙迴圈），作廢的通知排在報表程序的佇列後面，來不及（實測：報表卡住時從主畫面作廢，複製和選檔照樣成功）。
 *
 * 做法（都在報表程序以外判斷，報表卡住也影響不到）：
 * 1. 選檔視窗：用 Electron 的除錯介面接手「報表要開選檔視窗」這件事。主程序收到請求的那一刻，問外掛
 *    「你現在還在這個報表上嗎」——在才由外掛跳系統選檔視窗、把選的檔交給報表；不在就不跳，並在角落說明。
 * 2. 剪貼簿：
 *    a. 你點滑鼠離開報表的那一下（焦點還沒移走之前）就先用掉點擊效力：作廢的通知排在「失去焦點」前面，
 *       報表在自己的 blur 事件裡就已經沒有效力。
 *    b. 報表卡住（外框超過 0.3 秒沒報平安）時你離開：用除錯介面中止它正在跑的那段程式（插隊執行，忙迴圈也停得下來）。
 *    c. 保險：離開後 5.5 秒內，剪貼簿要是被改掉、而且不是你在 Obsidian 裡複製的，就換回原本的內容並說明。
 *
 * 除錯介面裝不上（例如別的工具已經接上）時退回 v1.7 的行為，並在啟動時顯示提示。
 */

// 與頁面共用 DOM，但全域、原型和每次連線的隨機值 都在隔離世界，頁面不能呼叫或改寫。
// 主畫面暫時拉回焦點時 Chromium 會清掉內頁的 activeElement，須記住這次實際點中的元素。
const POINTER_SCRIPT = `(proof => {
  if (parent === top) {
    addEventListener('message', e => {
      if (e.source !== frames[0] || e.data?.proof !== proof) return;
      if (e.data.kind === 'act') {
        document.documentElement.dataset.lwvAct = String(Date.now());
      } else if (Number.isFinite(e.data.at)) {
        parent.postMessage({lwv:'pointer',at:e.data.at}, '*');
      }
    });
    return;
  }
  if (parent.parent !== top) return;
  let target, stamp;
  addEventListener('mousedown', e => {
    if (!e.isTrusted || e.button !== 0) return;
    target = e.composedPath()[0];
    stamp = performance.timeOrigin + e.timeStamp;
    try { if (typeof __lwvPtr === 'function') __lwvPtr(String(stamp)); } catch {}
    parent.postMessage({proof,at:stamp}, '*');
  }, true);
  // 按鍵與 click 只更新代辦動作的效力，不提供焦點授權。
  function activate(e) {
    if (e.isTrusted && (e.type === 'click' || e.key === 'Enter' || e.key === ' '))
      parent.postMessage({proof,kind:'act'}, '*');
  }
  for (const type of ['keydown','keyup','click']) addEventListener(type, activate, true);
  addEventListener('message', e => {
    if (e.source !== parent || e.data?.lwv !== 'restore' || stamp !== e.data.at) return;
    if (target?.isConnected) target.focus({preventScroll:true});
    target = null;
  });
})`;

/** 主程序執行的程式（經 @electron/remote 的 vm 建立）。狀態放主程序 globalThis：外掛重新載入時沿用，不重複接。 */
const MAIN_CODE = `(function () {
  const G = globalThis.__lwvDbg || (globalThis.__lwvDbg = { wcs: new Map() });
  const VER = 7; // 程式改版時，前一版外掛留下的連線要拆掉重接
  function call(d, m, p, s) {
    try { const r = s ? d.sendCommand(m, p || {}, s) : d.sendCommand(m, p || {}); return Promise.resolve(r); } catch (e) { return Promise.reject(e); }
  }
  function teardown(id) {
    const st = G.wcs.get(id);
    if (!st) return;
    G.wcs.delete(id);
    try { st.d.removeListener("message", st.onMsg); } catch (e) {}
    try { if (st.d.isAttached()) st.d.detach(); } catch (e) {}
  }
  // 注意（實測）：不用 Target.setAutoAttach——它接不到報表框，而且跟分離子連線一起用時 Obsidian 主程序當掉過。
  // 只在報表框載入後，用 attachToTarget 接「網址是這個分頁的本機來源」的那一個框。
  function setup(wc) {
    const old = G.wcs.get(wc.id);
    if (old && old.ver === VER) return "ok";
    if (old) teardown(wc.id);
    const d = wc.debugger;
    if (d.isAttached()) return "busy";
    try { d.attach("1.3"); } catch (e) { return "attach: " + (e && e.message); }
    const st = { wc: wc, d: d, sess: new Map(), targets: new Set(), onMsg: null, ver: VER };
    st.onMsg = function (ev, method, params, sessionId) {
      try {
        if (method === "Target.detachedFromTarget") {
          const e = st.sess.get(params.sessionId);
          if (e) st.targets.delete(e.targetId);
          st.sess.delete(params.sessionId);
        } else if (method === "Runtime.bindingCalled" && params.name === "__lwvPtr") {
          const e = st.sess.get(sessionId);
          const at = Number(params.payload);
          if (e && Number.isFinite(at) && at > 0)
            wc.executeJavaScript("window.__lwvPointer?.(" + JSON.stringify(e.origin) + "," + at + ")").catch(function () {});
        } else if (method === "Page.fileChooserOpened") {
          const e = st.sess.get(sessionId);
          const info = { s: sessionId, origin: e ? e.origin : "", ours: !!e, node: params.backendNodeId, mode: params.mode };
          wc.executeJavaScript("window.__lwvPicker ? window.__lwvPicker(" + JSON.stringify(info) + ") : 0").catch(function () {});
        }
      } catch (err) {}
    };
    d.on("message", st.onMsg);
    d.once("detach", function () { if (G.wcs.get(wc.id) === st) G.wcs.delete(wc.id); });
    wc.once("destroyed", function () { if (G.wcs.get(wc.id) === st) G.wcs.delete(wc.id); });
    // Obsidian 重新載入（主框換頁）：拆掉，等新載入的外掛再接
    wc.once("did-navigate", function () { if (G.wcs.get(wc.id) === st) teardown(wc.id); });
    G.wcs.set(wc.id, st);
    return "ok";
  }
  function watch(id, origin) {
    const st = G.wcs.get(id);
    if (!st || !origin) return Promise.resolve(0);
    return call(st.d, "Target.getTargets").then(function (r) {
      const list = (r && r.targetInfos) || [];
      const jobs = [];
      for (const t of list) {
        if (t.type !== "iframe" || String(t.url).indexOf(origin + "/") !== 0 || st.targets.has(t.targetId)) continue;
        st.targets.add(t.targetId);
        jobs.push(call(st.d, "Target.attachToTarget", { targetId: t.targetId, flatten: true }).then(function (a) {
          const s = a.sessionId;
          st.sess.set(s, { targetId: t.targetId, origin: origin });
          // 先安裝即時通道，才在現有文件執行腳本。接不上時仍可用外框轉送。
          const binding = call(st.d, "Runtime.enable", {}, s).then(function () {
            return call(st.d, "Runtime.addBinding", { name: "__lwvPtr", executionContextName: "lwv-input" }, s);
          }).catch(function () {});
          return Promise.all([
            call(st.d, "Page.enable", {}, s),
            binding.then(function () {
              return call(st.d, "Page.addScriptToEvaluateOnNewDocument", {
                source: ${JSON.stringify(POINTER_SCRIPT)} + "(" + JSON.stringify(globalThis.crypto.randomUUID()) + ")",
                worldName:"lwv-input", runImmediately:true
              }, s);
            }),
            call(st.d, "Page.setInterceptFileChooserDialog", { enabled: true }, s),
          ]).then(function () { return 1; });
        }).catch(function () { st.targets.delete(t.targetId); return 0; }));
      }
      // 回傳這個來源目前接上的框數（不只這次新接的）：外掛據此知道接好了沒
      return Promise.all(jobs).then(function () { return each(id, origin, function () {}); });
    }).catch(function () { return 0; });
  }
  function each(id, origin, fn) {
    const st = G.wcs.get(id);
    if (!st || !origin) return 0;
    let n = 0;
    for (const [s, e] of st.sess) if (e.origin === origin) { fn(st, s, e); n++; }
    return n;
  }
  return {
    setup: function (wc) { return setup(wc); },
    teardown: function (id) { teardown(id); },
    watch: function (id, origin) { return watch(id, origin); },
    sessions: function (id, origin) { return each(id, origin, function () {}); },
    // 報表真的卡住才中止它正在跑的程式：先請它算一個 0，waitMs 內沒回（卡在忙迴圈）才中止。
    // 中止是插隊執行，忙迴圈也停得下來；報表本身不會關掉。
    // （第 18 輪：只看「外框 0.3 秒沒報平安」會把每格忙 40 毫秒的正常動畫誤判成卡住，中止後畫面凍住）
    terminate: function (id, origin, waitMs) {
      return each(id, origin, function (st, s) {
        let answered = false;
        call(st.d, "Runtime.evaluate", { expression: "0", returnByValue: true }, s).then(function () { answered = true; }, function () { answered = true; });
        setTimeout(function () {
          if (!answered) call(st.d, "Runtime.terminateExecution", {}, s).catch(function () {});
        }, waitMs || 150);
      });
    },
    describe: function (id, s, node) {
      const st = G.wcs.get(id);
      if (!st) return Promise.resolve([]);
      return call(st.d, "DOM.describeNode", { backendNodeId: node }, s).then(function (r) { return (r && r.node && r.node.attributes) || []; }).catch(function () { return []; });
    },
    setFiles: function (id, s, node, files) {
      const st = G.wcs.get(id);
      if (!st) return Promise.resolve(false);
      return call(st.d, "DOM.setFileInputFiles", { files: files, backendNodeId: node }, s).then(function () { return true; }).catch(function () { return false; });
    },
  };
})()`;

interface MainCtl {
  setup(wc: unknown): string;
  teardown(id: number): void;
  watch(id: number, origin: string): Promise<number>;
  sessions(id: number, origin: string): number;
  terminate(id: number, origin: string, waitMs?: number): number;
  describe(id: number, s: string, node: number): Promise<string[]>;
  setFiles(id: number, s: string, node: number, files: string[]): Promise<boolean>;
}

/** 外掛給關卡看的分頁資訊。 */
export interface GuardView {
  pageOrigin(): string | null;
  trustedPointer(at: number): void;
  frameDoc(): Document | null;
  /** 你現在還在這個報表上（作用中分頁、焦點在報表裡、沒有彈出視窗）。 */
  userHere(): boolean;
  waitForEntry(): Promise<boolean>;
  /** 焦點在報表裡（不管是不是作用中分頁）。 */
  focusInFrame(): boolean;
  /** 某個元素在不在這個報表框裡（點的是不是報表本身）。 */
  contains(el: EventTarget | null): boolean;
  /** 目前的報表框（重新整理時會換成新的框）。 */
  frameElement(): HTMLIFrameElement | null;
  /** 外框最近一次報平安的時間（有焦點時每 60 毫秒一次）。 */
  lastHeartbeat(): number;
  /** 用掉報表所在視窗的點擊效力（v1.6 的作法）。 */
  consumeActivation(): void;
}

interface PickerInfo { s: string; origin: string; ours: boolean; node: number; mode: string }

type GuardWindow = Window & {
  __lwvPicker?: (info: PickerInfo) => number;
  __lwvPointer?: (origin: string, at: number) => void;
};

interface Snap { text: string; html: string; rtf: string; image: unknown; empty: boolean }

type Notify = (text: string) => void;

const ACT_MS = 5100; // 「你剛點過」的效力約 5 秒
const STALE_MS = 300; // 外框這麼久沒報平安＝報表卡住（太短會把「點了就跳確認框」誤判成卡住）

export class NativeGuard {
  private ctl: MainCtl | null = null;
  private mainWcId = -1;
  private remote: DesktopRemote | null = null;
  firstError = "";
  private wins = new Map<Window, { wcId: number; off: () => void }>();
  private timer: number | null = null;
  private state = new Map<GuardView, { on: boolean; lastAct: number }>();
  // 剪貼簿
  private clip: DesktopClipboard | null = null;
  private snap: Snap | null = null;
  private sig = "";
  private guardUntil = 0;
  private lastObsidianCopy = 0;
  private appFocused = true;
  private appBlurAt = 0;
  private lastRevertNote = 0;
  // 接報表框：不等「載入完成」（第 17 輪：報表讓自己永遠載入不完，外掛就一直沒接上），框一出現就反覆試到接上為止
  private attached = new Map<GuardView, HTMLIFrameElement>();
  private tries = new Map<GuardView, { at: number; n: number; busy: boolean }>();
  // 選檔視窗：同一時間只開一個（第 17 輪：一次點擊送 40 個請求，外掛連開好幾個系統選檔視窗）
  private pickerBusy = false;
  private pickerQuietUntil = 0;
  private lastPickerNote = 0;

  constructor(private views: () => Iterable<GuardView>, private notify: Notify) {}

  install(): boolean {
    try {
      this.remote = desktopModule("@electron/remote");
      this.clip = desktopModule("electron").clipboard ?? null;
      if (!this.remote?.require) { this.firstError = ui.noRemote; return false; }
      this.ctl = this.remote.require("vm").runInThisContext(MAIN_CODE) as MainCtl;
      return true;
    } catch (e) {
      this.firstError = (e as Error).message;
      return false;
    }
  }

  /** 每個 Obsidian 視窗（主視窗、獨立視窗）都要接。除錯連線只接主視窗一條（報表框不管在哪個視窗都由它接）。 */
  attachWindow(win: Window): void {
    if (!this.ctl || !this.remote || this.wins.has(win)) return;
    let wcId = -1;
    if (win === window) {
      try {
        const wc = this.remote.getCurrentWebContents();
        const r = this.ctl.setup(wc);
        if (r !== "ok") { this.firstError ||= r === "busy" ? ui.busy : r; }
        else { wcId = wc.id; this.mainWcId = wcId; }
      } catch (e) { this.firstError ||= (e as Error).message; }
      (win as GuardWindow).__lwvPicker = (info: PickerInfo) => { void this.onPicker(info); return 1; };
      (win as GuardWindow).__lwvPointer = (origin: string, at: number) => {
        for (const v of this.views()) {
          if (v.pageOrigin() === origin) { v.trustedPointer(at); break; }
        }
      };
    }
    const doc = win.document;
    // 你點滑鼠離開報表的那一下（焦點還沒移走之前）就先暫停報表
    const onDown = (e: Event) => {
      for (const v of this.views()) {
        if (v.frameDoc() !== doc || !v.focusInFrame() || v.contains(e.target)) continue;
        this.leave(v, true);
      }
    };
    const onCopy = () => { this.lastObsidianCopy = Date.now(); };
    const kick = () => this.tick();
    doc.addEventListener("pointerdown", onDown, true);
    doc.addEventListener("mousedown", onDown, true);
    doc.addEventListener("copy", onCopy, true);
    doc.addEventListener("cut", onCopy, true);
    doc.addEventListener("focusin", kick, true);
    win.addEventListener("blur", kick, true);
    const off = () => {
      doc.removeEventListener("pointerdown", onDown, true);
      doc.removeEventListener("mousedown", onDown, true);
      doc.removeEventListener("copy", onCopy, true);
      doc.removeEventListener("cut", onCopy, true);
      doc.removeEventListener("focusin", kick, true);
      win.removeEventListener("blur", kick, true);
      delete (win as GuardWindow).__lwvPicker;
      delete (win as GuardWindow).__lwvPointer;
    };
    this.wins.set(win, { wcId, off });
    win.addEventListener("unload", () => { const e = this.wins.get(win); e?.off(); this.wins.delete(win); }, { once: true });
    this.schedule(50);
  }

  /** 外掛停用：解除所有除錯連線（暫停中的報表會自動繼續）。 */
  uninstall(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    for (const [, e] of this.wins) e.off();
    this.wins.clear();
    if (this.mainWcId >= 0) { try { this.ctl?.teardown(this.mainWcId); } catch { /* 已關 */ } }
    this.mainWcId = -1;
  }

  /** 使用者用外掛的「代為複製」：算你自己的複製。 */
  markOwnCopy(): void { this.lastObsidianCopy = Date.now(); }

  /** 報表框載入好了：接上它（攔選檔視窗、需要時暫停）。回傳接上的框數。 */
  async watchFrame(origin: string | null): Promise<number> {
    if (!origin || !this.ctl || this.mainWcId < 0) return 0;
    try { return await this.ctl.watch(this.mainWcId, origin); } catch { return 0; }
  }

  private stateOf(v: GuardView) {
    let s = this.state.get(v);
    if (!s) { s = { on: false, lastAct: 0 }; this.state.set(v, s); }
    return s;
  }

  /** 離開報表：它可能還有「你剛點過」的效力。early＝點滑鼠的那一下（焦點還沒移走）。 */
  private leave(v: GuardView, early: boolean): void {
    const s = this.stateOf(v);
    const now = Date.now();
    if (!s.on && !early) return;
    s.on = false;
    // 你在報表上的這段時間，5 秒內沒有點擊或按鍵（只是看、捲動）：報表沒有效力，什麼都不用做
    // （lastAct 是你在報表上時、每 50 毫秒看一次主畫面有沒有效力；點報表時主畫面也會拿到效力）
    if (now - s.lastAct >= ACT_MS) return;
    this.startClipGuard(now);
    // a. 先用掉效力（點滑鼠那一下做，作廢會排在「失去焦點」前面）
    if (early) { try { v.consumeActivation(); } catch { /* 視窗已關 */ } }
    // b. 報表卡住：中止它正在跑的程式（不然作廢要等它跑完才生效）
    const origin = v.pageOrigin();
    if (origin && this.ctl && this.mainWcId >= 0 && now - v.lastHeartbeat() > STALE_MS) {
      try { this.ctl.terminate(this.mainWcId, origin); } catch { /* 主程序沒回應 */ }
    }
  }

  private schedule(ms: number): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => { this.timer = null; this.tick(); }, ms);
  }

  private tick(): void {
    const now = Date.now();
    let anyOn = false;
    const live = new Set<GuardView>();
    for (const v of this.views()) {
      live.add(v);
      const s = this.stateOf(v);
      const on = v.userHere();
      if (on) {
        anyOn = true;
        if (v.frameDoc()?.defaultView?.navigator.userActivation?.isActive) s.lastAct = now;
        s.on = true;
      } else if (s.on) {
        this.leave(v, false);
      }
    }
    for (const v of [...this.state.keys()]) if (!live.has(v)) this.state.delete(v);
    for (const v of [...this.attached.keys()]) if (!live.has(v)) this.attached.delete(v);
    for (const v of [...this.tries.keys()]) if (!live.has(v)) this.tries.delete(v);
    for (const v of live) this.ensureAttached(v, now);
    this.clipTick(now, anyOn);
    if (this.wins.size === 0) return;
    this.schedule(anyOn ? 50 : now < this.guardUntil ? 40 : 250);
  }

  /** 報表框還沒接上：試著接（每 0.3 秒一次，試 20 次後放慢到 2 秒一次）。 */
  private ensureAttached(v: GuardView, now: number): void {
    const f = v.frameElement();
    const origin = v.pageOrigin();
    if (!f || !origin || this.attached.get(v) === f || !this.ctl || this.mainWcId < 0) return;
    let t = this.tries.get(v);
    if (!t) { t = { at: 0, n: 0, busy: false }; this.tries.set(v, t); }
    if (t.busy || now - t.at < (t.n < 20 ? 300 : 2000)) return;
    t.at = now; t.n++; t.busy = true;
    const tt = t;
    void this.watchFrame(origin).then((n) => {
      tt.busy = false;
      if (n > 0 && v.frameElement() === f) { this.attached.set(v, f); tt.n = 0; }
    });
  }

  // ---------- 選檔視窗 ----------

  private async onPicker(info: PickerInfo): Promise<void> {
    const wcId = this.mainWcId;
    if (!this.ctl || !this.remote || wcId < 0) return;
    let view: GuardView | null = null;
    for (const v of this.views()) if (info.origin && v.pageOrigin() === info.origin) view = v;
    const win = view?.frameDoc()?.defaultView ?? window;
    // 同一時間只開一個；關掉後 1 秒內的請求也不理（一次點擊送很多個請求）
    if (this.pickerBusy || Date.now() < this.pickerQuietUntil) {
      if (Date.now() - this.lastPickerNote > 3000) { this.lastPickerNote = Date.now(); this.notify(ui.onePicker); }
      return;
    }
    if (info.ours && !(view && await view.waitForEntry() && view.userHere())) {
      this.notify(ui.pickerBlocked);
      return;
    }
    this.pickerBusy = true; // 在第一個 await 之前就占住：同時送來的請求不會一起通過
    try {
      const attrs = await this.ctl.describe(wcId, info.s, info.node);
      const attr = (k: string) => { for (let i = 0; i + 1 < attrs.length; i += 2) if (attrs[i].toLowerCase() === k) return attrs[i + 1]; return null; };
      const props: string[] = [attr("webkitdirectory") !== null ? "openDirectory" : "openFile"];
      if (info.mode === "selectMultiple") props.push("multiSelections");
      const exts = (attr("accept") ?? "").split(",").map((x) => x.trim().toLowerCase()).filter((x) => /^\.[a-z0-9]+$/.test(x)).map((x) => x.slice(1));
      const opts: Record<string, unknown> = { properties: props };
      if (exts.length) opts.filters = [{ name: ui.files, extensions: exts }, { name: ui.allFiles, extensions: ["*"] }];
      const bw = this.remote.BrowserWindow.fromWebContents(desktopModule("@electron/remote", win).getCurrentWebContents());
      if (info.ours && !view?.userHere()) return;
      const r = await this.remote.dialog.showOpenDialog(bw, opts);
      if (r.canceled || !r.filePaths?.length) return;
      await this.ctl.setFiles(wcId, info.s, info.node, r.filePaths);
    } catch (e) {
      this.notify(ui.pickerError((e as Error).message));
    } finally {
      this.pickerBusy = false;
      this.pickerQuietUntil = Date.now() + 1000;
    }
  }

  // ---------- 剪貼簿 ----------

  private clipSig(c: DesktopClipboard): string {
    return c.availableFormats().join("|") + "\n" + c.readText();
  }

  private readSnap(c: DesktopClipboard): Snap {
    const fm: string[] = c.availableFormats();
    const img = fm.some((f) => f.startsWith("image/")) ? c.readImage() : null;
    return { text: c.readText(), html: c.readHTML(), rtf: c.readRTF(), image: img && !img.isEmpty() ? img : null, empty: fm.length === 0 };
  }

  private writeSnap(c: DesktopClipboard, s: Snap): void {
    if (s.empty) { c.clear(); return; }
    const d: Record<string, unknown> = {};
    if (s.text) d.text = s.text;
    if (s.html) d.html = s.html;
    if (s.rtf) d.rtf = s.rtf;
    if (s.image) d.image = s.image;
    c.write(d);
  }

  private startClipGuard(now: number): void {
    if (!this.clip) return;
    this.guardUntil = now + 5500;
  }

  private clipTick(now: number, anyOn: boolean): void {
    if (!this.clip) return;
    let focused = false;
    for (const w of this.wins.keys()) { try { if (w.document.hasFocus()) focused = true; } catch { /* 已關 */ } }
    if (this.appFocused && !focused) this.appBlurAt = now;
    this.appFocused = focused;
    try {
      if (anyOn) {
        // 你在報表上：剪貼簿的變化都算你的（例如在報表裡按 Cmd+C），記下來當作要守的內容
        const sg = this.clipSig(this.clip);
        if (sg !== this.sig || !this.snap) { this.snap = this.readSnap(this.clip); this.sig = sg; }
        return;
      }
      if (now >= this.guardUntil || !this.snap) { this.snap = null; this.sig = ""; return; }
      const sg = this.clipSig(this.clip);
      if (sg === this.sig) return;
      // 你自己在 Obsidian 裡複製的，或已經切到別的程式一陣子（別的程式複製的）：接受，繼續守新的內容
      const mine = now - this.lastObsidianCopy < 1500 || (!focused && now - this.appBlurAt > 400);
      if (mine) { this.snap = this.readSnap(this.clip); this.sig = sg; return; }
      this.writeSnap(this.clip, this.snap);
      this.sig = this.clipSig(this.clip);
      if (now - this.lastRevertNote > 3000) {
        this.lastRevertNote = now;
        this.notify(ui.restored);
      }
    } catch { /* 剪貼簿讀寫失敗：這次不處理 */ }
  }
}
