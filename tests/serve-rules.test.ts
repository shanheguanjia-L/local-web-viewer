import { describe, it, expect } from "vitest";
import { resolveServedPath, contentTypeFor, injectSnippet, buildViewUrl, scopeOf, pageSnippet, tokenFromHost, cspForPage, cspForWrapper, wrapperHtml } from "../src/serve-rules";

describe("scopeOf", () => {
  it("可讀範圍＝HTML 所在資料夾", () => {
    expect(scopeOf("a/b/報表.html")).toBe("a/b");
    expect(scopeOf("報表.html")).toBe("");
  });
});

describe("resolveServedPath", () => {
  it("同資料夾與子資料夾的網頁資源可以讀", () => {
    expect(resolveServedPath("a", "/a/style.css")).toBe("a/style.css");
    expect(resolveServedPath("a", "/a/img/%E9%BB%9E.svg")).toBe("a/img/點.svg");
    expect(resolveServedPath("", "/style.css")).toBe("style.css");
  });
  it("範圍外的檔案不給", () => {
    expect(resolveServedPath("a", "/b/style.css")).toBeNull();
    expect(resolveServedPath("a", "/ab/style.css")).toBeNull();
  });
  it("往上層跳（..）、隱藏檔（.obsidian）、怪字元一律不給", () => {
    expect(resolveServedPath("a", "/a/../b/x.css")).toBeNull();
    expect(resolveServedPath("a", "/a/%2E%2E/x.css")).toBeNull();
    expect(resolveServedPath("", "/.obsidian/app.json")).toBeNull();
    expect(resolveServedPath("a", "/a/.hidden.css")).toBeNull();
    expect(resolveServedPath("a", "/a/x%5C..%5Cy.css")).toBeNull();
    expect(resolveServedPath("a", "/a/x%00.css")).toBeNull();
    expect(resolveServedPath("a", "/a//x.css")).toBeNull();
    expect(resolveServedPath("a", "/a/%E0%A4%A.css")).toBeNull();
  });
  it("筆記（.md）、畫布、沒副檔名的檔都不給", () => {
    expect(resolveServedPath("", "/首頁.md")).toBeNull();
    expect(resolveServedPath("", "/x.canvas")).toBeNull();
    expect(resolveServedPath("", "/README")).toBeNull();
  });
  it("副檔名大小寫不拘", () => {
    expect(resolveServedPath("", "/A.HTML")).toBe("A.HTML");
  });
});

describe("contentTypeFor", () => {
  it("html 不硬塞編碼，讓頁面自己的 meta charset 決定", () => {
    expect(contentTypeFor("a.html")).toBe("text/html");
    expect(contentTypeFor("a.xhtml")).toBe("application/xhtml+xml");
    expect(contentTypeFor("a.css")).toBe("text/css");
    expect(contentTypeFor("a.svg")).toBe("image/svg+xml");
  });
});

describe("injectSnippet", () => {
  const S = "<script>X</script>";
  const inj = (s: string) => injectSnippet(Buffer.from(s, "latin1"), S).toString("latin1");
  it("插在 <head> 後面", () => {
    expect(inj("<!DOCTYPE html><html><head><title>t</title>")).toBe("<!DOCTYPE html><html>" + S + "<head><title>t</title>");
    expect(inj('<HTML><HEAD lang="x">a')).toBe('<HTML>' + S + '<HEAD lang="x">a');
    expect(inj('<HEAD lang="x">a')).toBe('<HEAD lang="x">' + S + "a");
  });
  it("沒有 head 就插在 <html> 後；都沒有就插在 doctype 後；再沒有就放最前面", () => {
    expect(inj("<html><body>a")).toBe("<html>" + S + "<body>a");
    expect(inj("<!doctype html><p>a")).toBe("<!doctype html>" + S + "<p>a");
    expect(inj("<p>a")).toBe(S + "<p>a");
  });
  it("不會把 <header> 誤當 <head>", () => {
    expect(inj("<html><body><header>x</header>")).toBe("<html>" + S + "<body><header>x</header>");
  });
  it("UTF-8 BOM 要留在最前面", () => {
    const out = injectSnippet(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("<p>中文", "utf8")]), S);
    expect([...out.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(out.subarray(3).toString("utf8")).toBe(S + "<p>中文");
  });
  it("UTF-16 檔：解碼後插入再用原編碼寫回，BOM 保留", () => {
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("<html><head></head><body>中文", "utf16le")]);
    const out = injectSnippet(le, S);
    expect([...out.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    expect(out.subarray(2).toString("utf16le")).toBe("<html>" + S + "<head></head><body>中文");
    const beBody = Buffer.from("<head>中文", "utf16le").swap16();
    const be = Buffer.concat([Buffer.from([0xfe, 0xff]), beBody]);
    const outBe = injectSnippet(be, S);
    expect([...outBe.subarray(0, 2)]).toEqual([0xfe, 0xff]);
    expect(Buffer.from(outBe.subarray(2)).swap16().toString("utf16le")).toBe("<head>" + S + "中文");
  });
  it("不會插進程式字串、樣式或註解裡的 <head>", () => {
    expect(inj('<script>var t="<head>";</script><p>x')).toBe(S + '<script>var t="<head>";</script><p>x');
    expect(inj("<!-- <head> --><p>x")).toBe(S + "<!-- <head> --><p>x");
    expect(inj("<!--c--><!DOCTYPE html><html><head><title>t")).toBe("<!--c--><!DOCTYPE html><html>" + S + "<head><title>t");
    expect(inj('<style>/*<head>*/</style><body>x')).toBe(S + '<style>/*<head>*/</style><body>x');
    expect(inj('<html><head><script>var a="<head>"</script>')).toBe('<html>' + S + '<head><script>var a="<head>"</script>');
  });
  it("大量沒關閉的 <html 不會卡住（只在檔頭 64KB 內找插入位置）", () => {
    const big = "<p>x</p>" + "<html ".repeat(60000);
    const t0 = Date.now();
    inj(big);
    expect(Date.now() - t0).toBeLessThan(100);
  });
  it("HTML（early 模式）：插在 doctype 之後、頁面任何程式之前；沒有 doctype 就放最前面", () => {
    const early = (x: string) => injectSnippet(Buffer.from(x, "latin1"), S, true).toString("latin1");
    expect(early("<!DOCTYPE html><script>grab()</script><html><head>")).toBe("<!DOCTYPE html>" + S + "<script>grab()</script><html><head>");
    expect(early("<script>grab()</script><head>")).toBe(S + "<script>grab()</script><head>");
    expect(early("<!--<!DOCTYPE x>--><!doctype html><p>")).toBe("<!--<!DOCTYPE x>--><!doctype html>" + S + "<p>");
    const bom = injectSnippet(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("<!DOCTYPE html><p>中", "utf8")]), S, true);
    expect([...bom.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(bom.subarray(3).toString("utf8")).toBe("<!DOCTYPE html>" + S + "<p>中");
  });
  it("Big5 等非 UTF-8 位元組原封不動", () => {
    const big5 = Buffer.from([0x3c, 0x68, 0x65, 0x61, 0x64, 0x3e, 0xc1, 0x63, 0xa4, 0xa4]);
    const out = injectSnippet(big5, S);
    expect([...out.subarray(out.length - 4)]).toEqual([0xc1, 0x63, 0xa4, 0xa4]);
  });
});

const SNIPPET = pageSnippet();

describe("SNIPPET", () => {
  it("可安全放進 XHTML：不含 & 與 < （script 開頭結尾標籤除外）", () => {
    const body = SNIPPET.replace(/^<script>/, "").replace(/<\/script>$/, "");
    expect(body).not.toMatch(/[&<]/);
  });
});

describe("網址與通行碼", () => {
  const T = "0123456789abcdef0123456789abcdef0123";
  it("外框網址：每個分頁一個子網域，路徑逐段編碼，帶版本與捲動位置", () => {
    expect(buildViewUrl(5555, T, "a b/報表.html", 3, 120))
      .toBe(`http://${T}.localhost:5555/.lwv-wrap/a%20b/%E5%A0%B1%E8%A1%A8.html?lwv=3&lwvy=120`);
    expect(buildViewUrl(5555, T, "x.html", 1, 0)).toBe(`http://${T}.localhost:5555/.lwv-wrap/x.html?lwv=1`);
  });
  it("從 Host 標頭取出通行碼；埠或格式不對就 null", () => {
    expect(tokenFromHost(`${T}.localhost:5555`, 5555)).toBe(T);
    expect(tokenFromHost(`${T.toUpperCase()}.localhost:5555`, 5555)).toBe(T);
    expect(tokenFromHost(`${T}.localhost:5556`, 5555)).toBeNull();
    expect(tokenFromHost("127.0.0.1:5555", 5555)).toBeNull();
    expect(tokenFromHost(`evil.com.${T}.localhost:5555`, 5555)).toBeNull();
    expect(tokenFromHost(`${T}.localhost.evil.com:5555`, 5555)).toBeNull();
    expect(tokenFromHost(undefined, 5555)).toBeNull();
  });
});

describe("瀏覽器規則（CSP）", () => {
  const O = "http://t.localhost:5555";
  const dir = (csp: string, name: string) => csp.split(";").map((x) => x.trim()).find((x) => x.startsWith(name + " "));
  it("外框：只能內嵌本機這個來源，其他一律不准", () => {
    const c = cspForWrapper(O);
    expect(c).toContain("default-src 'none'");
    expect(dir(c, "frame-src")).toBe(`frame-src ${O}`);
  });
  it("報表頁（預設）：只能連本機來源、表單只能送回本機、不能內嵌外部", () => {
    const c = cspForPage(O, false);
    expect(dir(c, "default-src")).toBe(`default-src ${O} data: blob: 'unsafe-inline' 'unsafe-eval'`);
    expect(c).toContain(`form-action ${O}`);
    expect(dir(c, "frame-src")).toBe(`frame-src ${O}`);
    expect(c).not.toContain("https:");
  });
  it("報表頁（允許連外）：可載外部資源，但表單仍只能送回本機", () => {
    const c = cspForPage(O, true);
    expect(c).toContain("https:");
    expect(c).toContain(`form-action ${O}`);
  });
});

describe("wrapperHtml", () => {
  it("外框在讀取內頁之前回報就緒，避免大檔案觸發輕量預覽", () => {
    const html = wrapperHtml("http://t.localhost:1/slow.html");
    const ready = html.indexOf("parent.postMessage({lwv:'ready'},'*')");
    expect(ready).toBeGreaterThan(0);
    expect(html.indexOf("f.src=")).toBeGreaterThan(ready);
  });
  it("把內頁網址安全地放進外框（不能被網址內容跳脫出 script）", () => {
    const h = wrapperHtml("http://t.localhost:1/a.html?x=</script><script>alert(1)</script>");
    expect(h).not.toContain("</script><script>alert(1)");
    expect(h).toContain("\\u003c/script");
    expect(h).toContain('sandbox="allow-scripts allow-forms"');
    expect(h).toContain("if(++wn>20)return"); // 外框限流
  });
});

import { htmlCharsetFor, RTC_OFF, HEAD_PREFIX } from "../src/serve-rules";

describe("插進 XHTML 的東西必須是合法 XML", () => {
  it("HEAD_PREFIX＋RTC_OFF＋SNIPPET 放進 XHTML 後，xmllint 解析不出錯", () => {
    const x = '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><p>中</p></body></html>';
    const out = injectSnippet(Buffer.from(x, "utf8"), HEAD_PREFIX + RTC_OFF + SNIPPET, false).toString("utf8");
    expect(() => execSync("xmllint --noout -", { input: out, stdio: ["pipe", "pipe", "pipe"] })).not.toThrow();
  });
});

describe("RTC_OFF（禁止連外時拿掉 WebRTC）", () => {
  it("是一段不含 & 與 < 的程式（要能放進 XHTML），會刪掉 RTCPeerConnection", () => {
    const inner = RTC_OFF.replace(/^<script>/, "").replace(/<\/script>$/, "");
    expect(inner).not.toMatch(/[&<]/);
    expect(inner).toContain("RTCPeerConnection");
  });
});
import { execSync } from "node:child_process";

describe("htmlCharsetFor", () => {
  const u8 = (s: string) => Buffer.from(s, "utf8");
  it("沒標編碼、內容是合法 UTF-8 且有中文 → 指定 utf-8（否則會被當西歐編碼變亂碼）", () => {
    expect(htmlCharsetFor(u8("<html><body>繁體中文</body></html>"))).toBe("utf-8");
    expect(htmlCharsetFor(u8("<h1>只有一行中文</h1>"))).toBe("utf-8");
  });
  it("UTF-16 有 BOM → 交給瀏覽器（不指定）", () => {
    expect(htmlCharsetFor(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("<p>中文", "utf16le")]))).toBeNull();
  });
  it("頁面自己有標編碼 → 照它標的寫進回應（小程式插在最前面會把它推到 1024 位元組之後）", () => {
    expect(htmlCharsetFor(u8('<meta charset="utf-8"><p>中文'))).toBe("utf-8");
    expect(htmlCharsetFor(u8('<meta http-equiv="Content-Type" content="text/html; charset=big5"><p>中文'))).toBe("big5");
    expect(htmlCharsetFor(u8("<meta charset=Big5><p>a"))).toBe("big5");
    expect(htmlCharsetFor(u8('<?xml version="1.0" encoding="UTF-8"?><html>中文'))).toBe("utf-8");
    expect(htmlCharsetFor(u8('<meta charset="a;b"><p>x'))).toBeNull(); // 怪值不採用
  });
  it("Big5 等非 UTF-8 內容 → 不指定，交給瀏覽器判斷", () => {
    const big5 = execSync("printf '<h1>繁體中文測試</h1>' | iconv -f UTF-8 -t BIG5");
    expect(htmlCharsetFor(big5)).toBeNull();
  });
  it("UTF-8 中文檔只壞了一兩個位元組（例如被截斷）→ 仍指定 utf-8，不要整頁變亂碼", () => {
    const ok = u8("<h1>" + "繁體中文報表內容".repeat(50) + "</h1>");
    expect(htmlCharsetFor(Buffer.concat([ok, Buffer.from([0xe4, 0xb8])]))).toBe("utf-8"); // 結尾被截斷
    expect(htmlCharsetFor(Buffer.concat([ok, Buffer.from([0xff]), ok]))).toBe("utf-8");    // 中間一個壞位元組
  });
  it("Big5 長檔不會因為放寬容錯被誤判成 utf-8", () => {
    const big5 = execSync("printf '<h1>繁體中文測試，這是一份比較長的 Big5 報表內容，含數字 123 與標點。</h1>' | iconv -f UTF-8 -t BIG5");
    expect(htmlCharsetFor(Buffer.concat([big5, big5, big5]))).toBeNull();
  });
  it("純英文（ASCII）不需要指定", () => {
    expect(htmlCharsetFor(u8("<p>hello</p>"))).toBeNull();
  });
  it("開頭有 BOM 就交給瀏覽器", () => {
    expect(htmlCharsetFor(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), u8("<p>中文")]))).toBeNull();
  });
  it("meta 標示出現在 1024 位元組之後不算（瀏覽器也只看前段）", () => {
    expect(htmlCharsetFor(u8("<p>中文</p>" + " ".repeat(2000) + '<meta charset="big5">'))).toBe("utf-8");
  });
});

describe("第 4 輪必修", () => {
  it("doctype 前面有 <script>：小程式插在最前面（比頁面程式先跑）", () => {
    const out = injectSnippet(Buffer.from("<script>new RTCPeerConnection()</script><!DOCTYPE html><p>x"), "<!--S-->", true).toString();
    expect(out.startsWith("<!--S--><script>new RTC")).toBe(true);
  });
  it("doctype 前面只有註解或空白：照舊插在 doctype 後", () => {
    const out = injectSnippet(Buffer.from("<!-- 說明 -->\n<!DOCTYPE html><p>x"), "<!--S-->", true).toString();
    expect(out).toBe("<!-- 說明 -->\n<!DOCTYPE html><!--S--><p>x");
  });
  it("註解裡的 <meta charset> 不算", () => {
    const html = '<!DOCTYPE html><html><head>\n<!-- 範例：<meta charset="big5"> -->\n<meta charset="utf-8"><title>x</title></head><body>中文</body></html>';
    expect(htmlCharsetFor(Buffer.from(html))).toBe("utf-8");
  });
  it("只有註解裡有 charset、內容是 UTF-8：照 UTF-8", () => {
    expect(htmlCharsetFor(Buffer.from('<!-- <meta charset="big5"> --><p>中文測試</p>'))).toBe("utf-8");
  });
});

describe("第 5 輪必修", () => {
  it("編碼：別的屬性裡的 charset= 不算；標 utf-16 當 utf-8；http-equiv 照認", () => {
    const a = '<!DOCTYPE html><html><head><meta name="description" content="說明 charset=big5 的轉換"><meta charset="utf-8"></head><body>中文</body></html>';
    expect(htmlCharsetFor(Buffer.from(a))).toBe("utf-8");
    expect(htmlCharsetFor(Buffer.from('<meta charset="utf-16"><p>中文</p>'))).toBe("utf-8");
    expect(htmlCharsetFor(Buffer.from('<meta http-equiv="Content-Type" content="text/html; charset=Big5"><p>x</p>'))).toBe("big5");
    expect(htmlCharsetFor(Buffer.from('<meta charset=gbk><p>x</p>'))).toBe("gbk");
  });
  it("doctype 前的各種註解寫法：<!-->、--!> 結尾都照 HTML 規則認，裡面藏的程式會讓小程式插最前面", () => {
    const t = (h: string) => injectSnippet(Buffer.from(h), "<!--S-->", true).toString();
    expect(t("<!--><script>evil()</script><!DOCTYPE html><p>")).toBe("<!--S--><!--><script>evil()</script><!DOCTYPE html><p>");
    expect(t("<!-- a --!><script>evil()</script><!DOCTYPE html><p>")).toBe("<!--S--><!-- a --!><script>evil()</script><!DOCTYPE html><p>");
    expect(t("<!-- a --!>\n<!DOCTYPE html><p>")).toBe("<!-- a --!>\n<!DOCTYPE html><!--S--><p>");
    expect(t("<!--->\n<!DOCTYPE html><p>")).toBe("<!--->\n<!DOCTYPE html><!--S--><p>");
    expect(t("<p>沒有 doctype")).toBe("<!--S--><p>沒有 doctype");
  });
  it("XHTML：<head> 前面放的程式也在小程式之後", () => {
    const out = injectSnippet(Buffer.from('<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><script>evil()</script><head/></html>'), "<s/>", false).toString();
    expect(out.indexOf("<s/>")).toBeLessThan(out.indexOf("evil"));
  });
  it("外框：沒點擊的開網址／下載不轉、網址太長不轉", () => {
    const w = wrapperHtml("http://x.localhost:1/a.html");
    expect(w).toContain("d.url.length<=8000&&act()");
    expect(w).toContain("d.data.byteLength<=209715200&&act()");
  });
  it("小程式把 alert／confirm／prompt 改成提示", () => {
    expect(SNIPPET).toContain("window.alert=function(m){say(m)}");
  });
});

describe("小程式只能用 ASCII", () => {
  it("SNIPPET 會插進各種編碼的網頁（Big5、GBK…），有中文就會變亂碼、XHTML 也會壞", () => {
    expect(/^[\x00-\x7f]*$/.test(SNIPPET)).toBe(true);
    expect(SNIPPET.includes("&")).toBe(false);
  });
});

describe("隔離框裡的 localStorage 替代品要像真的一樣", () => {
  it("列出鍵、用屬性讀寫、刪除、長度、帶入已存資料、有改就送 store", async () => {
    const sent: unknown[] = [];
    const ls_: Record<string, Array<() => void>> = {};
    const TOP = { name: "obsidian" };
    const win: Record<string, unknown> = {
      __lwvLS: { 舊: "值" },
      top: TOP, parent: { postMessage: (m: unknown) => sent.push(m), parent: TOP },
      navigator: {}, document: { addEventListener() {}, hasFocus: () => true },
      addEventListener(t: string, f: () => void) { (ls_[t] ??= []).push(f); },
      open() {}, location: { href: "http://x.localhost/資料/a.html", pathname: "/%E8%B3%87%E6%96%99/a.html", search: "" }, HTMLElement: function () {}, Element: function () {},
    };
    Object.defineProperty(win, "localStorage", { get() { throw new Error("SecurityError"); }, configurable: true });
    Object.defineProperty(win, "sessionStorage", { get() { throw new Error("SecurityError"); }, configurable: true });
    win.window = win;
    const code = SNIPPET.replace(/^<script>/, "").replace(/<\/script>$/, "");
    new Function("window", "parent", "navigator", "document", "addEventListener", "location", "with(window){" + code + "}")(
      win, win.parent, win.navigator, win.document, win.addEventListener, win.location);
    const ls = win.localStorage as Storage & Record<string, string>;
    expect(win.__lwvLS).toBeUndefined();
    expect(ls.getItem("舊")).toBe("值");
    ls.setItem("a", "1"); ls.b = "2";
    expect(Object.keys(ls).sort()).toEqual(["a", "b", "舊"]);
    expect(ls.length).toBe(3);
    expect(ls.a).toBe("1"); expect(ls.getItem("b")).toBe("2"); expect("a" in ls).toBe(true);
    delete ls.a; ls.removeItem("舊");
    expect(Object.keys(ls)).toEqual(["b"]);
    expect(JSON.stringify(ls)).toBe('{"b":"2"}');
    await new Promise((r) => setTimeout(r, 400));
    expect(sent.filter((m) => (m as { lwv: string }).lwv === "store").pop()).toEqual({ lwv: "store", data: '{"b":"2"}', p: "/%E8%B3%87%E6%96%99/a.html" });
    // 寫完馬上換頁：等不到 0.3 秒，換頁前（pagehide）就要送出
    const n0 = sent.length;
    ls.setItem("c", "3");
    for (const f of ls_.pagehide ?? []) f();
    expect(sent.length).toBe(n0 + 1);
    expect((sent[n0] as { data: string }).data).toBe('{"b":"2","c":"3"}');
    const ss = win.sessionStorage as Storage;
    ss.setItem("s", "1");
    expect(ss.getItem("s")).toBe("1");
  });
});

describe("被別頁內嵌的子框不能拿到或送出存的資料", () => {
  it("parent 不是外框（parent.parent 不是最上層）→ 不帶入資料、不送 store", async () => {
    const sent: unknown[] = [];
    const TOP = { name: "obsidian" };
    const wrapper = { parent: TOP };
    const win: Record<string, unknown> = {
      __lwvLS: { 秘密: "B 的資料" }, top: TOP,
      parent: { postMessage: (m: unknown) => sent.push(m), parent: wrapper },
      navigator: {}, document: { addEventListener() {}, hasFocus: () => true }, addEventListener() {},
      open() {}, location: { href: "http://x.localhost/b.html", pathname: "/b.html", search: "" }, HTMLElement: function () {}, Element: function () {},
    };
    Object.defineProperty(win, "localStorage", { get() { throw new Error("SecurityError"); }, configurable: true });
    Object.defineProperty(win, "sessionStorage", { get() { throw new Error("SecurityError"); }, configurable: true });
    win.window = win;
    const code = SNIPPET.replace(/^<script>/, "").replace(/<\/script>$/, "");
    new Function("window", "parent", "navigator", "document", "addEventListener", "location", "with(window){" + code + "}")(
      win, win.parent, win.navigator, win.document, win.addEventListener, win.location);
    const ls = win.localStorage as Storage;
    expect(ls.getItem("秘密")).toBeNull();
    ls.setItem("x", "1");
    await new Promise((r) => setTimeout(r, 200));
    expect(sent.filter((m) => (m as { lwv: string }).lwv === "store")).toEqual([]);
  });
});
