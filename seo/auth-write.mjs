/**
 * 后台 authenticated 写入通道（2026-12-19 新增）
 * 背景：tutorials 表对 anon key 开放写权限（存储型 XSS 风险），根治要收紧 RLS。
 * 收紧后，所有写库操作（每日教程 INSERT、封面回写 PATCH）必须改用后台账号的
 * authenticated JWT，否则会 401/被 RLS 挡住。本模块统一提供该 JWT，带进程内缓存。
 *
 * 凭据：seo/supabase-admin-auth.txt（本机私有，第一行邮箱、第二行密码），已在 .gitignore。
 * 用法：
 *   import { authHeaders } from './auth-write.mjs';
 *   const H = await authHeaders();     // { apikey, Authorization: 'Bearer <jwt>', 'Content-Type': ... }
 *   // 失败返回 null，调用方应降级处理（不要让 generate 崩）。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const AUTH = join(ROOT, "seo", "supabase-admin-auth.txt");
let cached = null; // { U, K, jwt, at }

function creds() {
  const html = readFileSync(join(ROOT, "index.html"), "utf8");
  const U = html.match(/SUPABASE_URL\s*=\s*["']([^"']+)["']/)?.[1];
  const K = html.match(/SUPABASE_ANON_KEY\s*=\s*["']([^"']+)["']/)?.[1];
  return { U, K };
}

/** 返回 authenticated 写 headers；任何失败返回 null（调用方降级）。 */
export async function authHeaders(extra = {}) {
  try {
    if (cached && cached.jwt) return withExtra(cached, extra);
    const lines = readFileSync(AUTH, "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const [email, password] = lines;
    if (!email || !password) return null;
    const { U, K } = creds();
    if (!U || !K) return null;
    const lr = await fetch(`${U}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: K, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(15000),
    });
    const lj = await lr.json().catch(() => ({}));
    const jwt = lj.access_token || (lj.data && lj.access_token);
    if (!jwt) return null;
    cached = { U, K, jwt, at: Date.now() };
    return withExtra(cached, extra);
  } catch (e) {
    return null;
  }
}

function withExtra(c, extra) {
  return {
    apikey: c.K,
    Authorization: `Bearer ${c.jwt}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

/** 返回 { U, K } 供调用方拼 URL（与 authHeaders 配套）。 */
export function siteCreds() {
  return creds();
}
