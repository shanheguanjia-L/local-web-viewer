import { desktopModule as node } from "./desktop";
/**
 * 「重開又當掉」防護（第 7 輪驗收後加，第 8 輪改成會留著）。
 *
 * 實測：頁面狂送訊息能讓 Obsidian 整個當掉——不只本外掛，一般筆記裡用 <iframe> 內嵌的網頁也一樣（Electron 本身的弱點），
 * 外掛只能減輕、擋不完全。當掉之後 Obsidian 重開會自動恢復原本開著的分頁，那頁又會再把它弄當。
 *
 * 做法：紀錄檔放在家目錄的 .local-web-viewer/（不在庫裡，不會被 git 同步；系統暫存資料夾重開機或放久會被清掉，所以不放那裡）：
 *  - open：目前開著的網頁檔；正常關閉時清空。
 *  - held：要先擋著、不自動顯示的網頁檔（上次不正常關閉時開著的、被判定濫用而停止的）。
 *    一直留著，直到你在那一頁按「重新整理」為止（重開 Obsidian、旁邊檔案更新都不會解除）。
 */
export type HoldReason = "crash" | "abuse";

let recordFile: string | null = null;
/** 每個分頁（owner）現在開著哪個檔：用分頁當鍵，改名、重畫都不會算錯（第 10 輪：用路徑計數會留下關掉的頁）。 */
const openBy = new Map<object, string>();
let held = new Map<string, HoldReason>();
const MAX_HELD = 200;

function write(): void {
  if (!recordFile) return;
  try {
    node("fs").mkdirSync(node("path").dirname(recordFile), { recursive: true });
    node("fs").writeFileSync(recordFile, JSON.stringify({ open: [...new Set(openBy.values())], held: Object.fromEntries(held) }));
  } catch { /* 寫不了就算了 */ }
}

/** 外掛啟動時呼叫一次（要在註冊分頁之前）。vaultId：庫的完整路徑；dir 只給測試用。 */
export function initCrashGuard(vaultId: string, dir?: string): void {
  held = new Map();
  try {
    const fs = node("fs"), os = node("os"), path = node("path"), crypto = node("crypto");
    if (!fs || !os) return;
    const id = crypto.createHash("sha1").update(vaultId).digest("hex").slice(0, 16);
    recordFile = path.join(dir ?? path.join(os.homedir(), ".local-web-viewer"), `open-${id}.json`);
    if (fs.existsSync(recordFile)) {
      const rec = JSON.parse(fs.readFileSync(recordFile, "utf8")) as { open?: unknown; held?: unknown } | null;
      const open: unknown[] = Array.isArray(rec) ? rec : Array.isArray(rec?.open) ? rec.open : [];
      if (rec && rec.held && typeof rec.held === "object" && !Array.isArray(rec.held)) {
        for (const [p, r] of Object.entries(rec.held as Record<string, unknown>)) if (r === "crash" || r === "abuse") held.set(p, r);
      }
      for (const p of open) if (typeof p === "string" && !held.has(p)) held.set(p, "crash");
    }
  } catch { held = new Map(); }
  openBy.clear();
  write();
}

/** 這頁要先擋著嗎？回傳原因；不用擋回 null。 */
export function heldReason(filePath: string): HoldReason | null {
  return held.get(filePath) ?? null;
}

/** 被判定濫用而停止：記下來，重開 Obsidian 後也不自動顯示。 */
export function hold(filePath: string, reason: HoldReason): void {
  held.delete(filePath);
  held.set(filePath, reason);
  while (held.size > MAX_HELD) held.delete(held.keys().next().value as string);
  write();
}

/** 你在那一頁按了「重新整理」：解除。 */
export function release(filePath: string): void {
  if (held.delete(filePath)) write();
}

export function markOpen(owner: object, filePath: string): void {
  openBy.set(owner, filePath);
  write();
}

export function markClosed(owner: object): void {
  if (openBy.delete(owner)) write();
}

/** 正常關閉（關視窗、重新載入、停用外掛）：清空「開著的」；要擋著的照留。 */
export function markCleanExit(): void {
  openBy.clear();
  write();
}

/** 檔案或資料夾改名：路徑 oldP（或它底下）改成 newP 開頭；不相干回 null。 */
export function movedPath(key: string, oldP: string, newP: string): string | null {
  if (key === oldP) return newP;
  if (key.startsWith(oldP + "/")) return newP + key.slice(oldP.length);
  return null;
}

/** 檔案或資料夾改名：擋著的、開著的都跟著搬（不然一改名就自己重新顯示）。 */
export function renameInGuard(oldP: string, newP: string): void {
  let changed = false;
  const nh = new Map<string, HoldReason>();
  for (const [k, r] of held) { const m = movedPath(k, oldP, newP); if (m !== null) changed = true; nh.set(m ?? k, r); }
  held = nh;
  for (const [o, k] of openBy) {
    const m = movedPath(k, oldP, newP);
    if (m !== null) { openBy.set(o, m); changed = true; }
  }
  if (changed) write();
}
