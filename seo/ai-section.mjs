// AI 工具集板块（/ai/）
// 数据模型：ai_collections（工具集，每集一个独立页面）← ai_tools（集内工具）
// 数据由站长在 admin.html「AI工具集」后台上传，这里只做静态渲染。
// 排版：左侧工具集导航 + 封面卡片流（有 logo 用 logo，无 logo 自动生成渐变字母封面）。
// 表不存在或为空时优雅降级：仍生成 /ai/index.html 导航首页（导航入口的落点），其余跳过。
import { mkdir, writeFile, rm, readdir, unlink } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { head, foot, crumb, jsonLd, SITE } from "./render.js";

// CSS 版本号 = 样式内容哈希（而非构建时间）：定时任务重跑时样式没变则版本号不变，
// 产物逐字节稳定（幂等），避免 CI 空提交；样式真变了 CDN 缓存也会自动失效。
let _aiCssCache = "";
function aiCss() {
  if (!_aiCssCache) {
    const ver = createHash("md5").update(AI_STYLESHEET).digest("hex").slice(0, 8);
    _aiCssCache = `\n<link rel="stylesheet" href="/ai/ai.css?v=${ver}">`;
  }
  return _aiCssCache;
}

// —— Supabase 连接信息从仓库 index.html 提取 ——
function supabaseCreds() {
  const h = readFileSync(join(process.cwd(), "index.html"), "utf8");
  const U = h.match(/SUPABASE_URL\s*=\s*['"]([^'"]+)['"]/)[1];
  const K = h.match(/SUPABASE_ANON_KEY\s*=\s*['"]([^'"]+)['"]/)[1];
  return { U, K };
}

// —— 每日追加层（2026-12-16）：ai_tools 表 anon 只读，无法自动入库，故把每日新增工具落到仓库文件。
// 这里读回后与库内工具合并，走同一套卡片/详情页/图标自托管/sitemap 渲染链路。
// 前端实时层 ai-live.js 通过 CFG.extraTools 拿到同一份数据，重绘时一并合并，避免「重绘冲掉工具」。
function readDailyExtras(ROOT) {
  try {
    const p = join(ROOT, "seo", "ai-daily-extra.json");
    if (!existsSync(p)) return [];
    const j = JSON.parse(readFileSync(p, "utf8"));
    const arr = Array.isArray(j.tools) ? j.tools : [];
    // 屏蔽名单：质量不达标且无法从库内删除（RLS 静默拒绝 DELETE）的工具，按 id 屏蔽展示
    //   Playground AI c439cbe6-7e48-47ab-a233-0db3857bfcdb：官网超时/无介绍/无 logo/无截图，2026-12-21
    const BLOCK = new Set(["c439cbe6-7e48-47ab-a233-0db3857bfcdb"]);
    // 只保留字段齐全的项；collection_slug 用于运行时反查 collection_id
    return arr.filter((t) => t && t.id && t.name && t.url && (t.collection_slug || t.collection_id) && !BLOCK.has(t.id));
  } catch (e) {
    console.warn(`⚠ 读取每日追加工具失败：${e.message}`);
    return [];
  }
}

const FFD = "\uFFFD";
const ffdCount = (s) => String(s).split(FFD).length - 1;
const hasFFD = (row) => Object.values(row).some((v) => typeof v === "string" && v.includes(FFD));

async function fetchTable(U, K, table) {
  const url = `${U}/rest/v1/${table}?select=*`;
  const H = { apikey: K, Authorization: `Bearer ${K}` };
  // 代理（腾讯云 CloudBase）偶发 502 Bad Gateway / timeout，实测几十秒到几分钟内自愈。
  // 这里以前不重试，一次抖动就让整站生成中断（CI 三次都撞上 = 站点 5 分钟不更新）。
  // 只对 5xx 与网络错误重试；4xx 是逻辑问题，重试无意义。
  let r = null;
  let lastErr = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      r = await fetch(url, { headers: H });
    } catch (e) {
      r = null;
      lastErr = e.message;
    }
    if (r && r.ok) break;
    if (r && r.status < 500) break;
    if (r) lastErr = `HTTP ${r.status}`;
    if (attempt < 2) {
      const wait = 700 * (attempt + 1);
      console.warn(`⚠ 拉取 ${table} 第 ${attempt + 1} 次失败（${lastErr.slice(0, 60)}），${wait}ms 后重试`);
      await new Promise((s) => setTimeout(s, wait));
    }
  }
  if (!r || !r.ok) {
    if (r && r.status === 404) {
      const body = await r.text().catch(() => "");
      if (/does not exist|relation/i.test(body)) {
        console.log(`AI 板块：表 ${table} 尚未创建，跳过（请先在 Supabase 执行 seo/ai-schema.sql）`);
        return null;
      }
    }
    const detail = r && r.status >= 500 ? (await r.text().catch(() => "")).slice(0, 200) : lastErr;
    throw new Error(`拉取 ${table} 失败: ${r ? r.status : "network"} ${detail}`);
  }
  const rows = await r.json();
  // 代理传输偶发截断多字节字符（U+FFFD，位置随机）：对损坏行按 id 单条重拉治愈
  for (const row of rows.filter(hasFFD)) {
    for (let i = 0; i < 5 && hasFFD(row); i++) {
      try {
        const rr = await fetch(`${U}/rest/v1/${table}?select=*&id=eq.${encodeURIComponent(row.id)}`, {
          headers: { apikey: K, Authorization: `Bearer ${K}` },
        });
        const fresh = (await rr.json())[0];
        if (!fresh) break;
        for (const [k, v] of Object.entries(fresh)) {
          if (typeof v !== "string") continue;
          if (!v.includes(FFD)) row[k] = v;
          else if (typeof row[k] === "string" && row[k].includes(FFD) && ffdCount(v) < ffdCount(row[k])) row[k] = v;
        }
      } catch {
        /* 单条重拉失败不致命，下一轮再试 */
      }
      await new Promise((res) => setTimeout(res, 300));
    }
  }
  const stillBad = rows.filter(hasFFD).map((x) => x.name || x.id);
  if (stillBad.length) console.warn(`⚠ AI 表 ${table} 治愈后仍有乱码: ${stillBad.join(", ")}`);
  return rows;
}

// —— 图标地址：logo 优先；历史数据把图床链接存在 icon 字段的，同样当图片用 ——
// 与 seo/ai-live.js 的 picUrl() 必须完全同规则，否则静态页有图、前端实时补丁会退化成字母。
function picUrlOf(item) {
  const logo = String(item.logo || "").trim();
  if (/^https?:\/\//i.test(logo)) return logo;
  const icon = String(item.icon || "").trim();
  if (/^https?:\/\//i.test(icon)) return icon;
  return "";
}

// —— 封面：有图用图（懒加载 + 失败重试一次再降级），否则按名称生成稳定的渐变字母封面 ——
// 同源图标用相对路径输出：本地可验证、线上同源少一次 DNS；og:image 仍用绝对地址
const imgSrc = (u) => (u.startsWith(SITE + "/") ? u.slice(SITE.length) : u);

function coverHtml(item, cls) {
  const src = picUrlOf(item);
  if (src) {
    const nameArg = JSON.stringify(String(item.name || "AI")).replace(/"/g, "&quot;");
    return `<img class="${cls}" src="${esc(imgSrc(src))}" alt="${esc(item.name)} 封面" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="aiImgErr(this,${nameArg},'${cls}')">`;
  }
  return aiFallback(item.name, cls);
}
// —— 图标自托管：把图床图片下载到 /assets/ai-logos/，避免第三方图床抖动/被拦导致 logo 变字母 ——
// 文件名 = URL 的 md5 前 10 位 + 原扩展名：URL 不变则文件名不变，产物逐字节稳定（幂等）。
// 下载失败时保留外链（页面仍能显示），不会让整次生成失败。
const LOGO_EXT_RE = /\.(png|jpe?g|webp|gif|svg|ico|avif)$/i;
async function localizeLogos(ROOT, items) {
  const dir = join(ROOT, "assets", "ai-logos");
  await mkdir(dir, { recursive: true }).catch(() => {});
  const existing = new Map();
  for (const f of await readdir(dir).catch(() => [])) {
    const m = f.match(/^([0-9a-f]{10})\.([a-z0-9]+)$/i);
    if (m) existing.set(m[1].toLowerCase(), f);
  }
  const used = new Set();
  let fresh = 0, reused = 0, failed = 0;
  for (const it of items) {
    // 官网 favicon 可能是 data:image/...;base64 内联图标，同样落盘自托管，避免卡片退化为字母封面
    const inline = /^data:image\/([a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(String(it.logo || "").trim());
    const url = inline ? String(it.logo).trim() : picUrlOf(it);
    if (!url) continue;
    const key = createHash("md5").update(url).digest("hex").slice(0, 10);
    if (existing.has(key)) {
      const f = existing.get(key);
      used.add(f);
      it.logo = `${SITE}/assets/ai-logos/${f}`;
      reused++;
      continue;
    }
    try {
      let type = "", buf;
      if (inline) {
        type = `image/${inline[1].toLowerCase()}`;
        buf = Buffer.from(inline[2].replace(/\s+/g, ""), "base64");
      } else {
        const r = await fetch(url, {
          signal: AbortSignal.timeout(20000),
          headers: { "user-agent": "Mozilla/5.0 (compatible; lezhesoft-logo-sync)" },
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        type = (r.headers.get("content-type") || "").toLowerCase();
        if (type && !/^image\//.test(type)) throw new Error(`content-type ${type}`);
        buf = Buffer.from(await r.arrayBuffer());
      }
      if (!buf.length) throw new Error("空文件");
      if (buf.length > 3 * 1024 * 1024) throw new Error(`过大 ${buf.length}B`);
      const urlExt = (url.split("?")[0].match(LOGO_EXT_RE) || [])[1] || "";
      const ext = (type.includes("jpeg") ? "jpg"
        : type.includes("png") ? "png"
        : type.includes("webp") ? "webp"
        : type.includes("gif") ? "gif"
        : type.includes("svg") ? "svg"
        : type.includes("avif") ? "avif"
        : type.includes("x-icon") || type.includes("vnd.microsoft.icon") ? "ico"
        : urlExt || "png").toLowerCase();
      const name = `${key}.${ext}`;
      await writeFile(join(dir, name), buf);
      existing.set(key, name);
      used.add(name);
      it.logo = `${SITE}/assets/ai-logos/${name}`;
      fresh++;
    } catch (e) {
      failed++;
      console.warn(`⚠ 图标自托管失败（保留外链）${it.name || it.id}: ${e.message}`);
    }
  }
  // 清掉换过 URL 的旧图，避免 assets 无限增长
  let pruned = 0;
  for (const f of await readdir(dir).catch(() => [])) {
    if (used.has(f) || !/^[0-9a-f]{10}\.[a-z0-9]+$/i.test(f)) continue;
    await unlink(join(dir, f)).catch(() => {});
    pruned++;
  }
  console.log(`AI 图标自托管：新下载 ${fresh} / 复用 ${reused} / 失败 ${failed} / 清理 ${pruned}`);
}

// —— 分区图标：统一线性 SVG（替代 emoji / emoji 风图片），按 slug 关键词配色 ——
const SEC_ICONS = [
  [/xiezuo|write|写作/, { c: "#0b66f0", bg: "rgba(11,102,240,.09)", d: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>' }],
  [/photo|tuxiang|pic|image|huihua|图像|绘画/, { c: "#7a3ff2", bg: "rgba(122,63,242,.09)", d: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>' }],
  [/shipin|video|视频/, { c: "#e74c3c", bg: "rgba(231,76,60,.09)", d: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m10 9 5 3-5 3Z"/>' }],
  [/yinyue|yinpin|music|audio/, { c: "#e67e22", bg: "rgba(230,126,34,.10)", d: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>' }],
  [/duihua|chat|bot|zhushou|对话|助手/, { c: "#0a8f4d", bg: "rgba(16,163,74,.10)", d: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8Z"/>' }],
  [/code|dev|biancheng|kaifa|编程|开发/, { c: "#16a085", bg: "rgba(22,160,133,.10)", d: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>' }],
  [/bangong|office|xiaolv|办公|效率/, { c: "#d98b00", bg: "rgba(240,160,0,.10)", d: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>' }],
];
// 设计、图文、新上线的线性 SVG 图标（补齐 SEC_ICONS 未覆盖的分类）
const EXTRA_SEC_ICONS = [
  [/sheji|design|设计/, { c: "#e84393", bg: "rgba(232,67,147,.09)", d: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5a4.5 4.5 0 1 0 0 7"/><path d="M12 3v18"/>' }],
  [/tuwen|图文|文档|ppt|word/, { c: "#0aa6a6", bg: "rgba(10,166,166,.10)", d: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/>' }],
  [/new|上新/, { c: "#ff6a3d", bg: "#fff1e8", d: '<path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6 7.7 7.7M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/><circle cx="12" cy="12" r="3.2"/>' }],
];
const SEC_ICON_DEFAULT = { c: "#0b66f0", bg: "rgba(11,102,240,.09)", d: '<path d="m12 3 1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3Z"/>' };
function secIconData(slug) {
  const s = String(slug || "").toLowerCase();
  const hit = [...SEC_ICONS, ...EXTRA_SEC_ICONS].find(([re]) => re.test(s));
  return hit ? hit[1] : SEC_ICON_DEFAULT;
}
function secIcon(slug, lg) {
  const ico = secIconData(slug);
  return `<span class="ai-sec-ico${lg ? " lg" : ""}" style="color:${ico.c};background:${ico.bg}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ico.d}</svg></span>`;
}
// 侧栏 / 分区标题统一用同一套线性 SVG（替代 emoji），与实时层 ai-live.js 的 secIcon() 成对
function catEmoji(slug) {
  return secIcon(slug);
}
function catName(name) {
  return String(name || "").replace(/^Ai\b/i, "AI");
}

function aiFallback(name, cls) {
  const s = String(name || "AI");
  const ch = [...s][0] || "A";
  return `<span class="${cls} ai-cover-fb" style="background:linear-gradient(135deg,#0b66f0,#6c5ce7)">${esc(ch)}</span>`;
}
// 兜底脚本注入 <head>：必须早于卡片解析，否则首屏图片先报错时 aiImgErr 还不存在，会留下破图
// 首页搜索框：纯前端按名称/简介过滤工具卡片，输入即时生效；不依赖数据库，静态页可用。
const SEARCH_SNIPPET = `<script>document.addEventListener('input',function(e){if(!e.target||e.target.id!=='aiSearch')return;var q=(e.target.value||'').trim().toLowerCase();document.querySelectorAll('#aiHubBody .ai-card').forEach(function(c){var t=(c.getAttribute('title')||'')+' '+c.textContent;if(!q||t.toLowerCase().indexOf(q)>-1){c.classList.remove('ai-search-hit-out');}else{c.classList.add('ai-search-hit-out');}});});</script>`;
// 首页页签（全部工具 / 常用 / 最新收录）：纯 DOM 重排，不请求接口；静态页与实时重绘层（ai-live.js 重绘后回调 window.aiApplyTab）共用。
// 常用 = 编辑精选的高频工具（按 HOT 名单顺序）；最新收录 = 按收录日期倒序、同日按 sort 倒序。
const TAB_SNIPPET = `<script>(function(){var HOT=['豆包','DeepSeek','腾讯元宝','千问','Claude','Gemini','Perplexity','即梦AI','可灵AI','通义万相','Midjourney','Suno','海螺 AI','Runway','Cursor','Figma AI','美图AI PPT','秘塔写作猫'];function norm(s){return String(s||'').replace(/\\s+/g,'').toLowerCase();}window.aiApplyTab=function(tab){tab=(tab==='hot'||tab==='new')?tab:'all';window.__aiTab=tab;var hub=document.getElementById('aiHubBody');if(!hub)return;hub.className='ai-tab-'+tab;var btns=hub.querySelectorAll('.ai-hero-tabs [data-tab]');for(var b=0;b<btns.length;b++){var on=btns[b].getAttribute('data-tab')===tab;btns[b].classList.toggle('on',on);btns[b].setAttribute('aria-selected',on?'true':'false');}var old=document.getElementById('aiTabPanel');if(tab==='all'){if(old&&old.parentNode)old.parentNode.removeChild(old);return;}var seen={},list=[];var cs=hub.querySelectorAll('.ai-sec[data-cat] .ai-cards .ai-card');for(var i=0;i<cs.length;i++){var c=cs[i],k=c.getAttribute('href')||c.getAttribute('data-ai-live')||c.getAttribute('data-name');if(!k||seen[k])continue;seen[k]=1;list.push(c);}var picked=[];if(tab==='hot'){for(var h=0;h<HOT.length;h++){var key=norm(HOT[h]);for(var j=0;j<list.length;j++){if(norm(list[j].getAttribute('data-name'))===key){picked.push(list[j]);break;}}}if(!picked.length)picked=list.slice(0,18);}else{picked=list.slice().sort(function(x,y){var dx=x.getAttribute('data-day')||'',dy=y.getAttribute('data-day')||'';if(dx!==dy)return dx<dy?1:-1;return (Number(y.getAttribute('data-sort'))||0)-(Number(x.getAttribute('data-sort'))||0);});}var panel=old;if(!panel){panel=document.createElement('section');panel.id='aiTabPanel';panel.className='ai-sec ai-tab-panel';hub.appendChild(panel);}var isHot=tab==='hot';var icon=isHot?'<span class="ai-sec-ico" style="color:#e84393;background:rgba(232,67,147,.09)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z"/></svg></span>':'<span class="ai-sec-ico" style="color:#ff6a3d;background:#fff1e8"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6 7.7 7.7M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/><circle cx="12" cy="12" r="3.2"/></svg></span>';panel.innerHTML='<div class="ai-sec-head">'+icon+'<h2>'+(isHot?'常用工具':'最新收录')+'</h2><span class="ai-sec-meta">'+(isHot?'编辑精选 · 日常高频使用 · '+picked.length+' 款':'按收录时间倒序 · 共 '+picked.length+' 款')+'</span></div><div class="ai-cards"></div>';var grid=panel.querySelector('.ai-cards');for(var p=0;p<picked.length;p++)grid.appendChild(picked[p].cloneNode(true));var inp=document.getElementById('aiSearch');if(inp&&inp.value&&inp.value.trim()){inp.dispatchEvent(new Event('input',{bubbles:true}));}};document.addEventListener('click',function(e){var t=e.target;if(!t||!t.closest)return;var tabBtn=t.closest('.ai-hero-tabs [data-tab]');if(tabBtn){e.preventDefault();window.aiApplyTab(tabBtn.getAttribute('data-tab'));var hub=document.getElementById('aiHubBody');var hero=hub&&hub.querySelector('.ai-hero');if(hero&&window.__aiTab!=='all'){var y=hero.getBoundingClientRect().top+window.pageYOffset-72;if(window.pageYOffset>y)window.scrollTo({top:y,behavior:'smooth'});}return;}var jump=t.closest('.ai-quick-card,.ai-side-item');if(jump&&window.__aiTab&&window.__aiTab!=='all'){window.aiApplyTab('all');}});})();</script>`;
const FALLBACK_SNIPPET = `<script>function aiFallback(n,c){var s=String(n||'AI'),ch=[...s][0]||'A';return '<span class="'+c+' ai-cover-fb" style="background:linear-gradient(135deg,#0b66f0,#6c5ce7)">'+ch+'</span>';}function aiImgErr(el,n,c){if(el.getAttribute("data-retrying"))return;var s=el.getAttribute("src")||"";if(!s){el.outerHTML=aiFallback(n,c);return;}el.setAttribute("data-retrying","1");var im=new Image();im.className=el.className;im.alt=el.alt;im.decoding="async";im.referrerPolicy="no-referrer";im.onload=function(){if(el.isConnected)el.replaceWith(im);else el.parentNode&&el.parentNode.replaceChild(im,el);};im.onerror=function(){if(el.isConnected)el.outerHTML=aiFallback(n,c);};im.src=s+(s.indexOf("?")>-1?"&":"?")+"r="+Date.now();}</script>`;

// —— 工具卡片（ai-bot.cn 同款：圆形图标 + 名称/一句话简介，无角标；点击进站内详情页）——
// data-name / data-day / data-sort 供首页「常用 / 最新收录」页签在前端重排卡片用（静态页与实时重绘层一致）。
function toolCard(t) {
  const day = String(t.added_on || t.created_at || "").slice(0, 10);
  return `<a class="ai-card" href="${toolDetailUrl(t)}" title="${esc(t.summary || t.name)}" data-name="${esc(t.name)}" data-day="${esc(day)}" data-sort="${Number(t.sort) || 0}">
  ${coverHtml(t, "ai-cover")}
  <span class="ai-card-main"><span class="ai-card-name">${esc(t.name)}${t._isNew ? '<span class="ai-new-badge">新</span>' : ""}</span><span class="ai-card-summary">${esc(t.summary || "")}</span></span>
</a>`;
}

// —— 工具详情页 URL：slug 字段优先，缺省用 id 前 8 位，防冲突 ——
function toolSlug(t) {
  const s = String(t.slug || "").trim().toLowerCase().replace(/[^a-z0-9-]/g, "").replace(/^-+|-+$/g, "");
  return s || `t-${String(t.id || "").replace(/-/g, "").slice(0, 8)}`;
}
let SLUG_MAP = new Map(); // id → 最终落盘 slug（防冲突后缀在这里生效）

// —— 前端实时层配置（2026-11-03）——
// 后台保存后 /ai/ 页面要能立刻反映，不能等 generate.mjs 重跑。做法：页面里带一份
// 「生成时的数据指纹 + 已生成详情页清单」，浏览器加载后再拉一次库比对，不一致才重绘。
let LIVE_CFG = null;
let LIVE_VER = "";
function liveTag() {
  if (!LIVE_CFG) return "";
  const json = JSON.stringify(LIVE_CFG).replace(/</g, "\\u003c");
  return `<script>window.__AI_LIVE__=${json}</script>\n<script src="/ai/live.js?v=${LIVE_VER}" defer></script>`;
}
// 指纹只认「结构字段」：新增/删除/排序/上下架/收费模式变化才重绘。
// 刻意不含 name/summary/intro——代理传输会把汉字随机截成 U+FFFD，文本参与指纹会导致
// 两端永远不相等、每次访问都白重绘一次；文本改动交给详情页的容错补丁和下一次生成。
function aiSig(cols, tools) {
  const cmp = (x, y, k) =>
    (x.sort || 0) - (y.sort || 0) ||
    (String(x[k]) < String(y[k]) ? -1 : String(x[k]) > String(y[k]) ? 1 : 0);
  const cs = [...cols].sort((a, b) => cmp(a, b, "id"));
  const ts = [...tools].sort((a, b) => cmp(a, b, "id"));
  const s =
    cs.map((c) => [c.id, c.slug, c.sort, c.is_published].join("|")).join("~") +
    "#" +
    ts.map((t) => [t.id, t.collection_id, t.sort, t.is_published, t.pricing, t.slug].join("|")).join("~");
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36) + "-" + s.length;
}
function toolDetailUrl(t) {
  const slug = SLUG_MAP.get(t.id) || toolSlug(t);
  return `${SITE}/ai/tool/${slug}.html`;
}

// —— 详情页：左侧详细介绍大卡 + 右侧悬浮操作栏（仿 ai.bemcss.com 工具详情） ——
export function renderAiToolDetail(t, col, collections, siblings) {
  const desc = detailDesc(t, col);
  const canonical = toolDetailUrl(t);
  const tags = String(t.tags || "").split(/[,，、]/).map((x) => x.trim()).filter(Boolean);
  const shots = String(t.screenshots || "").split(/[\n,，]/).map((x) => x.trim()).filter((u) => /^https?:\/\//i.test(u)).slice(0, 8);
  const introParas = String(t.intro || "")
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p)}</p>`)
    .join("\n");
  const logo = String(t.logo || "").trim();
  let domain = "";
  try {
    domain = new URL(t.url).hostname.replace(/^www\./, "");
  } catch {
    domain = String(t.url || "").replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  }
  const createdAt = t.created_at
    ? new Date(t.created_at).toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" })
    : "持续更新";

  const html =
    head(title4Tool(t, col), desc, canonical, `<meta property="og:image" content="${esc(logo || `${SITE}/og-cover.png`)}">` + aiCss() + FALLBACK_SNIPPET) +
    `
<main>
${crumb([
    { name: "首页", url: `${SITE}/` },
    { name: "AI 工具集", url: `${SITE}/ai/index.html` },
    { name: col.name, url: `${SITE}/ai/${esc(col.slug)}.html` },
    { name: t.name },
  ])}
<div class="ai-detail-grid">
<article class="ai-intro-card">
  <div class="ai-overline">详细介绍</div>
  <h1>${esc(t.name)}</h1>
  ${tags.length ? `<div class="ai-detail-meta">${tags.map((g) => `<span class="chip">${esc(g)}</span>`).join("")}</div>` : ""}
  ${introParas || `<p>${esc(t.summary || `${t.name} 的功能介绍整理中。`)}</p>`}
  ${shots.length ? `<div class="ai-intro-sub">产品截图</div><div class="ai-shots">${shots.map((u, i) => `<a class="ai-shot" href="${esc(u)}" target="_blank" rel="noopener" title="查看大图"><img src="${esc(u)}" alt="${esc(t.name)} 截图${i + 1}" loading="lazy" referrerpolicy="no-referrer"></a>`).join("")}</div>` : ""}
</article>
<aside class="ai-aside">
  <div class="ai-aside-card ai-detail-info">
    <div class="ai-detail-title"><h2>${esc(t.name)}</h2><span class="ai-badge ${badgeClass(t.pricing)}">${esc(t.pricing || "免费")}</span></div>
    <p class="ai-card-summary">${esc(t.summary || "")}</p>
    <a class="ai-site-btn" rel="nofollow noopener" target="_blank" href="${esc(t.url)}"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="M10 14 21 3"/></svg>访问官网</a>
    <div class="ai-aside-cap">工具信息</div>
    <dl class="ai-info">
      <div class="ai-info-row"><dt>收费模式</dt><dd>${esc(t.pricing || "免费")}</dd></div>
      <div class="ai-info-row"><dt>所属工具集</dt><dd><a href="${SITE}/ai/${esc(col.slug)}.html">${esc(col.name)} ›</a></dd></div>
      <div class="ai-info-row"><dt>官网域名</dt><dd><a rel="nofollow noopener" target="_blank" href="${esc(t.url)}">${esc(domain)}</a></dd></div>
      <div class="ai-info-row"><dt>收录时间</dt><dd>${createdAt}</dd></div>
    </dl>
    <div class="ai-aside-cap">作者信息</div>
    <a class="ai-author" href="${SITE}/"><span class="ai-author-logo">乐</span><span class="ai-author-txt"><b>乐哲软件</b><i>官方收录 · 持续更新</i></span><span class="ai-side-arr">›</span></a>
    <a class="ai-author-more" href="${SITE}/ai/${esc(col.slug)}.html">查看同类工具<span class="arr">›</span></a>
  </div>
</aside>
</div>
${siblings.length ? `<section class="ai-detail-sec"><h2>同类工具推荐</h2><div class="ai-cards">${siblings.map(toolCard).join("\n")}</div></section>` : ""}
<p class="ai-back"><a href="${SITE}/ai/index.html">← 全部工具集</a></p>
</main>
${jsonLd({
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: t.name,
    url: t.url,
    description: desc,
    applicationCategory: "AI Tool",
    offers: { "@type": "Offer", price: "0", priceCurrency: "CNY" },
  })}
${liveTag()}
${foot("ai-tool-" + toolSlug(t))}`;
  return { html };
}

function title4Tool(t, col) {
  // 工具集名若已以「工具」结尾（如「Ai办公工具」），再拼「工具详解」会变成「工具工具详解」
  const cat = String(col?.name || "").trim();
  const suffix = !cat ? "工具详解" : /工具$/.test(cat) ? "详解" : "工具详解";
  return `${t.name}怎么样 - ${cat}${suffix} | 乐哲软件`.slice(0, 60);
}
function detailDesc(t, col) {
  const clean = (s) => String(s || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
  const intro = clean(t.intro);
  const summary = clean(t.summary);
  let d = `${t.name}怎么样？${intro || summary}`;
  const pad = `本页整理${t.name}的官网入口、功能介绍与封面截图，属乐哲软件 AI 工具集「${col.name}」收录的${t.pricing || "免费"}工具，附同类工具推荐，持续更新。`;
  while (d.length < 100 && pad.length) d += pad[d.length % pad.length] === undefined ? "" : pad.slice(0, Math.min(pad.length, 100 - d.length));
  if (d.length < 100) d += pad;
  if (d.length > 165) d = d.slice(0, 157).replace(/[,，。;；\s]+$/, "") + "…";
  return d;
}

// —— 页面渲染 ——

// —— 页面渲染 ——
// 注意：hub 列表页不要加任何描述导语/段落（用户 2026-11-04 明确要求，靠卡片+分类页对比表保文字量）。

// 参考 ai-bot.cn 的快捷彩色入口卡片（分类锚点跳转，帮助用户快速定位）
const QUICK_ENTRIES = [
  { slug: "ai-xiezuo", tone: "blue" },
  { slug: "photo", tone: "green" },
  { slug: "ai-shiping", tone: "pink" },
  { slug: "ai-biancheng", tone: "purple" },
  { slug: "ai-chat", tone: "cyan" },
  { slug: "ai-bangong", tone: "orange" },
];

export function renderAiHub(collections, byCollection, recentTools = [], freshDay = "") {
  const title = "AI工具集大全 - 免费AI工具导航推荐2026 | 乐哲软件";
  const desc =
    "AI工具集大全，收录ChatGPT等热门免费AI工具，按AI对话、写作、绘画图像、视频音频、编程开发、办公效率等场景分类整理，逐个标注收费模式与适用人群，帮你快速找到好用的工具。精选AI工具导航，持续增补更新，找AI工具收藏这一页就够了。每个合集附官网入口、收费模式对比与挑选建议，适合一次看全再决定试哪款。";
  const canonical = `${SITE}/ai/index.html`;
  const hasContent = collections.length > 0;
  const totalCount = collections.reduce((n, c) => n + (byCollection[c.slug] || []).length, 0);

  // 左侧固定分类栏（参考 ai-bot.cn）：品牌 + 全部分类锚点 + 今日上新高亮
  const sideNav = collections
    .map((c) => {
      const n = (byCollection[c.slug] || []).length;
      return `<a class="ai-side-item" href="#${esc(c.slug)}"><span class="ai-side-emoji">${catEmoji(c.slug)}</span><span>${esc(catName(c.name))}</span>${n ? `<span class="ai-side-num">${n}</span>` : ""}</a>`;
    })
    .join("\n  ");

  // Hero + 搜索：搜索框为纯前端本地筛选，输入即高亮/过滤下方工具卡片
  const hero = `<section class="ai-hero">
  <h1 class="ai-hero-mark"><span class="ai-hero-logo" aria-hidden="true">乐</span> AI工具集</h1>
  <p class="ai-hero-sub">发现好用的 AI 工具 · 每天更新 · 国内外精选收录</p>
  <div class="ai-hero-tabs" role="tablist" aria-label="工具筛选"><button type="button" class="on" role="tab" aria-selected="true" data-tab="all">全部工具</button><button type="button" role="tab" aria-selected="false" data-tab="hot">常用</button><button type="button" role="tab" aria-selected="false" data-tab="new">最新收录</button></div>
  <div class="ai-hero-search">
    <input id="aiSearch" class="ai-hero-input" type="search" placeholder="搜索 AI 工具名称或用途，如：写作、绘画、编程" autocomplete="off" aria-label="搜索AI工具">
    <span class="ai-hero-search-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></span>
  </div>
  <div class="ai-hero-search-tip">收录 <b>${totalCount}</b> 款工具 · <b>${collections.length}</b> 个分类 · 今日上新 <b>${recentTools.length}</b> 款</div>
</section>`;

  // 彩色快捷入口（有工具的分类才显示，最多 6 个）
  const quickList = QUICK_ENTRIES.filter((q) => (byCollection[q.slug] || []).length);
  const quick = quickList.length
    ? `<div class="ai-quick">${quickList
        .map(
          (q) => `<a class="ai-quick-card q-${q.tone}" href="#${esc(q.slug)}">${secIcon(q.slug, true)}<b>${esc(catName((collections.find((c) => c.slug === q.slug) || {}).name || q.slug))}</b></a>`
        )
        .join("\n  ")}</div>`
    : "";

  // 今日上新：当天新增工具全部列出，不做数量截断
  const latest = recentTools.length
    ? `<section class="ai-sec ai-latest" id="aiLatest">
  <div class="ai-sec-head">${secIcon("new")}<h2>今日上新</h2><span class="ai-sec-meta">${esc(freshDay)} · 全部 ${recentTools.length} 款</span></div>
  <div class="ai-cards">${recentTools.map(toolCard).join("\n")}</div>
</section>`
    : "";

  // 分类网格全量展示：不截断，新工具不被折叠
  const sections = collections
    .map((c) => {
      const tools = byCollection[c.slug] || [];
      if (!tools.length) return "";
      return `<section class="ai-sec" data-cat="1" id="${esc(c.slug)}">
  <div class="ai-sec-head"><span class="ai-sec-ico">${catEmoji(c.slug)}</span>
  <h2>${esc(catName(c.name))}</h2>
  <a class="ai-sec-more" href="${SITE}/ai/${esc(c.slug)}.html">查看更多 »</a></div>
  <div class="ai-cards">${tools.map(toolCard).join("\n")}</div>
</section>`;
    })
    .filter(Boolean)
    .join("\n");

  const body = hasContent
    ? `<div id="aiHubBody" class="ai-tab-all">${hero}${quick}${latest}${sections || `<div class="ai-empty"><p>各工具集正在整理中，很快上线。</p></div>`}</div>`
    : `<div class="ai-empty"><p>各工具集正在整理中，很快上线。</p><p>计划方向：AI 对话助手、AI 写作、AI 绘画图像、AI 视频音频、AI 编程开发、AI 办公效率等，每个方向一个独立工具集。</p></div>`;

  const html =
    head(title, desc, canonical, `<meta property="og:image" content="${SITE}/og-cover.png">` + aiCss() + FALLBACK_SNIPPET + SEARCH_SNIPPET + TAB_SNIPPET) +
    `
<main class="ai-hub">
<div class="ai-hub-layout">
<aside class="ai-sidebar" aria-label="AI工具分类侧栏">
  <div class="ai-side-brand"><span class="ai-side-logo" aria-hidden="true">乐</span> AI工具集</div>
  <nav class="ai-side-nav">
  ${recentTools.length ? `<a class="ai-side-item on" href="#aiLatest"><span class="ai-side-emoji">🆕</span><span>今日上新</span><span class="ai-side-num">${recentTools.length}</span></a>` : ""}
  ${sideNav}
  </nav>
  <div class="ai-side-foot">每天更新 · 精选收录</div>
</aside>
<div class="ai-hub-main">
${body}
</div>
</div>
</main>
${jsonLd({
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: "AI 工具集",
    description: desc,
    url: canonical,
  })}
${jsonLd({
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "乐哲软件官网", item: `${SITE}/` },
      { "@type": "ListItem", position: 2, name: "AI 工具集", item: canonical },
    ],
  })}
${liveTag()}
${foot("aihub")}`;
  return { html };
}

// —— 工具集对比表 + 选择建议（2026-11-03）——
// 此前分类页只有封面卡片，纯文字仅 159/168 字，被 optimize.mjs 判为薄内容；
// 详情页的 intro 不往列表页搬（避免与详情页正文重复），只摘 summary 定位 + 收费模式做成对比表，
// 再按真实数据（款数 / 收费分布）写选购提示，不套统一模板句。
function plainText(s) {
  return String(s || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
}
// 描述长度红线 150–165 字：必应站长 2026-12-17 提示「元描述过短，建议 150-160 字符」，
// 且原先 100 字红线会让描述被硬切成半句（「适合…」）。后台 description 常年留空，
// 这里按真实数据垫句补到 150 字以上，超长优先按完整句号收尾，避免摘要里出现断句。
function fitDesc(base, col) {
  const pads = [
    `本页为乐哲软件 AI 工具集「${col.name}」索引，逐个列出工具的定位、收费模式与官网入口，并附快速对比表和挑选建议，适合同类工具拿不定主意时先横向比一遍，内容随后台收录持续更新。`,
    `乐哲软件 AI 工具集按使用场景整理合集，逐个标注收费模式与适用人群，找同类工具先来这里横向对比，再决定试哪一款。`,
    `收录以日常可用性为先，注册门槛低、中文支持好、免费额度够跑通完整流程的优先，纯套壳或长期无法访问的不收，列表随官网状态每日核对更新。`,
  ];
  let d = plainText(base).replace(/[。\s]+$/, "");
  for (const p of pads) {
    if (d.length >= 150) break;
    d = `${d}。${p}`;
  }
  if (d.length > 165) {
    const cut = d.slice(0, 165);
    const last = cut.lastIndexOf("。");
    d = last >= 150 ? cut.slice(0, last + 1) : cut.replace(/[,，。;；、\s]+$/, "") + "…";
  }
  return d;
}
function buildCompare(col, tools) {
  if (!tools.length) return "";
  const rows = tools
    .map(
      (t) =>
        `<tr><td><a href="${toolDetailUrl(t)}">${esc(t.name)}</a></td>` +
        `<td>${esc(plainText(t.summary) || "—")}</td>` +
        `<td><span class="ai-badge ${badgeClass(t.pricing)}">${esc(String(t.pricing || "免费").trim())}</span></td></tr>`
    )
    .join("");
  const pricingOf = (t) => String(t.pricing || "免费").trim();
  const mix = [...new Set(tools.map(pricingOf))];
  const freeish = tools.filter((t) => badgeClass(t.pricing) !== "sub").length;
  const priceLine =
    mix.length === 1
      ? `收录的 ${tools.length} 款工具收费模式均为${mix[0]}，试用不需要额外付费。`
      : `收费模式分 ${mix.length} 种：${mix.map((m) => `${m} ${tools.filter((t) => pricingOf(t) === m).length} 款`).join("、")}。`;
  const pickLine =
    tools.length > 1
      ? `款数不多但定位差别明显，按“要产出什么”挑一款就够，不必同时订阅两个：${tools
          .map((t) => `${plainText(t.name)}（${plainText(t.summary) || "综合型"}）`)
          .join("；")}。`
      : `目前只有一款可对照，建议先按免费通道把完整流程跑一遍（注册 → 输入需求 → 导出成品），确认导出格式、分辨率或字数限制够用再考虑付费。`;
  const workLine = freeish
    ? `实际使用时的差别通常在导出环节：免费额度多有次数或水印限制，正式产出前先确认导出文件的格式、尺寸与商用授权说明。`
    : `均为订阅制，上手前先确认是否提供试用；团队使用还要看席位计费与素材版权归属。`;
  return `<section class="ai-note ai-compare" id="aiCompare">
<h2>${esc(col.name)}快速对比</h2>
<table><thead><tr><th>工具</th><th>定位</th><th>收费模式</th></tr></thead><tbody>${rows}</tbody></table>
<p>${esc(priceLine)}${esc(pickLine)}</p>
<p>${esc(workLine)}</p>
</section>`;
}

export function renderAiCollection(col, tools, collections = []) {
  const title = tools.length
    ? `${col.name} - ${tools.length}款AI工具精选 | 乐哲软件`
    : `${col.name} - AI工具集 | 乐哲软件`;
  // 工具集 description 后台大多留空，光写「共精选 N 款」等于没说；
  // 有工具时把名单与收费模式写进描述，摘要里就能看出这个集合到底收了什么。
  const listBrief = tools.slice(0, 4).map((t) => t.name).join("、") + (tools.length > 4 ? " 等" : "");
  const desc = fitDesc(
    (
      col.description
        ? col.description
        : tools.length
          ? `${col.name}精选 ${tools.length} 款：${listBrief}，逐个标注收费模式与定位`
          : `${col.name}工具集`
    ),
    col
  );
  const canonical = `${SITE}/ai/${col.slug}.html`;
  const toolsBlock = tools.length
    ? `<div class="ai-cards" id="aiColCards">\n${tools.map(toolCard).join("\n")}\n</div>`
    : `<div class="ai-empty" id="aiColCards">📦 本工具集正在整理中，工具马上就来 —— 你也可以先逛逛<a href="${SITE}/ai/index.html" style="color:#0077ff">其他工具集</a>。
<p>这里将收录与「${esc(col.name)}」相关的 AI 工具：逐个标注收费模式、核心定位与适用人群，附官网入口与快速对比表。正在找这类工具的话，可以先收藏本页，上架后会第一时间出现在这里。上架节奏以实用为先：先把每个方向最常用的两三款补齐并逐一试用核对，再逐步扩充长尾工具，避免一次塞满却没有筛选。收录标准同样以日常可用性为先：注册门槛低、中文支持好、免费额度够跑通完整流程的优先收录，纯套壳或长期无法访问的不收。</p></div>`;

  const html =
    head(title, desc, canonical, `<meta property="og:image" content="${SITE}/og-cover.png">` + aiCss() + FALLBACK_SNIPPET) +
    `
<main>
${crumb([
    { name: "首页", url: `${SITE}/` },
    { name: "AI 工具集", url: `${SITE}/ai/index.html` },
    { name: col.name },
  ])}
<div class="ai-col-hero">
  ${secIcon(col.slug, true)}
  <div><h1>${esc(col.name)}</h1>
  <p class="ai-lead">${esc(col.description || `精选 ${tools.length} 款${col.name}，逐个标注收费模式，持续更新。`)}</p></div>
</div>
${toolsBlock}
${buildCompare(col, tools)}
<p class="ai-back"><a href="${SITE}/ai/index.html">← 返回全部工具集</a></p>
</main>
${jsonLd({
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: col.name,
    description: desc,
    url: canonical,
    numberOfItems: tools.length,
  })}
${liveTag()}
${foot("ai-" + col.slug)}`;
  return { html };
}

function badgeClass(p) {
  const s = String(p || "");
  if (s.includes("免费") && !s.includes("额度")) return "free";
  if (s.includes("订阅")) return "sub";
  if (s.includes("买断")) return "once";
  return "freemium";
}
function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// —— 板块构建入口：拉数据 → 写页面 → 返回 sitemap/404 所需信息 ——
export async function buildAiSection(ROOT, softs = []) {
  const { U, K } = supabaseCreds();
  const cols = await fetchTable(U, K, "ai_collections");
  const tools = cols ? await fetchTable(U, K, "ai_tools") : null;

  // —— 合并每日追加工具：补 collection_id（slug→真实 id）、补默认字段，去重（按 id/name+url）——
  const extras = readDailyExtras(ROOT);
  if (extras.length && cols) {
    const existingIds = new Set((tools || []).map((t) => t.id));
    const existingUrls = new Set((tools || []).map((t) => String(t.url || "").trim()));
    let added = 0, healed = 0;
    for (const ex of extras) {
      // 已入库（双写成功）：把 extra.json 里的干净文本当母本，治愈代理传输造成的 U+FFFD。
      // 只覆盖「库里那行确实有乱码」的字段，避免遮蔽站长日后在后台的正常编辑。
      const inDb = (tools || []).find((t) => t.id === ex.id || String(t.url || "").trim() === String(ex.url || "").trim());
      if (inDb) {
        for (const k of ["intro", "summary", "name", "logo", "screenshots"]) {
          if (typeof inDb[k] === "string" && inDb[k].includes(FFD) && typeof ex[k] === "string" && !ex[k].includes(FFD)) {
            inDb[k] = ex[k];
            healed++;
          }
        }
        continue;
      }
      const col = cols.find((c) => c.slug === ex.collection_slug);
      if (!col) {
        console.warn(`⚠ 每日追加工具「${ex.name}」分类 slug=${ex.collection_slug} 未匹配到工具集，跳过`);
        continue;
      }
      const merged = {
        id: ex.id,
        collection_id: col.id,
        name: ex.name,
        url: ex.url,
        slug: ex.slug || "",
        summary: ex.summary || "",
        intro: ex.intro || "",
        tags: ex.tags || "",
        pricing: ex.pricing || "免费",
        icon: ex.icon || "🤖",
        logo: ex.logo || "",
        screenshots: ex.screenshots || "",
        sort: typeof ex.sort === "number" ? ex.sort : 500 + added,
        is_published: ex.is_published !== false,
        _daily: true, // 标记来源，便于日志与自检
      };
      (tools || []).push(merged);
      existingIds.add(merged.id);
      existingUrls.add(String(merged.url).trim());
      added++;
    }
    if (added) console.log(`每日追加层：合并 ${added} 款工具（来自 seo/ai-daily-extra.json）`);
    if (healed) console.log(`每日追加层：用 extra.json 母本治愈入库乱码 ${healed} 处`);
  }

  // AI 长文本母本兜底（2026-11-14）：Gemini/千问的 intro（约 3k 字）经代理传输会在固定字节偏移
  // 截断出 U+FFFD——重拉无效、8 副本合并无效（坏点不是随机的，是确定的）。
  // 母本由「变换 select 字段组合改变响应字节对齐 + 锚点补丁」重建，可信。
  // 命中条件 = 本次拉取值含 U+FFFD：后台日后正常编辑（无乱码）不会被母本遮蔽。
  const AI_DATA_MASTERS = [
    { id: "e5250392-a028-4434-9e69-f0b5ac19c654", field: "intro", file: "content-master-e5250392.txt" },
    { id: "04797ed9-11be-4cc1-8f2a-a87af7718fb2", field: "intro", file: "content-master-04797ed9.txt" },
    // DeepSeek 工具（2026-11-17 用户后台新增）：intro 固定字节偏移损坏，锚点+供体补丁重建母本兜底
    { id: "059c81e4-b71d-40f2-bbc0-2949e58ce164", field: "intro", file: "content-master-059c81e4.txt" },
    // 腾讯元宝 / 问小白（2026-11-17 用户后台新增）：intro 固定字节偏移损坏，锚点+供体补丁重建母本兜底
    { id: "91e9efc9-2f2d-43ac-a962-f5c405674f9e", field: "intro", file: "content-master-91e9efc9.txt" },
    { id: "be0e1cad-1dbb-4cdb-b7b3-9ee61ec95df7", field: "intro", file: "content-master-be0e1cad.txt" },
  ];
  for (const m of AI_DATA_MASTERS) {
    const row = (tools || []).find((t) => t.id === m.id);
    if (!row || typeof row[m.field] !== "string" || !row[m.field].includes("\uFFFD")) continue;
    try {
      const master = readFileSync(join(ROOT, "seo", m.file), "utf8").replace(/\s+$/, "");
      if (master && !master.includes("\uFFFD")) {
        row[m.field] = master;
        console.log(`已用母本覆盖 AI 工具 ${m.id.slice(0, 8)}.${m.field}（传输乱码兜底）`);
      }
    } catch {}
  }

  // 源数据定点修复：后台粘贴时个别字符写入即损坏（库里即 U+FFFD，重拉无效），按上下文还原
  const AI_TEXT_FIXUPS = [
    {
      id: "109ac896-c7c5-4724-b3f2-be8861ce1c3b", // 蛙蛙写作
      field: "summary",
      from: /剧本创作\s*\uFFFD+\s*漫剧视频/,
      to: "剧本创作、漫剧视频",
    },
  ];
  for (const row of tools || []) {
    for (const fx of AI_TEXT_FIXUPS) {
      if (row.id !== fx.id) continue;
      const v = row[fx.field];
      if (typeof v === "string" && fx.from.test(v)) row[fx.field] = v.replace(fx.from, fx.to);
    }
  }

  // 图床兼容：站长可能把图片链接直接贴进 icon 字段（该字段本应存 emoji），统一视为封面图
  const asImg = (v) => (typeof v === "string" && /^https?:\/\/\S+$/i.test(v.trim()) ? v.trim() : "");
  for (const t of tools || []) {
    if (!String(t.logo || "").trim()) {
      const u = asImg(t.icon);
      if (u) t.logo = u;
    }
  }
  for (const c of cols || []) {
    if (!String(c.logo || "").trim()) {
      const u = asImg(c.icon);
      if (u) c.logo = u;
    }
  }

  // 图标自托管：第三方图床在部分网络下会超时/被拦，卡片就退化成一个字。下载到站内更稳。
  await localizeLogos(ROOT, [...(tools || []), ...(cols || [])]);

  const collections = (cols || [])
    .filter((c) => c.is_published !== false && c.slug && c.name)
    .sort((a, b) => (a.sort || 0) - (b.sort || 0));
  const allTools = (tools || []).filter((t) => t.is_published !== false && t.name && t.url);

  // 今日上新：以「生成当天」为基准（不能用访问者时钟，否则静态页第二天上新就消失）。
  // extra 工具有 added_on；库内工具有 created_at。两者转换成本地日期后比较。
  const freshDay = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  })();
  const dayOf = (t) => {
    if (t.added_on) return String(t.added_on).slice(0, 10);
    if (t.created_at) {
      const d = new Date(t.created_at);
      if (!Number.isNaN(d.getTime())) return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }
    return "";
  };
  const recentTools = allTools.filter((t) => dayOf(t) === freshDay);
  const freshIds = new Set(recentTools.map((t) => t.id));
  for (const t of allTools) t._isNew = freshIds.has(t.id);

  const byCollection = {};
  for (const c of collections) byCollection[c.slug] = [];
  for (const t of allTools) {
    const c = collections.find((x) => x.id === t.collection_id);
    if (c) byCollection[c.slug].push(t);
  }
  for (const c of collections) byCollection[c.slug].sort((a, b) => (a.sort || 0) - (b.sort || 0));
  // 所有已发布工具集都生成独立页（空工具集显示"整理中"占位，站长一上传即可见）；
  // _hasPage 保留恒真语义，兼容 sitemap 过滤逻辑
  for (const c of collections) c._hasPage = true;

  // 清空重建 /ai/（沙箱里批量删除可能被安全守卫拦截，拦下就退化为覆盖写入）
  const aiDir = join(ROOT, "ai");
  if (existsSync(aiDir)) {
    try {
      await rm(aiDir, { recursive: true });
    } catch (e) {
      console.warn(`⚠ 未能清空 ai/（${e.code || "删除被拦截"}），改为覆盖写入`);
    }
  }
  await mkdir(join(aiDir, "cover"), { recursive: true }).catch(() => {});
  await mkdir(join(aiDir, "tool"), { recursive: true });
  await writeFile(join(aiDir, "ai.css"), AI_STYLESHEET, "utf8");

  const urls = [];

  // 详情页 slug 防冲突：渲染前先确定每个工具的最终 slug（前端实时层要据此判断哪些工具已有静态页）
  const usedSlugs = new Set(["index"]);
  SLUG_MAP = new Map();
  for (const c of collections) {
    for (const t of byCollection[c.slug] || []) {
      let slug = toolSlug(t);
      let n = 2;
      while (usedSlugs.has(slug)) slug = `${toolSlug(t)}-${n++}`;
      usedSlugs.add(slug);
      SLUG_MAP.set(t.id, slug);
    }
  }

  // —— 前端实时层（2026-11-03）：后台保存后不必等重新生成，页面加载时自行拉库比对 ——
  // 快照 sig 由 Node 与浏览器各算一遍（算法必须一致），不一致或缺失就重绘；
  // 真出现算法漂移的最坏结果是「每次访问都重绘一遍」，DOM 相同、用户无感。
  const livePages = {};
  for (const c of collections) livePages[c.slug] = 1;
  const liveTools = {};
  for (const t of allTools) liveTools[SLUG_MAP.get(t.id)] = t.id;
  // 本地图标映射：前端实时重绘时优先用站内图，避免「新工具一出现 → 老卡片又退回第三方图床」
  const logoMap = {};
  for (const t of allTools) if (t.logo && t.logo.startsWith(SITE + "/")) logoMap[t.id] = imgSrc(t.logo);
  for (const c of collections) if (c.logo && c.logo.startsWith(SITE + "/")) logoMap[c.id] = imgSrc(c.logo);
  // 每日追加工具传给前端实时层：重绘时与库数据合并，避免「新工具一重绘就消失」。
  // 只传卡片/详情页需要的短字段（不含 intro 长文本，避免传输抖动）。
  const extraToolsForLive = allTools
    .filter((t) => t._daily)
    .map((t) => ({
      id: t.id,
      collection_id: t.collection_id,
      name: t.name,
      url: t.url,
      slug: t.slug || "",
      summary: t.summary || "",
      tags: t.tags || "",
      pricing: t.pricing || "免费",
      sort: t.sort || 0,
      is_published: t.is_published !== false,
      logo: t.logo || "",
      icon: t.icon || "",
      added_on: t.added_on || "",
      created_at: t.created_at || "",
      _isNew: !!t._isNew,
    }));
  LIVE_CFG = {
    api: U,
    key: K,
    sig: aiSig(collections, allTools),
    pages: livePages,
    tools: liveTools,
    logos: logoMap,
    extraTools: extraToolsForLive,
    freshDay,
  };
  const liveJs = readFileSync(join(ROOT, "seo", "ai-live.js"), "utf8");
  await writeFile(join(aiDir, "live.js"), liveJs, "utf8");
  LIVE_VER = createHash("md5").update(liveJs).digest("hex").slice(0, 8);

  const hub = renderAiHub(collections, byCollection, recentTools, freshDay);
  await writeFile(join(aiDir, "index.html"), hub.html, "utf8");
  urls.push({ loc: `${SITE}/ai/index.html` });

  let toolPageCount = 0;
  for (const c of collections) {
    const list = byCollection[c.slug];
    const page = renderAiCollection(c, list, collections);
    await writeFile(join(aiDir, `${c.slug}.html`), page.html, "utf8");
    urls.push({ loc: `${SITE}/ai/${c.slug}.html`, lastmod: today() });

    for (const t of list) {
      const slug = SLUG_MAP.get(t.id);
      const siblings = list.filter((x) => x.id !== t.id).slice(0, 6);
      const d = renderAiToolDetail(t, c, collections, siblings);
      await writeFile(join(aiDir, "tool", `${slug}.html`), d.html, "utf8");
      urls.push({ loc: `${SITE}/ai/tool/${slug}.html`, lastmod: today() });
      toolPageCount++;
    }
  }
  console.log(`AI 工具集：${collections.length} 个工具集 / ${allTools.length} 款工具，生成页面 ${urls.length} 个（含工具详情页 ${toolPageCount} 个）`);
  return { urls, collections, byCollection, tools: allTools };
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

const AI_STYLESHEET = `
:root{--ai-border:#e5e9f0;--ai-dim:#5b6472}
/* AI 板块专属布局：仿 tool.caie.ai 简洁风 —— 无侧栏、1200px 居中内容区、紧凑卡片网格
   注意：全站 <style> 在本文件之后加载，必须用 body 前缀提高优先级，否则 main/footer 会被全站 760px 规则覆盖 */
body{background:#f7f8fb}
body main{max-width:1400px;margin:0 auto;padding:26px 40px 60px}
body footer{max-width:1400px}
body header{position:sticky;top:0;z-index:100}
/* AI 工具集首页：仿 ai-bot.cn —— 左侧固定分类栏 + 右侧 Hero/快捷入口/分类网格 */
body main.ai-hub{max-width:none;margin:0;padding:0;background:#f7f8fb}
.ai-hub-layout{display:grid;grid-template-columns:212px minmax(0,1fr);max-width:1680px;margin:0 auto;align-items:start}
/* 左侧固定分类栏 */
.ai-sidebar{position:sticky;top:64px;height:calc(100vh - 64px);overflow-y:auto;background:#fff;border-right:1px solid #eceff5;padding:16px 12px;box-sizing:border-box;scrollbar-width:none;-ms-overflow-style:none}
.ai-sidebar::-webkit-scrollbar{width:0;height:0;display:none}
.ai-side-brand{display:flex;align-items:center;gap:9px;font-weight:800;font-size:1.08rem;color:#2b2f45;padding:4px 10px 18px;letter-spacing:.01em}
.ai-side-logo{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:9px;background:linear-gradient(135deg,#8a7bff,#5961f9);color:#fff;font-size:1rem;box-shadow:0 4px 10px rgba(89,97,249,.3)}
.ai-side-nav{display:flex;flex-direction:column;gap:2px}
.ai-side-item{display:flex;align-items:center;gap:11px;padding:9px 12px;border-radius:9px;color:#4a5068;text-decoration:none;font-size:.87rem;font-weight:500;transition:.15s}
.ai-side-item:hover{background:#f1f3ff;color:#4b45d6}
.ai-side-item.on{background:linear-gradient(135deg,#eef0ff,#f5f2ff);color:#5148e0;font-weight:700}
.ai-side-emoji{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;font-size:1.05rem;flex-shrink:0}
.ai-side-emoji .ai-sec-ico{width:28px;height:28px;border-radius:8px}
.ai-side-emoji .ai-sec-ico svg{width:14px;height:14px}
.ai-side-num{margin-left:auto;font-size:.7rem;color:#9aa3b2;background:#f0f1f6;border-radius:20px;padding:1px 7px}
.ai-side-item.on .ai-side-num{background:#e0e4ff;color:#4c46d8}
.ai-side-foot{margin-top:18px;padding:13px 10px 0;border-top:1px solid #eceff5;font-size:.74rem;color:#aeb4c2;text-align:center}
/* 右侧主内容 */
.ai-hub-main{min-width:0;padding:26px 34px 60px}
/* Hero 搜索区 */
.ai-hero{text-align:center;padding:26px 16px 22px;border-radius:18px;background:linear-gradient(135deg,#eef2ff 0%,#f6f3ff 46%,#fdeef6 100%);border:1px solid #ece9fb;margin-bottom:22px}
.ai-hero-mark{font-size:1.75rem;font-weight:800;color:#2f2a5a;letter-spacing:.02em;display:flex;align-items:center;justify-content:center;gap:9px;margin:0 0 0}
.ai-hero-logo{display:inline-flex;align-items:center;justify-content:center;width:38px;height:38px;border-radius:11px;background:linear-gradient(135deg,#8a7bff,#5961f9);color:#fff;font-size:1.3rem;box-shadow:0 6px 14px rgba(89,97,249,.3)}
.ai-hero-dot{color:#9a95e6;font-size:1.05rem}
.ai-hero-sub{margin:10px 0 16px;color:#6b7185;font-size:.86rem}
.ai-hero-tabs{display:flex;justify-content:center;gap:28px;border-bottom:1px solid rgba(90,90,130,.1);max-width:420px;margin:0 auto 18px}
.ai-hero-tabs button{appearance:none;-webkit-appearance:none;background:none;border:0;border-bottom:2px solid transparent;margin-bottom:-1px;padding:0 4px 10px;font-family:inherit;font-size:.86rem;line-height:1.4;color:#8a8fa3;cursor:pointer;transition:color .15s,border-color .15s}
.ai-hero-tabs button:hover{color:#5148e0}
.ai-hero-tabs button.on{color:#5148e0;font-weight:700;border-bottom-color:#5b52f0}
.ai-hero-tabs button:focus-visible{outline:2px solid #8a83f5;outline-offset:3px;border-radius:4px}
/* 页签视图：常用 / 最新收录 只显示重排后的面板，隐藏快捷入口以外的默认分区 */
#aiHubBody.ai-tab-hot .ai-latest,#aiHubBody.ai-tab-new .ai-latest,
#aiHubBody.ai-tab-hot .ai-sec[data-cat],#aiHubBody.ai-tab-new .ai-sec[data-cat]{display:none}
.ai-tab-panel{margin-top:4px}
.ai-hero-search{position:relative;max-width:620px;margin:0 auto}
.ai-hero-input{width:100%;box-sizing:border-box;height:50px;padding:0 48px 0 20px;border:1px solid #e3e2f5;border-radius:26px;background:#fff;color:#2b3444;font-size:.92rem;box-shadow:0 6px 18px rgba(90,80,180,.08);outline:none;transition:.18s}
.ai-hero-input:focus{border-color:#8a83f5;box-shadow:0 8px 24px rgba(90,80,180,.16)}
.ai-hero-input::placeholder{color:#a7a6bd}
.ai-hero-search-ico{position:absolute;right:18px;top:50%;transform:translateY(-50%);font-size:1.1rem;pointer-events:none;display:inline-flex;color:#8b94a5}.ai-hero-search-ico svg{width:18px;height:18px;display:block}
.ai-hero-search-tip{margin-top:12px;font-size:.78rem;color:#8a8fa3}
.ai-hero-search-tip b{color:#5b52f0}
/* 彩色快捷入口 */
.ai-quick{display:grid;grid-template-columns:repeat(6,1fr);gap:12px;margin:22px 0 30px}
.ai-quick-card{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:18px 8px;border-radius:14px;text-decoration:none;color:#2b3444;font-size:.82rem;font-weight:700;transition:.16s;border:1px solid rgba(0,0,0,.03)}
.ai-quick-card:hover{transform:translateY(-3px);box-shadow:0 8px 20px rgba(60,60,120,.1)}
.ai-quick-emoji{font-size:1.7rem;line-height:1}
.q-blue{background:#eaf1ff}.q-green{background:#e9f7ee}.q-pink{background:#fdeaf3}.q-purple{background:#f0ecff}.q-cyan{background:#e6f6f9}.q-orange{background:#fff2e4}
/* 今日上新角标 */
.ai-new-badge{display:inline-flex;align-items:center;justify-content:center;vertical-align:1px;margin-left:6px;padding:1px 5px;border-radius:5px;background:linear-gradient(135deg,#ff7a32,#ef4e2f);color:#fff;font-size:.6rem;font-weight:800;line-height:1.4;letter-spacing:.02em}
.ai-sec-ico-new{background:#fff1e8}
[data-theme="dark"] .ai-sidebar,[data-theme="dark"] .ai-side-brand{background:rgba(255,255,255,.03);color:#e6ebf3}
[data-theme="dark"] .ai-side-item{color:#b8c4d8}
[data-theme="dark"] .ai-hero{background:linear-gradient(135deg,rgba(89,97,249,.12),rgba(255,120,180,.08));border-color:rgba(140,130,240,.2)}
[data-theme="dark"] .ai-hero-mark{color:#e6ebf3}
[data-theme="dark"] .ai-quick-card{color:#e6ebf3}
/* 工具集头部（独立页） */
.ai-col-hero{display:flex;align-items:center;gap:16px;margin:6px 0 14px}
.ai-col-hero h1{margin:0;font-size:1.5rem}
/* 分区头（板块首页）：emoji 图标 + 名称 + 查看更多，参考 ai-bot.cn 的分区样式 */
.ai-sec{margin:0 0 32px}
.ai-sec-head{display:flex;align-items:center;gap:9px;margin-bottom:14px}
.ai-sec-ico{width:30px;height:30px;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;font-size:1rem;font-style:normal}
.ai-sec-ico svg{width:15px;height:15px;display:block}
.ai-sec-ico.lg{width:60px;height:60px;border-radius:15px}
.ai-sec-ico.lg svg{width:28px;height:28px}
.ai-sec-head h2{margin:0;font-size:1.05rem;font-weight:700;color:#2b2f45}
.ai-sec-meta{font-size:.76rem;color:#a2a9b8;font-weight:500}
.ai-sec-more{margin-left:auto;font-size:.8rem;color:#8f96a6;text-decoration:none;white-space:nowrap}
.ai-sec-more:hover{color:#5b52f0}
/* 搜索未命中时隐藏卡片 */
.ai-card.ai-search-hit-out{display:none!important}
/* 工具集对比表（分类页）：移动端横向滚动，不挤压卡片 */
.ai-compare table{width:100%;border-collapse:collapse;margin:10px 0 14px;font-size:.88rem;display:block;overflow-x:auto;white-space:nowrap}
.ai-compare thead th{text-align:left;font-weight:600;color:var(--text-primary,#1c2333);padding:8px 12px 8px 0;border-bottom:1px solid var(--ai-border)}
.ai-compare tbody td{padding:9px 12px 9px 0;border-bottom:1px solid var(--ai-border);vertical-align:top}
.ai-compare tbody td:first-child{font-weight:600}
.ai-compare tbody tr:last-child td{border-bottom:0}
.ai-compare p{margin:6px 0 0}
/* 卡片流（tool.caie.ai 同款：圆形图标 + 名称 + 一句话简介，6 列自适应，扁卡细边框） */
.ai-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:16px 14px}
.ai-card{display:flex;align-items:center;gap:11px;background:var(--bg-card-solid,#fff);border:1px solid #f0f1f4;border-radius:8px;padding:14px 15px;text-decoration:none;color:inherit;transition:.15s;min-width:0;overflow:hidden}
.ai-card:hover{border-color:#5961f9;box-shadow:0 5px 16px rgba(89,97,249,.14)}
.ai-card-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px;max-width:100%}
.ai-card-name{font-weight:700;font-size:.9rem;color:#1f2733;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.ai-badge{margin-left:auto;font-size:.68rem;padding:2px 8px;border-radius:20px;white-space:nowrap;flex-shrink:0}
.ai-cover{width:40px;height:40px;border-radius:50%;object-fit:cover;flex-shrink:0;box-shadow:0 1px 4px rgba(20,40,80,.12)}
span.ai-cover.ai-cover-fb{display:inline-flex;align-items:center;justify-content:center;color:#fff;font-weight:800;font-size:1rem}
.ai-card-summary{margin:0;font-size:.74rem;color:#a6adba;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.ai-badge.free{color:#0a8f4d;background:rgba(16,163,74,.1)}
.ai-badge.freemium{color:#b07000;background:rgba(240,180,0,.12)}
.ai-badge.sub{color:#0066cc;background:rgba(0,119,255,.1)}
.ai-badge.once{color:#7a3ff2;background:rgba(122,63,242,.1)}
.chip{font-size:.74rem;color:#41506b;background:#eef2f8;border-radius:6px;padding:2px 8px}
/* 其余 */
.ai-lead{color:var(--text-secondary,#5b6472);max-width:56em;margin:8px 0 0}
.ai-note{margin:30px 0 0;padding-top:18px;border-top:1px solid var(--ai-border);color:var(--ai-dim);font-size:.9rem;line-height:1.8;max-width:900px}
.ai-note h2{font-size:1.05rem;color:var(--text-primary,#1c2333)}
.ai-back{margin-top:26px;text-align:center}
body .ai-back a{display:inline-flex;align-items:center;gap:7px;padding:10px 26px;border:1px solid #e2e6ee;border-radius:50px;color:#41506b;text-decoration:none;font-size:.86rem;font-weight:600;background:var(--bg-card-solid,#fff);transition:.16s}
body .ai-back a:hover{color:#0b66f0;border-color:rgba(11,102,240,.5);box-shadow:0 3px 12px rgba(11,102,240,.12);transform:translateY(-1px)}
[data-theme="dark"] .ai-back a{border-color:rgba(255,255,255,.14);color:#b8c4d8;background:transparent}
[data-theme="dark"] .ai-back a:hover{color:#7eb8ff;border-color:rgba(94,184,255,.4)}
.ai-empty{padding:38px 20px;text-align:center;color:#5b6472;background:var(--bg-card-solid,#fff);border:1px dashed #d5dbe6;border-radius:12px;font-size:.95rem;line-height:1.8}
/* 主题适配 */
[data-theme="dark"] .ai-card,[data-theme="dark"] .ai-col-hero,[data-theme="dark"] .ai-intro-card,[data-theme="dark"] .ai-aside-card{background:rgba(255,255,255,.04)}
[data-theme="dark"] .ai-card{border-color:rgba(255,255,255,.1)}
[data-theme="dark"] .chip{background:rgba(255,255,255,.08);color:#b8c4d8}
[data-theme="glass"] .ai-card,[data-theme="glass"] .ai-intro-card,[data-theme="glass"] .ai-aside-card{background:rgba(255,255,255,.07);border-color:rgba(255,255,255,.14);box-shadow:var(--shadow-sm,none)}
/* 详情页：左介绍大卡 + 右操作栏（仿 ai.bemcss.com 工具详情） */
.ai-detail-grid{display:grid;grid-template-columns:minmax(0,1fr) 296px;gap:20px;align-items:start;margin:12px 0 18px}
/* 左：介绍大卡 */
.ai-intro-card{background:var(--bg-card-solid,#fff);border:1px solid var(--border-glow,var(--ai-border));border-radius:14px;padding:26px 28px 28px;box-shadow:0 1px 3px rgba(20,40,80,.04);min-width:0}
.ai-overline{font-size:.72rem;font-weight:600;letter-spacing:.16em;color:#9aa3b2;margin-bottom:10px}
.ai-intro-card h1{font-size:1.4rem;font-weight:800;margin:0 0 12px;letter-spacing:.01em;line-height:1.35}
.ai-intro-card>p{color:#3d4657;line-height:1.92;margin:0 0 12px;font-size:.93rem}
.ai-detail-meta{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin:0 0 16px}
.ai-intro-sub{font-size:.78rem;font-weight:600;letter-spacing:.12em;color:#9aa3b2;margin:22px 0 10px}
.ai-shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:10px;margin:0}
.ai-shot{display:block;aspect-ratio:16/9;overflow:hidden;border-radius:10px;border:1px solid var(--ai-border);background:var(--bg-secondary,#f4f7fb)}
.ai-shot img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .25s}
.ai-shot:hover img{transform:scale(1.03)}
/* 右：操作卡 */
.ai-aside{position:sticky;top:76px}
.ai-aside-card{background:var(--bg-card-solid,#fff);border:1px solid var(--border-glow,var(--ai-border));border-radius:14px;padding:22px 20px 18px;box-shadow:0 1px 3px rgba(20,40,80,.04)}
.ai-detail-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px}
.ai-detail-title h2{margin:0;font-size:1.08rem;font-weight:700;line-height:1.3}
.ai-aside-card .ai-card-summary{white-space:normal;font-size:.82rem;line-height:1.65;color:#8a93a3;margin:0 0 16px}
.ai-site-btn{display:flex;align-items:center;justify-content:center;gap:7px;width:100%;box-sizing:border-box;background:linear-gradient(135deg,#0b66f0,#6c5ce7);color:#fff;text-decoration:none;font-weight:600;font-size:.9rem;padding:12px 16px;border-radius:10px;transition:.16s}
.ai-site-btn:hover{transform:translateY(-1px);box-shadow:0 5px 14px rgba(11,102,240,.32)}
.ai-fav-btn{display:none}
.ai-info{margin:12px 0 0;display:flex;flex-direction:column;gap:7px}
.ai-info-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 13px;background:var(--bg-secondary,#f5f7fa);border-radius:9px}
.ai-info-row dt{font-size:.76rem;color:#8a93a3;flex-shrink:0}
.ai-info-row dd{margin:0;font-size:.8rem;color:#2b3444;font-weight:600;text-align:right;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:65%}
body .ai-info-row dd a{color:#0b66f0;text-decoration:none;font-weight:600}
body .ai-info-row dd a:hover{text-decoration:underline}
[data-theme="dark"] .ai-info-row{background:rgba(255,255,255,.05)}
[data-theme="dark"] .ai-info-row dd{color:#dbe3ef}
.ai-aside-cap{display:flex;align-items:center;gap:6px;font-size:.74rem;font-weight:600;letter-spacing:.12em;color:#9aa3b2;border-top:1px solid var(--ai-border);margin-top:18px;padding-top:16px}
.ai-author{display:flex;align-items:center;gap:10px;text-decoration:none;color:inherit;padding:12px 2px 4px}
.ai-author:hover .ai-side-arr{color:#0b66f0}
.ai-author-logo{width:38px;height:38px;border-radius:10px;background:linear-gradient(135deg,#0b66f0,#6c5ce7);color:#fff;display:inline-flex;align-items:center;justify-content:center;font-weight:700;flex-shrink:0}
.ai-author-txt{display:flex;flex-direction:column;min-width:0;flex:1}
.ai-author-txt b{font-size:.88rem;font-weight:700}
.ai-author-txt i{font-style:normal;font-size:.72rem;color:#9aa3b2;margin-top:2px}
.ai-side-arr{margin-left:auto;color:#c3cad6;font-size:1.1rem;line-height:1;flex-shrink:0;transition:.15s}
.ai-author-more{display:flex;align-items:center;justify-content:center;gap:4px;width:100%;box-sizing:border-box;margin-top:10px;border-top:1px solid var(--ai-border);padding:14px 0 2px;font-size:.83rem;color:#41506b;text-decoration:none;transition:.15s}
.ai-author-more .arr{color:#c3cad6;font-size:1rem;line-height:1}
.ai-author-more:hover{color:#0b66f0}
.ai-detail-sec{margin:22px 0}
.ai-detail-sec h2{font-size:1.15rem;margin:0 0 12px;padding-left:12px;border-left:4px solid #0077ff;line-height:1.3}
.ai-detail-sec p{color:var(--text-secondary,#41506b);line-height:1.85;margin:0 0 12px;font-size:.94rem}
/* 实时预览浮层沿用旧详情头部样式 */
.ai-detail-head{display:flex;align-items:flex-start;gap:20px;margin:8px 0 16px;padding:18px;background:var(--bg-card-solid,#fff);border:1px solid var(--border-glow,var(--ai-border));border-radius:16px;box-shadow:0 1px 4px rgba(20,40,80,.05)}
.ai-detail-head h1{margin:0 0 8px}
.ai-detail-cover{width:96px;height:96px;border-radius:18px;object-fit:cover;box-shadow:0 3px 12px rgba(20,40,80,.16);flex-shrink:0}
span.ai-detail-cover.ai-cover-fb{display:inline-flex;align-items:center;justify-content:center;color:#fff;font-weight:800;font-size:2.2rem}
.ai-detail-info .ai-card-summary{margin:0;white-space:normal;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}
.ai-detail-actions{display:flex;gap:10px;margin-top:12px;flex-wrap:wrap}
/* 移动端/窄屏 */
@media (max-width:960px){
.ai-detail-grid{grid-template-columns:1fr}
.ai-aside{position:static;order:-1}
/* 侧栏在平板/移动转为顶部横向可滑动分类条 */
.ai-hub-layout{grid-template-columns:1fr}
.ai-sidebar{position:static;height:auto;overflow-x:auto;overflow-y:hidden;border-right:0;border-bottom:1px solid #eceff5;padding:10px 12px 6px}
.ai-side-brand,.ai-side-foot{display:none}
.ai-side-nav{flex-direction:row;gap:6px;white-space:nowrap}
.ai-side-item{padding:8px 12px;flex-shrink:0;background:#f4f5f9}
.ai-side-num{display:none}
.ai-hub-main{padding:18px 18px 44px}
}
@media (max-width:640px){
body main{padding:14px 14px 44px}
body main.ai-hub{padding:0}
.ai-hub-main{padding:14px 14px 40px}
.ai-hero{padding:20px 12px 18px;border-radius:14px}
.ai-hero-mark{font-size:1.35rem}
.ai-hero-logo{width:30px;height:30px;font-size:1.05rem}
.ai-hero-sub{font-size:.78rem;margin:8px 0 14px}
.ai-hero-input{height:44px;font-size:.86rem;padding-left:16px}
.ai-hero-search-tip{font-size:.72rem}
.ai-quick{grid-template-columns:repeat(3,1fr);gap:8px;margin:16px 0 24px}
.ai-quick-card{padding:14px 6px;font-size:.74rem;gap:6px}
.ai-quick-emoji{font-size:1.4rem}
.ai-cards{grid-template-columns:repeat(2,1fr);gap:9px}
.ai-card{padding:10px;gap:9px;border-radius:11px}
.ai-cover{width:36px;height:36px}
.ai-card-name{font-size:.8rem}
.ai-card-summary{font-size:.66rem}
.ai-sec{margin-bottom:24px}
.ai-sec-head h2{font-size:.98rem}
.ai-sec-meta{display:none}
.ai-new-badge{font-size:.54rem;padding:1px 4px;margin-left:4px}
.ai-col-hero{gap:12px}
.ai-sec-ico.lg{width:48px;height:48px;border-radius:12px}
.ai-sec-ico.lg svg{width:23px;height:23px}
.ai-intro-card{padding:18px 16px}
.ai-aside-card{padding:16px}
.ai-detail-sec h2{font-size:1.05rem}
}
/* 实时预览浮层（新增工具尚未生成静态详情页时，点卡片就地查看） */
.ai-live-mask{position:fixed;inset:0;z-index:9999;display:none;align-items:center;justify-content:center;padding:20px;background:rgba(15,23,42,.55)}
.ai-live-mask.on{display:flex}
.ai-live-box{position:relative;width:100%;max-width:760px;max-height:86vh;overflow:auto;background:#fff;border-radius:16px;padding:24px 24px 26px;box-shadow:0 24px 60px rgba(15,23,42,.28)}
.ai-live-x{position:absolute;top:10px;right:14px;border:0;background:transparent;font-size:26px;line-height:1;color:#8a93a3;cursor:pointer}
.ai-live-x:hover{color:#1c2333}
.ai-live-tip{margin:16px 0 0;font-size:.82rem;color:#8a93a3}
@media(max-width:640px){.ai-live-box{padding:18px 16px 22px;max-height:90vh}}
`;
