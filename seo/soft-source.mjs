// 软件候选源：① 精选免费软件种子池（开源 open + 不开源免费 freeware）② GitHub topic 发现开源软件
// 合规口径（与 AI 工具库一致）：候选池只提供「软件名称 + 官网直链 + 所属分类」，绝不复制或改写第三方介绍文案。
//   真正介绍由 soft-daily-add.mjs 抓官网 meta description 或自写兜底句生成。
//   只收录「开源」或「官网明确免费」的软件，不收录需破解/激活/绕过正版验证的商业软件（与站内教程口径一致）。
// 分类固定为本站软件库 14 个分类之一，见 CATS。
// 输出/缓存：seo/soft-pool.json（带 fetched_at，默认 1 天刷新一次 GitHub，种子池常驻）。
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const POOL = join(ROOT, "seo", "soft-pool.json");
const DAY = 24 * 3600 * 1000;

// 本站软件库分类（与 data/software.json 一致）+ 用户新增的「开源软件」分类
// 口径（2026-12-19 用户指定）：只要是开源软件，统一归入「开源软件」分类，不再按功能细分；
//   不开源免费软件仍按功能分类。platforms 保留 mac/windows 标注，与既有上传一致。
export const OPEN_CAT = "开源软件";
export const CATS = [
  "Adobe系列", "三维设计", "办公软件", "压缩工具", "图像处理", "图像设计", "媒体工具",
  "安卓软件", "实用工具", "开发工具", "插件管理", "模型制作", "系统镜像", "虚拟机模拟器",
  OPEN_CAT,
];

// 精选种子池：只放官网真实、长期免费或开源的软件。kind=open(开源) / free(不开源但免费)。
// note 为自写兜底介绍（官网 meta 抓不到时用），一律自己写，不抄任何评测站。
// platforms 按各软件官网实际支持平台标注（与既有上传一致：windows / mac / android）。
export const SEEDS = [
  // —— 开源 open ——
  { name: "7-Zip", url: "https://www.7-zip.org/", category: "压缩工具", kind: "open", note: "老牌开源压缩解压工具，支持 7z/zip/rar 等多种格式，压缩率高、占用低，Windows 平台装机常备。" },
  { name: "GIMP", url: "https://www.gimp.org/", category: "图像处理", kind: "open", note: "跨平台开源图像编辑器，功能覆盖抠图、修图、图层与滤镜，是 Photoshop 的经典免费替代。" },
  { name: "Inkscape", url: "https://inkscape.org/", category: "图像设计", kind: "open", note: "开源矢量图形设计软件，基于 SVG 标准，适合图标、插画与排版设计。" },
  { name: "Krita", url: "https://krita.org/", category: "图像设计", kind: "open", note: "面向插画与概念设计的开源绘图软件，笔刷丰富，支持数字绘画与动画。" },
  { name: "Blender", url: "https://www.blender.org/", category: "三维设计", kind: "open", note: "免费开源的三维创作套件，集建模、动画、渲染、雕刻于一体，独立创作者首选。" },
  { name: "VLC 播放器", url: "https://www.videolan.org/vlc/", category: "媒体工具", kind: "open", note: "开源跨平台播放器，几乎通吃所有音视频格式，播放流畅、无广告。" },
  { name: "OBS Studio", url: "https://obsproject.com/", category: "媒体工具", kind: "open", note: "免费开源直播与录屏软件，支持多场景切换、画面合成与推流，主播常用。" },
  { name: "Audacity", url: "https://www.audacityteam.org/", category: "媒体工具", kind: "open", note: "开源音频编辑工具，支持录音、剪辑、降噪与格式转换，播客入门首选。" },
  { name: "Shotcut", url: "https://shotcut.org/", category: "媒体工具", kind: "open", note: "免费开源跨平台视频编辑器，支持多轨道剪辑与丰富滤镜，无需订阅。" },
  { name: "Visual Studio Code", url: "https://code.visualstudio.com/", category: "开发工具", kind: "open", note: "微软出品的轻量代码编辑器，内置 Git、调试与扩展市场，开发者主流选择。" },
  { name: "Notepad++", url: "https://notepad-plus-plus.org/", category: "开发工具", kind: "open", note: "Windows 平台经典开源文本/代码编辑器，轻量快速，支持多种编程语言高亮。" },
  { name: "LibreOffice", url: "https://www.libreoffice.org/", category: "办公软件", kind: "open", note: "开源办公套件，包含文字、表格、演示与绘图，兼容 Office 文档格式，完全免费。" },
  { name: "Thunderbird", url: "https://www.thunderbird.net/", category: "办公软件", kind: "open", note: "Mozilla 出品的开源邮件客户端，支持多账号、日历与加密，隐私友好。" },
  { name: "KeePass", url: "https://keepass.info/", category: "实用工具", kind: "open", note: "开源密码管理器，本地加密保存账号密码，支持数据库云同步，安全可控。" },
  { name: "FileZilla", url: "https://filezilla-project.org/", category: "开发工具", kind: "open", note: "免费开源 FTP/SFTP 客户端，支持断点续传与站点管理，传站文件常用。" },
  { name: "SumatraPDF", url: "https://www.sumatrapdfreader.org/", category: "办公软件", kind: "open", note: "轻量开源 PDF/EPUB 阅读器，启动快、占用小，支持多种电子书格式。" },
  { name: "VirtualBox", url: "https://www.virtualbox.org/", category: "虚拟机模拟器", kind: "open", note: "开源跨平台虚拟机软件，可在电脑上运行 Windows/Linux 等多个系统，适合测试与学习。" },
  { name: "QEMU", url: "https://www.qemu.org/", category: "虚拟机模拟器", kind: "open", note: "开源硬件虚拟化工具，支持多种架构模拟，进阶用户与开发者常用。" },
  { name: "Firefox", url: "https://www.mozilla.org/firefox/", category: "实用工具", kind: "open", note: "Mozilla 开源浏览器，注重隐私与开放标准，支持丰富的扩展生态。" },
  { name: "Brave", url: "https://brave.com/", category: "实用工具", kind: "open", note: "基于 Chromium 的开源浏览器，内置广告与追踪拦截，浏览更快更省资源。" },
  // —— 不开源但免费 freeware ——
  { name: "Everything", url: "https://www.voidtools.com/", category: "实用工具", kind: "free", note: "Windows 平台极速本地文件搜索工具，秒级建立索引，按文件名查找几乎瞬间出结果。" },
  { name: "Paint.NET", url: "https://www.getpaint.net/", category: "图像处理", kind: "free", note: "Windows 免费图像编辑软件，图层与特效功能实用，比系统画图强大很多。" },
  { name: "Bandizip", url: "https://www.bandisoft.com/bandizip/", category: "压缩工具", kind: "free", note: "免费压缩解压工具，界面清爽、速度快，支持多格式与分卷压缩，个人使用免费。" },
  { name: "ShareX", url: "https://getsharex.com/", category: "实用工具", kind: "free", note: "免费开源截图与录屏工具，支持区域截图、标注与多种上传方式，效率很高。" },
  { name: "Snipaste", url: "https://www.snipaste.com/", category: "实用工具", kind: "free", note: "经典截图贴图工具，截图后可把图片钉在屏幕上，标注与取色方便，个人免费。" },
  { name: "IrfanView", url: "https://www.irfanview.com/", category: "图像处理", kind: "free", note: "老牌免费看图软件，启动快、格式支持广，附带批量转换与简单编辑功能，个人免费。" },
  { name: "Listary", url: "https://www.listary.com/", category: "实用工具", kind: "free", note: "Windows 文件搜索与快速启动工具，双击 Ctrl 即可搜索文件和文件夹，个人免费。" },
  { name: "Zotero", url: "https://www.zotero.org/", category: "办公软件", kind: "free", note: "免费文献管理工具，可抓取网页与 PDF 元数据，自动整理参考文献，科研写作常用。" },
  { name: "Telegram", url: "https://telegram.org/", category: "实用工具", kind: "free", note: "跨平台即时通讯软件，消息同步快、支持大文件传输与多设备登录，个人使用免费。" },
  { name: "MuPDF Viewer", url: "https://mupdf.com/", category: "办公软件", kind: "free", note: "轻量 PDF 阅读器，渲染速度快、占用小，支持 PDF 等文档格式浏览。" },
  // —— 国内长期免费软件（kind=free，不开源按功能分类；region=cn，官网国内可访问）——
  { name: "QQ", url: "https://im.qq.com/", category: "实用工具", kind: "free", region: "cn", note: "腾讯出品的跨平台即时通讯软件，支持文字、语音、视频通话与大文件传输，个人使用免费。" },
  { name: "钉钉", url: "https://www.dingtalk.com/", category: "办公软件", kind: "free", region: "cn", note: "阿里巴巴出品的企业协作平台，支持群组聊天、视频会议、考勤打卡与审批，基础功能免费。" },
  { name: "飞书", url: "https://www.feishu.cn/", category: "办公软件", kind: "free", region: "cn", note: "字节跳动出品的协作办公套件，集成即时沟通、云文档、日历与视频会议，个人与团队免费使用。" },
  { name: "搜狗输入法", url: "https://shurufa.sogou.com/", category: "实用工具", kind: "free", region: "cn", note: "国内主流中文输入法，词库丰富、支持云联想与皮肤更换，个人免费使用。" },
  { name: "火绒安全", url: "https://www.huorong.cn/", category: "实用工具", kind: "free", region: "cn", note: "国产轻量安全软件，提供病毒查杀、弹窗拦截与系统防护，个人版免费且无广告骚扰。" },
  { name: "百度网盘", url: "https://pan.baidu.com/", category: "实用工具", kind: "free", region: "cn", note: "百度出品的云存储服务，支持文件备份、分享与多端同步，注册即可免费使用基础空间。" },
  { name: "福昕PDF阅读器", url: "https://www.foxit.com.cn/", category: "办公软件", kind: "free", region: "cn", note: "国产 PDF 阅读器，支持 PDF 浏览、注释与格式转换，免费版满足日常文档查看需求。" },
  { name: "格式工厂", url: "https://www.pcfreetime.com/", category: "媒体工具", kind: "free", region: "cn", note: "国产全能格式转换工具，支持视频、音频、图片格式互转与压缩，个人免费使用。" },
  { name: "剪映", url: "https://www.capcut.cn/", category: "媒体工具", kind: "free", region: "cn", note: "字节跳动出品的视频剪辑软件，内置丰富模板、滤镜与字幕特效，专业版个人免费。" },
  { name: "ToDesk", url: "https://www.todesk.com/", category: "实用工具", kind: "free", region: "cn", note: "国产远程控制软件，支持远程桌面、文件传输与无人值守，个人版免费使用。" },
  { name: "腾讯会议", url: "https://meeting.tencent.com/", category: "办公软件", kind: "free", region: "cn", note: "腾讯出品的视频会议工具，支持多人会议、屏幕共享与实时协作，基础功能免费。" },
  { name: "网易云音乐", url: "https://music.163.com/", category: "媒体工具", kind: "free", region: "cn", note: "网易出品的音乐流媒体平台，支持在线听歌、歌单管理与评论区互动，桌面客户端免费下载。" },
  { name: "向日葵远程控制", url: "https://sunlogin.oray.com/", category: "实用工具", kind: "free", region: "cn", note: "贝锐科技出品的远程控制软件，支持远程桌面、远程开机与文件管理，个人版免费。" },
  { name: "WPS Office", url: "https://www.wps.cn/", category: "办公软件", kind: "free", region: "cn", note: "金山办公出品的全平台办公套件，包含文字、表格、演示与 PDF，个人版免费使用。" },
];

// 种子软件实际支持平台（按官网）：win=仅Windows / mac=仅Mac / both=跨平台 / android
const SEED_PLATFORM = {
  "7-Zip": "win", "Everything": "win", "Paint.NET": "win", "Bandizip": "win", "ShareX": "win",
  "Snipaste": "win", "IrfanView": "win", "Listary": "win", "Notepad++": "win", "FileZilla": "both",
  "GIMP": "both", "Inkscape": "both", "Krita": "both", "Blender": "both", "VLC 播放器": "both",
  "OBS Studio": "both", "Audacity": "both", "Shotcut": "both", "Visual Studio Code": "both",
  "LibreOffice": "both", "Thunderbird": "both", "KeePass": "both", "SumatraPDF": "win",
  "VirtualBox": "both", "QEMU": "both", "Firefox": "both", "Brave": "both", "Zotero": "both",
  "Telegram": "both", "MuPDF Viewer": "both",
  // 国内免费软件平台（按官网实际）：QQ/钉钉/飞书/腾讯会议/WPS/网易云/百度网盘/ToDesk/向日葵 均有 mac 版
  "QQ": "both", "钉钉": "both", "飞书": "both", "腾讯会议": "both", "WPS Office": "both",
  "网易云音乐": "both", "百度网盘": "both", "ToDesk": "both", "向日葵远程控制": "both",
  "福昕PDF阅读器": "both", "剪映": "both",
  // 仅 Windows：搜狗输入法、火绒安全、格式工厂（官网主推 Windows 版）
  "搜狗输入法": "win", "火绒安全": "win", "格式工厂": "win",
};
function platformsOf(p) {
  if (p.category === "安卓软件") return ["android"];
  const code = SEED_PLATFORM[p.name] || (p.region === "cn" ? "win" : "both");
  if (code === "win") return ["windows"];
  if (code === "mac") return ["mac"];
  if (code === "android") return ["android"];
  return ["windows", "mac"];
}

// GitHub topic → 本站分类映射（只映射能明确对应的，映射不到的开源项丢弃）
const TOPIC_CAT = {
  compression: "压缩工具", archiver: "压缩工具", zip: "压缩工具",
  "image-processing": "图像处理", "photo-editor": "图像处理", "image-editor": "图像处理", ocr: "图像处理",
  "graphic-design": "图像设计", "vector-graphics": "图像设计", illustration: "图像设计",
  "video-player": "媒体工具", audio: "媒体工具", music: "媒体工具", "media-player": "媒体工具",
  "video-editor": "媒体工具", "screen-recorder": "媒体工具", podcast: "媒体工具",
  office: "办公软件", "note-taking": "办公软件", pdf: "办公软件", spreadsheet: "办公软件", email: "办公软件",
  utility: "实用工具", productivity: "实用工具", "file-manager": "实用工具", launcher: "实用工具",
  "developer-tools": "开发工具", ide: "开发工具", editor: "开发工具", programming: "开发工具",
  git: "开发工具", terminal: "开发工具", database: "开发工具",
  blender: "三维设计", "3d-modeling": "三维设计", cad: "三维设计",
  virtualization: "虚拟机模拟器", emulator: "虚拟机模拟器",
  android: "安卓软件",
};
const SEARCH_TOPICS = ["developer-tools", "image-processing", "productivity", "utility", "media-player", "office"];

function normUrl(u) {
  try {
    const x = new URL(String(u || "").trim());
    return (x.hostname.replace(/^www\./, "") + x.pathname).replace(/\/+$/, "").toLowerCase();
  } catch { return String(u || "").trim().toLowerCase().replace(/\/+$/, ""); }
}
function normName(n) { return String(n || "").trim().toLowerCase().replace(/[\s\-_]+/g, ""); }

// 从 GitHub 发现候选（每 topic 1 次请求，限额内）。失败不影响种子池。
async function discoverGithub(log) {
  const out = [];
  const topics = SEARCH_TOPICS.slice().sort(() => Math.random() - 0.5).slice(0, 3);
  for (const topic of topics) {
    try {
      const url = `https://api.github.com/search/repositories?q=topic:${topic}+stars:%3E3000&sort=stars&per_page=15`;
      const r = await fetch(url, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "lezhesoft-soft-scan" },
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) { if (log) console.warn(`  ⚠ GitHub ${topic}: HTTP ${r.status}`); continue; }
      const j = await r.json();
      for (const it of j.items || []) {
        const cat = TOPIC_CAT[topic];
        const homepage = String(it.homepage || "").trim();
        const name = String(it.name || "").trim();
        if (!cat || !name || !homepage || !/^https?:\/\//i.test(homepage)) continue;
        if (/(awesome|list|tutorial|learn|course|book|resources|collection|starter|boilerplate|example|demo)/i.test(name)) continue;
        out.push({
          name, url: homepage, category: cat, kind: "open", source: "github",
          note: `${name} 是一款开源的${cat}工具，在 GitHub 获得 ${it.stargazers_count} 星标，代码公开、可自由使用与二次开发，适合需要${cat}能力的用户。`,
        });
      }
      if (log) console.log(`  GitHub topic=${topic}: 命中 ${(j.items || []).length}，可收录 ${out.length}`);
      await new Promise((r) => setTimeout(r, 700)); // 温和限速
    } catch (e) {
      if (log) console.warn(`  ⚠ GitHub ${topic} 失败: ${e.message.slice(0, 70)}`);
    }
  }
  return out;
}

// 读取已有库+extra 的 url/name 用于去重（避免重复上架）
function usedKeys() {
  const u = new Set(), n = new Set();
  try {
    const d = JSON.parse(readFileSync(join(ROOT, "data", "software.json"), "utf8"));
    const arr = Array.isArray(d) ? d : (d.data || d.software || []);
    for (const s of arr) { if (s.url) u.add(normUrl(s.url)); if (s.name) n.add(normName(s.name)); }
  } catch {}
  try {
    const e = JSON.parse(readFileSync(join(ROOT, "seo", "soft-daily-extra.json"), "utf8"));
    for (const s of (e.softs || [])) { if (s.url) u.add(normUrl(s.url)); if (s.name) n.add(normName(s.name)); }
  } catch {}
  return { u, n };
}

export async function fetchSoftPool({ log = true, force = false } = {}) {
  let cache = null;
  try { cache = JSON.parse(readFileSync(POOL, "utf8")); } catch {}
  const fresh = cache && cache.fetched_at && (Date.now() - new Date(cache.fetched_at).getTime() < DAY);
  let github = [];
  if (!fresh || force) {
    if (log) console.log("软件候选源：刷新 GitHub 发现……");
    github = await discoverGithub(log);
  } else {
    github = Array.isArray(cache.github) ? cache.github : [];
    if (log) console.log(`软件候选源：使用缓存（${cache.fetched_at}），GitHub 候选 ${github.length} 款`);
  }

  // 种子池 + GitHub 合并去重（种子优先，稳定）
  // 开源软件统一归入「开源软件」分类，原功能分类保留在 funcCat 供介绍文案使用
  const seen = new Set();
  const pool = [];
  for (const p0 of [...SEEDS, ...github]) {
    const p = { ...p0 };
    if (!p.name || !p.url || !p.category || !CATS.includes(p.category)) continue;
    const funcCat = p.category;
    if (p.kind === "open") p.category = OPEN_CAT; // 开源统一分类
    const k = normUrl(p.url);
    if (seen.has(k)) continue;
    seen.add(k);
    pool.push({
      ...p,
      funcCat,
      region: p.region || "global",
      platforms: platformsOf(p),
      note: p.note || `${p.name} 是一款开源${funcCat}软件，可在官网免费获取，代码公开可自由使用。`,
    });
  }

  const used = usedKeys();
  const remaining = pool.filter((p) => !used.u.has(normUrl(p.url)) && !used.n.has(normName(p.name)));
  const out = { fetched_at: new Date().toISOString(), total: pool.length, github, pool, remaining: remaining.length };
  try { writeFileSync(POOL, JSON.stringify(out, null, 2) + "\n", "utf8"); } catch {}
  if (log) console.log(`候选池：合计 ${pool.length} 款（开源 ${pool.filter(p=>p.kind==="open").length} / 免费 ${pool.filter(p=>p.kind==="free").length}），未上架 ${remaining.length} 款`);
  return { pool, remaining, github: github.length };
}

// 独立运行：刷新候选池
if (process.argv[1] && process.argv[1].endsWith("soft-source.mjs")) {
  const force = process.argv.includes("--force");
  const r = await fetchSoftPool({ log: true, force });
  const used = usedKeys();
  const rem = r.pool.filter((p) => !used.u.has(normUrl(p.url)) && !used.n.has(normName(p.name)));
  const open = rem.filter((p) => p.kind === "open").length, free = rem.filter((p) => p.kind === "free").length;
  console.log(`\n可上架候选 ${rem.length} 款：开源 ${open} / 不开源免费 ${free}`);
  console.log("分类分布：" + Object.entries(rem.reduce((m, p) => (m[p.category] = (m[p.category] || 0) + 1, m), {})).map(([c, n]) => `${c}:${n}`).join("  "));
  console.log("样例：" + rem.slice(0, 8).map((p) => `${p.name}(${p.kind}/${p.category})`).join("、"));
}
