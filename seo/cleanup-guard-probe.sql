-- 一次性清理：置顶权限加固验证时产生的探针数据（可安全重复执行）
-- 用法：Supabase SQL Editor 整段执行。只删除标题为「GUARD探针-勿动-」的测试问题及其回答/投票。

begin;

-- 删除探针问题下的回答（投票明细由外键 on delete cascade 自动清理）
delete from public.answer_votes
 where answer_id in (select a.id from public.answers a join public.questions q on q.id = a.question_id
                      where q.title like 'GUARD探针-勿动-%');
delete from public.answers
 where question_id in (select id from public.questions where title like 'GUARD探针-勿动-%');

-- 删除探针问题的投票明细与问题本体
delete from public.question_votes
 where question_id in (select id from public.questions where title like 'GUARD探针-勿动-%');
delete from public.questions where title like 'GUARD探针-勿动-%';

commit;

-- 验证：应返回 0 行
-- select id, title from public.questions where title like 'GUARD探针-勿动-%';
-- 两个测试账号（a-guard-* / b-guard-* @lezhesoft-test.com）可在 Authentication → Users 后台删除（可选）。
