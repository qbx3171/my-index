// ai-bot.cn 候选工具源（2026-12-16 起，每日工具生成默认从参考站 ai-bot.cn 取「工具名 + 官网地址」）
// 只用两类事实信息：工具名称、官网链接（来自页面卡片 data-url）。
// 不抓取、不复制参考站的简介文案；站内简介统一由 ai-daily-add.mjs 去官网抓 meta description，
// 抓不到就用自己的模板句，避免内容雷同/侵权。
// 用法：
//   node seo/ai-bot-source.mjs           抓取全部分类并刷新缓存 seo/ai-bot-pool.json
//   node seo/ai-bot-source.mjs --dry     只打印统计，不写缓存
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const CACHE = join(ROOT, "seo", "ai-bot-pool.json");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122 Safari/537.36";

// 参考站分类 → 本站 ai_collections.slug
export const CATEGORY_MAP = [
  { src: "ai-writing-tools", slug: "ai-xiezuo", pages: 2 },
  { src: "ai-image-tools", slug: "photo", pages: 1 },
  { src: "ai-video-tools", slug: "ai-shiping", pages: 2 },
  { src: "ai-audio-tools", slug: "ai-shiping", pages: 1 },
  { src: "ai-office-tools", slug: "ai-bangong", pages: 2 },
  { src: "ai-chatbots", slug: "ai-chat", pages: 1 },
  { src: "ai-programming-tools", slug: "ai-biancheng", pages: 1 },
  { src: "ai-design-tools", slug: "ai-sheji", pages: 2 },
];

const CN_HINTS = [
  ".cn", "doubao.com", "jimeng.jianying.com", "klingai.com", "hailuoai.com", "qianwen.com", "tongyi.aliyun.com",
  "yuanbao.tencent.com", "wawawriter.com", "ibiling.cn", "xiezuocat.com", "designkit.cn", "wenxiaobai.com",
  "xiaohuanxiong.com", "hy.ithinkai.cn", "loomy.xunfei.cn", "zhiwen.xfyun.cn", "minimaxi.com", "moonshot.cn",
  "deepseek.com", "chatglm.cn", "zhipuai.cn", "sensetime.com", "iflytek.com", "baidu.com", "tencent.com",
  "aliyun.com", "volcengine.com", "bytedance.com", "kuaishou.com", "bilibili.com", "wondershare.cn",
];

function decode(s) {
  return String(s || "").replace(/&amp;/g, "&").replace(/&#0?38;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&#x27;/g, "'").replace(/&nbsp;/g, " ").trim();
}
function stripTracking(raw) {
  try {
    const u = new URL(decode(raw));
    if (!/^https?:$/.test(u.protocol)) return "";
    if (/(^|\.)ai-bot\.cn$/.test(u.hostname) || /cgref\.cn$/.test(u.hostname)) return ""; // 站内/返利中转链接直接跳过，只收官网直链
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_|ref$|aff|from$|source$|spm|share|invite|code$|cg_|cgv$)/i.test(k)) u.searchParams.delete(k);
    }
    u.hash = "";
    let out = u.origin + u.pathname;
    if (u.search) out += u.search;
    return out.replace(/\/$/, "") || u.origin;
  } catch { return ""; }
}
function isCn(host) {
  const h = host.toLowerCase();
  return CN_HINTS.some((x) => h.endsWith(x) || h.includes(x));
}
function parseCards(html, slug) {
  const out = [];
  // 卡片：<a href="https://ai-bot.cn/sites/<id>.html" ... data-url="官网" ...> ... <strong>名称</strong> ... </a>
  const re = /<a\s+href="https:\/\/ai-bot\.cn\/sites\/\d+\.html"[^>]*data-url="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const url = stripTracking(m[1]);
    if (!url) continue;
    const inner = m[2];
    const nm = /<strong[^>]*>([\s\S]*?)<\/strong>/i.exec(inner);
    const name = decode((nm ? nm[1] : "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ");
    if (!name || name.length > 40) continue;
    let host = "";
    try { host = new URL(url).hostname; } catch { continue; }
    out.push({ name, url, category_slug: slug, region: isCn(host) ? "cn" : "global", source: "ai-bot.cn" });
  }
  return out;
}
async function get(url, ms = 15000) {
  const r = await fetch(url, { redirect: "follow", headers: { "user-agent": UA }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

// 抓取全部分类（每类 1~2 页），按官网 URL 去重，返回候选池
export async function fetchAiBotPool({ log = true } = {}) {
  const seen = new Map();
  let pagesOk = 0, pagesFail = 0;
  for (const c of CATEGORY_MAP) {
    for (let p = 1; p <= c.pages; p++) {
      const url = `https://ai-bot.cn/favorites/${c.src}/` + (p > 1 ? `page/${p}/` : "");
      try {
        const html = await get(url);
        pagesOk++;
        const items = parseCards(html, c.slug);
        for (const it of items) {
          const key = it.url.replace(/\/+$/, "").toLowerCase();
          if (seen.has(key)) continue;
          seen.set(key, it);
        }
        if (log) console.log(`  ${c.src} p${p}: +${items.length}（累计 ${seen.size}）`);
        if (!items.length) break;
      } catch (e) {
        pagesFail++;
        if (log) console.warn(`  ⚠ ${c.src} p${p} 抓取失败：${e.message.slice(0, 60)}`);
      }
    }
  }
  const pool = [...seen.values()];
  return { pool, pagesOk, pagesFail };
}

const isMain = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("ai-bot-source.mjs");
if (isMain) {
  const dry = process.argv.includes("--dry");
  const { pool, pagesOk, pagesFail } = await fetchAiBotPool();
  const byCat = {};
  for (const p of pool) byCat[p.category_slug] = (byCat[p.category_slug] || 0) + 1;
  console.log(`ai-bot.cn 候选池：${pool.length} 款（cn ${pool.filter((p) => p.region === "cn").length} / global ${pool.filter((p) => p.region !== "cn").length}），页面成功 ${pagesOk} 失败 ${pagesFail}`);
  console.log("分类分布：", byCat);
  if (!dry && pool.length >= 20) {
    const payload = { source: "ai-bot.cn", fetched_at: new Date().toISOString(), count: pool.length, pool };
    writeFileSync(CACHE, JSON.stringify(payload, null, 2) + "\n", "utf8");
    console.log(`已写入缓存 ${CACHE}`);
  } else if (pool.length < 20) {
    console.log("候选过少，未覆盖缓存（保留旧缓存）。");
  }
}
