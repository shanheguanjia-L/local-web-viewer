import { setLanguage } from "../src/i18n";
import { describe, it, expect, vi } from "vitest";
import { WEB_EXTENSIONS, SANDBOX_FLAGS, shouldReload, createDebouncer, withCacheBuster, externalUrlOrNull } from "../src/sandbox";

vi.stubGlobal("window", globalThis);

describe("WEB_EXTENSIONS", () => {
  it("只接 html、htm、xhtml 三種", () => {
    expect([...WEB_EXTENSIONS]).toEqual(["html", "htm", "xhtml"]);
  });
});

describe("SANDBOX_FLAGS", () => {
  it("允許程式執行，但絕不給 allow-same-origin（否則頁面能碰 Obsidian）", () => {
    expect(SANDBOX_FLAGS).toContain("allow-scripts");
    expect(SANDBOX_FLAGS).not.toContain("allow-same-origin");
    expect(SANDBOX_FLAGS).not.toContain("allow-top-navigation");
  });
  it("不給開新視窗的權限（否則頁面能用 obsidian:// 網址改寫筆記）", () => {
    expect(SANDBOX_FLAGS).not.toContain("allow-popups");
    expect(SANDBOX_FLAGS).not.toContain("allow-downloads");
  });
});

describe("shouldReload", () => {
  it("同一個檔被修改才重載", () => {
    expect(shouldReload("modify", "a/b.html", "a/b.html")).toBe(true);
    expect(shouldReload("modify", "a/b.html", "a/c.html")).toBe(false);
  });
  it("分頁沒開檔時不重載", () => {
    expect(shouldReload("modify", null, "a/b.html")).toBe(false);
  });
  it("同資料夾的 css/js 被改也重載（頁面靠它們顯示）", () => {
    expect(shouldReload("modify", "a/b.html", "a/style.css")).toBe(true);
    expect(shouldReload("modify", "a/b.html", "a/sub/app.js")).toBe(true);
    expect(shouldReload("modify", "a/b.html", "x/style.css")).toBe(false);
    expect(shouldReload("modify", "a/b.html", "a/notes.md")).toBe(false);
  });
  it("根目錄的 html 只跟根目錄下的資源連動", () => {
    expect(shouldReload("modify", "b.html", "style.css")).toBe(true);
    expect(shouldReload("modify", "b.html", "b.html")).toBe(true);
  });
});

describe("createDebouncer", () => {
  it("短時間內連續觸發 10 次只執行最後 1 次", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = createDebouncer(300);
    for (let i = 0; i < 10; i++) { d.run(fn); vi.advanceTimersByTime(50); }
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(fn).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
  it("cancel 之後不再執行", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = createDebouncer(300);
    d.run(fn); d.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe("createDebouncer 最長等待", () => {
  it("每 0.2 秒觸發一次、連續 6 秒，期間至少每 1 秒執行一次", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = createDebouncer(300, 1000);
    for (let i = 0; i < 30; i++) { d.run(fn); vi.advanceTimersByTime(200); }
    expect(fn.mock.calls.length).toBeGreaterThanOrEqual(5);
    vi.useRealTimers();
  });
});

describe("externalUrlOrNull", () => {
  it("只放行 http、https、mailto", () => {
    expect(externalUrlOrNull("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(externalUrlOrNull("http://example.com")).toBe("http://example.com/");
    expect(externalUrlOrNull("mailto:reader@site.example")).toBe("mailto:reader@site.example");
  });
  it("obsidian://、javascript:、file:、data:、亂寫、非字串一律擋", () => {
    for (const u of ["obsidian://new?vault=x&file=y&content=z&overwrite=true", "javascript:alert(1)", "file:///etc/passwd",
      "data:text/html,x", "vscode://x", "not a url", "", " https://example.com"]) expect(externalUrlOrNull(u)).toBeNull();
    expect(externalUrlOrNull(123 as unknown as string)).toBeNull();
    expect(externalUrlOrNull(null as unknown as string)).toBeNull();
  });
});

describe("withCacheBuster", () => {
  it("在網址加上版本參數，讓瀏覽器不拿舊快取", () => {
    expect(withCacheBuster("app://x/a.html", 5)).toBe("app://x/a.html?lwv=5");
    expect(withCacheBuster("app://x/a.html?1700", 6)).toBe("app://x/a.html?1700&lwv=6");
  });
  it("保留 # 錨點在最後", () => {
    expect(withCacheBuster("app://x/a.html#sec", 1)).toBe("app://x/a.html?lwv=1#sec");
  });
});

import { obsidianOpenTarget, servedUrlToVaultPath } from "../src/sandbox";

describe("obsidianOpenTarget（報表裡的「開啟筆記」連結）", () => {
  const base = "/example/demo-vault";
  it("path= 形式：庫裡的檔案 → 回傳庫內路徑", () => {
    expect(obsidianOpenTarget("obsidian://open?path=/example/demo-vault/notes/a%20b.md", "demo-vault", base))
      .toEqual({ path: "notes/a b.md" });
    expect(obsidianOpenTarget("obsidian://open?path=%2Fexample%2Fdemo-vault%2F%E7%AD%86%E8%A8%98.md", "demo-vault", base))
      .toEqual({ path: "筆記.md" });
  });
  it("vault=&file= 形式：只認本庫名稱；file 沒副檔名照原樣交給 Obsidian 解析", () => {
    expect(obsidianOpenTarget("obsidian://open?vault=demo-vault&file=notes%2Fx", "demo-vault", base)).toEqual({ linktext: "notes/x" });
    expect(obsidianOpenTarget("obsidian://open?vault=%E5%88%A5%E5%BA%AB&file=x", "demo-vault", base)).toBeNull();
  });
  it("只接受「開啟」：new、daily、search、advanced-uri 等一律不接受", () => {
    for (const a of ["new", "daily", "search", "advanced-uri", "hook-get-address", "choose-vault"]) {
      expect(obsidianOpenTarget(`obsidian://${a}?vault=demo-vault&file=x&content=y`, "demo-vault", base)).toBeNull();
    }
  });
  it("庫外、跳出庫（..）、只有庫名前綴相同的路徑 → 不接受", () => {
    expect(obsidianOpenTarget("obsidian://open?path=/etc/passwd", "demo-vault", base)).toBeNull();
    expect(obsidianOpenTarget("obsidian://open?path=/example/demo-vault/../.ssh/id_rsa", "demo-vault", base)).toBeNull();
    expect(obsidianOpenTarget("obsidian://open?path=/example/demo-vault-2/x.md", "demo-vault", base)).toBeNull();
    expect(obsidianOpenTarget("obsidian://open?path=/example/demo-vault", "demo-vault", base)).toBeNull();
    expect(obsidianOpenTarget("obsidian://open?vault=demo-vault&file=../x", "demo-vault", base)).toBeNull();
  });
  it("壞網址、非字串、非 obsidian 協定 → null", () => {
    expect(obsidianOpenTarget("https://x/open?path=/example/demo-vault/a.md", "demo-vault", base)).toBeNull();
    expect(obsidianOpenTarget(42 as unknown, "demo-vault", base)).toBeNull();
    expect(obsidianOpenTarget("obsidian://open?path=%E0%A4%A", "demo-vault", base)).toBeNull();
  });
});

describe("servedUrlToVaultPath（報表點同資料夾的另一個網頁檔）", () => {
  const origin = "http://t.localhost:5555";
  it("本機同來源的網址 → 庫內路徑；其他來源、外框路徑、壞編碼 → null", () => {
    expect(servedUrlToVaultPath(`${origin}/a%20b/%E5%A0%B1.html?lwv=3#x`, origin)).toBe("a b/報.html");
    expect(servedUrlToVaultPath("http://other.localhost:5555/a.html", origin)).toBeNull();
    expect(servedUrlToVaultPath(`${origin}/.lwv-wrap/a.html`, origin)).toBeNull();
    expect(servedUrlToVaultPath(`${origin}/%E0%A4%A.html`, origin)).toBeNull();
    expect(servedUrlToVaultPath(`${origin}/`, origin)).toBeNull();
  });
});

import { safeDownloadName } from "../src/sandbox";

describe("safeDownloadName（頁面下載的檔名）", () => {
  it("拿掉文字方向控制字元（第 21 輪：壞\u202Ecsv.command 看起來像 .csv）", () => {
    expect(safeDownloadName("壞\u202Evsc.command", "")).toBe("壞vsc.command");
    expect(safeDownloadName("a\u200Fb\u2066c\u2069.txt", "")).toBe("abc.txt");
  });
  it("只留檔名本身，拿掉路徑、控制字元與開頭的點", () => {
    expect(safeDownloadName("報表.csv", "")).toBe("報表.csv");
    expect(safeDownloadName("../../.ssh/authorized_keys", "")).toBe("authorized_keys");
    expect(safeDownloadName("a\\b\\c.txt", "")).toBe("c.txt");
    expect(safeDownloadName(".bashrc", "")).toBe("bashrc");
    expect(safeDownloadName("x\u0000y\n.md", "")).toBe("xy.md");
  });
  it("沒給檔名就從網址最後一段取，再沒有就用「下載」", () => {
    setLanguage("zh-TW");
    expect(safeDownloadName("", "http://t.localhost:1/a/%E5%A0%B1.csv")).toBe("報.csv");
    expect(safeDownloadName("", "blob:null/1234-abcd")).toBe("下載");
    expect(safeDownloadName("", "data:text/plain,abc")).toBe("下載");
    setLanguage("en");
    expect(safeDownloadName("", "data:text/plain,abc")).toBe("download");
  });
});
