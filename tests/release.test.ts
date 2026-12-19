import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { english, traditionalChinese, setLanguage, ui } from "../src/i18n";
import { pageSnippet } from "../src/serve-rules";
import { DEFAULT_SETTINGS, LwvSettingTab } from "../src/settings";

vi.mock("obsidian", () => ({ PluginSettingTab: class {} }));
afterEach(() => setLanguage("en"));

it.each(["zh", "zh-TW", "zh_Hant", "zh-HK"])("中文語系 %s 顯示繁體中文", code => {
  setLanguage(code);
  expect(ui.refresh).toBe("重新整理");
  expect(ui.confirmTitle).toBe("在瀏覽器開這個網址？");
});

it.each(["en", "en-GB", "ja", ""])("其他語系 %s 顯示英文", code => {
  setLanguage(code);
  expect(ui.refresh).toBe("Refresh");
  expect(ui.confirmTitle).toBe("Open this address in your browser?");
});

it("雙語有相同項目，檔名和頁面帶來的文字不改寫", () => {
  expect(Object.keys(english).sort()).toEqual(Object.keys(traditionalChinese).sort());
  for (const locale of [english, traditionalChinese]) {
    const file = "Plan {$1} & 進度.html";
    for (const entry of Object.values(locale)) {
      if (typeof entry === "function") expect(entry(file)).toContain(file);
      else expect(entry.trim()).not.toBe("");
    }
  }
});

it.each(["zh-TW", "en"])("頁內提示能用在 Big5 和 XHTML 檔案，語言為 %s", async code => {
  setLanguage(code);
  const js = pageSnippet().slice("<script>".length, -"</script>".length);
  expect(js).not.toMatch(/[^ -~]|[<&]/);
  const show = vi.fn();
  const clipboard = { writeText: async (_: string) => {} };
  new Script(js).runInNewContext({
    window: {}, navigator: { clipboard }, document: {}, parent: { postMessage: show }, DOMException,
  });
  await expect(clipboard.writeText("x".repeat(1_000_001))).rejects.toMatchObject({ name: "NotAllowedError" });
  expect(show).toHaveBeenCalledWith({ lwv: "say", text: ui.tooLong }, "*");
});

it.each(["zh-TW", "en"])("雙語設定共用儲存鍵與保守預設值，語言為 %s", async code => {
  setLanguage(code);
  const save = vi.fn(async () => {});
  const settings = { ...DEFAULT_SETTINGS };
  const tab = new LwvSettingTab({} as never, {} as never, settings, save);
  expect(tab.getSettingDefinitions()).toEqual([
    { name: ui.confirm, desc: ui.confirmHint, control: { type: "toggle", key: "confirmExternal", defaultValue: true } },
    { name: ui.network, desc: ui.networkHint, control: { type: "toggle", key: "allowExternalResources", defaultValue: false } },
  ]);
  await tab.setControlValue("allowExternalResources", "false");
  await tab.setControlValue("unexpected", true);
  expect(save).not.toHaveBeenCalled();
  expect(settings).toEqual({ confirmExternal: true, allowExternalResources: false });
  await tab.setControlValue("allowExternalResources", true);
  expect(save).toHaveBeenCalledOnce();
  expect(settings.allowExternalResources).toBe(true);
});

it("發佈資訊、版本對照、鎖定檔與 MIT 授權一致", () => {
  const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
  const m = json("manifest.json");
  expect(m.id).toBe("local-web-viewer");
  expect(m.name).toBe("Local Web Viewer");
  expect(m.isDesktopOnly).toBe(false);
  expect(m.minAppVersion).toBe("1.5.12");
  expect(m.version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(m.description.length).toBeLessThanOrEqual(250);
  expect(m.description).toMatch(/\.$/);
  expect(json("versions.json")[m.version]).toBe(m.minAppVersion);
  expect(json("package.json")).toMatchObject({ version: m.version, author: m.author, license: "MIT" });
  const lock = json("package-lock.json");
  expect(lock.version).toBe(m.version);
  expect(lock.packages[""].version).toBe(m.version);
  expect(readFileSync("LICENSE", "utf8")).toContain(m.author);
});
