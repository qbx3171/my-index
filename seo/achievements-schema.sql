-- 乐哲软件站：成就跨设备同步（profiles.achievements）
-- 用法：在 Supabase 控制台 → SQL Editor 里整段粘贴执行，可重复执行。
-- 不执行也不影响现有功能：前台会自动降级为「仅本机保存」。

-- 1) 给资料表加一列，存放已解锁成就 id 数组，例如 ["first_fav","points100"]
alter table public.profiles
  add column if not exists achievements jsonb not null default '[]'::jsonb;

-- 2) 确保本人可以更新自己的这一列（与站点现有的「本人可修改资料」策略是并集，不冲突）
drop policy if exists "profile_update_own_achievements" on public.profiles;
create policy "profile_update_own_achievements"
  on public.profiles for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- 3) 自检：执行后应看到 achievements | jsonb
-- select column_name, data_type from information_schema.columns
-- where table_schema = 'public' and table_name = 'profiles' and column_name = 'achievements';
