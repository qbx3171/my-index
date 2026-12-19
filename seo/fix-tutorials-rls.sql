-- =============================================================================
-- 修复：tutorials 表对 anon 开放写权限（存储型 XSS 风险）
-- 目标：anon / 匿名访客只读；后台 authenticated 用户（daily-sync-bot）可增删改
--
-- ✅ 用法：全选本文件所有内容 → 复制 → 粘贴到 Supabase SQL Editor → 点 Run
--    （本文件全部是 SQL / SQL 注释，没有命令行内容，可直接整段执行）
--
-- 前置条件已于 2026-12-19 由巡检验证完成：
--   每日教程入库 / 封面回写已切到 authenticated 通道，收紧 RLS 不会中断自动化。
-- =============================================================================

-- 第 0 步：执行前查看现状（可选，单独选中运行也可；整段执行时会自动跑）
SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'tutorials'
ORDER BY cmd, policyname;

-- 第 1 步：确保 RLS 已启用
ALTER TABLE public.tutorials ENABLE ROW LEVEL SECURITY;

-- 第 2 步：自动删除所有「含 anon / public 的写策略」，无需手动查策略名。
-- 只删写策略（INSERT/UPDATE/DELETE/ALL），不动任何纯 SELECT 只读策略。
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'tutorials'
      AND cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')
      AND ('anon' = ANY(roles) OR 'public' = ANY(roles))
  LOOP
    EXECUTE format('DROP POLICY %I ON public.tutorials', r.policyname);
    RAISE NOTICE '已删除 anon 写策略: %', r.policyname;
  END LOOP;
END $$;

-- 第 3 步：所有人可读（只读）
DROP POLICY IF EXISTS "tutorials_public_read" ON public.tutorials;
CREATE POLICY "tutorials_public_read" ON public.tutorials
  FOR SELECT TO anon, authenticated USING (true);

-- 第 4 步：仅后台登录用户（authenticated）可写
DROP POLICY IF EXISTS "tutorials_auth_write" ON public.tutorials;
CREATE POLICY "tutorials_auth_write" ON public.tutorials
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- 第 5 步：执行后复核——写策略(cmd=INSERT/UPDATE/DELETE/ALL)的 roles 里不应再有 anon
SELECT policyname, cmd, roles FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'tutorials'
ORDER BY cmd, policyname;

-- 第 6 步：回到仓库终端（不是 SQL Editor）验证：
--   node seo/fix-tutorials-rls.mjs --verify
--   node seo/security-check.mjs --scan     # 期望 tutorials: anon 只读 ✓
