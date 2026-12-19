// 每日追加 1-3 款软件到软件库（software 表）：开源 + 不开源免费软件搭配，官网 logo/介绍/截图
// 合规口径：候选只取「名称+官网+分类」，介绍抓官网 meta description 或自写兜底，绝不抄第三方评测文案；
//   只收录开源或官网明确免费的软件，不收录破解/激活/绕过正版验证的商业软件。
// 流程：候选源(soft-source) → 抓官网(logo/meta/截图) → 自托管到 assets/soft-logos + assets/soft-shots
//   → ① authenticated 真入库 software 表（后台可见可管理）② 写 soft-daily-extra.json 作母本兜底
//   两者按 id/url 去重；库里有乱码时 generate 用 extra.json 干净文本治愈。
// 用法：
//   node seo/soft-daily-add.mjs            随机取 1-3 款（开源/免费搭配）
//   node seo/soft-daily-add.mjs --count 2   指定数量（1-5）
//   node seo/soft-daily-add.mjs --dry       只预览，不写文件、不入库
//   node seo/soft-daily-add.mjs --no-shot   跳过官网截图（跨境超时快跑）
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXTRA = join(ROOT, "seo", "soft-daily-extra.json");
const AUTH = join(ROOT, "seo", "supabase-admin-auth.txt");
const LOGO_DIR = join(ROOT, "assets", "soft-logos");
const SHOT_DIR = join(ROOT, "assets", "soft-shots");
const SITE = "https://www.lezhesoft.cn";
const ARGS = process.argv.slice(2);
const DRY = ARGS.includes("--dry");
const NO_SHOT = ARGS.includes("--no-shot");
const CI = ARGS.indexOf("--count");
const COUNT = CI >= 0 ? Math.max(1, Math.min(5, Number(ARGS[CI + 1]) || 1)) : 0;

function creds() {
  const h = readFileSync(join(ROOT, "index.html"), "utf8");
  return { U: h.match(/SUPABASE_URL\s*=\s*['"]([^'"]+)['"]/)[1], K: h.match(/SUPABASE_ANON_KEY\s*=\s*['"]([^'"]+)['"]/)[1] };
}
function decode(s) {
  return String(s || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&#x27;/g, "'");
}
function metaTag(html, names) {
  for (const n of names) {
    const p = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const r = new RegExp(`<meta[^>]+(?:property|name)=["']${p}["'][^>]+content=["']([^"']*)["']`, "i").exec(html)
      || new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${p}["']`, "i").exec(html);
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
function abs(u, base) { try { return new URL(u, base).href; } catch { return ""; } }
async function fetchText(url, ms = 12000) {
  const r = await fetch(url, { redirect: "follow", headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122 Safari/537.36" }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return { html: await r.text(), finalUrl: r.url };
}
async function isImage(url) {
  try {
    const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (compatible; lezhesoft-logo-check)" }, signal: AbortSignal.timeout(8000) });
    return r.ok && /^image\//.test((r.headers.get("content-type") || "").toLowerCase());
  } catch { return false; }
}
function goodIntro(s) {
  const v = String(s || "").trim();
  if (v.length < 20) return false;
  return !/(isn't available|not available in|access denied|just a moment|enable javascript|are you a robot|403 forbidden|404 not found|请开启|地区不支持|暂时不可用|all rights reserved)/i.test(v);
}
// 中文站优先中文介绍：官网 meta 拉丁字母占比过高（纯英文）时，改用自写中文 note
function preferChinese(meta, note) {
  const isZh = (s) => /[\u4e00-\u9fa5]/.test(String(s || ""));
  const latinRatio = (s) => { const t = String(s || "").replace(/\s/g, ""); return t ? (/[A-Za-z]/.test(t) ? (t.match(/[A-Za-z]/g) || []).length / t.length : 0) : 0; };
  if (isZh(meta)) return meta;
  if (latinRatio(meta) > 0.5 && isZh(note)) return note;
  return meta || note;
}
function stableId(url) {
  const h = createHash("md5").update(url).digest("hex");
  return h.slice(0, 24); // 软件库现有 id 为 24 位 hex，保持一致
}
function normUrl(u) {
  try { const x = new URL(String(u || "").trim()); for (const k of [...x.searchParams.keys()]) if (/^(utm_|ref$|aff|from$|source$|spm|share)/i.test(k)) x.searchParams.delete(k); return (x.hostname.replace(/^www\./, "") + x.pathname + (x.search || "")).replace(/\/+$/, "").toLowerCase(); }
  catch { return String(u || "").trim().toLowerCase().replace(/\/+$/, ""); }
}
function normName(n) { return String(n || "").trim().toLowerCase().replace(/[\s\-_]+/g, ""); }
function shuffle(a) { const r = [...a]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; }
function pickMixed(remaining, count) {
  const open = shuffle(remaining.filter((p) => p.kind === "open"));
  const free = shuffle(remaining.filter((p) => p.kind !== "open"));
  const out = []; let turnOpen = true;
  while (out.length < count && (open.length || free.length)) {
    const q = turnOpen ? (open.length ? open : free) : (free.length ? free : open);
    if (!q.length) break;
    out.push(q.shift());
    if (open.length && free.length) turnOpen = !turnOpen;
  }
  return out;
}

// 自托管官网 logo：下载到 assets/soft-logos/<md5前10>.<ext>，返回站内 URL；失败返回空串（前端走字母封面）
async function localizeLogo(url, name) {
  try {
    const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (compatible; lezhesoft-logo-sync)" }, signal: AbortSignal.timeout(18000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const type = (r.headers.get("content-type") || "").toLowerCase();
    if (!/^image\//.test(type)) throw new Error(`content-type ${type}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 3 * 1024 * 1024) throw new Error(`大小异常 ${buf.length}B`);
    const ext = type.includes("png") ? "png" : type.includes("jpeg") ? "jpg" : type.includes("webp") ? "webp"
      : type.includes("gif") ? "gif" : type.includes("svg") ? "svg" : type.includes("ico") ? "ico"
      : ((url.split("?")[0].match(/\.(png|jpe?g|webp|gif|svg|ico)$/i) || [])[1] || "png").toLowerCase();
    const key = createHash("md5").update(url).digest("hex").slice(0, 10);
    const file = `${key}.${ext === "jpeg" ? "jpg" : ext}`;
    if (!DRY) { mkdirSync(LOGO_DIR, { recursive: true }); writeFileSync(join(LOGO_DIR, file), buf); }
    return `${SITE}/assets/soft-logos/${file}`;
  } catch (e) { console.warn(`  ⚠ logo 自托管失败 ${name}: ${e.message.slice(0, 70)}`); return ""; }
}
async function grabShot(page, url, name) {
  try {
    const r = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 16000 });
    if (r && r.status() >= 400) return "";
    await page.waitForTimeout(700);
    const key = createHash("md5").update(url).digest("hex").slice(0, 10);
    const buf = await page.screenshot({ type: "jpeg", quality: 60 });
    if (!DRY) { mkdirSync(SHOT_DIR, { recursive: true }); writeFileSync(join(SHOT_DIR, `${key}.jpg`), buf); }
    return `${SITE}/assets/soft-shots/${key}.jpg`;
  } catch (e) { console.warn(`  ⚠ 截图失败 ${name}: ${e.message.slice(0, 70)}`); return ""; }
}

(async () => {
  // 候选池（离线种子 + GitHub 缓存）
  const { fetchSoftPool } = await import("./soft-source.mjs");
  const { pool } = await fetchSoftPool({ log: true, force: false });
  const extra = existsSync(EXTRA) ? JSON.parse(readFileSync(EXTRA, "utf8")) : { _comment: "软件库每日追加层：干净母本 + 站点增量兜底", softs: [] };
  if (!Array.isArray(extra.softs)) extra.softs = [];

  // 去重：库表 + extra
  const usedU = new Set(), usedN = new Set();
  try {
    const { U, K } = creds();
    const r = await fetch(`${U}/rest/v1/software?select=url,name`, { headers: { apikey: K, Authorization: `Bearer ${K}` } });
    const rows = await r.json();
    if (Array.isArray(rows)) rows.forEach((x) => { if (x.url) usedU.add(normUrl(x.url)); if (x.name) usedN.add(normName(x.name)); });
  } catch (e) { console.warn("⚠ 读取库内名单失败（用本地去重）：", e.message.slice(0, 70)); }
  extra.softs.forEach((s) => { if (s.download_url) usedU.add(normUrl(s.download_url)); if (s.name) usedN.add(normName(s.name)); });
  const remaining = pool.filter((p) => !usedU.has(normUrl(p.url)) && !usedN.has(normName(p.name)));
  if (!remaining.length) { console.log("候选池已全部上架或无新软件可加。"); process.exit(0); }

  const count = COUNT || (1 + Math.floor(Math.random() * 3)); // 默认 1-3
  const picked = pickMixed(remaining, count);
  console.log(`本次取 ${picked.length} 款（开源 ${picked.filter((p) => p.kind === "open").length} / 免费 ${picked.filter((p) => p.kind !== "open").length}）：`);

  let browser = null, page = null;
  if (!NO_SHOT && !DRY) {
    try {
      const { chromium } = await import("playwright");
      browser = await chromium.launch({ headless: true });
      page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    } catch (e) { console.warn("⚠ Playwright 启动失败，跳过截图：", e.message.slice(0, 70)); }
  }

  const softs = [];
  for (const p of picked) {
    let intro = p.note, src = "fallback", logo = "", shot = "";
    try {
      const { html, finalUrl } = await fetchText(p.url);
      const desc = metaTag(html, ["description", "og:description", "twitter:description"]);
      const cands = [metaTag(html, ["og:image", "twitter:image"]), linkIcon(html), "/favicon.ico"].map((u) => u && abs(u, finalUrl)).filter(Boolean);
      for (const c of cands) { if (await isImage(c)) { logo = await localizeLogo(c, p.name); if (logo) break; } }
      if (goodIntro(desc)) { intro = preferChinese(desc, p.note); src = preferChinese(desc, p.note) === desc ? "meta" : "meta→中文note"; }
      else if (logo) src = "logo-only";
    } catch (e) { console.warn(`  ⚠ 抓取失败 ${p.name}: ${e.message.slice(0, 60)}`); }
    if (page) shot = await grabShot(page, p.url, p.name);
    const today = new Date().toISOString().slice(0, 10);
    const soft = {
      id: stableId(p.url),
      name: p.name,
      category: p.category,
      version: "",
      description: String(intro).slice(0, 300),
      detail: "",
      icon: catIcon(p.category),
      icon_url: logo,
      download_url: p.url,
      platforms: Array.isArray(p.platforms) && p.platforms.length ? p.platforms : (p.category === "安卓软件" ? ["android"] : ["windows", "mac"]),
      size: "",
      date: today,
      views: 0,
      downloads: 0,
      recommend: false,
      created_at: new Date().toISOString(),
      free_link: null,
      vip_link: null,
      price: 0,
      is_vip_free: false,
      discount: 1,
      download_limit: 0,
      screenshots: shot ? [shot] : [],
      // —— 以下为 extra 层元信息（不入库）——
      _kind: p.kind,
      _intro_src: src,
      _added_on: today,
    };
    softs.push(soft);
    console.log(`  • ${p.name} [${p.kind}] 分类=${p.category} 介绍=${src} logo=${logo ? "站内图" : "字母封面"} 截图=${shot ? "已抓" : "无"}`);
  }
  if (browser) await browser.close().catch(() => {});

  if (DRY) { console.log("===== DRY RUN（未写入、未入库）====="); console.log(JSON.stringify(softs, null, 2)); process.exit(0); }

  // ① 写 extra.json（干净母本 + 站点增量兜底）
  softs.forEach((s) => extra.softs.push(s));
  writeFileSync(EXTRA, JSON.stringify(extra, null, 2) + "\n", "utf8");
  console.log(`已写入 ${EXTRA}（现共 ${extra.softs.length} 款追加软件）。`);

  // ② authenticated 真入库 software 表
  await syncToDb(softs);
  console.log("下一步：node seo/generate.mjs");
})().catch((e) => { console.error("脚本失败：", e); process.exit(1); });

function catIcon(cat) {
  const M = { "Adobe系列": "🎨", "实用工具": "🛠️", "开发工具": "💻", "图像处理": "🖼️", "图像设计": "🎨", "媒体工具": "🎬", "三维设计": "🧊", "办公软件": "📊", "系统镜像": "💾", "安卓软件": "📱", "插件管理": "🔌", "模型制作": "🧊", "虚拟机模拟器": "🖥️", "压缩工具": "📦", "开源软件": "🔓" };
  return M[cat] || "📦";
}

// 仅入库软件库真实字段，剔除 _ 开头的 extra 元信息
async function syncToDb(softs) {
  if (!existsSync(AUTH)) { console.log("入库跳过：未配置后台账号（seo/supabase-admin-auth.txt）。软件已在 extra.json 正常展示，但后台看不到。"); return; }
  const lines = readFileSync(AUTH, "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const email = lines[0] || "", password = lines[1] || "";
  if (!email || !password) { console.log("入库跳过：后台账号内容不完整。"); return; }
  const { U, K } = creds();
  const H = { apikey: K, Authorization: `Bearer ${K}`, "Content-Type": "application/json" };
  try {
    const lr = await fetch(`${U}/auth/v1/token?grant_type=password`, { method: "POST", headers: H, body: JSON.stringify({ email, password }), signal: AbortSignal.timeout(15000) });
    const lj = await lr.json();
    const tok = lj.access_token;
    if (!tok) { console.log("入库跳过：登录失败", JSON.stringify(lj).slice(0, 120)); return; }
    let ok = 0, fail = 0;
    for (const s of softs) {
      const row = {};
      for (const [k, v] of Object.entries(s)) if (!k.startsWith("_")) row[k] = v;
      const r = await fetch(`${U}/rest/v1/software`, {
        method: "POST",
        headers: { ...H, Authorization: `Bearer ${tok}`, Prefer: "return=minimal", "Prefer-Resolution": "merge-duplicates" },
        body: JSON.stringify(row),
        signal: AbortSignal.timeout(15000),
      });
      if (r.ok) { ok++; console.log(`  入库成功：${s.name}`); }
      else { fail++; console.warn(`  入库失败 ${s.name}: HTTP ${r.status} ${(await r.text()).slice(0, 100)}`); }
    }
    console.log(`入库结果：成功 ${ok} / 失败 ${fail}`);
  } catch (e) { console.warn("入库异常：", e.message.slice(0, 120)); }
}
