import { contentTypeFor, scopeOf } from "./serve-rules";
import { ui } from "./i18n";

// 只從筆記庫讀取相對資源。解碼後再限縮到網頁所在的資料夾。
export function resourcePath(page: string, from: string, url: string): string | null {
  let path: string;
  try { path = decodeURIComponent(url.trim().split(/[?#]/, 1)[0]); }
  catch { return null; }
  if (!path || /[:\\?#%]/.test(path) || Array.from(path).some(c => c.charCodeAt(0) < 32) || path.startsWith("/")) return null;
  const root = scopeOf(page);
  const dir = scopeOf(from);
  if (root && dir !== root && !dir.startsWith(root + "/")) return null;
  const parts = dir ? dir.split("/") : [];
  const floor = root ? root.split("/").length : 0;
  for (const part of path.split("/")) {
    if (part === ".") continue;
    if (part === "..") {
      if (parts.length <= floor) return null;
      parts.pop();
    } else {
      if (!part || part.startsWith(".") || /[. ]$/.test(part)) return null;
      parts.push(part);
    }
  }
  return parts.join("/");
}

type Reader = (path: string, remaining: number) => Promise<ArrayBuffer | null>;
export const PAGE_LIMIT = 8 * 1024 * 1024;
const BUDGET = 16 * 1024 * 1024;
const MAX_OUTPUT = 32 * 1024 * 1024;

// HTML 中每個引用都會佔用記憶體，即使它們指向同一個圖片也要計入。
export function resourceLoader(page: string, read: Reader) {
  let remaining = BUDGET;
  let requests = 0;
  return async (from: string, url: string, kind: "css" | "image" | "asset" | "script") => {
    const path = resourcePath(page, from, url);
    if (!path || ++requests > 128 || remaining <= 0) return null;
    const mime = contentTypeFor(path);
    if (kind === "css" ? mime !== "text/css" :
        kind === "script" ? mime !== "text/javascript" :
        !mime.startsWith("image/") && !(kind === "asset" && mime.startsWith("font/"))) return null;
    const data = await read(path, remaining).catch(() => null);
    if (!data || data.byteLength > remaining) return null;
    remaining -= data.byteLength;
    if (kind === "css") return { path, value: new TextDecoder().decode(data) };
    const bytes = new Uint8Array(data);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 16384) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
    }
    return { path, value: "data:" + mime + ";base64," + btoa(binary) };
  };
}

// 只處理標準的相對 url()。保留內嵌圖片和頁內 SVG 片段，其他網址不向外要求。
async function embedCss(css: string, from: string, load: ReturnType<typeof resourceLoader>): Promise<string> {
  const pattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]+))\s*\)/gi;
  let result = "", last = 0;
  for (const m of css.matchAll(pattern)) {
    const url = m[1] ?? m[2] ?? m[3];
    if (/^(?:#|data:)/i.test(url)) continue;
    const asset = await load(from, url, "asset");
    const i = m.index ?? 0;
    result += css.slice(last, i) + 'url("' + (asset?.value ?? "") + '")';
    last = i + m[0].length;
  }
  return result + css.slice(last);
}

export function policy(scripts: boolean): string {
  return "default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; " +
    "img-src data:; font-src data:; style-src 'unsafe-inline' data:; script-src " +
    (scripts ? "'unsafe-inline' data:" : "'none'");
}

/** 先在無視窗的文件中整理網頁，絕不把原始節點掛進 Obsidian 的文件。 */
export async function portablePage(page: string, html: string, read: Reader, scripts: boolean) {
  const load = resourceLoader(page, read);
  const prefix = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'">';
  const fragment = new DOMParser().parseFromString(prefix + html, "text/html");
  const doc = fragment;
  if (fragment.querySelectorAll("*").length > 60000) throw new Error(ui.portableLarge);
  const hasScripts = !!fragment.querySelector("script,[onclick],[onchange],[oninput]");
  const remove = (selector: string) => fragment.querySelectorAll(selector).forEach(node => node.remove());
  remove("base,meta,iframe,frame,object,embed,portal,template,source,track,video,audio,animate,animateMotion,animateTransform,set");
  if (!scripts) remove("script,noscript script");
  let missed = false;
  for (const el of Array.from(fragment.querySelectorAll("*"))) {
    const tag = el.localName.toLowerCase();
    const href = el.getAttribute("href") || el.getAttribute("xlink:href") || "";
    const src = el.getAttribute("src") || "";
    for (const attr of el.getAttributeNames()) {
      if (/^(?:src|srcdoc|srcset|href|xlink:href|action|formaction|target|autofocus|ping|poster|background|manifest|nonce|integrity|crossorigin)$/i.test(attr)
          || (!scripts && /^on/i.test(attr))) el.removeAttribute(attr);
    }
    if (tag === "link") {
      const sheet = el.getAttribute("rel")?.toLowerCase() === "stylesheet";
      const resource = sheet && href ? await load(page, href, "css") : null;
      if (resource) {
        // 行動預覽會繼承宿主對 data: 樣式表的限制。只在離線 HTML 文件中內嵌網頁自己的樣式。
        const style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
        if (el.hasAttribute("media")) style.setAttribute("media", el.getAttribute("media")!);
        style.textContent = (await embedCss(resource.value, resource.path, load)).replace(/<\/style/gi, "<\\/style");
        el.replaceWith(style);
      } else { if (sheet) missed = true; el.remove(); }
    } else if (tag === "style") {
      el.textContent = (await embedCss(el.textContent || "", page, load)).replace(/<\/style/gi, "<\\/style");
    } else if (tag === "img" || tag === "image") {
      const url = tag === "img" ? src : href;
      const data = /^data:image\//i.test(url) ? url : (await load(page, url, "image"))?.value;
      if (data) el.setAttribute(tag === "img" ? "src" : "href", data);
      else if (url) missed = true;
    } else if (tag === "script" && src && scripts) {
      const script = await load(page, src, "script");
      if (script) el.setAttribute("src", script.value);
      else { el.remove(); missed = true; }
    } else if (tag === "use" && href.startsWith("#")) el.setAttribute("href", href);
    if (tag === "input" && el.getAttribute("type")?.toLowerCase() === "file") el.remove();
    const inline = el.getAttribute("style");
    if (inline && /url\(/i.test(inline)) el.setAttribute("style", await embedCss(inline, page, load));
  }
  // 文件保持離線，完成後才序列化到隔離框，從不插入主視窗。
  const csp = doc.adoptNode(createEl("meta"));
  csp.httpEquiv = "Content-Security-Policy";
  csp.content = policy(scripts);
  const viewport = doc.adoptNode(createEl("meta"));
  viewport.name = "viewport";
  viewport.content = "width=device-width, initial-scale=1";
  doc.head.prepend(csp, viewport);
  const source = "<!doctype html>" + doc.documentElement.outerHTML;
  if (source.length > MAX_OUTPUT) throw new Error(ui.portableLarge);
  return { source, hasScripts, missed };
}
