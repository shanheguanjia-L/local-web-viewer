import { desktopModule } from "./desktop";
import { ui } from "./i18n";
// 本機小伺服器（只在桌面版用）：讓分頁裡的 HTML 能載入同資料夾的 css／圖片／js。
// 安全設計：
// - 只聽 127.0.0.1；每個分頁一組隨機通行碼，放在網域名稱裡（<通行碼>.localhost），Host 不對就拒絕
// - 只供「該 HTML 所在資料夾」裡的網頁資源（見 serve-rules），不供筆記與隱藏檔；捷徑以真實路徑再檢查一次
// - 限流：每份報表每秒約 80 個請求（先給 300 個額度），超過就排隊放慢、不丟
//   （實測：報表不停載入「不是圖片的圖片」，瀏覽器每個請求都開新連線又馬上丟掉，5 秒內用光整台 Mac 的連線埠，
//   其他程式也連不上網路；放慢回應後，瀏覽器同時最多只開 6 條連線，新連線的速度就被壓住）
// - 每個 HTML 都由「外框頁」載入，並附瀏覽器規則（CSP）：報表框只能留在本機、表單只能送回本機、預設不准連外
type Socket = import("net").Socket;
type IncomingMessage = import("http").IncomingMessage;
type ServerResponse = import("http").ServerResponse;
type Server = import("http").Server;
import {
  resolveServedPath, contentTypeFor, snippetParts, scanCharset, pageSnippet, HEAD_PREFIX, RTC_OFF,
  WRAP_PREFIX, originFor, tokenFromHost, cspForPage, cspForWrapper, wrapperHtml,
} from "./serve-rules";
import { pageDataScript } from "./pagestore";
import { heldReason } from "./crashguard";

// 只插入內建的本地化說明，不含使用者提供的檔名、網址或錯誤字串。
function messagePage(text: string): string {
  return '<!doctype html><meta charset="utf-8"><body style="font:14px sans-serif;margin:2em;line-height:1.6">' + text + '</body>';
}

export class LocalFileServer {
  private server: Server | null = null;
  private readonly snippet = pageSnippet();
  private scopes = new Map<string, string>(); // 通行碼 → 可讀資料夾
  port = 0;

  // 每份報表（通行碼）各自一份額度：一份報表狂載，不拖慢別的報表（第 18 輪：共用一份時別的報表白屏 40 秒）
  private buckets = new Map<string, { n: number; at: number }>();
  private readonly burst: number;
  private readonly perSecond: number;

  /** allowExternal：是否允許報表頁連外（讀設定，每次回應時取最新值）。limit：限流額度（測試用）。 */
  constructor(
    private basePath: string,
    private allowExternal: () => boolean = () => false,
    limit: { burst?: number; perSecond?: number } = {},
  ) {
    this.burst = limit.burst ?? 300;
    this.perSecond = limit.perSecond ?? 80;
  }

  /** 這份報表的這個請求要等幾毫秒（額度用完就排隊；最多欠 1 秒份，再多就直接拒絕，不讓等待越拖越久）。-1＝拒絕。 */
  private waitMs(token: string): number {
    const now = Date.now();
    let b = this.buckets.get(token);
    if (!b) { b = { n: this.burst, at: now }; this.buckets.set(token, b); }
    b.n = Math.min(this.burst, b.n + ((now - b.at) * this.perSecond) / 1000);
    b.at = now;
    if (b.n - 1 < -this.perSecond) return -1;
    b.n -= 1;
    return b.n >= 0 ? 0 : (-b.n * 1000) / this.perSecond;
  }

  private refund(token: string): void {
    const b = this.buckets.get(token);
    if (b) b.n = Math.min(this.burst, b.n + 1);
  }

  async start(): Promise<void> {
    if (this.server) return;
    const http = desktopModule("http");
    const server = http.createServer((req, res) => {
      const run = () => { if (!res.destroyed) this.handle(req, res).catch(() => { if (!res.destroyed) this.fail(res, 500); }); };
      // 通行碼不對的請求不算額度（直接回 403，不排隊）
      const token = tokenFromHost(req.headers.host, this.port);
      if (token === null || !this.scopes.has(token)) { run(); return; }
      const ms = this.waitMs(token);
      if (ms < 0) { this.fail(res, 503); return; }
      if (ms === 0) { run(); return; }
      // 排隊中對方就斷線：退回額度（不然「送出就取消」的洪水會讓欠額越積越多，正常報表跟著一直等）
      let started = false;
      const timer = window.setTimeout(() => { started = true; run(); }, ms);
      res.once("close", () => {
        if (started) return;
        window.clearTimeout(timer);
        this.refund(token);
      });
    });
    // 對方（瀏覽器）先斷線時回「重設」：先斷線的一方要把連線埠保留 30 秒，回重設就不用。
    // 實測：報表用程式送出請求後馬上取消，瀏覽器每次都開新連線再斷掉，2 秒用掉 5000 個埠，限流也擋不住（取消不等伺服器）
    const reset = (sock: Socket) => {
      try { sock.resetAndDestroy?.() ?? sock.destroy(); } catch { sock.destroy(); }
    };
    server.on("connection", (sock) => {
      sock.prependListener("end", () => reset(sock));
    });
    // 請求壞掉（例如網址太長、標頭超過 16KB）時 Node 預設回 431 再由伺服器先斷線，那條連線一樣要卡 30 秒；
    // 改成直接回重設（第 19 輪：超長網址 1.2 秒卡住 4000 個）
    server.on("clientError", (_e: Error, sock: Socket) => reset(sock));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    this.port = typeof addr === "object" && addr ? addr.port : 0;
    this.server = server;
  }

  /** 為某個資料夾發一組通行碼（36 位十六進位，當作子網域）。 */
  register(scopeDir: string): string {
    const crypto = desktopModule("crypto");
    const token = crypto.randomBytes(18).toString("hex");
    this.scopes.set(token, scopeDir);
    return token;
  }

  unregister(token: string): void { this.scopes.delete(token); this.buckets.delete(token); }

  close(): void {
    this.scopes.clear();
    this.server?.close();
    this.server?.closeAllConnections?.();
    this.server = null;
  }

  private fail(res: ServerResponse, code: number, readFailed = false): void {
    if (res.headersSent) { res.destroy(); return; }
    const body = code === 404 ? messagePage(readFailed ? ui.unreadable : ui.unavailable) : ui.error;
    res.writeHead(code, {
      "Content-Type": code === 404 ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    });
    res.end(body);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const token = tokenFromHost(req.headers.host, this.port);
    if (token === null) return this.fail(res, 403);
    if (req.method !== "GET" && req.method !== "HEAD") return this.fail(res, 405);
    const scope = this.scopes.get(token);
    if (scope === undefined) return this.fail(res, 404);
    const [rawPath, query = ""] = (req.url ?? "/").split("#")[0].split("?");
    const origin = originFor(this.port, token);

    // 外框頁：/.lwv-wrap/<檔案路徑>?lwv=…&lwvy=… → 裡面那層載入 /<檔案路徑>?同樣參數
    if (rawPath.startsWith(WRAP_PREFIX + "/")) {
      const inner = rawPath.slice(WRAP_PREFIX.length);
      if (resolveServedPath(scope, inner) === null) return this.fail(res, 404);
      const safeQuery = query.replace(/[^A-Za-z0-9=&_.-]/g, "");
      const body = Buffer.from(wrapperHtml(`${origin}${inner}${safeQuery ? "?" + safeQuery : ""}`), "utf8");
      return this.send(req, res, body, "text/html; charset=utf-8", cspForWrapper(origin));
    }

    const rel = resolveServedPath(scope, rawPath);
    if (rel === null) return this.fail(res, 404);
    const fs = desktopModule("fs");
    const path = desktopModule("path");
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    const { signal } = abort;
    let body: Buffer;
    try {
      // 捷徑（symlink）：真實路徑也要在範圍資料夾裡，而且真實檔名也要是允許的網頁資源、不能是隱藏檔
      const realScope = await fs.promises.realpath(path.join(this.basePath, ...scope.split("/").filter(Boolean)));
      const real = await fs.promises.realpath(path.join(this.basePath, ...rel.split("/")));
      if (!real.startsWith(realScope + path.sep)) return this.fail(res, 404);
      const realRel = "/" + path.relative(realScope, real).split(path.sep).map(encodeURIComponent).join("/");
      if (resolveServedPath("", realRel) === null) return this.fail(res, 404);
      const st = await fs.promises.stat(real);
      if (!st.isFile()) return this.fail(res, 404, true);
      body = await fs.promises.readFile(real, { signal });
    } catch (e) {
      if (signal.aborted) return;
      const code = (e as NodeJS.ErrnoException)?.code;
      return this.fail(res, 404, code !== undefined && code !== "ENOENT" && code !== "ENOTDIR");
    }
    let type = contentTypeFor(rel);
    const allowExt = this.allowExternal();
    if (type.startsWith("text/html") || type.startsWith("application/xhtml")) {
      // 被停止（擋著）的頁：別頁用程式換過來、或放進子框，也不顯示（第 12 輪：同資料夾別頁 location.href 換到它就直接顯示了）
      if (req.headers["sec-fetch-mode"] === "navigate" && heldReason(rel)) {
        const msg = Buffer.from(messagePage(ui.heldPage), "utf8");
        return this.send(req, res, msg, "text/html; charset=utf-8", cspForPage(origin, false));
      }
      const cs = await scanCharset(body, signal); // 要在插入小程式之前判斷（判斷的是原檔）
      if (cs) type += `; charset=${cs}`;
      const xhtml = type.startsWith("application/xhtml");
      // 存的資料只附在「把這頁當頁面打開」的回應裡；別頁用 fetch 抓這個檔拿不到（第 9 輪：a.html 用 fetch 讀到 b.html 存的資料）
      const parts = snippetParts(body, HEAD_PREFIX + (allowExt ? "" : RTC_OFF) + (req.headers["sec-fetch-mode"] === "navigate" ? pageDataScript(rel) : "") + this.snippet, !xhtml);
      return this.send(req, res, parts, type, cspForPage(origin, allowExt));
    }
    // 每個檔案都附同一套規則：SVG 等也能被當成頁面打開、執行程式（第 3 輪驗收實測）
    this.send(req, res, body, type, cspForPage(origin, allowExt));
  }

  private send(req: IncomingMessage, res: ServerResponse, body: Buffer | Buffer[], type: string, csp: string | null): void {
    if (res.destroyed) return;
    const parts = Array.isArray(body) ? body : [body];
    const headers: Record<string, string | number> = {
      "Content-Type": type,
      "Content-Length": parts.reduce((sum, part) => sum + part.length, 0),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      // 不把含通行碼的網址當來源資訊送給外部網站
      "Referrer-Policy": "no-referrer",
      // 不替頁面裡的網域名稱預先查詢 DNS（可被用來把資料夾在網域名稱裡帶出去）
      "X-DNS-Prefetch-Control": "off",
      // 只允許「隔離框裡的頁面」（來源為 null）讀；一般網頁讀不到內容
      "Access-Control-Allow-Origin": "null",
    };
    if (csp) headers["Content-Security-Policy"] = csp;
    res.writeHead(200, headers);
    if (req.method !== "HEAD") for (const part of parts) if (part.length) res.write(part);
    res.end();
  }
}
