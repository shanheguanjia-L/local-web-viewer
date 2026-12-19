import { expect, it, vi } from "vitest";
import { policy, resourceLoader, resourcePath } from "../src/portable";

const page = "Examples/Trail.html";

it.each([
  ["./views/Map%20one.png?t=1#preview", "Examples/views/Map one.png"],
  ["assets/圖.svg", "Examples/assets/圖.svg"],
  ["assets/../trail.css", "Examples/trail.css"],
])("解析頁面相對資源 %s", (url, result) => {
  expect(resourcePath(page, page, url)).toBe(result);
});

it("子資料夾中的樣式表可讀取同一份網頁的圖片", () => {
  expect(resourcePath(page, "Examples/css/main.css", "../img/line.png")).toBe("Examples/img/line.png");
  expect(resourcePath(page, "Examples2/style.css", "image.png")).toBeNull();
  expect(resourcePath("index.html", "css/base.css", "../test.png")).toBe("test.png");
});

it.each(["../Other/map.svg", "%2E%2e/a.css", "%252e%252e/test.svg", "A/%2e%2e/../a.js",
  "https://site.example/photo.png", "//site.example/one.css", "/image.png", "file:///a.js",
  "folder\\outside.png", ".hidden/img.png", "./%2Esettings/ui.css", "a/%00.png", "bad%u.png", "#clip",
])("拒絕外部、隱藏或無效的路徑 %s", url => {
  expect(resourcePath(page, page, url)).toBeNull();
});

it("只讀取和用途相符的資源，筆記及資料檔不會送到讀取函式", async () => {
  const read = vi.fn(async () => new TextEncoder().encode("ok").buffer);
  const load = resourceLoader(page, read);
  for (const name of ["note.md", "data.json", "trail.css", "a.js", "another.html", "../photo.png", "font.woff2"]) {
    expect(await load(page, name, "image")).toBeNull();
  }
  expect(read).not.toHaveBeenCalled();
  expect((await load(page, "s.css", "css"))?.value).toBe("ok");
  expect((await load(page, "t.js", "script"))?.value).toBe("data:text/javascript;base64,b2s=");
  expect((await load(page, "a.jpg", "image"))?.value).toBe("data:image/jpeg;base64,b2s=");
  expect((await load(page, "a.woff2", "asset"))?.value).toBe("data:font/woff2;base64,b2s=");
  expect(read).toHaveBeenNthCalledWith(2, "Examples/t.js", 16 * 1024 * 1024 - 2);
});

it("缺檔或實際大小超過預算時跳過，不中斷預覽", async () => {
  const load = resourceLoader(page, async (name, budget) => {
    if (name.endsWith("gone.png")) throw new Error("missing");
    return new ArrayBuffer(budget + 1);
  });
  expect(await load(page, "gone.png", "image")).toBeNull();
  expect(await load(page, "large.png", "image")).toBeNull();
});

it("重複引用也受讀取次數限制", async () => {
  const read = vi.fn(async () => new ArrayBuffer(1));
  const load = resourceLoader(page, read);
  for (let i = 0; i < 135; i++) await load(page, "x.png", "image");
  expect(read).toHaveBeenCalledTimes(128);
});

it("輕量預覽預設停用程式，單次執行也不放寬表單與內嵌頁面權限", () => {
  expect(policy(false)).toContain("script-src 'none'");
  expect(policy(true)).toContain("script-src 'unsafe-inline' data:");
  for (const enabled of [false, true]) {
    for (const directive of ["default-src", "form-action", "frame-src", "base-uri", "object-src"]) {
      expect(policy(enabled)).toContain(directive + " 'none'");
    }
  }
});
