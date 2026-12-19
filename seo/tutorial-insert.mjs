/**
 * 教程入库脚本（2026-12-19 新增）：走后台 authenticated 通道写 tutorials，
 * 替代此前直接用 anon key INSERT 的做法，为 tutorials 表 RLS 收紧（anon 只读）做准备。
 *
 * 用法：
 *   node seo/tutorial-insert.mjs --id <uuid> --title "..." --category "..." \
 *     --summary-file seo/summary-master-<id8>.txt --content-file seo/content-master-<id8>.txt
 *   （正文/摘要从母本文件读，避免传输层 FFFD；cover 留空，由 generate.mjs 的 ensureCovers 生成并回写）
 * 插入后自动 GET 回读校验；失败时 exit 2（如实报告，不静默）。
 */
import { readFileSync } from "node:fs";
import { authHeaders, siteCreds } from "./auth-write.mjs";

function arg(name, def = "") {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const id = arg("id");
const title = arg("title");
const category = categoryArg();
function categoryArg() { const i = process.argv.indexOf("--category"); return i >= 0 && process.argv[i+1] ? process.argv[i+1] : "实用工具"; }
const summaryFile = arg("summary-file");
const contentFile = arg("content-file");
if (!id || !title || !summaryFile || !contentFile) {
  console.error("用法: node seo/tutorial-insert.mjs --id <uuid> --title <标题> --category <分类> --summary-file <f> --content-file <f>");
  process.exit(2);
}
const summary = readFileSync(summaryFile, "utf8").trim();
const content = readFileSync(contentFile, "utf8").trim();
const H = await authHeaders({ Prefer: "return=representation" });
if (!H) { console.error("✗ 无法获取后台 authenticated 通道（检查 seo/supabase-admin-auth.txt）"); process.exit(2); }
const { U } = siteCreds();
const row = { id, title, summary, category, content, cover: "", likes: 0, videos: [], images: [] };
try {
  const ins = await fetch(`${U}/rest/v1/tutorials`, { method: "POST", headers: H, body: JSON.stringify(row) });
  const it = await ins.text();
  console.log("INSERT", ins.status, it.slice(0, 160));
  if (!ins.ok) process.exit(2);
  const r = await fetch(`${U}/rest/v1/tutorials?id=eq.${id}&select=id,title,category`, { headers: H });
  const j = await r.json().catch(() => []);
  console.log("READBACK", r.status, "rows", Array.isArray(j) ? j.length : 0, j[0]?.title || "");
  if (r.ok && Array.isArray(j) && j.length) process.exit(0);
  process.exit(2);
} catch (e) {
  console.error("✗ 插入异常:", e.message);
  process.exit(2);
}
