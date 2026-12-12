// 友链 logo 解析：按站点 URL 抓取对方真实的品牌图标，落到 assets/friend-logos/<host>.<ext>
// 用法（CLI 自测）：node seo/friend-logos.mjs https://github.com/ https://www.zhihu.com/
// 被 seo/generate.mjs 复用：生成静态页时把 #friendLinks 里的图标换成站内本地文件。
import { mkdirSync, writeFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOGO_DIR = join(ROOT, "assets", "friend-logos");
const CACHE_FILE = join(ROOT, "seo", ".friend-logos-cache.json");
const MANIFEST_FILE = join(LOGO_DIR, "manifest.json");
const PUBLIC_PREFIX = "/assets/friend-logos";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const MAX_AGE = 30 * 24 * 3600 * 1000; // 30 天刷新一次

/** 前端/生成器共用：host → {file, source, ts}，只保留文件仍在的那些 */
export function readManifest() {
  try {
    const raw = JSON.parse(readFileSync(MANIFEST_FILE, "utf8"));
    const out = {};
    for (const [host, v] of Object.entries(raw || {})) {
      if (v && v.file && existsSync(join(ROOT, v.file))) out[host] = v;
    }
    return out;
  } catch (e) {
    return {};
  }
}
function writeManifest(map) {
  try {
    mkdirSync(LOGO_DIR, { recursive: true });
    writeFileSync(MANIFEST_FILE, JSON.stringify(map, null, 1) + "\n");
  } catch (e) {}
}

function loadCache() {
  try {
    return JSON.parse(readFileSync(CACHE_FILE, "utf8"));
  } catch (e) {
    return {};
  }
}
function saveCache(c) {
  try {
    writeFileSync(CACHE_FILE, JSON.stringify(c, null, 1));
  } catch (e) {}
}

async function get(url, asBuffer = false, timeout = 8000) {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "*/*" },
    redirect: "follow",
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  if (asBuffer) return { buf: Buffer.from(await res.arrayBuffer()), type: res.headers.get("content-type") || "" };
  return { text: await res.text(), type: res.headers.get("content-type") || "" };
}

// 按魔数判断真实格式，避免把 ICO 存成 .png 导致浏览器解码失败
function sniff(buf) {
  if (!buf || buf.length < 8) return null;
  const b = buf;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { ext: "png", w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b[0] === 0xff && b[1] === 0xd8) return { ext: "jpg", w: 0, h: 0 };
  if (b.slice(0, 3).toString("latin1") === "GIF") return { ext: "gif", w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
  if (b.slice(0, 4).toString("latin1") === "RIFF" && b.slice(8, 12).toString("latin1") === "WEBP") return { ext: "webp", w: 0, h: 0 };
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) {
    const w = b[6] || 256;
    return { ext: "ico", w, h: b[7] || 256 };
  }
  const head = b.slice(0, 400).toString("utf8").trim().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return { ext: "svg", w: 0, h: 0 };
  return null;
}

function extractIcons(html, baseUrl) {
  const out = [];
  const tags = html.match(/<link\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const rel = (tag.match(/rel\s*=\s*["']([^"']+)["']/i) || [])[1] || "";
    if (!/icon/i.test(rel)) continue;
    const href = (tag.match(/href\s*=\s*["']([^"']+)["']/i) || [])[1] || "";
    if (!href || /^data:/i.test(href)) continue;
    let abs;
    try {
      abs = new URL(href, baseUrl).href;
    } catch (e) {
      continue;
    }
    if (!/^https?:/i.test(abs)) continue;
    const sizes = (tag.match(/sizes\s*=\s*["']([^"']+)["']/i) || [])[1] || "";
    let score = 0;
    if (/apple-touch-icon/i.test(rel)) score += 100;
    const m = sizes.match(/(\d+)\s*x\s*(\d+)/i);
    if (m) score += Math.min(parseInt(m[1], 10), 512) / 10;
    if (/\.svg(\?|$)/i.test(abs)) score += 30;
    if (/mask-icon/i.test(rel)) score -= 50;
    out.push({ url: abs, score });
  }
  out.sort((a, b) => b.score - a.score);
  return out.map((x) => x.url);
}

async function tryDownload(url) {
  try {
    const { buf } = await get(url, true, 8000);
    if (!buf || buf.length < 60) return null;
    if (buf.length > 400 * 1024) return null;
    const s = sniff(buf);
    if (!s) return null;
    if ((s.ext === "png" || s.ext === "ico" || s.ext === "gif") && s.w && s.w < 16) return null;
    return { buf, ...s };
  } catch (e) {
    return null;
  }
}

/** 解析某站点 logo，返回 { file: '/assets/friend-logos/xxx.png', source } 或 null */
export async function resolveLogo(siteUrl, { force = false, cache = null } = {}) {
  let host;
  let origin;
  try {
    const u = new URL(siteUrl);
    host = u.hostname.replace(/^www\./i, "");
    origin = u.origin;
  } catch (e) {
    return null;
  }
  const c = cache || loadCache();
  const hit = c[host];
  if (!force && hit && hit.file && Date.now() - hit.ts < MAX_AGE && existsSync(join(ROOT, hit.file))) {
    return { file: hit.file, source: hit.source };
  }

  // 1) 抓首页 HTML，取 <link rel="icon"> 里评分最高的
  let candidates = [];
  try {
    const { text } = await get(origin + "/", false, 8000);
    candidates = extractIcons(text, origin + "/");
  } catch (e) {}
  candidates.push(origin + "/apple-touch-icon.png", origin + "/apple-touch-icon-precomposed.png", origin + "/favicon.ico");

  const seen = new Set();
  for (const url of candidates) {
    if (seen.has(url)) continue;
    seen.add(url);
    const got = await tryDownload(url);
    if (!got) continue;
    mkdirSync(LOGO_DIR, { recursive: true });
    const name = host.replace(/[^a-z0-9.-]/gi, "_") + "." + got.ext;
    writeFileSync(join(LOGO_DIR, name), got.buf);
    const file = PUBLIC_PREFIX + "/" + name;
    c[host] = { file, source: url, ts: Date.now() };
    if (!cache) saveCache(c);
    return { file, source: url };
  }
  return null;
}

/** 批量：串行 + 单站失败不影响整体；顺带刷新 manifest.json 供前端/生成器查表 */
export async function resolveLogos(urls, { force = false } = {}) {
  const cache = loadCache();
  const out = {};
  for (const u of urls) {
    try {
      const host = new URL(u).hostname.replace(/^www\./i, "");
      const r = await resolveLogo(u, { force, cache });
      if (r) out[host] = r;
    } catch (e) {}
  }
  saveCache(cache);
  const man = readManifest();
  for (const [host, v] of Object.entries(cache)) {
    if (v && v.file && existsSync(join(ROOT, v.file))) man[host] = { file: v.file, source: v.source, ts: v.ts };
  }
  writeManifest(man);
  return out;
}

// CLI
if (process.argv[1] && process.argv[1].endsWith("friend-logos.mjs")) {
  const urls = process.argv.slice(2).filter((a) => /^https?:/i.test(a));
  if (!urls.length) {
    console.log("用法: node seo/friend-logos.mjs https://example.com/ ...");
    process.exit(0);
  }
  const r = await resolveLogos(urls, { force: process.env.FORCE === "1" });
  console.log(JSON.stringify(r, null, 1));
}
