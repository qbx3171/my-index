-- ============================================================
-- 乐哲社区 · 内容治理（屏蔽词 + 用户处罚）
-- 在 Supabase → SQL Editor 里整段执行一次（幂等，可重复运行）
--
-- 它做的事：
--   1. moderation_terms  屏蔽词库（脏话 / 引流广告 / 自定义），后台可增删改
--   2. user_penalties    处罚记录（禁言 / 封号，带到期时间，可解封）
--   3. moderation_logs   违规留痕（谁、在哪、命中什么词）
--   4. moderation_check() 前端发帖前调用，给出「通过 / 提醒 / 拦截」结论
--   5. 触发器 enforce_content_rules() 在数据库层强制拦截
--      —— 即使有人绕过页面直接调接口，也一样发不出去
--
-- 管理员判定沿用站点既有规则：profiles.is_admin = true
-- ============================================================

-- ── 1. 屏蔽词库 ─────────────────────────────────────────────
create table if not exists public.moderation_terms (
  id         bigserial primary key,
  term       text        not null,
  kind       text        not null default 'custom',  -- dirty 脏话 / ads 引流广告 / custom 自定义
  action     text        not null default 'block',   -- block 拦截 / warn 只提醒
  enabled    boolean     not null default true,
  hits       integer     not null default 0,
  note       text,
  created_at timestamptz not null default now()
);
create unique index if not exists moderation_terms_term_uq on public.moderation_terms (lower(term));

-- ── 2. 用户处罚 ─────────────────────────────────────────────
create table if not exists public.user_penalties (
  id         bigserial primary key,
  user_id    uuid        not null,
  kind       text        not null default 'mute',    -- mute 禁言 / ban 封号
  reason     text,
  until      timestamptz,                            -- null = 永久
  created_at timestamptz not null default now(),
  created_by uuid,
  revoked_at timestamptz,
  revoked_by uuid
);
create index if not exists user_penalties_live_idx
  on public.user_penalties (user_id) where revoked_at is null;

-- ── 3. 违规留痕 ─────────────────────────────────────────────
create table if not exists public.moderation_logs (
  id         bigserial primary key,
  user_id    uuid,
  where_from text,        -- discuss / reply / answer / question / post
  term       text,
  kind       text,
  action     text,        -- block / warn
  excerpt    text,
  created_at timestamptz not null default now()
);
create index if not exists moderation_logs_time_idx on public.moderation_logs (created_at desc);
create index if not exists moderation_logs_user_idx on public.moderation_logs (user_id);

-- ── 4. 权限 ─────────────────────────────────────────────────
alter table public.moderation_terms enable row level security;
alter table public.user_penalties  enable row level security;
alter table public.moderation_logs enable row level security;

-- 词库只给管理员看（普通用户读不到词表，避免被针对性绕过）
drop policy if exists mt_admin_all on public.moderation_terms;
create policy mt_admin_all on public.moderation_terms
  for all to authenticated
  using      (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true));

-- 处罚：管理员全套；本人可看自己被罚了什么
drop policy if exists up_admin_all on public.user_penalties;
create policy up_admin_all on public.user_penalties
  for all to authenticated
  using      (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true));

drop policy if exists up_self_read on public.user_penalties;
create policy up_self_read on public.user_penalties
  for select to authenticated using (auth.uid() = user_id);

-- 日志：只给管理员读写；普通用户由 RLS 挡住，写入统一走下面的函数
drop policy if exists ml_admin_all on public.moderation_logs;
create policy ml_admin_all on public.moderation_logs
  for all to authenticated
  using      (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true));

-- ── 5. 补一列：让问答也能追溯到人（历史数据为空，不影响旧内容）──
-- 用 default auth.uid() 自动填，前端不用改代码就能带上作者
alter table public.questions add column if not exists user_id uuid;
alter table public.answers   add column if not exists user_id uuid;
alter table public.questions alter column user_id set default auth.uid();
alter table public.answers   alter column user_id set default auth.uid();
create index if not exists questions_user_idx on public.questions (user_id);
create index if not exists answers_user_idx   on public.answers   (user_id);

-- ── 6. 取当前用户的有效处罚 ─────────────────────────────────
create or replace function public.live_penalty(p_uid uuid)
returns public.user_penalties
language sql
security definer
set search_path = public, pg_temp
as $$
  select * from public.user_penalties
   where user_id = p_uid
     and revoked_at is null
     and (until is null or until > now())
   order by (kind = 'ban') desc, created_at desc
   limit 1;
$$;

create or replace function public.my_punishment()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  pen public.user_penalties;
begin
  if uid is null then
    return jsonb_build_object('status', 'ok');
  end if;

  select * into pen from public.live_penalty(uid);
  if pen.id is null then
    return jsonb_build_object('status', 'ok');
  end if;

  return jsonb_build_object(
    'status', pen.kind,                       -- mute / ban
    'reason', pen.reason,
    'until',  pen.until,
    'forever', pen.until is null
  );
end;
$$;

-- ── 7. 发布前自检：给页面用的友好结论 ───────────────────────
-- p_log = true 时才计命中/写日志（提交时传 true，打字时传 false）
create or replace function public.moderation_check(
  p_text  text,
  p_where text    default '',
  p_log   boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid    uuid := auth.uid();
  txt    text;
  pen    public.user_penalties;
  v_hits jsonb := '[]'::jsonb;
  worst  text := 'ok';
  r      record;
begin
  -- 处罚优先
  if uid is not null then
    select * into pen from public.live_penalty(uid);
    if pen.id is not null then
      if p_log then
        insert into public.moderation_logs (user_id, where_from, action, excerpt)
        values (uid, coalesce(p_where,''), 'punished:' || pen.kind, left(coalesce(p_text,''), 200));
      end if;
      return jsonb_build_object(
        'status', pen.kind,
        'reason', pen.reason,
        'until',  pen.until,
        'forever', pen.until is null
      );
    end if;
  end if;

  -- 剥掉 HTML 标签后再匹配，避免 <img src="..."> 里的 base64 干扰
  txt := lower(regexp_replace(left(coalesce(p_text, ''), 20000), '<[^>]*>', ' ', 'g'));

  for r in
    select term, kind, action
      from public.moderation_terms
     where enabled
       and length(term) > 0
       and position(lower(term) in txt) > 0
     order by (action = 'block') desc, length(term) desc
     limit 5
  loop
    v_hits := v_hits || jsonb_build_object('term', r.term, 'kind', r.kind, 'action', r.action);
    if r.action = 'block' then
      worst := 'block';
    elsif worst = 'ok' then
      worst := 'warn';
    end if;
  end loop;

  if p_log and jsonb_array_length(v_hits) > 0 then
    insert into public.moderation_logs (user_id, where_from, term, kind, action, excerpt)
    values (uid, coalesce(p_where,''),
            v_hits->0->>'term', v_hits->0->>'kind', worst,
            left(regexp_replace(coalesce(p_text,''), '\s+', ' ', 'g'), 200));

    update public.moderation_terms t
       set hits = t.hits + 1
     where t.enabled
       and exists (select 1 from jsonb_array_elements(v_hits) e where e->>'term' = t.term);
  end if;

  return jsonb_build_object('status', worst, 'hits', v_hits);
end;
$$;

revoke all on function public.moderation_check(text, text, boolean) from public;
grant execute on function public.moderation_check(text, text, boolean) to anon, authenticated;
grant execute on function public.my_punishment() to authenticated;

-- 内部工具函数，不对外暴露（上面几个 definer 函数以属主身份调用，不受影响）
revoke all on function public.live_penalty(uuid) from public;

-- ── 8. 数据库层强制拦截（绕过页面也发不出去）────────────────
create or replace function public.enforce_content_rules()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid;
  txt text;
  pen public.user_penalties;
  bad record;
begin
  uid := nullif(to_jsonb(new)->>'user_id', '')::uuid;
  if uid is null then uid := auth.uid(); end if;
  if uid is null then return new; end if;

  select * into pen from public.live_penalty(uid);
  if pen.id is not null then
    if pen.kind = 'ban' then
      raise exception '账号已被封禁%：%',
        case when pen.until is null then '（永久）'
             else '（' || to_char(timezone('Asia/Shanghai', pen.until), 'YYYY-MM-DD HH24:MI') || ' 解封）' end,
        coalesce(pen.reason, '违反社区规范')
        using errcode = 'P0001';
    else
      raise exception '账号禁言中%：%',
        case when pen.until is null then '（永久）'
             else '（' || to_char(timezone('Asia/Shanghai', pen.until), 'YYYY-MM-DD HH24:MI') || ' 解除）' end,
        coalesce(pen.reason, '请文明发言')
        using errcode = 'P0001';
    end if;
  end if;

  txt := lower(regexp_replace(left(
           coalesce(to_jsonb(new)->>'content', '') || ' ' ||
           coalesce(to_jsonb(new)->>'title',   '') || ' ' ||
           coalesce(to_jsonb(new)->>'body',    ''), 20000),
         '<[^>]*>', ' ', 'g'));

  select term, kind into bad
    from public.moderation_terms
   where enabled
     and action = 'block'
     and length(term) > 0
     and position(lower(term) in txt) > 0
   order by length(term) desc
   limit 1;

  if bad.term is not null then
    raise exception '内容包含违规词「%」（%），请修改后再发布',
      bad.term,
      case bad.kind when 'ads' then '疑似引流广告'
                    when 'dirty' then '不文明用语'
                    else '违反社区规范' end
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_mod_disc on public.software_discussions;
create trigger trg_mod_disc before insert on public.software_discussions
  for each row execute function public.enforce_content_rules();

drop trigger if exists trg_mod_question on public.questions;
create trigger trg_mod_question before insert on public.questions
  for each row execute function public.enforce_content_rules();

drop trigger if exists trg_mod_answer on public.answers;
create trigger trg_mod_answer before insert on public.answers
  for each row execute function public.enforce_content_rules();

-- 教程评论同属社区内容，一并纳入（表不存在时跳过，别让整段脚本报错）
do $$
begin
  if to_regclass('public.tutorial_comments') is not null then
    execute 'drop trigger if exists trg_mod_tutcomment on public.tutorial_comments';
    execute 'create trigger trg_mod_tutcomment before insert on public.tutorial_comments
             for each row execute function public.enforce_content_rules()';
  end if;
end;
$$;

-- ── 9. 内置一份起步词库（后台可随时改/删/停用）──────────────
-- 引流广告：长词优先，避免把「微信」这种软件名误伤
insert into public.moderation_terms (term, kind, action) values
  ('加微信','ads','block'), ('加我微信','ads','block'), ('微信号','ads','block'),
  ('微信同号','ads','block'), ('微信联系','ads','block'), ('微信私聊','ads','block'),
  ('vx号','ads','block'), ('vx：','ads','block'), ('加v信','ads','block'),
  ('加我v','ads','block'), ('私聊我','ads','block'), ('私信我','ads','block'),
  ('详情私聊','ads','block'), ('加我详聊','ads','block'), ('联系方式','ads','warn'),
  ('qq群','ads','block'), ('扣扣群','ads','block'), ('群号','ads','block'),
  ('进群','ads','block'), ('拉群','ads','block'), ('扫码加','ads','block'),
  ('关注公众号','ads','block'), ('公众号回复','ads','block'),
  ('代下','ads','block'), ('代充','ads','block'), ('代解封','ads','block'),
  ('有偿服务','ads','block'), ('付费代','ads','block'), ('招代理','ads','block'),
  ('招商加盟','ads','block'), ('日赚','ads','block'), ('刷单','ads','block'),
  ('返利群','ads','block'), ('外挂出售','ads','block'), ('博彩','ads','block'),
  ('六合彩','ads','block'), ('网络贷款','ads','block'), ('代开发票','ads','block'),
  ('办证','ads','warn'), ('低价出','ads','warn'), ('出售账号','ads','warn')
on conflict do nothing;

-- 脏话：重的直接拦截，轻的只提醒（软件站常见「垃圾软件」这类差评不算脏话，没有收录）
insert into public.moderation_terms (term, kind, action) values
  ('傻逼','dirty','block'), ('煞笔','dirty','block'), ('沙比','dirty','block'),
  ('草泥马','dirty','block'), ('操你妈','dirty','block'), ('日你妈','dirty','block'),
  ('杂种','dirty','block'), ('畜生','dirty','block'), ('王八蛋','dirty','block'),
  ('婊子','dirty','block'), ('死全家','dirty','block'), ('去死吧','dirty','block'),
  ('智障','dirty','block'), ('脑残','dirty','block'),
  ('fuck','dirty','block'), ('shit','dirty','block'), ('bitch','dirty','block'),
  ('卧槽','dirty','warn'), ('我操','dirty','warn'), ('他妈','dirty','warn'),
  ('tmd','dirty','warn'), ('妈的','dirty','warn'), ('尼玛','dirty','warn'),
  ('狗日','dirty','warn')
on conflict do nothing;

-- ── 10. 堵住「自己给自己提权」的洞 ─────────────────────────
-- 实测过：profiles 的 update 策略只判断「是不是自己这行」，
-- 于是任何登录用户都能 PATCH { is_admin: true } 把自己变成管理员，
-- 顺手把 points / vip_level 改成任意值。封号做完也会被这条绕过，
-- 所以在数据库层加一道闸：非管理员不能动这几个字段。
create or replace function public.guard_profile_fields()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me     uuid := auth.uid();
  is_adm boolean := false;
begin
  if me is null then
    return new;                 -- SQL Editor / service_role / 系统内部，放行
  end if;

  select coalesce(p.is_admin, false) into is_adm
    from public.profiles p where p.id = me;
  is_adm := coalesce(is_adm, false);

  if is_adm then
    return new;                 -- 管理员不受限
  end if;

  if tg_op = 'INSERT' then
    if coalesce(new.is_admin, false) then
      raise exception '无权设置管理员标记' using errcode = '42501';
    end if;
    return new;
  end if;

  if coalesce(new.is_admin, false) is distinct from coalesce(old.is_admin, false) then
    raise exception '无权修改管理员标记' using errcode = '42501';
  end if;

  if new.vip_level is distinct from old.vip_level
     or new.vip_expire_at is distinct from old.vip_expire_at
     or new.points is distinct from old.points then
    raise exception '无权修改会员 / 积分字段' using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_profile on public.profiles;
create trigger trg_guard_profile before insert or update on public.profiles
  for each row execute function public.guard_profile_fields();

-- ── 11. 完成 ────────────────────────────────────────────────
-- 验证：select count(*), kind from public.moderation_terms group by kind;
