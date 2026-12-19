import { desktopModule } from "./desktop";
import { ui } from "./i18n";
// 本機供檔的規則（純邏輯，可單元測試）。

/** 小伺服器願意供出的副檔名：只限網頁會用到的資源。筆記（.md）、畫布等一律不給。 */
const SERVE_TYPES: Record<string, string> = {
  html: "text/html",
  htm: "text/html",
  xhtml: "application/xhtml+xml",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
};

function extOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i + 1).toLowerCase();
}

/** HTML 檔的可讀範圍：它所在的資料夾（庫內相對路徑，根目錄為空字串）。 */
export function scopeOf(htmlVaultPath: string): string {
  const i = htmlVaultPath.lastIndexOf("/");
  return i < 0 ? "" : htmlVaultPath.slice(0, i);
}

/**
 * 把網址路徑（通行碼之後那段，以 / 開頭、已 URL 編碼）轉成庫內相對路徑。
 * 不合規矩就回 null：解碼失敗、空段、. 或 .. 、隱藏檔、反斜線、NUL、範圍外、副檔名不在清單。
 */
export function resolveServedPath(scopeDir: string, urlPath: string): string | null {
  if (!urlPath.startsWith("/")) return null;
  const parts = urlPath.slice(1).split("/");
  const decoded: string[] = [];
  for (const raw of parts) {
    let seg: string;
    try { seg = decodeURIComponent(raw); } catch { return null; }
    if (seg === "" || seg.startsWith(".") || seg.includes("/") || seg.includes("\\") || seg.includes("\0")) return null;
    decoded.push(seg);
  }
  const rel = decoded.join("/");
  if (scopeDir !== "" && !rel.startsWith(scopeDir + "/")) return null;
  if (!(extOf(rel) in SERVE_TYPES)) return null;
  return rel;
}

export function contentTypeFor(path: string): string {
  return SERVE_TYPES[extOf(path)] ?? "application/octet-stream";
}

/**
 * 插進每個 HTML 的小程式（必須不含 & 與 <，才能放進 XHTML）。它只負責「方便」，不負責安全：
 * 安全由瀏覽器規則（CSP）與外框強制，頁面自己的程式改不了。
 * 1. 網址帶 lwvy=數字 → 載入後捲到那個位置（自動更新後回到原處）；捲動時回報位置
 * 2. 點外部連結（a、area、SVG 連結）或 window.open 外部網址 → 請外框轉給 Obsidian（會確認後用系統瀏覽器開）
 * 3. 點 obsidian:// 連結 → 轉給 Obsidian（只接受「開啟本庫檔案」）
 * 4. 點同資料夾的另一個網頁檔 → 轉給 Obsidian 在同一分頁正式打開（標題、自動更新跟著對）
 * 5. 同一頁的其他同來源連結用 target=_blank 或 window.open → 改成在原框裡開（框裡不能開新視窗）
 */
export function pageSnippet(): string {
  // 以 ASCII 跳脫本地化文字，避免改變 Big5 編碼，並讓 XHTML 仍可解析。
  const literal = (value: string) => JSON.stringify(value).replace(/[^ -~]|[<>&]/g,
    c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  return (
  "<script>(function(){try{" +
  "var P=parent;" +
  // 隔離框不給對話框權限（報表用 alert 迴圈能鎖死 Obsidian）；alert／confirm／prompt 改成 Obsidian 角落的提示
  "function say(m){try{P.postMessage({lwv:'say',text:String(m)},'*')}catch(err){}}" +
  "window.alert=function(m){say(m)};window.confirm=function(m){say(m);return false};window.prompt=function(m,d){try{P.postMessage({lwv:'say',text:String(m),copy:d==null?'':String(d)},'*')}catch(err){}return null};" +
  // 防搶焦點：報表本來就有焦點、或使用者剛點過報表，focus() 才有效（背景分頁的報表自動更新時不能把你打字的地方搶走）
  // 隔離框裡讀 localStorage／sessionStorage 會直接出錯、讓整段程式中斷（AI 報表常用它記主題、記進度）：換成替代品。
  // localStorage 由外掛替這個檔記著（伺服器開頁時用 window.__lwvLS 帶回來、有改就 0.3 秒後送 store 給外掛）；sessionStorage 只活在這一頁
  "var LS0=window.__lwvLS;try{delete window.__lwvLS}catch(err){}" +
  "['localStorage','sessionStorage'].forEach(function(nm){try{window[nm].length}catch(err){var d={},T=0,per=false;if(nm==='localStorage'){try{if(P!==top){if(P.parent===top){per=true}}}catch(e4){}}if(per){if(LS0){if(typeof LS0==='object'){for(var q in LS0){if(typeof LS0[q]==='string')d[q]=LS0[q]}}}}function fl(){try{P.postMessage({lwv:'store',data:JSON.stringify(d),p:location.pathname},'*')}catch(e3){}}var dt=0,hk=0;function sv(){if(!per)return;if(!hk){hk=1;addEventListener('pagehide',function(){if(dt){dt=0;fl()}})}if(T){dt=1;return}fl();T=setTimeout(function g(){if(dt){dt=0;fl();T=setTimeout(g,100)}else{T=0}},100)}var M={getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){k=String(k);v=String(v);var h=Object.prototype.hasOwnProperty.call(d,k),o=d[k];d[k]=v;if(per){if(JSON.stringify(d).length>524288){if(h){d[k]=o}else{delete d[k]}throw new DOMException(" + literal(ui.quota) + ",'QuotaExceededError')}}sv()},removeItem:function(k){delete d[String(k)];sv()},clear:function(){d={};sv()},key:function(i){var ks=Object.keys(d);return i>=0?(i>ks.length-1?null:ks[i]):null}};var s=new Proxy({},{get:function(t,k){if(k==='length')return Object.keys(d).length;if(typeof k!=='string')return undefined;if(Object.prototype.hasOwnProperty.call(M,k))return M[k];return Object.prototype.hasOwnProperty.call(d,k)?d[k]:undefined},set:function(t,k,v){M.setItem(k,v);return true},deleteProperty:function(t,k){M.removeItem(k);return true},has:function(t,k){return k==='length'||Object.prototype.hasOwnProperty.call(M,k)||Object.prototype.hasOwnProperty.call(d,k)},ownKeys:function(){return Object.keys(d)},getOwnPropertyDescriptor:function(t,k){if(Object.prototype.hasOwnProperty.call(d,k))return {value:d[k],writable:true,enumerable:true,configurable:true}}});try{Object.defineProperty(window,nm,{value:s,configurable:true})}catch(e2){}}});" +
  // document.cookie 在隔離框裡一碰就出錯：換成只活在這一頁的替代品
  "try{document.cookie}catch(err){var ck={};try{Object.defineProperty(document,'cookie',{configurable:true,get:function(){return Object.keys(ck).map(function(k){return k+'='+ck[k]}).join('; ')},set:function(v){var c0=String(v).split(';')[0];var i=c0.indexOf('=');if(i>0){ck[c0.slice(0,i).trim()]=c0.slice(i+1).trim()}}})}catch(e5){}}" +
  // 報表的「複製」按鈕：隔離框不能直接寫剪貼簿，改由外掛代為複製（要是使用者剛點的才會複製）
  "try{var CB=navigator.clipboard;if(CB){CB.writeText=function(t){t=String(t);if(t.length>1000000){say(" + literal(ui.tooLong) + ");return Promise.reject(new DOMException('too long','NotAllowedError'))}P.postMessage({lwv:'say',text:'',copy:String(t)},'*');return Promise.resolve()}}}catch(err){}" +
  "var UA=navigator.userActivation;function fok(){return document.hasFocus()||!!(UA?UA.isActive:0)}" +
  "[HTMLElement,SVGElement].forEach(function(C){var f=C.prototype.focus;C.prototype.focus=function(){if(fok())return f.apply(this,arguments)}});" +
  "var wf=window.focus;window.focus=function(){if(fok())return wf.call(window)};" +
  "var y=Number(new URLSearchParams(location.search).get('lwvy'))||0;" +
  // 恢復捲動：頁面在背景時要過幾秒才有畫面大小，所以載入後持續試最多 5 秒；到位或使用者自己捲了就停
  "if(y){var done=false,n=0;var stop=function(){done=true};" +
  "var go=function(){if(done){return}if(scrollY>=y-1){done=true;return}scrollTo(0,y)};" +
  "addEventListener('load',go);addEventListener('resize',go);document.addEventListener('visibilitychange',go);" +
  "['wheel','keydown','touchstart','mousedown'].forEach(function(t){addEventListener(t,stop,{once:true,capture:true})});" +
  "var iv=setInterval(function(){go();n++;if(done){clearInterval(iv)}if(n>50){clearInterval(iv)}},100)}" +
  "var t=null;addEventListener('scroll',function(){clearTimeout(t);t=setTimeout(function(){P.postMessage({lwv:'scroll',y:Math.round(scrollY)},'*')},150)},{passive:true});" +
  "function kind(h){try{var u=new URL(h,location.href);" +
  "if(u.protocol==='mailto:'){return ['open',u.href]}" +
  "if(u.protocol==='obsidian:'){return ['note',u.href]}" +
  "if(u.protocol!=='http:'){if(u.protocol!=='https:'){if(/^(tel|file|sms|ftp|javascript):$/.test(u.protocol)){return ['bad',u.protocol]}return null}}" +
  "if(u.origin===location.origin){if(u.pathname!==location.pathname){if(/\\.x?html?$/i.test(u.pathname)){return ['nav',u.href]}}return ['same',u.href]}" +
  "return ['open',u.href]}catch(err){return null}}" +
  "function post(k){P.postMessage({lwv:k[0],url:k[1]},'*')}" +
  // 下載（a download）：隔離框沒有下載權限；把內容讀出來交給 Obsidian，由它確認是使用者點的、再跳存檔視窗
  "function dl(a){var n=a.getAttribute('download')||'';fetch(a.href).then(function(r){return r.arrayBuffer()}).then(function(buf){P.postMessage({lwv:'download',name:n,url:a.href.slice(0,200),data:buf},'*')}).catch(function(){})}" +
  "var oc=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.hasAttribute('download')){dl(this);return}return oc.call(this)};" +
  // 中鍵點連結（auxclick）也走同一套：不讓瀏覽器自己開新分頁
  // 用 composedPath 找連結：shadow DOM 裡的連結，e.target 只會是外面的宿主元素
  "function lk(e){var ps=e.composedPath?e.composedPath():[e.target];var a=null;for(var i=0;i-ps.length;i++){var x=ps[i];if(x){if(x.tagName){var tn=String(x.tagName).toLowerCase();if(tn==='a'||tn==='area'){a=x;break}}}}if(!a){return}" +
  "var h=a.getAttribute('href');if(h===null){h=a.getAttribute('xlink:href')}if(h===null){return}" +
  "if(a.hasAttribute('download')){e.preventDefault();dl(a);return}" +
  "var k=kind(h);if(k===null){return}" +
  "if(k[0]==='bad'){e.preventDefault();say(" + literal(ui.badProtocol) + "+' '+k[1]);return}" +
  "if(k[0]!=='same'){e.preventDefault();post(k);return}" +
  "var tg=a.getAttribute('target');var pl=!(e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey);if(pl){if(!tg){return}if(tg==='_self'){return}}e.preventDefault();location.assign(k[1])}" +
  "document.addEventListener('click',lk,true);document.addEventListener('auxclick',function(e){if(e.button===1){lk(e)}},true);" +
  "window.open=function(h){var k=kind(String(h));if(k){if(k[0]==='same'){location.assign(k[1])}else{if(k[0]!=='bad'){post(k)}}}return null};" +
  "}catch(err){}})();</script>"
  );
}

/** 禁止連外時插在最前面：拿掉 WebRTC（瀏覽器規則管不到它，可把資料送到外部；頁面拿不回來，因為它建的內嵌框對它是別的來源）。 */
export const RTC_OFF =
  "<script>(function(){['RTCPeerConnection','webkitRTCPeerConnection','RTCSessionDescription','RTCIceCandidate'].forEach(function(n){" +
  "try{Object.defineProperty(window,n,{value:undefined,writable:false,configurable:false})}catch(err){}})})();</script>";

/** 插在小程式前面：關掉頁面的網域名稱預先查詢（dns-prefetch 可把資料藏在網域名稱裡帶出去；瀏覽器不理回應標頭，只理這個）。 */
export const HEAD_PREFIX = '<meta http-equiv="x-dns-prefetch-control" content="off" />'; // 要自我結尾：XHTML 才不會壞

/** 找插入位置：<head> 後 → <html> 後 → doctype 後 → 最前面。註解、script、style 等裡面的字不算。 */
function insertAt(full: string, early = false): number {
  // 標頭標籤一定在檔案前段；只看前 64KB，避免怪檔（大量沒關閉的 <html）讓比對變得極慢
  const text = full.slice(0, 65536);
  const masked = text.replace(
    /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title|xmp|noscript|template)\b[\s\S]*?(?:<\/\1\s*>|$)/gi,
    (m) => " ".repeat(m.length),
  );
  if (early) return earlyInsertAt(text);
  // XHTML：插在 <html ...> 之後（比 <head> 前放的程式還早）；沒有就照舊
  for (const re of [/<html(?=[\s>])/i, /<head(?=[\s>])/i, /<!doctype/i]) {
    const end = tagEnd(masked, re);
    if (end > 0) return end;
  }
  return 0;
}

/**
 * 一般 HTML 的插入點：doctype 前面只有空白、註解（照 HTML 規則認：含 <!-->、<!--->、--!> 這些寫法）、
 * <? ...> 或 <! ...> 這類假註解 → 插在 doctype 後（不影響排版模式）；前面有任何別的東西（例如 <script>）、
 * 或找不到 doctype → 插在最前面（那種頁面本來就是怪異模式），確保小程式比頁面任何程式先跑。
 */
function earlyInsertAt(text: string): number {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (;;) {
    while (i < text.length && /[\t\n\f\r ]/.test(text[i])) i++;
    if (text.startsWith("<!--", i)) {
      if (text.startsWith("<!-->", i)) { i += 5; continue; }
      if (text.startsWith("<!--->", i)) { i += 6; continue; }
      const e1 = text.indexOf("-->", i + 4), e2 = text.indexOf("--!>", i + 4);
      if (e1 < 0 && e2 < 0) return 0;
      i = e2 >= 0 && (e1 < 0 || e2 < e1) ? e2 + 4 : e1 + 3;
      continue;
    }
    if (/^<!doctype/i.test(text.slice(i, i + 9))) {
      const gt = text.indexOf(">", i);
      return gt < 0 ? 0 : gt + 1;
    }
    if (text.startsWith("<?", i) || text.startsWith("<!", i)) {
      const gt = text.indexOf(">", i);
      if (gt < 0) return 0;
      i = gt + 1;
      continue;
    }
    return 0;
  }
}

/** 第一個符合的標籤開頭之後的第一個 >（線性時間；沒有 > 就回 -1）。 */
function tagEnd(text: string, start: RegExp): number {
  const m = start.exec(text);
  if (!m) return -1;
  const gt = text.indexOf(">", m.index + m[0].length);
  return gt < 0 ? -1 : gt + 1;
}

/**
 * 在 HTML 裡插入小程式，不破壞原本的編碼：
 * UTF-16（有 BOM）→ 解碼後插入、用原編碼寫回；UTF-8 BOM → BOM 留在最前；
 * 其他（含 Big5）→ 逐位元組（latin1）處理，原始位元組原封不動。
 */
/**
 * 把小程式插進 HTML。early＝true（一般 HTML）：插在 doctype 之後、頁面任何程式之前，
 * 確保小程式（例如拿掉 WebRTC）一定比頁面自己的程式先跑；early＝false（XHTML，前面不能有東西）：插在 <head> 後。
 */
export function injectSnippet(html: Uint8Array, snippet: string, early = false): Buffer {
  return Buffer.concat(snippetParts(Buffer.from(html), snippet, early));
}

/** 在原始緩衝區切兩片，只有前 65536 個字元需要解碼。UTF-16 末尾不足兩個位元組照舊捨去。 */
export function snippetParts(b: Buffer, snippet: string, early: boolean): Buffer[] {
  const be = b[0] === 0xfe && b[1] === 0xff;
  const wide = be || (b[0] === 0xff && b[1] === 0xfe);
  const bom = wide ? 2 : b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0;
  const width = wide ? 2 : 1;
  const encoding = wide ? "utf16le" : "latin1";
  const end = b.length - b.length % width;
  const head = b.subarray(bom, Math.min(end, bom + 65536 * width));
  const text = (be ? Buffer.from(head).swap16() : head).toString(encoding);
  const at = bom + width * insertAt(text, early);
  const code = Buffer.from(snippet, encoding);
  return [b.subarray(0, at), be ? code.swap16() : code, b.subarray(at, end)];
}

/** 外框頁的路徑前綴（以 . 開頭，不可能跟庫裡真正的檔案撞名：resolveServedPath 一律拒絕 . 開頭）。 */
export const WRAP_PREFIX = "/.lwv-wrap";

/** 每個分頁自己的來源：http://<通行碼>.localhost:<埠>（不同分頁＝不同網站＝瀏覽器放在不同程序）。 */
export function originFor(port: number, token: string): string {
  return `http://${token}.localhost:${port}`;
}

/** 分頁要載入的外框網址；外框再把真正的檔案放進裡面那層。 */
export function buildViewUrl(port: number, token: string, vaultPath: string, version: number, scrollY: number): string {
  const enc = vaultPath.split("/").map(encodeURIComponent).join("/");
  const y = scrollY > 0 ? `&lwvy=${Math.round(scrollY)}` : "";
  return `${originFor(port, token)}${WRAP_PREFIX}/${enc}?lwv=${version}${y}`;
}

/** 從 Host 標頭取出通行碼（必須剛好是「36 位十六進位.localhost:本伺服器埠」）。 */
export function tokenFromHost(host: string | undefined, port: number): string | null {
  if (!host) return null;
  const m = /^([0-9a-f]{36})\.localhost:(\d+)$/i.exec(host);
  if (!m || Number(m[2]) !== port) return null;
  return m[1].toLowerCase();
}

/** 外框頁的瀏覽器規則：自己只跑內嵌程式，裡面那層只能是本機這個來源（報表被導去外站時，瀏覽器直接拒絕）。 */
export function cspForWrapper(origin: string): string {
  return `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src ${origin}; base-uri 'none'; form-action 'none'`;
}

/**
 * 報表頁的瀏覽器規則。預設只能連本機這個來源（外部圖片、CDN、資料傳送都擋），
 * 表單只能送回本機、內嵌框只能是本機。allowExternal＝true 時才放行外部資源（表單仍只能送回本機）。
 */
export function cspForPage(origin: string, allowExternal: boolean): string {
  const ext = allowExternal ? " http: https:" : "";
  return [
    `default-src ${origin} data: blob: 'unsafe-inline' 'unsafe-eval'${ext}`,
    `form-action ${origin}`,
    `frame-src ${origin}${allowExternal ? " https:" : ""}`,
    `base-uri ${origin}`,
  ].join("; ");
}

/** 外框頁：放一個隔離框載入真正的檔案，只轉送裡面那層的訊息，並附上「使用者是不是剛點過報表」。 */
export function wrapperHtml(innerUrl: string): string {
  const js = JSON.stringify(innerUrl)
    .replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}iframe{border:0;width:100%;height:100%;display:block}</style></head><body>` +
    `<iframe id="f" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" allow="clipboard-write"></iframe>` +
    `<script>(function(){var f=document.getElementById('f');parent.postMessage({lwv:'ready'},'*');f.src=${js};` +
        // 外框先限流：每秒最多轉 20 則（報表洗訊息只會拖慢它自己的程序，不會拖到 Obsidian）
    // 外框先過濾（報表洗訊息只會拖慢它自己的程序，不會拖到 Obsidian）：每秒最多 20 則；
    // 開網址／開筆記／換頁／下載：使用者剛點過報表才轉；網址最長 8000 字、下載最大 200MB、提示最長 300 字
    // 不透明來源內的鍵盤操作可能只啟動內頁，外框另讀隔離世界驗證過的時間。
    `var w0=0,wn=0,sd='',sp='',st=0,sq=0;function act(){var u=navigator.userActivation,age=Date.now()-Number(document.documentElement.dataset.lwvAct);return !!(u&&u.isActive)||(age>=0&&age<5000)}` +
    `addEventListener('message',function(e){var d=e.data;if(!d||typeof d!=='object')return;`+
    // 報表換頁那一刻送的「存資料」到這裡時，送的那頁已經沒了（來源是 null）：只有 store 這一種可以收
    `if(e.source!==f.contentWindow){if(e.source!==null||d.lwv!=='store')return}`+
    `` +
    `if(d.lwv==='store'){if(typeof d.data==='string'&&d.data.length<=524288){sd=d.data;sp=typeof d.p==='string'?d.p.slice(0,4000):'';if(st){sq=1}else{parent.postMessage({lwv:'store',data:sd,p:sp},'*');st=setTimeout(function g(){if(sq){sq=0;parent.postMessage({lwv:'store',data:sd,p:sp},'*');st=setTimeout(g,500)}else{st=0}},500)}}return}` +
    `var now=Date.now();if(now-w0>1000){w0=now;wn=0}if(++wn>20)return;` +
    `if(d.lwv==='scroll'&&typeof d.y==='number'){parent.postMessage({lwv:'scroll',y:d.y},'*')}` +
    `else if(d.lwv==='say'&&typeof d.text==='string'){var cp=(typeof d.copy==='string'&&d.copy.length<=1000000&&act())?d.copy:'';parent.postMessage({lwv:'say',text:d.text.slice(0,300),copy:cp},'*')}` +
    `else if((d.lwv==='open'||d.lwv==='note'||d.lwv==='nav')&&typeof d.url==='string'&&d.url.length<=8000&&act()){parent.postMessage({lwv:d.lwv,url:d.url,act:true},'*')}` +
    `else if(d.lwv==='download'&&typeof d.name==='string'&&d.name.length<=300&&d.data instanceof ArrayBuffer&&d.data.byteLength<=209715200&&act()){parent.postMessage({lwv:'download',name:d.name,url:String(d.url||'').slice(0,300),data:d.data,act:true},'*')}});` +
    // 報表拿到鍵盤焦點時通知外掛（頁面在別的子框裡搶焦點時，主畫面收不到任何事件，實測）；附上「是不是使用者點的」
    // 外掛同意前（回 focus-ok），每 20 毫秒報一次；失去焦點後重新算
    `var fok=false,fl=0;addEventListener('message',function(e){if(e.source!==parent||!e.data)return;if(e.data.lwv==='focus-ok'){fok=true;if(e.data.restore){f.contentWindow.focus();f.contentWindow.postMessage({lwv:'restore',at:e.data.at},'*')}}if(e.data.lwv==='probe'){parent.postMessage({lwv:'focused',act:act(),probe:1,seq:e.data.seq},'*')}});` +
    // 外框（連同裡面的報表）失去焦點的那一刻告訴外掛（附上報表當時有沒有「你剛點過」的效力）：外掛看是不是整個視窗被切走、要不要作廢效力；
    // 有焦點時，效力一有變化（點了報表、5 秒過去）也告訴外掛；每 60 毫秒報一次平安（外掛據此判斷報表有沒有卡住）
    `var hf=false,la=false,hb=0;setInterval(function(){if(!document.hasFocus()){if(hf){hf=false;parent.postMessage({lwv:'left',act:act()},'*');delete document.documentElement.dataset.lwvAct}fok=false;return}if(!hf)hb=5;hf=true;if(++hb>=6){hb=0;parent.postMessage({lwv:'hb'},'*')}var a=act();if(a!==la){la=a;parent.postMessage({lwv:'act',v:a},'*')}if(fok)return;var n=Date.now();if(n-fl<20)return;fl=n;parent.postMessage({lwv:'focused',act:act()},'*')},10);` +
    // 報表想跳到本機以外的地方 → 瀏覽器依外框規則擋下並通知外框 → 轉告 Obsidian（提示並回到原檔）
    `document.addEventListener('securitypolicyviolation',function(e){if(e.effectiveDirective==='frame-src'){parent.postMessage({lwv:'blocked',url:String(e.blockedURI||'')},'*')}});` +
    `})();</script></body></html>`;
}

/**
 * 決定 HTML 要不要由伺服器指定編碼。
 * 頁面沒自己標（前 1024 位元組內沒有 meta charset／XML encoding、沒有 BOM），
 * 而且內容是合法 UTF-8、含非 ASCII 字 → 回 "utf-8"；其他情況回 null，交給頁面或瀏覽器判斷。
 * 原因：沒標編碼的 UTF-8 中文檔，Chromium 會猜成 windows-1252 變亂碼（實測）。
 */
export function htmlCharsetFor(html: Uint8Array): string | null {
  const b = Buffer.from(html.buffer, html.byteOffset, html.byteLength);
  const marked = markedCharset(b);
  if (marked !== undefined) return marked;
  return guessCharset(b);
}

function markedCharset(b: Buffer): string | null | undefined {
  if (b.length >= 2 && ((b[0] === 0xfe && b[1] === 0xff) || (b[0] === 0xff && b[1] === 0xfe))) return null;
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return null;
  // 註解裡的 <meta charset> 不算（瀏覽器也不理）：先把註解遮掉
  const head = b.subarray(0, 1024).toString("latin1").replace(/<!--[\s\S]*?(?:-->|$)/g, (m) => " ".repeat(m.length));
  // 頁面自己有標編碼：照它標的寫進回應（小程式插在最前面，會把它的標示推到瀏覽器只看的前 1024 位元組之外）
  const declared = declaredCharset(head);
  return declared ?? undefined;
}

/** 串流解碼保留跨段字元。最多八個壞字，所以正常字累計到 160 就足夠。 */
export async function scanCharset(b: Buffer, signal: AbortSignal): Promise<string | null> {
  const marked = markedCharset(b);
  if (marked !== undefined) return marked;
  const decoder = new TextDecoder("utf-8");
  const step = 128 * 1024;
  let bad = 0, good = 0;
  const timers = desktopModule("timers");
  for (let i = 0; i < b.length; i += step) {
    signal.throwIfAborted();
    const text = decoder.decode(b.subarray(i, i + step), { stream: i + step < b.length });
    for (let j = 0; j < text.length; j++) {
      const u = text.charCodeAt(j);
      if (u === 0xfffd) {
        if (++bad > 8) return null;
      } else if (u > 127 && (u < 0xdc00 || u > 0xdfff)) good++;
    }
    if (i + step < b.length) await new Promise<void>(resolve => timers.setImmediate(resolve));
  }
  return good > 0 && good >= bad * 20 ? "utf-8" : null;
}

function guessCharset(b: Buffer): string | null {
  if (!b.some((x) => x >= 0x80)) return null;
  // 容許少數壞位元組（檔尾被截斷、單一錯字）：壞字很少、正常中文字很多才算 UTF-8；Big5 會產生大量壞字，不會誤判
  const text = new TextDecoder("utf-8", { fatal: false }).decode(b);
  let bad = 0, good = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    if (c === 0xfffd) bad++;
    else if (c > 0x7f) good++;
  }
  if (bad === 0) return "utf-8";
  return bad <= 8 && good >= bad * 20 ? "utf-8" : null;
}

/**
 * 照瀏覽器的規則找頁面標的編碼：只認 <meta charset=…>，或 <meta http-equiv="content-type" content="…charset=…">；
 * 其他屬性裡出現的 "charset=" 不算。標成 utf-16 的（ASCII 相容的檔不可能是 utf-16）一律當 utf-8，跟瀏覽器一樣。
 */
function declaredCharset(head: string): string | null {
  const xml = /^\s*<\?xml[^>]*encoding\s*=\s*["']([^"']*)/i.exec(head);
  for (const m of head.matchAll(/<meta(?=[\s/])[^>]*>/gi)) {
    const attrs: Record<string, string> = {};
    for (const a of m[0].slice(5).matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g)) {
      const k = a[1].toLowerCase();
      if (!(k in attrs)) attrs[k] = a[2] ?? a[3] ?? a[4] ?? "";
    }
    let v: string | null = null;
    if ("charset" in attrs) v = attrs.charset;
    else if ((attrs["http-equiv"] ?? "").toLowerCase() === "content-type") {
      const c = /charset\s*=\s*["']?([^"';\s]+)/i.exec(attrs.content ?? "");
      if (c) v = c[1];
    }
    if (v !== null) return normalizeCharset(v);
  }
  return xml ? normalizeCharset(xml[1]) : null;
}

function normalizeCharset(v: string): string | null {
  const t = v.trim().toLowerCase();
  if (!/^[a-z0-9_.:-]{1,40}$/.test(t)) return null;
  if (/^(utf-16|utf-16le|utf-16be|unicode|ucs-2|csunicode|iso-10646-ucs-2|unicodefffe|unicodefeff)$/.test(t)) return "utf-8";
  return t;
}
