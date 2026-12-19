/**
 * 報表頁的「本機儲存」（localStorage）：隔離框裡瀏覽器原本的不能用，
 * 改由外掛替每個網頁檔記一份，存在庫外面（~/.local-web-viewer/），不會跟著庫被 git 同步。
 * 一頁最多 512KB；同一個資料夾的頁合計最多 2MB（超過丟掉同資料夾最久沒寫的頁）；全部最多 20MB（超過就不收新的）。
 * 只在同資料夾裡互相擠：別的資料夾的頁灌資料，擠不掉這個資料夾存的進度（第 10 輪）。
 */
import { movedPath } from "./crashguard";

const PER_PAGE = 512 * 1024;
const FOLDER = 2 * 1024 * 1024;
const TOTAL = 20 * 1024 * 1024;
const folderOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

type Entry = { data: string; at: number };
let file = "";
let pages: Record<string, Entry> = {};
let timer: number | null = null;

export function initPageStore(vaultId: string, dir?: string): void {
  const fs = require("fs") as typeof import("fs");
  const path = require("path") as typeof import("path");
  const os = require("os") as typeof import("os");
  const crypto = require("crypto") as typeof import("crypto");
  const h = crypto.createHash("sha1").update(vaultId).digest("hex").slice(0, 16);
  const base = dir ?? path.join(os.homedir(), ".local-web-viewer");
  file = path.join(base, `storage-${h}.json`);
  pages = {};
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (raw && typeof raw === "object") {
      for (const [k, v] of Object.entries(raw as Record<string, Entry>)) {
        if (v && typeof v.data === "string" && typeof v.at === "number" && toObject(v.data)) pages[k] = v;
      }
    }
  } catch { /* 沒有檔或壞了：當成空的 */ }
}

/** 字串化的 {key:value}（值都是字串）才算合格。 */
export function toObject(s: string): Record<string, string> | null {
  try {
    const o: unknown = JSON.parse(s);
    if (!o || typeof o !== "object" || Array.isArray(o)) return null;
    for (const v of Object.values(o as Record<string, unknown>)) if (typeof v !== "string") return null;
    return o as Record<string, string>;
  } catch { return null; }
}

/** 給伺服器用：這一頁存過的資料（JSON 字串）；沒有就 null。 */
export function pageData(p: string): string | null {
  return pages[p]?.data ?? null;
}

/** 頁面寫入；不合格或太大就不收，回傳 false。 */
export function savePageData(p: string, data: string): boolean {
  if (!file || data.length > PER_PAGE || !toObject(data)) return false;
  if (data === "{}") { delete pages[p]; if (!timer) timer = window.setTimeout(flushPageStore, 1000); return true; }
  const prev = pages[p];
  pages[p] = { data, at: Date.now() };
  const dir = folderOf(p);
  const same = Object.entries(pages).filter(([k]) => folderOf(k) === dir);
  let inDir = same.reduce((n, [, e]) => n + e.data.length, 0);
  for (const [k] of same.sort((a, b) => a[1].at - b[1].at)) {
    if (inDir <= FOLDER) break;
    if (k === p) continue;
    inDir -= pages[k].data.length; delete pages[k];
  }
  const total = Object.values(pages).reduce((n, e) => n + e.data.length, 0);
  if (inDir > FOLDER || total > TOTAL) { if (prev) pages[p] = prev; else delete pages[p]; return false; }
  if (!timer) timer = window.setTimeout(flushPageStore, 1000);
  return true;
}

export function flushPageStore(): void {
  if (timer) { window.clearTimeout(timer); timer = null; }
  if (!file) return;
  const fs = require("fs") as typeof import("fs");
  const path = require("path") as typeof import("path");
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + ".tmp", JSON.stringify(pages));
    fs.renameSync(file + ".tmp", file);
  } catch { /* 寫不進去：這次就只留在記憶體 */ }
}

/** 給伺服器插進頁面的開頭：<script>window.__lwvLS={…}</script>；只用 ASCII、沒有 < 與 &。 */
export function pageDataScript(p: string): string {
  const d = pageData(p);
  if (!d) return "";
  const js = d.replace(/[^\x20-\x7e]|[<>&]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  return `<script>window.__lwvLS=${js}</script>`;
}

/** 檔案或資料夾改名：存的資料跟著搬。 */
export function renamePages(oldP: string, newP: string): void {
  let changed = false;
  const np: Record<string, Entry> = {};
  for (const [k, e] of Object.entries(pages)) { const m = movedPath(k, oldP, newP); if (m !== null) changed = true; np[m ?? k] = e; }
  if (!changed) return;
  pages = np;
  if (!timer) timer = window.setTimeout(flushPageStore, 1000);
}
