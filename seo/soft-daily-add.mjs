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
//   node seo/soft-daily-add.mjs --names QQ,钉钉,飞书   按名称精准上架指定软件（逗号分隔，模糊匹配）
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
const NI = ARGS.indexOf("--names");
const NAMES = NI >= 0 ? String(ARGS[NI + 1] || "").split(/[,，]/).map((s) => s.trim()).filter(Boolean) : [];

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
// 版本号抓取：① 候选池直给 version ② GitHub 开源项目取最新 release tag ③ 官网 HTML 正则提取
// 只认语义化/常见版本号形态，抓不到返回空串（不臆造）
async function detectVersion(p, html) {
  if (p.version) return String(p.version).trim();
  // GitHub 候选：从 homepage 反推 owner/repo（source=github 且 note 含 GitHub 星标），用 releases/latest
  if (p.source === "github") {
    try {
      const repo = await repoFromHomepage(p.url);
      if (repo) {
        const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
          headers: { Accept: "application/vnd.github+json", "User-Agent": "lezhesoft-soft-ver" },
          signal: AbortSignal.timeout(8000),
        });
        if (r.ok) {
          const j = await r.json();
          const tag = String(j.tag_name || "").replace(/^v/i, "").trim();
          if (/^\d/.test(tag) && tag.length <= 24) return tag;
        }
      }
    } catch {}
  }
  // 官网 HTML：优先 meta[name=version] / JSON-LD softwareVersion / 常见 "Version 1.2.3" 文本
  const mv = metaTag(html, ["version", "software-version", "og:software:version"]);
  if (/^\d[\w.\-]{1,23}$/.test(mv)) return mv;
  // 2026-12-25 补充：不少官网（Bandizip、rtk 等）把精确版本写在 JSON-LD 的
  // softwareVersion 字段里，优先级高于页面正则，避免误抓页面/资源版本号。
  const ldv = /"softwareVersion"\s*:\s*"([^"]+)"/i.exec(String(html || "").slice(0, 300000));
  if (ldv) {
    const v = ldv[1].replace(/^v/i, "").trim();
    if (/^\d[\w.\-]{1,23}$/.test(v)) return v;
  }
  // 2026-12-21 修正：旧正则会误抓前端资源 hash（如 style.css?v=3.25C12、?v=16.5943C0）当版本号。
  // 版本号必须是「纯数字点分」序列，后接的字母后缀只允许 -beta/-rc/-preview 等连字符形式，
  // 且不得紧跟大小写字母/数字（C0、l6、H 这类就是资源 hash）。同时排除 =v=/?v= 这类查询串前缀。
  const m = /(?:version|ver)\s*[:：]?\s*(\d+\.\d+(?:\.\d+)*(?:[-][a-zA-Z0-9]+)?)(?![a-zA-Z0-9])/i.exec(String(html || "").slice(0, 200000));
  if (m && !/\d\.[0-9a-fA-F]*[a-zA-Z]\d/.test(m[1])) return m[1];
  return "";
}
// 由官网 homepage 反查 GitHub owner/repo（走 GitHub 搜索 API，限额内；失败返回空）
async function repoFromHomepage(homepage) {
  try {
    const host = new URL(homepage).hostname.replace(/^www\./, "");
    const r = await fetch(`https://api.github.com/search/repositories?q=${encodeURIComponent(host + " in:homepage")}&per_page=3`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "lezhesoft-soft-ver" },
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) { const j = await r.json(); if (j.items && j.items[0]) return j.items[0].full_name; }
  } catch {}
  return "";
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

// 读图片像素尺寸（png/jpeg/gif/webp/bmp 头），用于拒绝「社交横幅当图标」；解析不出返回 null（视为可疑，按尺寸比兜底）
function imageSize(buf) {
  try {
    if (buf.length > 24 && buf[0] === 0x89 && buf.slice(1, 4).toString() === "PNG")
      return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (buf.length > 10 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46)
      return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    if (buf.length > 26 && buf[0] === 0x42 && buf[1] === 0x4d)
      return { w: buf.readUInt32LE(18), h: buf.readUInt32LE(22) };
    if (buf.length > 12 && buf.slice(0, 4).toString() === "RIFF" && buf.slice(8, 12).toString() === "WEBP") {
      const fmt = buf.slice(12, 16).toString();
      if (fmt === "VP8X") return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (fmt === "VP8 ") return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      if (fmt === "VP8L") { const b = buf.readUInt32LE(21); return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }; }
    }
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let o = 2;
      while (o + 9 < buf.length) {
        if (buf[o] !== 0xff) { o++; continue; }
        const m = buf[o + 1];
        if (m === 0xd8 || m === 0xd9 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
        const len = buf.readUInt16BE(o + 2);
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc)
          return { w: buf.readUInt16BE(o + 7), h: buf.readUInt16BE(o + 5) };
        o += 2 + len;
      }
    }
  } catch {}
  return null;
}
// 图标形状判定：宽高比在 0.5~2 之间、且非超宽横幅（w/h<=2.2 且 h/w<=2.2），最大边<=1024
function iconShaped(size) {
  if (!size || !size.w || !size.h) return false;
  const ratio = size.w / size.h;
  return ratio >= 0.5 && ratio <= 2.2 && Math.max(size.w, size.h) <= 1024;
}
// 自托管官网 logo：下载到 assets/soft-logos/<md5前10>.<ext>，返回站内 URL；失败返回空串（前端走字母封面）
// enforceIcon=true 时拒绝横幅图（og:image 常是 1200x600 社交大图），保证落到 soft-logos 的是真图标
async function localizeLogo(url, name, enforceIcon = false) {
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
    if (enforceIcon && ext !== "svg") {
      const sz = imageSize(buf);
      if (sz && !iconShaped(sz)) throw new Error(`非图标尺寸 ${sz.w}x${sz.h}`);
    }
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
// 官网截图失败时的兜底：GitHub 开源项目从 README 提取第一张产品图（走 api.github.com contents 接口，base64），
// 自托管到 assets/soft-shots/<md5前10>.png。跨境站点官网常超时，README 图是可靠的产品截图来源。
async function githubReadmeShot(p, name) {
  if (p.source !== "github") return "";
  try {
    const repo = await repoFromHomepage(p.url);
    if (!repo) return "";
    const rr = await fetch(`https://api.github.com/repos/${repo}/readme`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "lezhesoft-shot" },
      signal: AbortSignal.timeout(10000),
    });
    if (!rr.ok) return "";
    const rj = await rr.json();
    const md = rj.content ? Buffer.from(rj.content, "base64").toString("utf8") : "";
    // 取前 3 张图，优先 .png/.jpg，跳过 badge/shield 等小图
    const imgs = [...md.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1].replace(/^<|>$/g, ""))
      .filter((u) => /^https?:\/\//.test(u) && !/(badge|shield|img\.shields|travis|codecov|license)/i.test(u)).slice(0, 3);
    for (const img of imgs) {
      // 用 api contents 接口取 base64（避开 raw.githubusercontent 的 SSL 阻断）
      const m = /github\.com\/([^/]+)\/([^/]+)\/raw\/([^/]+)\/(.+)$/i.exec(img);
      if (!m) continue;
      const [, owner, repoName, branch, path] = m;
      const cr = await fetch(`https://api.github.com/repos/${owner}/${repoName}/contents/${path}?ref=${encodeURIComponent(branch)}`, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "lezhesoft-shot" },
        signal: AbortSignal.timeout(10000),
      });
      if (!cr.ok) continue;
      const cj = await cr.json();
      const buf = cj.content ? Buffer.from(cj.content, "base64") : null;
      if (!buf || buf.length < 8000 || buf.length > 3 * 1024 * 1024) continue;
      const sz = imageSize(buf);
      if (sz && (sz.w < 400 || sz.h < 200)) continue; // 太小不是产品图
      const key = createHash("md5").update(img).digest("hex").slice(0, 10);
      const ext = buf.slice(1, 4).toString() === "PNG" ? "png" : "jpg";
      if (!DRY) { mkdirSync(SHOT_DIR, { recursive: true }); writeFileSync(join(SHOT_DIR, `${key}.${ext}`), buf); }
      console.log(`  ℹ README 截图兜底：${name} → ${sz ? sz.w + 'x' + sz.h : ext}`);
      return `${SITE}/assets/soft-shots/${key}.${ext}`;
    }
  } catch (e) { console.warn(`  ⚠ README 截图兜底失败 ${name}: ${e.message.slice(0, 60)}`); }
  return "";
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
  let picked;
  if (NAMES.length) {
    // 按名称精准匹配（模糊包含，忽略大小写/空格），保持用户给定顺序；未命中的如实报告
    picked = [];
    const miss = [];
    for (const want of NAMES) {
      const key = normName(want);
      const hit = remaining.find((p) => normName(p.name).includes(key) || key.includes(normName(p.name)));
      if (hit) picked.push(hit); else miss.push(want);
    }
    if (miss.length) console.warn(`  ⚠ 未找到或已上架，跳过：${miss.join("、")}`);
    if (!picked.length) { console.log("指定的软件均不可用，未上架任何软件。"); process.exit(0); }
  } else {
    picked = pickMixed(remaining, count);
  }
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
    let intro = p.note, src = "fallback", logo = "", shot = "", version = "";
    try {
      const { html, finalUrl } = await fetchText(p.url);
      version = await detectVersion(p, html);
      if (version) console.log(`  ℹ 版本号：${p.name} → ${version}`);
      const desc = metaTag(html, ["description", "og:description", "twitter:description"]);
      // 图标优先 favicon 类（正方形真图标），og:image 放最后且必须过尺寸校验（常是 1200x600 社交横幅，不能当图标）
      const iconCands = [linkIcon(html), "/favicon.ico"].map((u) => u && abs(u, finalUrl)).filter(Boolean);
      const ogCand = metaTag(html, ["og:image", "twitter:image"]);
      for (const c of iconCands) { if (await isImage(c)) { logo = await localizeLogo(c, p.name, false); if (logo) break; } }
      if (!logo && ogCand) {
        const ogUrl = abs(ogCand, finalUrl);
        if (ogUrl && await isImage(ogUrl)) logo = await localizeLogo(ogUrl, p.name, true);
      }
      if (goodIntro(desc)) { intro = preferChinese(desc, p.note); src = preferChinese(desc, p.note) === desc ? "meta" : "meta→中文note"; }
      else if (logo) src = "logo-only";
    } catch (e) { console.warn(`  ⚠ 抓取失败 ${p.name}: ${e.message.slice(0, 60)}`); }
    if (page) shot = await grabShot(page, p.url, p.name);
    if (!shot && !NO_SHOT && !DRY) shot = await githubReadmeShot(p, p.name);
    const today = new Date().toISOString().slice(0, 10);
    const soft = {
      id: stableId(p.url),
      name: p.name,
      category: p.category,
      version,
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
