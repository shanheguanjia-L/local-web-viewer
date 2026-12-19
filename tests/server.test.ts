import { createRequire } from "node:module";
import { setLanguage } from "../src/i18n";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { connect } from "node:net";
import { LocalFileServer } from "../src/server";

vi.stubGlobal("window", { require: createRequire(import.meta.url), setTimeout, clearTimeout });


let dir = "", srv: LocalFileServer, tok = "", rootTok = "", allowExt = false;

function get(path: string, opts: { host?: string; method?: string; origin?: string; tok?: string } = {}): Promise<{ status: number; headers: Record<string, any>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: srv.port, path, method: opts.method ?? "GET",
      headers: { Host: opts.host ?? `${opts.tok ?? tok}.localhost:${srv.port}`, ...(opts.origin ? { Origin: opts.origin } : {}) } }, (res) => {
      const chunks: Buffer[] = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject); req.end();
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "lwv-"));
  mkdirSync(join(dir, "報表", "img"), { recursive: true });
  mkdirSync(join(dir, ".obsidian"));
  writeFileSync(join(dir, "報表", "a b.html"), "<html><head></head><body>中文</body></html>");
  writeFileSync(join(dir, "報表", "style.css"), "p{}");
  writeFileSync(join(dir, "報表", "x.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><script>fetch("http://evil.example/")</script></svg>');
  writeFileSync(join(dir, "報表", "筆記.md"), "秘密");
  writeFileSync(join(dir, "外面.css"), "x{}");
  writeFileSync(join(dir, ".obsidian", "app.json"), "{}");
  mkdirSync(join(dir, "外部"));
  writeFileSync(join(dir, "外部", "秘密.json"), "{\"secret\":1}");
  symlinkSync(join(dir, "外部"), join(dir, "報表", "捷徑"));
  srv = new LocalFileServer(dir, () => allowExt);
  await srv.start();
  tok = srv.register("報表");
  rootTok = srv.register("");
});
afterAll(() => { srv.close(); rmSync(dir, { recursive: true, force: true }); });

describe("LocalFileServer", () => {
  it("只聽 127.0.0.1 的隨機埠", () => { expect(srv.port).toBeGreaterThan(0); });

  it("HTML：插入小程式、沒標編碼的 UTF-8 補上 charset、不快取、不送來源", async () => {
    const r = await get(`/${encodeURIComponent("報表")}/a%20b.html`);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["referrer-policy"]).toBe("no-referrer");
    expect(r.headers["access-control-allow-origin"]).toBe("null");
    expect(r.body.toString()).toMatch(/^<meta http-equiv="x-dns-prefetch-control" content="off" \/><script>.*RTCPeerConnection.*<\/script><script>.*<\/script><html><head><\/head>/);
    expect(r.body.toString()).toContain("中文");
  });

  it("同資料夾的 css 給；筆記、範圍外、隱藏檔、錯的通行碼都 404", async () => {
    expect((await get(`/${encodeURIComponent("報表")}/style.css`)).status).toBe(200);
    expect((await get(`/${encodeURIComponent("報表")}/${encodeURIComponent("筆記.md")}`)).status).toBe(404);
    expect((await get(`/${encodeURIComponent("外面")}.css`)).status).toBe(404);
    expect((await get(`/.obsidian/app.json`, { tok: rootTok })).status).toBe(404);
    expect((await get(`/${encodeURIComponent("報表")}/../${encodeURIComponent("外面")}.css`)).status).toBe(404);
    expect((await get(`/${encodeURIComponent("報表")}/style.css`, { tok: "f".repeat(36) })).status).toBe(404);
    expect((await get(`/${encodeURIComponent("報表")}/nope.css`)).status).toBe(404);
    expect((await get(`/${encodeURIComponent("報表")}/img`)).status).toBe(404);
  });

  it("HTML 附報表頁的瀏覽器規則：預設不准連外、表單只能送回本機；設定打開才可連外", async () => {
    const u = `/${encodeURIComponent("報表")}/a%20b.html`;
    const O = `http://${tok}.localhost:${srv.port}`;
    let csp = (await get(u)).headers["content-security-policy"] as string;
    expect(csp).toContain(`default-src ${O} data: blob:`);
    expect(csp).toContain(`form-action ${O}`);
    expect(csp).not.toContain("https:");
    allowExt = true;
    csp = (await get(u)).headers["content-security-policy"] as string;
    expect(csp).toContain("https:");
    allowExt = false;
  });

  it("SVG、css、json 等所有檔案都附同一套瀏覽器規則（SVG 被當成頁面打開時也不能連外），並關掉網域名稱預先查詢", async () => {
    const O = `http://${tok}.localhost:${srv.port}`;
    for (const f of ["x.svg", "style.css", "a%20b.html"]) {
      const r = await get(`/${encodeURIComponent("報表")}/${f}`);
      expect(r.status).toBe(200);
      expect(r.headers["content-security-policy"]).toContain(`default-src ${O} data: blob:`);
      expect(r.headers["x-dns-prefetch-control"]).toBe("off");
    }
  });

  it("檔案在、但讀不出來（例如是資料夾或沒權限）→ 說明是「讀取失敗」，不是「不支援」", async () => {
    mkdirSync(join(dir, "報表", "假檔.html"));
    const path = `/${encodeURIComponent("報表")}/${encodeURIComponent("假檔")}.html`;
    expect((await get(path)).body.toString()).toContain("could not be read");
    setLanguage("zh-TW");
    const r = await get(path);
    setLanguage("en");
    expect(r.status).toBe(404);
    expect(r.body.toString()).toContain("讀不出來");
  });

  it("外框頁：放隔離框載入同一個檔、帶版本與捲動參數，只准內嵌本機", async () => {
    const r = await get(`/.lwv-wrap/${encodeURIComponent("報表")}/a%20b.html?lwv=3&lwvy=50`);
    expect(r.status).toBe(200);
    const O = `http://${tok}.localhost:${srv.port}`;
    expect(r.headers["content-security-policy"]).toContain(`frame-src ${O}`);
    const amp = "\\u0026"; // 外框裡的 & 會被跳脫成 &
    expect(r.body.toString()).toContain(`f.src="${O}/${encodeURIComponent("報表")}/a%20b.html?lwv=3${amp}lwvy=50"`);
    expect((await get(`/.lwv-wrap/${encodeURIComponent("報表")}/${encodeURIComponent("筆記.md")}`)).status).toBe(404);
    expect((await get(`/.lwv-wrap/${encodeURIComponent("外面")}.css`)).status).toBe(404);
  });

  it("範圍內的捷徑名字像網頁檔、實際指到筆記或隱藏檔 → 不給", async () => {
    symlinkSync(join(dir, "報表", "筆記.md"), join(dir, "報表", "假.json"));
    expect((await get(`/${encodeURIComponent("報表")}/${encodeURIComponent("假")}.json`)).status).toBe(404);
  });

  it("資料夾裡的捷徑指到範圍外 → 不給", async () => {
    expect((await get(`/${encodeURIComponent("報表")}/${encodeURIComponent("捷徑")}/${encodeURIComponent("秘密.json")}`)).status).toBe(404);
  });

  it("Host 不對 403、非 GET/HEAD 405", async () => {
    expect((await get(`/x.css`, { host: "evil.example" })).status).toBe(403);
    expect((await get(`/x.css`, { host: `localhost:${srv.port}` })).status).toBe(403);
    expect((await get(`/x.css`, { host: `127.0.0.1:${srv.port}` })).status).toBe(403);
    expect((await get(`/x.css`, { host: `${tok}.localhost:1` })).status).toBe(403);
    expect((await get(`/${encodeURIComponent("報表")}/style.css`, { method: "POST" })).status).toBe(405);
  });

  it("HEAD 只回標頭", async () => {
    const r = await get(`/${encodeURIComponent("報表")}/style.css`, { method: "HEAD" });
    expect(r.status).toBe(200);
    expect(r.body.length).toBe(0);
  });

  it("撤銷通行碼後就讀不到", async () => {
    const t = srv.register("報表");
    expect((await get(`/${encodeURIComponent("報表")}/style.css`, { tok: t })).status).toBe(200);
    srv.unregister(t);
    expect((await get(`/${encodeURIComponent("報表")}/style.css`, { tok: t })).status).toBe(404);
  });
  it("限流：超過額度的請求排隊放慢（第 17 輪後實測：報表不停載入圖片，5 秒用光整台電腦的連線埠）", async () => {
    const s2 = new LocalFileServer(dir, () => false, { burst: 20, perSecond: 50 });
    await s2.start();
    const t = s2.register("報表");
    const one = () => new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: s2.port, path: `/${encodeURIComponent("報表")}/style.css`, agent: false,
        headers: { Host: `${t}.localhost:${s2.port}` } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)); });
      req.on("error", reject); req.end();
    });
    const t0 = Date.now();
    const codes = await Promise.all(Array.from({ length: 20 }, one));
    const burstMs = Date.now() - t0;
    expect(codes.every((c) => c === 200)).toBe(true);
    expect(burstMs).toBeLessThan(400); // 額度內不放慢
    const t1 = Date.now();
    const codes2 = await Promise.all(Array.from({ length: 25 }, one));
    expect(codes2.every((c) => c === 200)).toBe(true); // 放慢但不丟
    expect(Date.now() - t1).toBeGreaterThanOrEqual(400); // 25 個 ÷ 每秒 50 個 ≈ 0.5 秒
    s2.close();
  });
  it("對方先斷線 → 伺服器回重設（RST），不讓對方的連線埠卡 30 秒（實測：報表送出就取消，2 秒用掉 5000 個埠）", async () => {
    const r = await new Promise<string>((resolve) => {
      const c = connect(srv.port, "127.0.0.1", () => {
        c.write(`GET /${encodeURIComponent("報表")}/style.css HTTP/1.1\r\nHost: ${tok}.localhost:${srv.port}\r\n\r\n`);
        c.once("data", () => c.end()); // 收到回應後自己先斷線（像瀏覽器取消請求）
      });
      c.on("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? "error"));
      c.on("close", () => resolve("close"));
    });
    expect(r).toBe("ECONNRESET");
  });
  it("限流：排隊中就被取消的請求要退回額度，不能讓之後的正常請求一直等（實測：取消洪水後正常報表打不開）", async () => {
    const s2 = new LocalFileServer(dir, () => false, { burst: 5, perSecond: 10 });
    await s2.start();
    const t = s2.register("報表");
    const path = `/${encodeURIComponent("報表")}/style.css`;
    // 送 60 個馬上取消的請求（不退額度的話要欠 5.5 秒）
    await Promise.all(Array.from({ length: 60 }, () => new Promise<void>((resolve) => {
      const c = connect(s2.port, "127.0.0.1", () => {
        c.write(`GET ${path} HTTP/1.1\r\nHost: ${t}.localhost:${s2.port}\r\n\r\n`);
        setTimeout(() => c.destroy(), 5);
      });
      c.on("error", () => {}); c.on("close", () => resolve());
    })));
    await new Promise((r) => setTimeout(r, 300));
    const t0 = Date.now();
    const code = await new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: s2.port, path, agent: false, headers: { Host: `${t}.localhost:${s2.port}` } },
        (res) => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)); });
      req.on("error", reject); req.end();
    });
    expect(code).toBe(200);
    expect(Date.now() - t0).toBeLessThan(1500);
    s2.close();
  });
  it("限流：每份報表各自計算；通行碼不對的請求不算（第 18 輪：一份報表狂載，別的報表白屏 40 秒）", async () => {
    const s2 = new LocalFileServer(dir, () => false, { burst: 3, perSecond: 5 });
    await s2.start();
    const a = s2.register("報表"), b = s2.register("報表");
    const path = `/${encodeURIComponent("報表")}/style.css`;
    const one = (host: string) => new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: s2.port, path, agent: false, headers: { Host: host } },
        (res) => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)); });
      req.on("error", reject); req.end();
    });
    // a 用光額度、還欠著（不等它們回來）
    const pending = Array.from({ length: 6 }, () => one(`${a}.localhost:${s2.port}`));
    // 通行碼不對的 30 個：直接 403、不排隊
    const t0 = Date.now();
    const bad = await Promise.all(Array.from({ length: 30 }, () => one(`ffff.localhost:${s2.port}`)));
    expect(bad.every((c) => c === 403 || c === 404)).toBe(true);
    // b 不受 a 影響，馬上拿到
    expect(await one(`${b}.localhost:${s2.port}`)).toBe(200);
    expect(Date.now() - t0).toBeLessThan(400);
    // 欠額有上限：a 再送一大批，超過上限的直接拒絕（503），不會越等越久
    const more = await Promise.all(Array.from({ length: 20 }, () => one(`${a}.localhost:${s2.port}`)));
    expect(more.filter((c) => c === 503).length).toBeGreaterThan(0);
    await Promise.all(pending);
    s2.close();
  });
  it("網址太長（標頭超過 16KB）由伺服器斷線時也回重設，不留 TIME_WAIT（第 19 輪必修）", async () => {
    const r = await new Promise<string>((resolve) => {
      const c = connect(srv.port, "127.0.0.1", () => {
        c.write(`GET /x.png?${"a".repeat(20000)} HTTP/1.1\r\nHost: ${tok}.localhost:${srv.port}\r\n\r\n`);
      });
      c.on("data", () => {});
      c.on("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? "error"));
      c.on("close", () => resolve("close"));
    });
    expect(r).toBe("ECONNRESET");
  });
});
