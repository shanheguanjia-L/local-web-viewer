import { ui } from "./i18n";
// 純邏輯：不依賴 Obsidian，方便單元測試。

/** 本外掛接手的副檔名（小寫、不含點）。 */
export const WEB_EXTENSIONS = ["html", "htm", "xhtml"] as const;

/**
 * iframe 隔離框的權限。
 * 刻意「不給」allow-same-origin：沒有它，頁面裡的程式被當成陌生來源，
 * 讀不到 Obsidian（parent.app）、讀不到 Node（require），無法直接呼叫筆記庫 API。
 * 也不給 allow-top-navigation：頁面不能把整個 Obsidian 導走。
 */
export const SANDBOX_FLAGS = [
  "allow-scripts",
  "allow-forms",
].join(" ");
// 不給 allow-downloads：頁面不經點擊就能跳出存檔視窗（獨立驗收第 2 輪實測）。
// 刻意不給 allow-popups：有了它，頁面一打開就能 window.open('obsidian://…') 讓 Obsidian 改寫筆記（獨立驗收實測）。
// 外部連結改由頁面通知外掛，外掛檢查網址與使用者是否剛點過，再用系統瀏覽器開（見 externalUrlOrNull）。

/** 允許交給系統瀏覽器的網址：只限 http、https、mailto。其他（obsidian:、javascript:、file:、data:…）回 null。 */
export function externalUrlOrNull(raw: unknown): string | null {
  if (typeof raw !== "string" || raw === "" || raw !== raw.trim()) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:" && u.protocol !== "mailto:") return null;
  return u.href;
}

/** 頁面可能依賴的同資料夾資源；它們被改時也要重載。 */
const RESOURCE_EXTENSIONS = new Set([
  "css", "js", "mjs", "json",
  "png", "jpg", "jpeg", "gif", "svg", "webp", "avif", "ico",
  "woff", "woff2", "ttf", "otf",
]);

function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

function extOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i + 1).toLowerCase();
}

/**
 * 庫裡某個檔案被修改時，正在顯示 viewPath 的分頁要不要重載。
 * 規則：同一個檔 → 要；同資料夾（含子資料夾）的網頁資源 → 要；其他 → 不要。
 */
export function shouldReload(event: "modify", viewPath: string | null, changedPath: string): boolean {
  if (event !== "modify" || !viewPath) return false;
  if (changedPath === viewPath) return true;
  if (!RESOURCE_EXTENSIONS.has(extOf(changedPath))) return false;
  const dir = dirOf(viewPath);
  return dir === "" ? true : changedPath.startsWith(dir + "/");
}

export interface Debouncer {
  run(fn: () => void): void;
  cancel(): void;
}

/**
 * 連續觸發時只執行最後一次（ms 毫秒內沒有新觸發才執行）；
 * 給了 maxWait 時，就算一直有新觸發，距第一次觸發滿 maxWait 毫秒也一定執行一次。
 */
export function createDebouncer(ms: number, maxWait?: number): Debouncer {
  let timer: number | null = null;
  let firstAt: number | null = null;
  const clear = () => { if (timer !== null) window.clearTimeout(timer); timer = null; };
  return {
    run(fn) {
      const now = Date.now();
      if (firstAt === null) firstAt = now;
      clear();
      const wait = maxWait === undefined ? ms : Math.max(0, Math.min(ms, firstAt + maxWait - now));
      timer = window.setTimeout(() => { timer = null; firstAt = null; fn(); }, wait);
    },
    cancel() { clear(); firstAt = null; },
  };
}

/** 在網址加上 lwv=版本 參數，讓重載一定拿到新內容；# 錨點保留在最後。 */
export function withCacheBuster(url: string, version: number): string {
  const hashAt = url.indexOf("#");
  const base = hashAt < 0 ? url : url.slice(0, hashAt);
  const hash = hashAt < 0 ? "" : url.slice(hashAt);
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}lwv=${version}${hash}`;
}

/** 庫內相對路徑是否安全（沒有空段、. 或 ..）。 */
function safeRel(rel: string): boolean {
  const parts = rel.split("/");
  return parts.length > 0 && parts.every((p) => p !== "" && p !== "." && p !== "..");
}

/**
 * 報表裡的 obsidian:// 連結：只接受「開啟本庫的某個檔案」。
 * - obsidian://open?path=<絕對路徑>（須在庫資料夾裡）→ { path: 庫內路徑 }
 * - obsidian://open?vault=<本庫名>&file=<庫內路徑或連結文字> → { linktext }
 * 其他動作（new、daily、search、外掛自訂的動作…）可能改動筆記，一律回 null。
 */
export function obsidianOpenTarget(
  raw: unknown, vaultName: string, basePath: string,
): { path: string } | { linktext: string } | null {
  if (typeof raw !== "string") return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "obsidian:") return null;
  if ((u.hostname || u.pathname.replace(/^\/+/, "")) !== "open") return null;
  let q: URLSearchParams;
  try { q = new URLSearchParams(u.search); decodeURIComponent(u.search); } catch { return null; }
  const p = q.get("path");
  if (p !== null) {
    const base = basePath.replace(/\/+$/, "") + "/";
    if (!p.startsWith(base)) return null;
    const rel = p.slice(base.length);
    return safeRel(rel) ? { path: rel } : null;
  }
  const file = q.get("file");
  if (file === null || q.get("vault") !== vaultName) return null;
  return safeRel(file) ? { linktext: file } : null;
}

/** 本機伺服器上的網址 → 庫內路徑（只認這個分頁自己的來源；外框路徑與壞編碼回 null）。 */
export function servedUrlToVaultPath(raw: string, origin: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.origin !== origin) return null;
  try {
    const parts = u.pathname.split("/").slice(1).map(decodeURIComponent);
    if (parts[0]?.startsWith(".")) return null;
    const rel = parts.join("/");
    return rel && safeRel(rel) ? rel : null;
  } catch { return null; }
}

/** 頁面要下載時給的檔名 → 安全的檔名（只留最後一段、去掉控制字元與開頭的點）。 */
export function safeDownloadName(name: string, url: string): string {
  const clean = (s: string) => s.split(/[\\/]/).pop()!.replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "").replace(/^\.+/, "").trim().slice(0, 150);
  let n = clean(name);
  if (!n && /^https?:/i.test(url)) {
    try { n = clean(decodeURIComponent(new URL(url).pathname)); } catch { n = ""; }
  }
  return n || ui.fallbackName;
}
