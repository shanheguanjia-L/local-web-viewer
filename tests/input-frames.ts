import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { expect, vi } from "vitest";
import { NativeGuard } from "../src/nativeguard";
import { wrapperHtml } from "../src/serve-rules";

// 模擬 Electron 的除錯連線，取得外掛實際注入的腳本。主程序與各框使用不同的全域物件。
export async function inputFrames(view: any) {
  const origin = view.origin = "http://report.localhost:5555";
  const url = origin + "/report.html";
  let script = "";
  const sendCommand = vi.fn(async (method: string, params: any, session?: string) => {
    if (method === "Target.getTargets") return { targetInfos: [{ type: "iframe", url, targetId: "frame" }] };
    if (method === "Target.attachToTarget") return { sessionId: "report" };
    if (method === "Page.addScriptToEvaluateOnNewDocument") {
      expect(session).toBe("report");
      expect(params.worldName).toBe("lwv-input");
      script = params.source;
    }
  });
  const debug = Object.assign(new EventEmitter(), { sendCommand, attach: vi.fn(), isAttached: () => false });
  const wc = Object.assign(new EventEmitter(), {
    id: 1, debugger: debug, executeJavaScript: async (code: string) => runInNewContext(code, { window }),
  });
  const remote = {
    getCurrentWebContents: () => wc,
    require: () => ({ runInThisContext: (code: string) => runInNewContext(code, { crypto }) }),
  };
  const listeners = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
  Object.assign(window, listeners, { document: listeners, require: () => remote });
  const guard = new NativeGuard(() => [view], vi.fn());
  expect(guard.install()).toBe(true);
  guard.attachWindow(window);
  expect(await guard.watchFrame(origin)).toBe(1);
  expect(sendCommand).toHaveBeenCalledWith("Runtime.enable", {}, "report");
  expect(sendCommand).toHaveBeenCalledWith("Runtime.addBinding",
    { name: "__lwvPtr", executionContextName: "lwv-input" }, "report");

  const inner = new EventEmitter();
  const outer = new EventEmitter();
  const dataset: Record<string, string> = {};
  const activation = { isActive: false };
  const doc = { documentElement: { dataset }, hasFocus: () => true,
    getElementById: () => ({ contentWindow: innerWindow }), addEventListener: vi.fn() };
  const innerWindow = { focus: vi.fn(), postMessage: (data: unknown) => inner.emit("message", { source: parent, data }) };
  const forwarded: any[] = [];
  const top = { postMessage(data: unknown) {
    forwarded.push(data);
    view.onMessage({ source: view.frameWindow(), data });
  } };
  // 外框忙碌時，兩個方向的 postMessage 都要等，除錯介面送出的點擊則立即抵達。
  const queue: { source: unknown; data: any }[] = [];
  const parent = { parent: top, postMessage: (data: unknown) => queue.push({ source: innerWindow, data }) };
  const original = view.frameWindow().postMessage;
  view.frameWindow().postMessage = (data: unknown) => {
    original(data);
    queue.push({ source: top, data });
  };
  const binding = vi.fn((payload: string) =>
    debug.emit("message", {}, "Runtime.bindingCalled", { name: "__lwvPtr", payload }, "report"));
  runInNewContext(script, { parent, top, performance: { timeOrigin: 0 }, __lwvPtr: binding,
    addEventListener: (type: string, fn: () => void, capture: boolean) => {
      if (type === "mousedown") expect(capture).toBe(true);
      inner.on(type, fn);
    } });
  const shared = { parent: top, top, document: doc, Date, frames: [innerWindow], addEventListener: outer.on.bind(outer) };
  runInNewContext(script, shared);
  let tick!: () => void;
  const wrapper = wrapperHtml(url).match(/<script>([\s\S]+?)<\/script>/)![1];
  runInNewContext(wrapper, { ...shared, navigator: { userActivation: activation }, ArrayBuffer,
    setInterval: (fn: () => void) => { tick = fn; } });
  function flush() {
    while (queue.length) outer.emit("message", queue.shift());
  }
  const target = { isConnected: true, focus: vi.fn() };
  const fire = (type: string, key = "", isTrusted = true) => inner.emit(type,
    { type, key, isTrusted, button: 0, timeStamp: Date.now(), composedPath: () => [target] });
  return { fire, flush, tick, target, dataset, doc, activation, forwarded, binding, queue, guard,
    send: parent.postMessage };
}
