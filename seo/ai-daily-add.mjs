// 每日追加一款 AI 工具到「AI 工具集」
// 背景：ai_tools 表对 anon key 只读（RLS），无法脚本入库；故把每日新增落到 seo/ai-daily-extra.json，
//      由 generate.mjs + ai-live.js 合并渲染（走与库内工具完全相同的卡片/详情/图标自托管/sitemap 链路）。
// 用法：
//   node seo/ai-daily-add.mjs          抓取候选池下一款 → 写入 extra.json
//   node seo/ai-daily-add.mjs --dry    只预览将要-added 的工具与抓取结果，不写文件
// 官网抓取：og:image / apple-touch-icon / link[rel=icon] 作为 logo 候选；meta description 作为介绍。
// 抓取失败或跨境超时：用候选池 note 兜底，logo 留空（卡片自动用渐变字母封面），不影响生成。
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const ROOT = process.cwd();
const POOL = join(ROOT, "seo", "ai-daily-pool.json");
const EXTRA = join(ROOT, "seo", "ai-daily-extra.json");
const DRY = process.argv.includes("--dry");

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
  // <link rel="apple-touch-icon" href="..."> / <link rel="icon" href="...">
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
// 验证候选 logo 是否真为图片（HEAD/GET content-type），避免把 HTML 页面当图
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
// 判断抓到的 meta 介绍是否为「有效介绍」，避免把地区限制/错误页当简介上屏。
// Claude 官网对部分地区返回 "Unfortunately, Claude isn't available here." —— 这类必须回退 note。
function goodIntro(s) {
  const v = String(s || "").trim();
  if (v.length < 20) return false; // 太短，多半是错误提示
  return !/(isn't available|not available in|access denied|just a moment|enable javascript|are you a robot|403 forbidden|404 not found|请开启|地区不支持|暂时不可用)/i.test(v);
}
function stableId(url) {
  // 用 url md5 生成一个稳定 UUID v4 形状，保证同一工具重复跑 id 不变（幂等/去重）
  const h = createHash("md5").update(url).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
function slugify(name) {
  const ascii = String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (ascii) return ascii;
  return "t-" + createHash("md5").update(name).digest("hex").slice(0, 8);
}

(async () => {
  const pool = JSON.parse(readFileSync(POOL, "utf8")).pool || [];
  const extra = JSON.parse(readFileSync(EXTRA, "utf8"));
  if (!Array.isArray(extra.tools)) extra.tools = [];

  // 已在库里的 url/name（避免与后台已收录重复）
  let libUrls = new Set(), libNames = new Set();
  try {
    const { U, K } = creds();
    const r = await fetch(`${U}/rest/v1/ai_tools?select=name,url`, { headers: { apikey: K, Authorization: `Bearer ${K}` } });
    const rows = await r.json();
    if (Array.isArray(rows)) {
      rows.forEach((x) => { libUrls.add(String(x.url || "").trim()); libNames.add(String(x.name || "").trim()); });
    }
  } catch (e) {
    console.warn("⚠ 读取库内工具去重失败（继续用本地去重）：", e.message);
  }
  const addedUrls = new Set(extra.tools.map((t) => String(t.url || "").trim()));
  const addedNames = new Set(extra.tools.map((t) => String(t.name || "").trim()));

  const remaining = pool.filter((p) =>
    !addedUrls.has(String(p.url).trim()) && !addedNames.has(String(p.name).trim()) &&
    !libUrls.has(String(p.url).trim()) && !libNames.has(String(p.name).trim())
  );
  if (!remaining.length) {
    console.log("候选池已全部启用（或均已收录），无新工具可加。");
    process.exit(0);
  }

  // 抓官网 logo + 介绍。优先选「能真正抓到官网信息」的一款：
  // 从候选里依次尝试，跳过跨境超时/抓不到的，取第一个抓到 logo 或官网 meta 介绍的；
  // 全抓不到才回退到第一个候选用 note 兜底（保证每天总有增量，不中断）。
  async function probe(p) {
    try {
      const { html, finalUrl } = await fetchText(p.url);
      const desc = metaTag(html, ["description", "og:description", "twitter:description"]);
      const candidates = [
        metaTag(html, ["og:image", "twitter:image", "twitter:image:src"]),
        linkIcon(html),
        "/favicon.ico",
      ].map((u) => u && abs(u, finalUrl)).filter(Boolean);
      let logo = "";
      for (const c of candidates) {
        if (await isImage(c)) { logo = c; break; }
      }
      const validDesc = goodIntro(desc) ? desc : "";
      return { ok: true, logo, intro: validDesc || p.note, fromMeta: !!validDesc, name: p.name };
    } catch (e) {
      return { ok: false, reason: e.message, name: p.name };
    }
  }

  let next = null, logo = "", intro = "", src = "fallback";
  const TRY_LIMIT = Math.min(remaining.length, 8); // 最多试 8 个，避免跨境逐个超时拖太久
  const tried = [];
  for (let i = 0; i < TRY_LIMIT; i++) {
    const p = remaining[i];
    const res = await probe(p);
    if (res.ok && (res.logo || res.fromMeta)) {
      next = p; logo = res.logo; intro = res.intro; src = res.logo ? "fetched" : "meta-only";
      tried.push(`${p.name}:✓${res.logo ? "图" : ""}${res.fromMeta ? "简介" : ""}`);
      break;
    }
    tried.push(`${p.name}:✗${res.reason || "无图无简介"}`);
  }
  if (!next) {
    // 全部抓取失败：用第一个候选 + note 兜底
    next = remaining[0];
    intro = next.note;
    logo = "";
    src = "fallback";
  }
  console.log(`候选尝试：${tried.join(" | ")}`);
  console.log(`选中工具：${next.name}  ${next.url}  分类=${next.category_slug}`);
  console.log(`介绍=${src === "meta-only" || src === "fetched" ? "官网meta" : "兜底note"}  logo=${logo || "无(渐变字母封面)"}`);

  const tool = {
    id: stableId(next.url),
    collection_slug: next.category_slug, // 生成时反查真实 collection_id
    name: next.name,
    url: next.url,
    slug: slugify(next.name),
    summary: String(intro).slice(0, 160),
    intro: intro,
    tags: "AI工具,每日精选",
    pricing: "免费",
    icon: "🤖",
    logo: logo,
    screenshots: "",
    sort: 500 + extra.tools.length,
    is_published: true,
    added_on: new Date().toISOString().slice(0, 10),
    logo_source: src,
  };

  if (DRY) {
    console.log("===== DRY RUN（未写入）=====");
    console.log(JSON.stringify(tool, null, 2));
    process.exit(0);
  }

  extra.tools.push(tool);
  writeFileSync(EXTRA, JSON.stringify(extra, null, 2) + "\n", "utf8");
  console.log(`已写入 ${EXTRA}（现共 ${extra.tools.length} 款追加工具）。下一步：node seo/generate.mjs`);
})();
