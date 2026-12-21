// 每日追加 1-5 款 AI 工具到「AI 工具集」（国内外搭配 + 官网截图）
// 背景：ai_tools 表对 anon key 只读（RLS 拒绝 INSERT），站点数据在 supabase-proxy 后面。
//   方案双写：① 写仓库文件 seo/ai-daily-extra.json（generate.mjs + ai-live.js 合并渲染，
//   走与库内工具完全相同的卡片/详情页/图标自托管/sitemap 链路，保证站点一定有增量）；
//   ② 若配置了后台管理员账号（seo/supabase-admin-auth.txt，本机私有），用 signInWithPassword
//   拿到 authenticated JWT，把工具真正 INSERT 进 ai_tools 表并填真实 collection_id —— 后台可见可管理。
//   两者按 id/url 去重，不会重复展示；DB 里有了则以 DB 为准（可在后台改）。
// 用法：
//   node seo/ai-daily-add.mjs               随机取 1-5 款（国内外搭配）→ 抓 logo/介绍/截图 → 双写
//   node seo/ai-daily-add.mjs --count 3     指定取 3 款（1-5）
//   node seo/ai-daily-add.mjs --names "秘塔写作猫,通义万相"  指定工具名（逗号分隔）
//   node seo/ai-daily-add.mjs --per-collection             每个类目各取 1 款
//   node seo/ai-daily-add.mjs --no-shot     跳过官网截图（跨境站点超时快跑）
//   node seo/ai-daily-add.mjs --dry         只预览，不写文件、不入库
// 官网抓取：og:image / apple-touch-icon / link[rel=icon] 作 logo；meta description 作介绍；
//   Playwright 打开官网首屏截图存 assets/ai-shots/<md5>.jpg。抓取失败/地区限制一律兜底，不中断。
// 候选来源（2026-12-16 起）：优先实时抓取参考站 ai-bot.cn 的分类工具列表（只取工具名 + 官网链接，
//   不复制对方简介；介绍用官网 meta description 或自写兜底句），抓取失败退回缓存 seo/ai-bot-pool.json，
//   再并上本地候选池 seo/ai-daily-pool.json（补 AI图文 等参考站没有单独分类的类目）。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const ROOT = process.cwd();
const POOL = join(ROOT, "seo", "ai-daily-pool.json");
const BOT_CACHE = join(ROOT, "seo", "ai-bot-pool.json");
const EXTRA = join(ROOT, "seo", "ai-daily-extra.json");
const AUTH = join(ROOT, "seo", "supabase-admin-auth.txt"); // 本机私有：第一行邮箱，第二行密码
const SHOT_DIR = join(ROOT, "assets", "ai-shots");
const SITE = "https://www.lezhesoft.cn";
const ARGS = process.argv.slice(2);
const DRY = ARGS.includes("--dry");
const NO_SHOT = ARGS.includes("--no-shot");
const ci = ARGS.indexOf("--count");
const FIXED_COUNT = ci > -1 ? Math.max(1, Math.min(5, parseInt(ARGS[ci + 1], 10) || 1)) : 0;
const ni = ARGS.indexOf("--names");
const FIXED_NAMES = ni > -1 ? new Set(String(ARGS[ni + 1] || "").split(/[,，]/).map((s) => s.trim()).filter(Boolean)) : null;
const PER_COLLECTION = ARGS.includes("--per-collection");

function creds() {
  const h = readFileSync(join(ROOT, "index.html"), "utf8");
  return {
    U: h.match(/SUPABASE_URL\s*=\s*['"]([^'"]+)['"]/)[1],
    K: h.match(/SUPABASE_ANON_KEY\s*=\s*['"]([^'"]+)['"]/)[1],
  };
}
function decode(s) {
  return String(s || "")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&#x27;/g, "'");
}
function metaTag(html, names) {
  for (const n of names) {
    const p = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const r =
      new RegExp(`<meta[^>]+(?:property|name)=["']${p}["'][^>]+content=["']([^"']*)["']`, "i").exec(html) ||
      new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${p}["']`, "i").exec(html);
    if (r && r[1] && r[1].trim()) return decode(r[1]).trim();
  }
  return "";
}
function linkIcon(html) {
  const tags = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
  for (const rel of ["apple-touch-icon", "icon", "shortcut icon"]) {
    for (const t of tags) {
      if (!new RegExp(`rel=["'][^"']*${rel}`, "i").test(t)) continue;
      const h = /href=["']([^"']+)["']/i.exec(t);
      if (h && h[1]) return decode(h[1]).trim();
    }
  }
  return "";
}
function abs(u, base) {
  try { return new URL(u, base).href; } catch { return ""; }
}
async function fetchText(url, ms = 12000) {
  const r = await fetch(url, {
    redirect: "follow",
    headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122 Safari/537.36" },
    signal: AbortSignal.timeout(ms),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return { html: await r.text(), finalUrl: r.url };
}
async function isImage(url) {
  try {
    const r = await fetch(url, {
      headers: { "user-agent": "Mozilla/5.0 (compatible; lezhesoft-logo-check)" },
      signal: AbortSignal.timeout(8000),
    });
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    return r.ok && /^image\//.test(ct);
  } catch { return false; }
}
// 判断图片是否接近正方形（用于排除 og:image 社交横幅）；读文件头尺寸，解析不出视为不可信返回 false
async function isSquareImage(url) {
  try {
    const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (compatible; lezhesoft-logo-check)" }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return false;
    const buf = Buffer.from(await r.arrayBuffer());
    let w = 0, h = 0;
    if (buf.length > 24 && buf[0] === 0x89 && buf.slice(1, 4).toString() === "PNG") { w = buf.readUInt32BE(16); h = buf.readUInt32BE(20); }
    else if (buf.length > 10 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) { w = buf.readUInt16LE(6); h = buf.readUInt16LE(8); }
    else if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let o = 2;
      while (o + 9 < buf.length) {
        if (buf[o] !== 0xff) { o++; continue; }
        const m = buf[o + 1];
        if (m === 0xd8 || m === 0xd9 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
        const len = buf.readUInt16BE(o + 2);
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) { h = buf.readUInt16BE(o + 5); w = buf.readUInt16BE(o + 7); break; }
        o += 2 + len;
      }
    } else return false; // svg/webp 等无法可靠判定，跳过 og 兜底
    if (!w || !h) return false;
    const ratio = w / h;
    return ratio >= 0.5 && ratio <= 2.2 && Math.max(w, h) <= 1024;
  } catch { return false; }
}
// 有效介绍：过滤地区限制/错误页（Claude 会对部分地区返回 "isn't available here."）
function goodIntro(s) {
  const v = String(s || "").trim();
  if (v.length < 20) return false;
  return !/(isn't available|not available in|access denied|just a moment|enable javascript|are you a robot|403 forbidden|404 not found|请开启|地区不支持|暂时不可用)/i.test(v);
}
function stableId(url) {
  const h = createHash("md5").update(url).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
function slugify(name) {
  const ascii = String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (ascii) return ascii;
  return "t-" + createHash("md5").update(name).digest("hex").slice(0, 8);
}
function shuffle(a) {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; }
  return r;
}
// 国内外搭配：两队列交替取，保证 count>=2 且两边都有货时各至少 1 款
function pickMixed(remaining, count) {
  const cn = shuffle(remaining.filter((p) => p.region === "cn"));
  const global = shuffle(remaining.filter((p) => p.region !== "cn"));
  const out = [];
  let turnCn = true;
  while (out.length < count && (cn.length || global.length)) {
    const q = turnCn ? (cn.length ? cn : global) : (global.length ? global : cn);
    if (!q.length) break;
    out.push(q.shift());
    if (cn.length && global.length) turnCn = !turnCn;
  }
  return out;
}
// 官网首屏截图（Playwright，失败返回空串）；文件名按 url md5，稳定幂等
async function grabShot(page, url) {
  try {
    const r = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 16000 });
    if (r && r.status() >= 400) return "";
    await page.waitForTimeout(700);
    const hash = createHash("md5").update(url).digest("hex").slice(0, 10);
    const buf = await page.screenshot({ type: "jpeg", quality: 60 });
    if (!DRY) {
      mkdirSync(SHOT_DIR, { recursive: true });
      writeFileSync(join(SHOT_DIR, `${hash}.jpg`), buf);
    }
    return `${SITE}/assets/ai-shots/${hash}.jpg`;
  } catch (e) {
    console.warn(`  ⚠ 截图失败 ${url}: ${e.message.slice(0, 80)}`);
    return "";
  }
}

// 自写兜底介绍（绝不复制参考站简介；参考站只有工具名和官网链接进入候选池）
const CAT_LABEL = {
  "ai-xiezuo": "AI 写作", photo: "AI 图像", "ai-shiping": "AI 视频与音频", "ai-bangong": "AI 办公",
  "ai-chat": "AI 对话与搜索", "ai-biancheng": "AI 编程", "ai-sheji": "AI 设计", "ai-tuwen": "AI 图文",
};
function fallbackNote(name, slug) {
  const cat = CAT_LABEL[slug] || "AI";
  return `${name} 是一款面向${cat}场景的在线工具，可直接在官网体验，适合需要该方向能力的用户收藏备用。`;
}
// 去重用的 URL 归一化：去协议差异、末尾斜杠、跟踪参数、大小写
function normUrl(u) {
  try {
    const x = new URL(String(u || "").trim());
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|ref$|aff|from$|source$|spm|share|invite|cg_|cgv$)/i.test(k)) x.searchParams.delete(k);
    return (x.hostname + x.pathname + (x.search || "")).replace(/\/+$/, "").toLowerCase();
  } catch { return String(u || "").trim().toLowerCase().replace(/\/+$/, ""); }
}
function normName(n) { return String(n || "").trim().toLowerCase(); }

// 候选池：实时 ai-bot.cn → 缓存 ai-bot-pool.json → 本地 ai-daily-pool.json 合并
async function loadPool() {
  let remote = [];
  try {
    const mod = await import("./ai-bot-source.mjs");
    const r = await mod.fetchAiBotPool({ log: false });
    remote = r.pool || [];
    console.log(`参考站 ai-bot.cn：实时抓到 ${remote.length} 款候选（页面成功 ${r.pagesOk} / 失败 ${r.pagesFail}）`);
  } catch (e) {
    console.warn("⚠ 实时抓取 ai-bot.cn 失败，改用缓存：", e.message.slice(0, 80));
  }
  if (!remote.length) {
    try {
      const c = JSON.parse(readFileSync(BOT_CACHE, "utf8"));
      remote = Array.isArray(c.pool) ? c.pool : [];
      console.log(`参考站 ai-bot.cn：读取缓存 ${remote.length} 款候选（${c.fetched_at || "未知时间"}）`);
    } catch { console.warn("⚠ 无 ai-bot.cn 缓存，退回本地候选池"); }
  }
  let local = [];
  try { local = JSON.parse(readFileSync(POOL, "utf8")).pool || []; } catch {}
  const seen = new Set();
  const pool = [];
  for (const p of [...remote, ...local]) {
    if (!p || !p.name || !p.url || !p.category_slug) continue;
    const k = normUrl(p.url);
    if (seen.has(k)) continue;
    seen.add(k);
    pool.push({ ...p, note: p.note || fallbackNote(p.name, p.category_slug) });
  }
  console.log(`候选池合并：参考站 ${remote.length} + 本地 ${local.length} → 去重后 ${pool.length} 款`);
  return pool;
}

(async () => {
  const pool = await loadPool();
  const extra = JSON.parse(readFileSync(EXTRA, "utf8"));
  if (!Array.isArray(extra.tools)) extra.tools = [];

  // 已在库里的 url/name（anon 只读即可读名单，避免与后台已收录重复）
  let libUrls = new Set(), libNames = new Set();
  try {
    const { U, K } = creds();
    const r = await fetch(`${U}/rest/v1/ai_tools?select=name,url`, { headers: { apikey: K, Authorization: `Bearer ${K}` } });
    const rows = await r.json();
    if (Array.isArray(rows)) rows.forEach((x) => { libUrls.add(normUrl(x.url)); libNames.add(normName(x.name)); });
  } catch (e) {
    console.warn("⚠ 读取库内工具去重失败（继续用本地去重）：", e.message);
  }
  const addedUrls = new Set(extra.tools.map((t) => normUrl(t.url)));
  const addedNames = new Set(extra.tools.map((t) => normName(t.name)));
  const remaining = pool.filter((p) =>
    !addedUrls.has(normUrl(p.url)) && !addedNames.has(normName(p.name)) &&
    !libUrls.has(normUrl(p.url)) && !libNames.has(normName(p.name))
  );
  if (!remaining.length) {
    console.log("候选池已全部启用（或均已收录），无新工具可加。");
    process.exit(0);
  }

  let picked;
  if (FIXED_NAMES) {
    // 指定工具：保持候选池顺序，忽略已收录/已在 extra 里的项
    picked = remaining.filter((p) => FIXED_NAMES.has(p.name));
    const missing = [...FIXED_NAMES].filter((n) => !picked.some((p) => p.name === n));
    if (missing.length) console.warn(`⚠ 指定工具未在可补候选池中（可能已收录）：${missing.join("、")}`);
  } else if (PER_COLLECTION) {
    // 每个类目各取 1 款：类目按 slug 排序，国内/国外按类目序号交替优先，保证整体搭配
    const groups = new Map();
    for (const p of remaining) {
      if (!groups.has(p.category_slug)) groups.set(p.category_slug, []);
      groups.get(p.category_slug).push(p);
    }
    picked = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, g], i) => {
      const preferCn = i % 2 === 0;
      const cn = shuffle(g.filter((p) => p.region === "cn"));
      const global = shuffle(g.filter((p) => p.region !== "cn"));
      return (preferCn ? (cn[0] || global[0]) : (global[0] || cn[0])) || null;
    }).filter(Boolean);
  } else {
    const count = FIXED_COUNT || (1 + Math.floor(Math.random() * 5));
    picked = pickMixed(remaining, count);
  }
  if (!picked.length) { console.log("没有可添加的工具（指定名称可能已收录）。"); process.exit(0); }
  console.log(`本次取 ${picked.length} 款（国内 ${picked.filter((p) => p.region === "cn").length} / 国外 ${picked.filter((p) => p.region !== "cn").length}）：`);

  // 可选：Playwright 截图（一次启动复用给多款）
  let browser = null, page = null;
  if (!NO_SHOT && !DRY) {
    try {
      const { chromium } = await import("playwright");
      browser = await chromium.launch({ headless: true });
      page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    } catch (e) {
      console.warn("⚠ Playwright 启动失败，跳过截图：", e.message.slice(0, 80));
    }
  }

  const tools = [];
  for (const p of picked) {
    let logo = "", intro = p.note, src = "fallback", screenshot = "";
    try {
      const { html, finalUrl } = await fetchText(p.url);
      const desc = metaTag(html, ["description", "og:description", "twitter:description"]);
      // 图标优先 favicon 类，og:image 放最后且必须接近正方形（og:image 常是 1200x600 社交横幅，不能当图标）
      const iconCands = [linkIcon(html), "/favicon.ico"].map((u) => u && abs(u, finalUrl)).filter(Boolean);
      for (const c of iconCands) { if (await isImage(c)) { logo = c; break; } }
      if (!logo) {
        const og = metaTag(html, ["og:image", "twitter:image", "twitter:image:src"]);
        const ogUrl = og && abs(og, finalUrl);
        if (ogUrl && await isImage(ogUrl) && await isSquareImage(ogUrl)) logo = ogUrl;
      }
      const validDesc = goodIntro(desc) ? desc : "";
      if (validDesc) intro = validDesc;
      src = logo ? "fetched" : (validDesc ? "meta-only" : "fallback");
    } catch (e) {
      console.warn(`  ⚠ 抓取失败 ${p.name}: ${e.message.slice(0, 70)}`);
    }
    if (page) screenshot = await grabShot(page, p.url);
    const tool = {
      id: stableId(p.url),
      collection_slug: p.category_slug,
      name: p.name,
      url: p.url,
      slug: slugify(p.name),
      summary: String(intro).slice(0, 160),
      intro: intro,
      tags: `AI工具,每日精选,${p.region === "cn" ? "国产AI" : "海外AI"}`,
      pricing: "免费",
      icon: "🤖",
      logo: logo,
      screenshots: screenshot,
      sort: 500 + extra.tools.length + tools.length,
      is_published: true,
      added_on: new Date().toISOString().slice(0, 10),
      logo_source: src,
      region: p.region || "global",
    };
    tools.push(tool);
    console.log(`  • ${p.name} [${p.region}] 分类=${p.category_slug} 介绍=${src} logo=${logo ? "官网图" : "字母封面"} 截图=${screenshot ? "已抓" : "无"}`);
  }
  if (browser) await browser.close().catch(() => {});

  if (DRY) {
    console.log("===== DRY RUN（未写入、未入库）=====");
    console.log(JSON.stringify(tools, null, 2));
    process.exit(0);
  }

  // ① 写仓库文件（保证站点一定有增量）
  tools.forEach((t) => extra.tools.push(t));
  writeFileSync(EXTRA, JSON.stringify(extra, null, 2) + "\n", "utf8");
  console.log(`已写入 ${EXTRA}（现共 ${extra.tools.length} 款追加工具）。`);

  // ② 真正入库 ai_tools（可选）：需后台管理员账号，拿 authenticated JWT 写入并归类目
  await trySyncToDb(tools);

  console.log("下一步：node seo/generate.mjs");
})().catch((e) => { console.error("脚本失败：", e); process.exit(1); });

// —— 入库：用后台账号登录 proxy，拿 JWT 写 ai_tools 表，collection_id 按 slug 反查 ——
async function trySyncToDb(tools) {
  if (!existsSync(AUTH)) {
    console.log("入库跳过：未配置后台管理员账号（seo/supabase-admin-auth.txt）。这批工具已在 extra.json，站点正常展示，但后台看不到/改不了。");
    return;
  }
  let email = "", password = "";
  try {
    const lines = readFileSync(AUTH, "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    email = lines[0] || ""; password = lines[1] || "";
  } catch (e) { console.warn("⚠ 读取管理员账号失败：", e.message); return; }
  if (!email || !password) { console.log("入库跳过：管理员账号文件内容不完整。"); return; }
  const { U, K } = creds();
  const H = { apikey: K, Authorization: `Bearer ${K}`, "Content-Type": "application/json" };
  try {
    const lr = await fetch(`${U}/auth/v1/token?grant_type=password`, {
      method: "POST", headers: H, body: JSON.stringify({ email, password }), signal: AbortSignal.timeout(15000),
    });
    const lj = await lr.json();
    const jwt = lj.access_token || (lj.data && lj.access_token);
    if (!jwt) { console.warn(`⚠ 入库跳过：登录失败（${lr.status} ${String(lj.msg || lj.error || "").slice(0, 80)}）`); return; }
    const AH = { apikey: K, Authorization: `Bearer ${jwt}`, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" };
    const cr = await fetch(`${U}/rest/v1/ai_collections?select=id,slug`, { headers: { apikey: K, Authorization: `Bearer ${K}` } });
    const cols = await cr.json();
    const slug2id = {};
    (Array.isArray(cols) ? cols : []).forEach((c) => { slug2id[c.slug] = c.id; });
    let ok = 0, fail = 0;
    for (const t of tools) {
      const cid = slug2id[t.collection_slug];
      if (!cid) { console.warn(`  ⚠ 入库失败 ${t.name}：分类 slug=${t.collection_slug} 未匹配到 ai_collections`); fail++; continue; }
      const row = {
        id: t.id, collection_id: cid, name: t.name, url: t.url, slug: t.slug,
        summary: t.summary, intro: t.intro, tags: t.tags, pricing: t.pricing,
        icon: t.icon, logo: t.logo, screenshots: t.screenshots,
        sort: t.sort, is_published: true,
      };
      const ir = await fetch(`${U}/rest/v1/ai_tools?on_conflict=id`, { method: "POST", headers: AH, body: JSON.stringify(row), signal: AbortSignal.timeout(15000) });
      if (ir.ok) ok++; else { console.warn(`  ⚠ 入库失败 ${t.name}: ${ir.status} ${(await ir.text()).slice(0, 100)}`); fail++; }
    }
    console.log(`入库结果：成功 ${ok} / 失败 ${fail}（分类已按 slug 反查真实 collection_id，后台可见可改）`);
  } catch (e) {
    console.warn("⚠ 入库异常（extra.json 兜底仍有效）：", e.message.slice(0, 120));
  }
}
