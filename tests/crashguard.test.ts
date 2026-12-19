import { describe, it, expect, beforeEach, afterAll } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as crypto from "node:crypto";

// crashguard 用 window.require 拿 Node 模組（Obsidian 畫面端的做法）；測試裡接上真的 Node 模組
const mods: Record<string, unknown> = { fs, os, path, crypto };
(globalThis as any).window = { require: (m: string) => mods[m] };

const { initCrashGuard, heldReason, hold, release, markOpen, markClosed, markCleanExit, renameInGuard } = await import("../src/crashguard");

const vault = "/測試/庫-" + Date.now();
const id = crypto.createHash("sha1").update(vault).digest("hex").slice(0, 16);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lwv-cg-"));
const rec = path.join(dir, `open-${id}.json`);
const read = () => JSON.parse(fs.readFileSync(rec, "utf8"));

describe("重開又當掉防護", () => {
  beforeEach(() => { try { fs.unlinkSync(rec); } catch { /* 沒有就算了 */ } });
  afterAll(() => { try { fs.unlinkSync(rec); } catch { /* 沒有就算了 */ } });

  it("開著的網頁檔會記下來，關掉就移除（同一檔開兩個分頁要兩個都關）", () => {
    initCrashGuard(vault, dir);
    const t1 = {}, t2 = {}, t3 = {};
    markOpen(t1, "a.html"); markOpen(t2, "a.html"); markOpen(t3, "b.html");
    expect(read().open.sort()).toEqual(["a.html", "b.html"]);
    markClosed(t1);
    expect(read().open.sort()).toEqual(["a.html", "b.html"]);
    markClosed(t2);
    expect(read().open).toEqual(["b.html"]);
    // 開著時改名、之後關掉：不會留下舊名或新名（第 10 輪）
    renameInGuard("b.html", "c.html");
    expect(read().open).toEqual(["c.html"]);
    markOpen(t3, "c.html"); markClosed(t3);
    expect(read().open).toEqual([]);
  });

  it("上次沒正常關閉：那幾頁一直擋著，重開幾次都一樣，直到按「重新整理」（第 8 輪必修 2）", () => {
    initCrashGuard(vault, dir);
    markOpen({}, "報表.html");
    initCrashGuard(vault, dir); // 模擬當機後重開
    expect(heldReason("報表.html")).toBe("crash");
    markCleanExit(); // 這次正常關閉，但沒按重新整理
    initCrashGuard(vault, dir);
    expect(heldReason("報表.html")).toBe("crash");
    release("報表.html"); // 按了重新整理
    expect(heldReason("報表.html")).toBe(null);
    initCrashGuard(vault, dir);
    expect(heldReason("報表.html")).toBe(null);
    expect(heldReason("別的.html")).toBe(null);
  });

  it("因濫用停止的頁：就算已經不算「開著」，重開後也擋著（第 8 輪必修 3）", () => {
    initCrashGuard(vault, dir);
    const tab = {};
    markOpen(tab, "洪水.html");
    hold("洪水.html", "abuse");
    markClosed(tab);
    markCleanExit();
    initCrashGuard(vault, dir);
    expect(heldReason("洪水.html")).toBe("abuse");
  });

  it("舊版紀錄（純陣列）也讀得懂；紀錄檔壞掉不會出錯", () => {
    fs.writeFileSync(rec, JSON.stringify(["舊.html"]));
    initCrashGuard(vault, dir);
    expect(heldReason("舊.html")).toBe("crash");
    fs.writeFileSync(rec, "{壞掉");
    initCrashGuard(vault, dir);
    expect(heldReason("x.html")).toBe(null);
  });

  it("擋著的名單最多留 200 筆（最舊的先丟）", () => {
    initCrashGuard(vault, dir);
    for (let i = 0; i < 205; i++) hold(`p${i}.html`, "abuse");
    expect(heldReason("p0.html")).toBe(null);
    expect(heldReason("p204.html")).toBe("abuse");
    expect(Object.keys(read().held).length).toBe(200);
  });

  it("紀錄放在系統暫存資料夾，不在庫裡", () => {
    initCrashGuard(vault, dir);
    expect(rec.startsWith(os.tmpdir())).toBe(true);
    expect(rec.includes(vault)).toBe(false);
  });

  it("改檔名、改資料夾名：擋著的頁跟著搬，不會自己重新顯示", () => {
    initCrashGuard(vault, dir);
    hold("報表/危險.html", "abuse"); hold("報表/子/壞.html", "crash"); hold("報表其他/x.html", "crash");
    renameInGuard("報表", "改名後");
    expect(heldReason("改名後/危險.html")).toBe("abuse");
    expect(heldReason("改名後/子/壞.html")).toBe("crash");
    expect(heldReason("報表/危險.html")).toBeNull();
    expect(heldReason("報表其他/x.html")).toBe("crash");
    renameInGuard("改名後/危險.html", "改名後/新名.html");
    expect(heldReason("改名後/新名.html")).toBe("abuse");
    initCrashGuard(vault, dir);
    expect(heldReason("改名後/新名.html")).toBe("abuse");
  });
});
