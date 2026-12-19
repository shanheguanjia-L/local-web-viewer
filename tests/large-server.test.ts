import { createRequire } from "node:module";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, Socket } from "node:net";
import { promisify } from "node:util";
import { LocalFileServer } from "../src/server";
import { htmlCharsetFor, scanCharset, snippetParts } from "../src/serve-rules";

vi.stubGlobal("window", { require: createRequire(import.meta.url), setTimeout, clearTimeout });
const dir = mkdtempSync(join(tmpdir(), "lwv-large-"));
const server = new LocalFileServer(dir);
const signal = new AbortController().signal;
let token = "";
const le = Buffer.from("\ufeff<html>中文", "utf16le");
const samples = [
  Buffer.from("中文"), Buffer.from("abc"), Buffer.from("<meta charset=UTF-8>"),
  Buffer.from("<meta charset='!'>中文"), le, Buffer.from(le).swap16(),
  Buffer.from([0xa4, 0xa4, 0xa4, 0xe5]), Buffer.from("\ufeff中文"),
  Buffer.concat([Buffer.from("文".repeat(30)), Buffer.from([0xe4, 0xb8])]),
];
beforeAll(async () => {
  const big = Buffer.alloc(25 * 1024 * 1024, "中");
  writeFileSync(join(dir, "plain.html"), big);
  big.write("<meta charset='!'>");
  writeFileSync(join(dir, "invalid.html"), big);
  le.copy(big);
  writeFileSync(join(dir, "wide.html"), big);
  writeFileSync(join(dir, "tiny.html"), "小");
  await server.start();
  token = server.register("");
});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

it("D3-14 B3 編碼與舊版一致，插入前後的原始位元組不變", async () => {
  for (const b of samples) {
    expect(await scanCharset(b, signal)).toBe(htmlCharsetFor(b));
    const [before, code, after] = snippetParts(b, "test", true);
    expect(Buffer.concat([before, after]).equals(b)).toBe(true);
    expect(code.length).toBe(b[0] === 255 || b[0] === 254 ? 8 : 4);
  }
});
it("D3-15 跨段、檔尾中文、壞字 8 與 9 個", async () => {
  for (const count of [0, 8, 9]) {
    const b = Buffer.concat([Buffer.alloc(131071, 65), Buffer.from("中".repeat(180)), Buffer.alloc(count, 255)]);
    expect(await scanCharset(b, signal)).toBe(htmlCharsetFor(b));
    expect(await scanCharset(b, signal)).toBe(count === 9 ? null : "utf-8");
  }
});

// 接收端獨立程序，不在受測事件迴圈組合回應。
function get(name: string, tok = token) {
  return promisify(execFile)(process.execPath, ["-e", `
    require("http").get({host:"127.0.0.1",port:${server.port},path:"/${name}.html",
      headers:{Host:"${tok}.localhost:${server.port}"}},r=>{
        let n=0; r.on("data",c=>n+=c.length);
        r.on("end",()=>{if(r.statusCode!==200 || n!==Number(r.headers["content-length"]) || !n)process.exitCode=1});
      })`]);
}
it.each(["plain", "wide", "invalid"])("D3-16 25 MB %s 事件迴圈間隔不超過 50 毫秒", async name => {
  let last = performance.now(), peak = 0;
  const tick = () => { const now = performance.now(); peak = Math.max(peak, now - last); last = now; };
  const timer = setInterval(tick, 3);
  try { await get(name); tick(); } finally { clearInterval(timer); }
  console.log(name, peak);
  expect(peak).toBeLessThanOrEqual(50);
});
it("D3-17 取消進行中的讀取會中止、重設連線，已開始的請求照扣額度", async () => {
  const tok = server.register("");
  const reset = vi.spyOn(Socket.prototype, "resetAndDestroy");
  const abort = vi.spyOn(AbortController.prototype, "abort");
  const sock = connect(server.port, "127.0.0.1");
  try {
    sock.on("error", () => {});
    sock.write(`GET /plain.html HTTP/1.1\r\nHost: ${tok}.localhost:${server.port}\r\n\r\n`);
    await vi.waitFor(() => expect((server as any).buckets.has(tok)).toBe(true), { interval: 1 });
    const start = performance.now();
    sock.end();
    await vi.waitFor(() => {
      expect(reset).toHaveBeenCalled();
      expect(abort).toHaveBeenCalled();
    }, { interval: 5, timeout: 500 });
    expect(performance.now() - start).toBeLessThanOrEqual(500);
    expect((server as any).buckets.get(tok).n).toBe(299);
    await expect(scanCharset(Buffer.alloc(131073), (abort.mock.contexts[0] as AbortController).signal)).rejects.toThrow();
  } finally { sock.destroy(); vi.restoreAllMocks(); }
});
it("D3-18 大檔傳送期間另一份報表一秒內讀到小檔", async () => {
  const other = server.register("");
  const large = get("plain", other);
  await vi.waitFor(() => expect((server as any).buckets.has(other)).toBe(true), { interval: 1 });
  const start = performance.now();
  await get("tiny");
  expect(performance.now() - start).toBeLessThanOrEqual(1000);
  await large;
});
