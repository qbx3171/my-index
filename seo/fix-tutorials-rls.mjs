/**
 * tutorials RLS 修复助手（2026-12-19）
 *
 * 用法：
 *   node seo/fix-tutorials-rls.mjs --check           # 验证前置：authenticated 可写、anon 现状（只读探测，不改数据）
 *   node seo/fix-tutorials-rls.mjs --sql             # 打印需要在 Supabase SQL Editor 执行的 SQL
 *   node seo/fix-tutorials-rls.mjs --verify          # 收紧后验证：anon 是否变只读（配合 security-check）
 *
 * 背景：站点库禁止外部直连 DDL，收紧 RLS 必须在 Supabase 控制台执行 seo/fix-tutorials-rls.sql。
 * 本脚本不执行 DDL（做不到也不该做），只负责把前置验证、SQL 交付、事后验证三件事做到位。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { authHeaders, siteCreds } from "./auth-write.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv[2] || "--check";
const { U, K } = siteCreds();

async function check() {
  console.log("=== 前置验证：写入通道 ===");
  const AH = await authHeaders({ Prefer: "return=representation" });
  if (!AH) { console.log("authenticated 通道: ✗ 不可用（检查 seo/supabase-admin-auth.txt）"); return; }
  console.log("authenticated 通道: ✓ 已获取后台 JWT");

  const rows = await (await fetch(`${U}/rest/v1/tutorials?select=id,summary&limit=1`, { headers: AH })).json();
  const t = Array.isArray(rows) ? rows[0] : null;
  if (!t) { console.log("无 tutorials 行可探测"); return; }

  // authenticated 写（等价回写，不改数据）
  const aw = await fetch(`${U}/rest/v1/tutorials?id=eq.${t.id}`, {
    method: "PATCH", headers: AH, body: JSON.stringify({ summary: t.summary }),
  });
  const ar = await aw.json().catch(() => []);
  console.log(`authenticated PATCH tutorials: ${aw.status} | 受影响 ${Array.isArray(ar) ? ar.length : 0} 行 => ${Array.isArray(ar) && ar.length ? "✓ 可写" : "✗ 不可写"}`);

  // anon 写现状（等价回写）
  const anonH = { apikey: K, Authorization: `Bearer ${K}`, "Content-Type": "application/json", Prefer: "return=representation" };
  const nw = await fetch(`${U}/rest/v1/tutorials?id=eq.${t.id}`, {
    method: "PATCH", headers: anonH, body: JSON.stringify({ summary: t.summary }),
  });
  const nr = await nw.json().catch(() => []);
  const anonWritable = Array.isArray(nr) && nr.length > 0;
  console.log(`anon PATCH tutorials: ${nw.status} | 受影响 ${Array.isArray(nr) ? nr.length : 0} 行 => ${anonWritable ? "⚠ 可写（待收紧）" : "✓ 只读（已收紧）"}`);
  console.log(`\n结论：${anonWritable ? "前置已就绪（authenticated 可写），可执行 SQL 收紧 anon" : "anon 已只读，无需再收紧"}`);
}

async function verify() {
  console.log("=== 事后验证：anon 是否已只读 ===");
  const rows = await (await fetch(`${U}/rest/v1/tutorials?select=id,summary&limit=1`, { headers: { apikey: K, Authorization: `Bearer ${K}` } })).json();
  const t = Array.isArray(rows) ? rows[0] : null;
  if (!t) { console.log("无 tutorials 行可探测"); return; }
  const anonH = { apikey: K, Authorization: `Bearer ${K}`, "Content-Type": "application/json", Prefer: "return=representation" };
  const nw = await fetch(`${U}/rest/v1/tutorials?id=eq.${t.id}`, {
    method: "PATCH", headers: anonH, body: JSON.stringify({ summary: t.summary }),
  });
  const nr = await nw.json().catch(() => []);
  const writable = Array.isArray(nr) && nr.length > 0;
  console.log(`anon PATCH tutorials: ${nw.status} | 受影响 ${Array.isArray(nr) ? nr.length : 0} 行 => ${writable ? "✗ 仍可写（收紧未生效）" : "✓ 已只读（修复成功）"}`);
  console.log("再跑 node seo/security-check.mjs --scan 确认全站门禁通过。");
}

if (mode === "--check") await check();
else if (mode === "--verify") await verify();
else if (mode === "--sql") {
  console.log(readFileSync(join(ROOT, "seo", "fix-tutorials-rls.sql"), "utf8"));
} else {
  console.log("用法: --check | --sql | --verify");
  process.exit(2);
}
