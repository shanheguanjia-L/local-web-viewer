import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebFileView } from "../src/WebFileView";
import { inputFrames } from "./input-frames";

vi.mock("obsidian", () => ({ FileView: class {}, Modal: class {}, Notice: class {} }));

// 只替換 Obsidian 和 DOM，事件走正式分頁的處理函式，包含計時、收發訊息、停止與拉回。
function fixture(leaf = false) {
  const messages: any[] = [];
  const inner = { postMessage: (data: unknown) => messages.push(data) };
  const input = { tagName: "INPUT", isConnected: true, closest: () => leaf ? {} : null,
    blur: vi.fn(), focus: vi.fn(), classList: { contains: () => false } };
  const doc = { activeElement: {} as unknown, hasFocus: () => true, querySelector: () => null };
  const frame = { ownerDocument: doc, contentWindow: inner, focus: vi.fn() };
  doc.activeElement = frame;
  const v: any = new WebFileView({} as any, async () => null, () => ({} as any), true);
  Object.assign(v, { app: { workspace: { getActiveViewOfType: () => v } }, frameEl: frame,
    contentEl: { contains: () => false }, lastFocus: input, stopAndHold: vi.fn(), renderedAt: Date.now() - 4000 });
  const interrupt = () => { v.onFocusOut?.({ target: input }); v.onWinBlur(); };
  const reply = (data = {}, source = inner) => v.onMessage({ source, data: { lwv: "focused", act: true, probe: 1, seq: v.sequence, ...data } });
  const approved = () => messages.some(m => m.lwv === "focus-ok");
  return { v, input, doc, frame, interrupt, reply, approved, messages };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(100000);
  vi.stubGlobal("window", { setTimeout, clearTimeout, performance: { timeOrigin: 0 } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("D3-01 早已離開的筆記不能拉回", () => {
  const x = fixture(true);
  x.v.onWinBlur();
  vi.advanceTimersByTime(1);
  expect(x.input.focus).not.toHaveBeenCalled();
});
it("D3-02 同組切走仍連著的編輯器", () => {
  const x = fixture(true);
  x.interrupt();
  vi.advanceTimersByTime(1);
  expect(x.input.focus).not.toHaveBeenCalled();
});
it("D3-03 非分頁輸入格等待回答期間先拉回", () => {
  const x = fixture();
  x.interrupt();
  vi.advanceTimersByTime(1);
  expect(x.input.focus).toHaveBeenCalledOnce();
  expect(x.approved()).toBe(false);
});
it("D3-04 並排連點不再拉回", () => {
  const x = fixture(true);
  x.interrupt();
  x.v.trustedPointer(Date.now());
  x.reply();
  vi.advanceTimersByTime(80);
  x.v.onWinBlur();
  expect(x.approved()).toBe(true);
  expect(x.input.focus).not.toHaveBeenCalled();
});
it.each([0, 150, 200])("D3-05 換手 %i 毫秒按事件時間判定", gap => {
  const x = fixture();
  x.v.onKeyDown({ key: "a", timeStamp: Date.now(), isTrusted: true });
  vi.advanceTimersByTime(gap);
  x.interrupt();
  x.v.trustedPointer(Date.now());
  x.reply();
  expect(x.approved()).toBe(gap > 0);
});
function leakedKey(delay: number) {
  const x = fixture();
  x.v.onKeyDown({ key: "a", timeStamp: Date.now(), isTrusted: true });
  vi.advanceTimersByTime(delay);
  x.interrupt();
  vi.advanceTimersByTime(1);
  x.reply();
  expect(x.approved()).toBe(false);
  expect(x.v.userHere()).toBe(false);
}
it.each([160, 1000])("D3-06 主畫面晚 %i 毫秒處理，漏鍵無權授權", leakedKey);
it.each([160, 220, 300])("D3-07 慢打間隔 %i 毫秒，漏鍵無權授權", leakedKey);
it("D3-08 最近鍵入前的舊點擊失效，遲到也一樣", () => {
  const x = fixture();
  x.v.onKeyDown({ key: "a", timeStamp: Date.now(), isTrusted: true });
  x.v.trustedPointer(Date.now() - 1);
  x.interrupt(); x.reply();
  expect(x.approved()).toBe(false);
});
it("D3-09 內頁偽造訊息與效力不能授權或複製", () => {
  const x = fixture();
  x.interrupt();
  x.reply({ at: Date.now(), isTrusted: true }, { postMessage: vi.fn() });
  x.reply({ act: true, pointer: true });
  x.reply({ lwv: "say", copy: "文字", text: "複製" });
  expect(x.approved()).toBe(false);
  expect(x.v.userHere()).toBe(false);
});
it("D3-10 逾時停止，遲到的回覆無效", () => {
  const x = fixture();
  x.interrupt();
  const seq = x.v.sequence;
  vi.advanceTimersByTime(999);
  x.reply({ seq });
  expect(x.v.stopAndHold).toHaveBeenCalledOnce();
  expect(x.approved()).toBe(false);
});
it("D3-11 Tab 交接後 Enter 和空白鍵有效", () => {
  const x = fixture();
  x.v.onKeyDown({ key: "Tab", isTrusted: true, timeStamp: Date.now() });
  x.interrupt(); x.reply();
  x.v.requestExternalOpen = vi.fn();
  for (const key of ["Enter", " "]) {
    vi.advanceTimersByTime(5100);
    x.reply({ lwv: "open", url: "https://example.org/", key });
  }
  expect(x.v.requestExternalOpen).toHaveBeenCalledTimes(2);
});
it("D3-12 五趟正常換手不累計誤停", () => {
  const x = fixture();
  for (let i = 0; i < 5; i++) {
    x.v.onKeyDown({ key: "x", timeStamp: Date.now(), isTrusted: true });
    vi.advanceTimersByTime(300);
    x.interrupt(); x.v.trustedPointer(Date.now()); x.reply();
    expect(x.v.userHere()).toBe(true);
  }
  expect(x.v.focusSteals).toEqual([]);
  expect(x.v.stopAndHold).not.toHaveBeenCalled();
});
it("D3-13 載入第一下免記，碰過就不寬限", () => {
  const x = fixture();
  x.v.renderedAt = Date.now() - 500;
  x.v.guardFocus(true, true);
  expect(x.v.focusSteals).toEqual([]);
  expect(x.v.stopAndHold).not.toHaveBeenCalled();
  x.v.userTouchedAt = Date.now();
  x.v.guardFocus(true, true);
  expect(x.v.stopAndHold).toHaveBeenCalledOnce();
});

const link = { lwv: "open", url: "https://example.org/" };

it.each(["Tab", "滑鼠"])("以 %s 進報表，超過 5 秒後 Enter／空白鍵仍能開連結", async entry => {
  const x = fixture();
  const f = await inputFrames(x.v);
  x.v.requestExternalOpen = vi.fn();
  if (entry === "Tab") x.v.onKeyDown({ key: "Tab", isTrusted: true, timeStamp: Date.now() });
  else {
    f.activation.isActive = true;
    f.fire("mousedown");
  }
  x.interrupt();
  f.flush();
  expect(x.approved()).toBe(true);
  f.activation.isActive = false;
  for (const [type, key] of [["keydown", "Enter"], ["keyup", " "]]) {
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(1000);
      f.fire("keydown", "a");
    }
    f.send(link);
    f.flush();
    expect(x.v.requestExternalOpen).not.toHaveBeenCalled();
    f.fire(type, key);
    f.send(link);
    f.flush();
    expect(f.dataset.lwvAct).toBe(String(Date.now()));
    expect(x.v.requestExternalOpen).toHaveBeenCalledExactlyOnceWith(link.url, true);
    x.v.requestExternalOpen.mockClear();
  }
});

it("外框實際轉送複製、連結、筆記、換頁與下載，5 秒到期或失焦即清除效力", async () => {
  const x = fixture();
  const f = await inputFrames(x.v);
  x.v.onMessage = vi.fn(); // 只檢查外框送出的內容，不寫入剪貼簿或開啟檔案
  const copy = { lwv: "say", text: "複製", copy: "報表" };
  const actions = [link, { ...link, lwv: "note" }, { ...link, lwv: "nav" },
    { lwv: "download", name: "報表.txt", data: new ArrayBuffer(1) }];
  function forward() {
    f.forwarded.length = 0;
    f.send(copy);
    actions.forEach(f.send);
    f.flush();
    return f.forwarded;
  }
  f.fire("click");
  f.flush();
  vi.advanceTimersByTime(4999);
  expect(forward()).toEqual([copy, ...actions.map(d => expect.objectContaining({ ...d, act: true }))]);
  vi.advanceTimersByTime(1);
  expect(forward()).toEqual([{ ...copy, copy: "" }]);
  f.fire("keydown", " ");
  f.flush();
  f.tick();
  f.doc.hasFocus = () => false;
  f.tick();
  expect(f.forwarded).toContainEqual({ lwv: "left", act: true });
  expect(f.dataset.lwvAct).toBeUndefined();
  expect(forward()).toEqual([{ ...copy, copy: "" }]);
  f.activation.isActive = true;
  expect(forward()[0]).toEqual(copy);
});

it("只有目前外框能取消預覽逾時計時器，回報就緒不授予焦點", async () => {
  const x = fixture();
  const expire = vi.fn();
  x.v.startupTimer = window.setTimeout(expire, 5000);
  x.reply({ lwv: "ready" }, fixture().frame.contentWindow);
  expect(x.v.startupTimer).not.toBeNull();
  const f = await inputFrames(x.v);
  expect(f.forwarded).toEqual([{ lwv: "ready" }]);
  expect(x.v.startupTimer).toBeNull();
  vi.advanceTimersByTime(5001);
  expect(expire).not.toHaveBeenCalled();
  expect(x.approved()).toBe(false);
});

it("錯誤來源、錯誤 proof、非可信事件與一般打字均不能更新外框效力", async () => {
  const x = fixture();
  const f = await inputFrames(x.v);
  expect(f.forwarded.shift()).toEqual({ lwv: "ready" });
  f.fire("keyup", "Enter");
  f.queue[0].source = {};
  f.send({ proof: "錯誤", kind: "act" });
  f.fire("keydown", "Enter", false);
  f.fire("click", "", false);
  f.fire("mousedown", "", false);
  f.fire("keydown", "a");
  f.send(link);
  f.flush();
  expect(f.dataset.lwvAct).toBeUndefined();
  expect(f.binding).not.toHaveBeenCalled();
  expect(f.forwarded).toEqual([]);
});

it("未授權時即使外框收到可信按鍵與 click，也不能核准焦點或開連結", async () => {
  const x = fixture();
  const f = await inputFrames(x.v);
  const pointer = vi.spyOn(x.v, "trustedPointer");
  x.v.requestExternalOpen = vi.fn();
  x.interrupt();
  f.fire("keydown", "Enter");
  f.fire("keyup", " ");
  f.fire("click");
  f.send(link);
  f.flush();
  expect(f.forwarded).toContainEqual({ ...link, act: true });
  vi.advanceTimersByTime(50);
  expect(pointer).not.toHaveBeenCalled();
  expect(f.binding).not.toHaveBeenCalled();
  expect(x.approved()).toBe(false);
  expect(x.v.requestExternalOpen).not.toHaveBeenCalled();
  expect(x.v.stopAndHold).toHaveBeenCalledOnce();
});

it.each(["之前", "之後"])("0ms 輕點在主畫面失焦%s即時送達，計算 1500ms 後仍恢復實際點中的元素", async order => {
  const x = fixture();
  const f = await inputFrames(x.v);
  x.input.focus.mockImplementation(() => { x.doc.activeElement = x.input; });
  x.frame.focus.mockImplementation(() => { x.doc.activeElement = x.frame; });
  x.v.onKeyDown({ key: "a", isTrusted: true, timeStamp: Date.now() });
  vi.advanceTimersByTime(500);
  const at = Date.now();
  if (order === "之後") x.interrupt();
  f.fire("mousedown");
  f.fire("mouseup");
  f.fire("click");
  if (order === "之前") x.interrupt();
  expect(f.binding).toHaveBeenCalledExactlyOnceWith(String(at));
  // 只讓主畫面計時，外框的 pointer 備援和 probe 暫時都無法處理。
  vi.advanceTimersByTime(800);
  expect(x.doc.activeElement).toBe(x.input);
  expect(x.v.stopAndHold).not.toHaveBeenCalled();
  expect(x.approved()).toBe(false);
  vi.advanceTimersByTime(700);
  f.flush();
  expect(x.v.userHere()).toBe(true);
  expect(x.messages).toContainEqual({ lwv: "focus-ok", restore: true, at });
  expect(f.target.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  vi.advanceTimersByTime(3000);
  expect(x.v.stopAndHold).not.toHaveBeenCalled();
  f.guard.uninstall();
  expect((window as any).__lwvPointer).toBeUndefined();
});

it.each(["沒有點擊", "舊點擊", "外部又打字"])("%s 且外框卡住，仍在 800ms 停止", reason => {
  const x = fixture();
  x.interrupt();
  if (reason === "舊點擊") x.v.trustedPointer(Date.now() - 1000);
  if (reason === "外部又打字") {
    x.v.trustedPointer(Date.now());
    vi.advanceTimersByTime(500);
    x.v.onKeyDown({ key: "x", isTrusted: true, timeStamp: Date.now() });
  }
  vi.advanceTimersByTime(reason === "外部又打字" ? 300 : 800);
  expect(x.v.stopAndHold).toHaveBeenCalledOnce();
  expect(x.approved()).toBe(false);
});

it("可信點擊後仍無回覆，備援重送不能延長 3 秒上限", () => {
  const x = fixture();
  const at = Date.now();
  x.interrupt();
  x.v.trustedPointer(at);
  vi.advanceTimersByTime(500);
  x.v.trustedPointer(at);
  vi.advanceTimersByTime(2499);
  expect(x.v.stopAndHold).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(x.v.stopAndHold).toHaveBeenCalledOnce();
});

it("即時通道無法使用時，可信 mousedown 仍可由外框備援轉送", async () => {
  const x = fixture();
  const f = await inputFrames(x.v);
  f.binding.mockImplementation(() => { throw new Error("連線中斷"); });
  x.interrupt();
  f.fire("mousedown");
  expect(x.approved()).toBe(false);
  f.flush();
  expect(f.forwarded).toContainEqual({ lwv: "pointer", at: Date.now() });
  expect(x.approved()).toBe(true);
});
