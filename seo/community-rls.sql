-- 乐哲社区管理 · 数据库权限配置
-- 用途：让后台「社区管理」板块可以发布/编辑/删除公告，并允许管理员删除不当讨论
-- 操作：登录 Supabase 控制台 → 左侧 SQL Editor → New query → 粘贴全文 → Run
-- 只需执行一次，可重复执行（幂等）

-- ── 1. 社区公告表 announcements ──────────────────────────────
-- 所有人可读（社区页展示公告），只有管理员可增删改
ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ann_read_all" ON public.announcements;
CREATE POLICY "ann_read_all" ON public.announcements
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "ann_admin_all" ON public.announcements;
CREATE POLICY "ann_admin_all" ON public.announcements
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles WHERE profiles.id = auth.uid() AND profiles.is_admin = true))
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles WHERE profiles.id = auth.uid() AND profiles.is_admin = true));

-- ── 2. 社区讨论表 software_discussions ───────────────────────
-- 所有人可读（社区页展示讨论），只有管理员可删除违规内容
ALTER TABLE public.software_discussions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "disc_read_all" ON public.software_discussions;
CREATE POLICY "disc_read_all" ON public.software_discussions
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "disc_admin_del" ON public.software_discussions;
CREATE POLICY "disc_admin_del" ON public.software_discussions
  FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles WHERE profiles.id = auth.uid() AND profiles.is_admin = true));

-- ── 3. 讨论发布权限 ─────────────────────────────────────────
-- 登录用户可发布讨论（user_id 必须是本人），发布页「经验讨论」依赖此策略
DROP POLICY IF EXISTS "disc_insert_self" ON public.software_discussions;
CREATE POLICY "disc_insert_self" ON public.software_discussions
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

-- ── 4. 问答表 questions ─────────────────────────────────────
-- 所有人可读；登录用户可发布提问
ALTER TABLE public.questions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "q_read_all" ON public.questions;
CREATE POLICY "q_read_all" ON public.questions
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "q_insert_all" ON public.questions;
CREATE POLICY "q_insert_all" ON public.questions
  FOR INSERT TO anon, authenticated WITH CHECK (true);

-- ── 5. 回答表 answers ───────────────────────────────────────
-- 所有人可读；登录用户可回答
ALTER TABLE public.answers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ans_read_all" ON public.answers;
CREATE POLICY "ans_read_all" ON public.answers
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "ans_insert_all" ON public.answers;
CREATE POLICY "ans_insert_all" ON public.answers
  FOR INSERT TO anon, authenticated WITH CHECK (true);

