-- =============================================================================
-- 修复：tutorials 表对 anon 开放写权限（存储型 XSS 风险）
-- 目标：anon / 匿名访客只读；后台 authenticated 用户（daily-sync-bot）可增删改
-- 作用库：站点 Supabase（supabase-proxy 背后的库，project lezhesoft-d0g80z4vb0ac03c39）
-- 执行位置：Supabase 控制台 → SQL Editor（需要有建表/改策略权限的账号）
-- 执行前必读：仓库 seo/PLAYBOOK.md「安全」段；本文件配套 seo/fix-tutorials-rls.mjs
--
-- ⚠️ 前置条件（务必先确认，否则收紧后每日任务会失败）：
--   1) 每日教程入库已切到 authenticated 通道：seo/tutorial-insert.mjs（用后台账号 JWT）
--   2) 封面回写已切到 authenticated 通道：seo/generate.mjs（auth-write.mjs）
--   3) 已验证后台账号可写：node seo/fix-tutorials-rls.mjs --check
-- 这三步在 2026-12-19 已由巡检完成并验证（authenticated PATCH tutorials 返回 1 行）。
-- =============================================================================

-- 第 0 步：先看清楚现有策略（不要跳过！删策略要以实际 policyname 为准）
SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'tutorials'
ORDER BY cmd, policyname;

-- 第 1 步：确保 RLS 已启用（若已启用，本句无害）
ALTER TABLE public.tutorials ENABLE ROW LEVEL SECURITY;

-- 第 2 步：删除所有对 anon/public 开放的写策略（INSERT/UPDATE/DELETE/ALL）。
-- 说明：Supabase 默认策略名通常是 "Enable insert for all users"、"Enable update for all users" 等；
--      也可能叫 tutorials_public_write / anon_write / public_insert 等。上面第 0 步的查询会列出真实名字。
--      下面列出常见名字的 DROP IF EXISTS；请把第 0 步查到的、针对 anon 的写策略名也逐个加进来 DROP。
DROP POLICY IF EXISTS "Enable insert for all users"        ON public.tutorials;
DROP POLICY IF EXISTS "Enable read access for all users"    ON public.tutorials;
DROP POLICY IF EXISTS "Enable update for all users"        ON public.tutorials;
DROP POLICY IF EXISTS "Enable delete for all users"        ON public.tutorials;
DROP POLICY IF EXISTS "tutorials_public_write"              ON public.tutorials;
DROP POLICY IF EXISTS "tutorials_anon_write"                ON public.tutorials;
DROP POLICY IF EXISTS "tutorials_public_insert"             ON public.tutorials;
DROP POLICY IF EXISTS "tutorials_anon_insert"               ON public.tutorials;
-- ↓↓↓ 在此补第 0 步查到的其它 anon 写策略名 ↓↓↓
-- DROP POLICY IF EXISTS "<真实策略名>" ON public.tutorials;

-- 第 3 步：重建「所有人可读」策略（只读，不含写）
DROP POLICY IF EXISTS "tutorials_public_read" ON public.tutorials;
CREATE POLICY "tutorials_public_read" ON public.tutorials
  FOR SELECT TO anon, authenticated USING (true);

-- 第 4 步：重建「仅后台登录用户可写」策略（daily-sync-bot 登录后会是 authenticated 角色）
DROP POLICY IF EXISTS "tutorials_auth_write" ON public.tutorials;
CREATE POLICY "tutorials_auth_write" ON public.tutorials
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- 第 5 步：复核结果——roles 列里，SELECT 策略应含 anon；写策略(cmd=INSERT/UPDATE/DELETE/ALL)不应含 anon
SELECT policyname, cmd, roles FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'tutorials'
ORDER BY cmd, policyname;

-- 第 6 步：执行完回到仓库跑验证，期望 tutorials: anon 只读 ✓、结论通过（BLOCKER 0）
--   node seo/security-check.mjs --scan
