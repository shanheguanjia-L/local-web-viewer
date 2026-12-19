import { createRequire } from "node:module";
import { describe, it, expect, beforeEach, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { initPageStore, savePageData, pageData, flushPageStore, pageDataScript, toObject } from "../src/pagestore";

vi.stubGlobal("window", { require: createRequire(import.meta.url), setTimeout, clearTimeout });


let dir = "";
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "lwv-ps-")); initPageStore("/庫A", dir); });

describe("報表的 localStorage 由外掛保存", () => {
  it("存了之後重開外掛還在；不同庫分開", () => {
    expect(savePageData("學習/課程.html", JSON.stringify({ progress: "3", 名稱: "甲" }))).toBe(true);
    flushPageStore();
    initPageStore("/庫A", dir);
    expect(toObject(pageData("學習/課程.html")!)).toEqual({ progress: "3", 名稱: "甲" });
    initPageStore("/庫B", dir);
    expect(pageData("學習/課程.html")).toBeNull();
  });
  it("不合格的資料不收：不是物件、值不是字串、超過 512KB", () => {
    expect(savePageData("a.html", "[1,2]")).toBe(false);
    expect(savePageData("a.html", '{"x":1}')).toBe(false);
    expect(savePageData("a.html", "壞掉")).toBe(false);
    expect(savePageData("a.html", JSON.stringify({ x: "y".repeat(600 * 1024) }))).toBe(false);
    expect(pageData("a.html")).toBeNull();
  });
  it("清空（{}）就刪掉那一頁", () => {
    savePageData("a.html", '{"x":"1"}');
    savePageData("a.html", "{}");
    expect(pageData("a.html")).toBeNull();
  });
  it("同資料夾合計超過 2MB 丟掉同資料夾最久沒寫的頁；別的資料夾灌資料擠不掉這個資料夾的進度", () => {
    expect(savePageData("好夾/課程.html", '{"進度":"7"}')).toBe(true);
    const big = JSON.stringify({ x: "y".repeat(500 * 1024) });
    for (let i = 0; i < 12; i++) expect(savePageData(`壞夾/p${i}.html`, big)).toBe(true);
    expect(pageData("壞夾/p11.html")).not.toBeNull();
    expect(Array.from({ length: 12 }, (_, i) => pageData(`壞夾/p${i}.html`)).filter(Boolean).length).toBeLessThanOrEqual(4);
    expect(toObject(pageData("好夾/課程.html")!)).toEqual({ 進度: "7" });
  });
  it("插進頁面的程式只有 ASCII，沒有 < > &（XHTML、Big5 頁也不會壞），而且還原得回原值", () => {
    const v = { a: "</script><b>&amp;", 中: "文 😀" };
    savePageData("x.html", JSON.stringify(v));
    const sc = pageDataScript("x.html");
    const inner = sc.slice("<script>window.__lwvLS=".length, -"</script>".length);
    expect(/^[\x20-\x7e]*$/.test(inner)).toBe(true);
    expect(/[<>&]/.test(inner)).toBe(false);
    expect(new Function("return " + inner)()).toEqual(v);
    expect(pageDataScript("沒有.html")).toBe("");
  });
});
