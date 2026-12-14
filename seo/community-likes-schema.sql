-- ============================================================
-- 乐哲社区：讨论 / 回复「赞同」功能
-- 在 Supabase → SQL Editor 里整段执行一次即可（幂等，可重复运行）
--
-- 背景：software_discussions.likes 这一列前端直接 PATCH 会被 RLS 挡掉
--       （返回 200 + []，一行都没更新），所以赞同必须走 RPC。
-- ============================================================

-- 1) 谁赞了哪条（讨论和回复同表，所以一张表全包）
create table if not exists public.discussion_likes (
  discussion_id bigint      not null references public.software_discussions(id) on delete cascade,
  user_id       uuid        not null references auth.users(id)                 on delete cascade,
  created_at    timestamptz not null default now(),
  primary key (discussion_id, user_id)
);

create index if not exists discussion_likes_user_idx on public.discussion_likes (user_id);

-- 2) 行级安全：本人只能看到自己的记录；写入一律走下面的函数
alter table public.discussion_likes enable row level security;

drop policy if exists dl_self_read on public.discussion_likes;
create policy dl_self_read on public.discussion_likes
  for select to authenticated
  using (auth.uid() = user_id);

revoke insert, update, delete on public.discussion_likes from anon, authenticated;

-- 3) 开关式点赞：赞过再点就是取消，返回最新总数
create or replace function public.toggle_discussion_like(p_id bigint)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  n   integer;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  if not exists (select 1 from public.software_discussions where id = p_id) then
    raise exception 'discussion % not found', p_id using errcode = 'P0002';
  end if;

  if exists (select 1 from public.discussion_likes where discussion_id = p_id and user_id = uid) then
    delete from public.discussion_likes where discussion_id = p_id and user_id = uid;
  else
    insert into public.discussion_likes (discussion_id, user_id)
    values (p_id, uid)
    on conflict do nothing;
  end if;

  select count(*) into n from public.discussion_likes where discussion_id = p_id;

  update public.software_discussions set likes = n where id = p_id;

  return n;
end;
$$;

revoke all on function public.toggle_discussion_like(bigint) from public;
grant execute on function public.toggle_discussion_like(bigint) to authenticated;

-- 4) 把历史列值对齐到明细表（首次执行时都是 0，可忽略）
update public.software_discussions d
   set likes = coalesce((select count(*) from public.discussion_likes l where l.discussion_id = d.id), 0)
 where d.likes is distinct from coalesce((select count(*) from public.discussion_likes l where l.discussion_id = d.id), 0);
