#!/usr/bin/env node
/**
 * robots.txt 体检
 *
 * 背景：站点在 Cloudflare 后面，CF 的「Managed robots.txt / AI Crawl Control」
 * 会把一段托管内容拼接到源站 robots.txt 前面，其中包含 `User-agent: Baiduspider`
 * + `Disallow: /`，等于告诉百度全站禁止抓取。这段内容不在仓库里，改文件改不掉，
 * 只能在 Cloudflare 后台关掉对应开关。
 *
 * 本脚本做的事：
 *   1. 拉取线上 robots.txt
 *   2. 按 user-agent 分组解析（同一爬虫出现多次时合并，取最严格规则）
 *   3. 对百度 / 谷歌 / 必应 / 360 / 搜狗 / 神马 判断是否被全站屏蔽
 *   4. 检查 Sitemap 声明、Cloudflare 托管片段
 *
 * 用法：node seo/robots-lint.mjs [url]
 * 退出码：0 全部通过；1 有阻断项
 */
const url = process.argv[2] || "https://www.lezhesoft.cn/robots.txt";

const CHECK_BOTS = [
  ["Baiduspider", "百度"],
  ["Googlebot", "谷歌"],
  ["bingbot", "必应"],
  ["360Spider", "360"],
  ["Sogou web spider", "搜狗"],
  ["YisouSpider", "神马"],
];

function parse(text) {
  // 返回 [{ agents:[], rules:[{type:'allow'|'disallow', path}], line }]
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const i = line.indexOf(":");
    if (i < 0) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    const val = line.slice(i + 1).trim();
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], rules: [] };
        groups.push(cur);
      }
      cur.agents.push(val);
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (key === "disallow") cur.rules.push({ type: "disallow", path: val });
    else if (key === "allow") cur.rules.push({ type: "allow", path: val });
  }
  return groups;
}

function normAgent(a) {
  return a.trim().toLowerCase();
}

function rulesFor(groups, bot) {
  const b = bot.toLowerCase();
  // robots 规范：匹配最具体的 UA；这里把精确匹配与 * 都收集起来
  const exact = groups.filter((g) => g.agents.some((a) => normAgent(a) === b));
  const star = groups.filter((g) => g.agents.some((a) => a.trim() === "*"));
  return { exact, star, count: exact.length };
}

function blocked(rules) {
  // 只有 Disallow: / 才算全站屏蔽；同时存在 Allow: / 时以「更具体路径优先」，
  // 若二者完全冲突（同长度），多数爬虫取最严格 —— 因此这里按风险处理为「冲突」。
  const dis = rules.some((r) => r.type === "disallow" && r.path === "/");
  const allow = rules.some((r) => r.type === "allow" && (r.path === "/" || r.path === ""));
  return { dis, allow, risk: dis && allow ? "conflict" : dis ? "blocked" : "ok" };
}

const res = await fetch(url, {
  headers: { "user-agent": "Mozilla/5.0 (compatible; robots-lint/1.0)" },
  signal: AbortSignal.timeout(20000),
});
if (!res.ok) {
  console.error(`拉取失败：HTTP ${res.status} ${url}`);
  process.exit(1);
}
const text = await res.text();
const groups = parse(text);
const hasCF = /BEGIN Cloudflare Managed content/i.test(text);
const sitemaps = [...text.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]);
const contentSignal = (text.match(/^\s*content-signal:.*$/gim) || []).map((s) => s.trim());

console.log(`robots.txt: ${url}`);
console.log(`字节数 ${text.length}，分组 ${groups.length} 个，Cloudflare 托管片段：${hasCF ? "有（危险）" : "无"}`);
if (contentSignal.length) console.log(`Content-Signal：${contentSignal.join(" | ")}`);
console.log("");

let fail = 0;
for (const [bot, label] of CHECK_BOTS) {
  const { exact, count } = rulesFor(groups, bot);
  if (!count) {
    console.log(`○ ${label} ${bot}：未单独声明，走 * 规则`);
    continue;
  }
  const all = exact.flatMap((g) => g.rules);
  const st = blocked(all);
  const dup = count > 1 ? `（该爬虫在文件中出现 ${count} 次，规则可能互相矛盾）` : "";
  if (st.risk === "blocked") {
    fail++;
    console.log(`✗ ${label} ${bot}：被 Disallow: / 全站屏蔽 ${dup}`);
  } else if (st.risk === "conflict") {
    fail++;
    console.log(`✗ ${label} ${bot}：同时存在 Disallow: / 与 Allow: /，规则冲突 ${dup}`);
  } else {
    console.log(`✓ ${label} ${bot}：可抓取${dup}`);
  }
}

console.log("");
if (sitemaps.length) sitemaps.forEach((s) => console.log(`✓ Sitemap：${s}`));
else {
  fail++;
  console.log("✗ 缺少 Sitemap 声明");
}

if (hasCF) {
  console.log("");
  console.log("处理：登录 Cloudflare → 该域名 → AI Crawl Control / Managed robots.txt");
  console.log("      关闭「托管 robots.txt」后重新运行本脚本，直到上面全部为 ✓。");
}

process.exit(fail ? 1 : 0);
