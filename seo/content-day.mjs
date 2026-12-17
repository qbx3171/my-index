#!/usr/bin/env node
/**
 * 内容更新日判断（2026-12-17 用户要求：AI 工具集与教程改为「隔一天更新」）
 *
 * 规则：以 2026-12-17（当天已完成一次更新）为基准日，此后每 2 天一次，
 *       即 12-19、12-21、12-23 …；距基准天数为偶数即内容更新日。
 *       内容更新日才执行 B1（教程）/ B1.5（AI 工具）与后续生成、发布；
 *       非更新日巡检仍每天跑，只做 A 阶段体检 + C5 数据复查。
 *
 * 用法：node seo/content-day.mjs [--date YYYY-MM-DD] [--base YYYY-MM-DD] [--json] [--quiet]
 * 退出码恒为 0（NO 不是错误），结果以 CONTENT_DAY=YES/NO 或 JSON 的 contentDay 为准。
 */
const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const BJ = { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" };
const today = () => new Intl.DateTimeFormat("en-CA", BJ).format(new Date());
const date = arg("--date", today());
const base = arg("--base", "2026-12-17");
const dayNum = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86400000;
const offset = (n) => new Date((dayNum(base) + n) * 86400000).toISOString().slice(0, 10);
const week = (s) => "日一二三四五六"[new Date(dayNum(s) * 86400000).getUTCDay()];

const diff = dayNum(date) - dayNum(base);
const contentDay = diff >= 0 && diff % 2 === 0;
const nextOffset = diff % 2 === 0 ? diff + 2 : diff + 1;
const nextDay = offset(nextOffset);

if (argv.includes("--json")) {
  console.log(JSON.stringify({ date, base, daysSinceBase: diff, contentDay, nextContentDay: nextDay }));
} else if (argv.includes("--quiet")) {
  console.log(contentDay ? "YES" : "NO");
} else {
  console.log(
    `[content-day] 日期 ${date} (周${week(date)}) | 基准 ${base} | 距基准 ${diff} 天 | ` +
      `内容更新日: ${contentDay ? "YES" : "NO"} | 下次更新日 ${nextDay} (周${week(nextDay)})`
  );
  console.log(
    contentDay
      ? "→ 本日执行 B1 教程 + B1.5 AI 工具 + B2 生成 + B3 优化 + C 阶段发布提交"
      : "→ 本日跳过内容增量（B1/B1.5/B2/B3 与 C1-C4/C6），仅做 A 阶段体检与 C5 数据复查"
  );
}
