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

-- ── 11. 用户举报 ────────────────────────────────────────────
-- 帖子 / 评论 / 提问 / 回答都能被举报；前台只能通过 submit_report() 写入，
-- 内容作者与摘要快照由服务端取，前端伪造不了。
create table if not exists public.content_reports (
  id          bigserial primary key,
  target_type text not null,                 -- post 讨论主帖 / reply 讨论评论 / question 提问 / answer 回答
  target_id   text not null,                 -- 兼容 bigint（讨论）与 uuid（问答）
  target_user uuid,                          -- 被举报内容的作者
  reporter_id uuid,                          -- 举报人
  reason      text not null,                 -- dirty 脏话辱骂 / ads 广告引流 / spam 垃圾灌水 / other 其他
  detail      text,                          -- 举报人补充说明
  excerpt     text,                          -- 举报时的内容快照（内容后来被删也能追溯）
  status      text not null default 'open',  -- open 待处理 / resolved 已处理 / dismissed 已忽略
  handled_by  uuid,
  handled_at  timestamptz,
  created_at  timestamptz not null default now()
);
create unique index if not exists content_reports_once_uq
  on public.content_reports (reporter_id, target_type, target_id);
create index if not exists content_reports_status_idx
  on public.content_reports (status, created_at desc);
create index if not exists content_reports_target_idx
  on public.content_reports (target_type, target_id);
create index if not exists content_reports_time_idx
  on public.content_reports (created_at desc);

alter table public.content_reports enable row level security;

-- 管理员可读可改（处理队列）；普通用户只能看到自己提交的举报
drop policy if exists cr_admin_all on public.content_reports;
create policy cr_admin_all on public.content_reports
  for all to authenticated
  using      (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true));

drop policy if exists cr_self_read on public.content_reports;
create policy cr_self_read on public.content_reports
  for select to authenticated using (auth.uid() = reporter_id);

-- 提交举报：登录后调用，服务端自动补全作者 / 摘要，并做去重与频率限制
create or replace function public.submit_report(
  p_type   text,
  p_target text,
  p_reason text,
  p_detail text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid     uuid := auth.uid();
  t_user  uuid;
  t_text  text;
  n_today integer;
  inserted integer := 0;
begin
  if uid is null then
    raise exception '请先登录后再举报' using errcode = '28000';
  end if;
  if p_type not in ('post','reply','question','answer') then
    raise exception '不支持的举报类型' using errcode = 'P0001';
  end if;
  if p_reason not in ('dirty','ads','spam','other') then
    raise exception '请选择举报原因' using errcode = 'P0001';
  end if;

  -- 找出被举报内容的作者与正文
  if p_type = 'post' then
    select user_id, content into t_user, t_text
      from public.software_discussions where id::text = p_target and parent_id is null;
  elsif p_type = 'reply' then
    select user_id, content into t_user, t_text
      from public.software_discussions where id::text = p_target and parent_id is not null;
  elsif p_type = 'question' then
    select user_id, coalesce(title,'') || ' ' || coalesce(body,'') into t_user, t_text
      from public.questions where id::text = p_target;
  else
    select user_id, body into t_user, t_text
      from public.answers where id::text = p_target;
  end if;

  if t_text is null then
    raise exception '内容不存在或已被删除' using errcode = 'P0001';
  end if;
  if t_user is not null and t_user = uid then
    raise exception '不能举报自己的内容' using errcode = 'P0001';
  end if;

  -- 每人每天最多提交 30 条举报，防止恶意刷举报
  select count(*) into n_today from public.content_reports
   where reporter_id = uid and created_at > now() - interval '1 day';
  if n_today >= 30 then
    raise exception '今天举报得有点多，请明天再试' using errcode = 'P0001';
  end if;

  insert into public.content_reports (target_type, target_id, target_user, reporter_id, reason, detail, excerpt)
  values (
    p_type, p_target, t_user, uid, p_reason,
    nullif(left(btrim(coalesce(p_detail, '')), 200), ''),
    left(regexp_replace(regexp_replace(coalesce(t_text,''), '<[^>]*>', ' ', 'g'), '\s+', ' ', 'g'), 300)
  )
  on conflict (reporter_id, target_type, target_id) do nothing;
  get diagnostics inserted = row_count;

  if inserted = 0 then
    return jsonb_build_object('status', 'duplicate');
  end if;
  return jsonb_build_object('status', 'ok');
end;
$$;

revoke all on function public.submit_report(text, text, text, text) from public;
grant execute on function public.submit_report(text, text, text, text) to authenticated;

-- 管理员删除被举报内容（连带子回复 / 回答），并在函数内二次校验管理员身份
create or replace function public.admin_delete_content(p_type text, p_target text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  is_adm boolean := false;
  n      integer := 0;
  qid    uuid;
begin
  if auth.uid() is null then
    raise exception '请先登录' using errcode = '28000';
  end if;
  select coalesce(p.is_admin, false) into is_adm from public.profiles p where p.id = auth.uid();
  if not coalesce(is_adm, false) then
    raise exception '无权限执行此操作' using errcode = '42501';
  end if;

  if p_type in ('post','reply') then
    with recursive tree as (
      select id from public.software_discussions where id::text = p_target
      union all
      select d.id from public.software_discussions d join tree t on d.parent_id = t.id
    )
    delete from public.software_discussions where id in (select id from tree);
    get diagnostics n = row_count;
  elsif p_type = 'question' then
    delete from public.answers where question_id::text = p_target;
    get diagnostics n = row_count;
    delete from public.questions where id::text = p_target;
  elsif p_type = 'answer' then
    select question_id into qid from public.answers where id::text = p_target;
    delete from public.answers where id::text = p_target;
    get diagnostics n = row_count;
    if qid is not null then
      update public.questions q
         set answers_count = (select count(*) from public.answers a where a.question_id = qid)
       where q.id = qid;
    end if;
  else
    raise exception '不支持的举报类型' using errcode = 'P0001';
  end if;

  return jsonb_build_object('status', 'ok', 'deleted', n);
end;
$$;

revoke all on function public.admin_delete_content(text, text) from public;
grant execute on function public.admin_delete_content(text, text) to authenticated;

-- ── 12. 置顶 / 加精 / 统计字段保护（只有管理员能动）────────
-- 实测过：questions / answers 的旧策略允许任何登录用户直接 PATCH / DELETE
-- 别人的问答，甚至插入时把 is_pinned / is_featured / votes 写成任意值，
-- 等于普通用户也能「自己置顶」。这里从数据库层彻底堵死：
--   ① 触发器：非管理员写入时强制清零置顶/加精/票数等字段，更新时不许改
--   ② 行级安全（restrictive）：只有本人或管理员能改，删除只能管理员
--   ③ 点赞 / 浏览 / 回答数改走 SECURITY DEFINER 函数或触发器，前端不再直接改统计列

-- 12.1 内容字段保护触发器 ──────────────────────────────────
-- 讨论帖置顶列（管理员可在后台置顶其他作者的讨论）；必须先于触发器存在
alter table public.software_discussions add column if not exists is_pinned boolean not null default false;
create or replace function public.guard_content_fields()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me      uuid := auth.uid();
  is_adm  boolean := false;
  -- 受信任的内部写入（点赞 / 浏览 / 回答数维护函数）会先置这个标记；
  -- SQL Editor / service_role 里 auth.uid() 为空，也在下面直接放行
  bypass  boolean := coalesce(current_setting('app.content_guard_bypass', true), '') = 'on';
begin
  if bypass or me is null then
    return new;
  end if;

  select coalesce(p.is_admin, false) into is_adm
    from public.profiles p where p.id = me;
  if coalesce(is_adm, false) then
    return new;
  end if;

  if tg_table_name = 'questions' then
    if tg_op = 'INSERT' then
      new.is_pinned     := false;
      new.is_featured   := false;
      new.votes         := 0;
      new.vote_base     := 0;
      new.views         := 0;
      new.answers_count := 0;
      new.user_id       := me;
    else
      if new.is_pinned     is distinct from old.is_pinned
         or new.is_featured is distinct from old.is_featured
         or new.votes       is distinct from old.votes
         or new.vote_base   is distinct from old.vote_base
         or new.views       is distinct from old.views
         or new.answers_count is distinct from old.answers_count
         or new.user_id     is distinct from old.user_id
         or new.created_at  is distinct from old.created_at then
        raise exception '只有管理员可以置顶、加精或修改统计数据' using errcode = '42501';
      end if;
    end if;

  elsif tg_table_name = 'answers' then
    if tg_op = 'INSERT' then
      new.votes    := 0;
      new.vote_base := 0;
      new.user_id  := me;
    else
      if new.votes      is distinct from old.votes
         or new.vote_base is distinct from old.vote_base
         or new.question_id is distinct from old.question_id
         or new.user_id   is distinct from old.user_id
         or new.created_at is distinct from old.created_at then
        raise exception '只有管理员可以修改回答统计数据' using errcode = '42501';
      end if;
    end if;

  elsif tg_table_name = 'software_discussions' then
    if tg_op = 'INSERT' then
      new.likes     := 0;
      new.is_pinned := false;   -- 普通用户不能自己置顶讨论
      new.user_id   := me;
    else
      if new.likes    is distinct from old.likes
         or new.user_id is distinct from old.user_id
         or new.created_at is distinct from old.created_at then
        raise exception '只有管理员可以修改帖子统计数据' using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_disc on public.software_discussions;
create trigger trg_guard_disc before insert or update on public.software_discussions
  for each row execute function public.guard_content_fields();

drop trigger if exists trg_guard_question on public.questions;
create trigger trg_guard_question before insert or update on public.questions
  for each row execute function public.guard_content_fields();

drop trigger if exists trg_guard_answer on public.answers;
create trigger trg_guard_answer before insert or update on public.answers
  for each row execute function public.guard_content_fields();

-- 12.2 点赞明细表 + 浏览计数（替代前端直接 PATCH 统计列）────
alter table public.questions add column if not exists vote_base integer;
alter table public.answers   add column if not exists vote_base integer;
-- 首次执行时把历史票数记为基数，之后 总票数 = 基数 + 明细表条数（幂等：只填 null 的）
update public.questions set vote_base = coalesce(votes, 0) where vote_base is null;
update public.answers   set vote_base = coalesce(votes, 0) where vote_base is null;
alter table public.questions alter column vote_base set default 0;
alter table public.answers   alter column vote_base set default 0;
update public.questions set vote_base = 0 where vote_base is null;
update public.answers   set vote_base = 0 where vote_base is null;

create table if not exists public.question_votes (
  question_id uuid        not null references public.questions(id) on delete cascade,
  user_id     uuid        not null references auth.users(id)       on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (question_id, user_id)
);
create table if not exists public.answer_votes (
  answer_id  uuid        not null references public.answers(id) on delete cascade,
  user_id    uuid        not null references auth.users(id)     on delete cascade,
  created_at timestamptz not null default now(),
  primary key (answer_id, user_id)
);
create index if not exists question_votes_user_idx on public.question_votes (user_id);
create index if not exists answer_votes_user_idx   on public.answer_votes (user_id);

alter table public.question_votes enable row level security;
alter table public.answer_votes   enable row level security;

drop policy if exists qv_self_read on public.question_votes;
create policy qv_self_read on public.question_votes
  for select to authenticated using (auth.uid() = user_id);
drop policy if exists av_self_read on public.answer_votes;
create policy av_self_read on public.answer_votes
  for select to authenticated using (auth.uid() = user_id);

revoke insert, update, delete on public.question_votes from anon, authenticated;
revoke insert, update, delete on public.answer_votes   from anon, authenticated;

-- 对齐一次存量票数（幂等）
update public.questions q
   set votes = coalesce(q.vote_base, 0) + (select count(*) from public.question_votes v where v.question_id = q.id)
 where q.votes is distinct from coalesce(q.vote_base, 0) + (select count(*) from public.question_votes v where v.question_id = q.id);
update public.answers a
   set votes = coalesce(a.vote_base, 0) + (select count(*) from public.answer_votes v where v.answer_id = a.id)
 where a.votes is distinct from coalesce(a.vote_base, 0) + (select count(*) from public.answer_votes v where v.answer_id = a.id);

-- 点赞：同一人重复点只算一次，返回 {votes, added, voted}
create or replace function public.vote_question(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  n   integer;
  base integer;
  added integer := 0;
begin
  if uid is null then
    raise exception '请先登录后再点赞' using errcode = '28000';
  end if;
  select coalesce(vote_base, 0) into base from public.questions where id = p_id;
  if not found then
    raise exception '问题不存在或已删除' using errcode = 'P0002';
  end if;

  insert into public.question_votes (question_id, user_id)
  values (p_id, uid)
  on conflict do nothing;
  get diagnostics added = row_count;

  select count(*) into n from public.question_votes where question_id = p_id;
  perform set_config('app.content_guard_bypass', 'on', true);
  update public.questions set votes = base + n where id = p_id;
  perform set_config('app.content_guard_bypass', 'off', true);

  return jsonb_build_object('votes', base + n, 'added', added > 0, 'voted', true);
end;
$$;

create or replace function public.vote_answer(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  n   integer;
  base integer;
  added integer := 0;
begin
  if uid is null then
    raise exception '请先登录后再点赞' using errcode = '28000';
  end if;
  select coalesce(vote_base, 0) into base from public.answers where id = p_id;
  if not found then
    raise exception '回答不存在或已删除' using errcode = 'P0002';
  end if;

  insert into public.answer_votes (answer_id, user_id)
  values (p_id, uid)
  on conflict do nothing;
  get diagnostics added = row_count;

  select count(*) into n from public.answer_votes where answer_id = p_id;
  perform set_config('app.content_guard_bypass', 'on', true);
  update public.answers set votes = base + n where id = p_id;
  perform set_config('app.content_guard_bypass', 'off', true);

  return jsonb_build_object('votes', base + n, 'added', added > 0, 'voted', true);
end;
$$;

revoke all on function public.vote_question(uuid) from public;
grant execute on function public.vote_question(uuid) to authenticated;
revoke all on function public.vote_answer(uuid) from public;
grant execute on function public.vote_answer(uuid) to authenticated;

-- 浏览数 +1：只增不改，匿名也可调用（与原逻辑一致：打开详情即计数）
create or replace function public.bump_question_view(p_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  n integer;
begin
  perform set_config('app.content_guard_bypass', 'on', true);
  update public.questions
     set views = coalesce(views, 0) + 1
   where id = p_id
  returning views into n;
  perform set_config('app.content_guard_bypass', 'off', true);
  return coalesce(n, 0);
end;
$$;

revoke all on function public.bump_question_view(uuid) from public;
grant execute on function public.bump_question_view(uuid) to anon, authenticated;

-- 回答数由触发器自动维护（增删回答都同步），不再信任前端直接改
create or replace function public.sync_answers_count()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  qid uuid;
begin
  qid := coalesce(new.question_id, old.question_id);
  if qid is null then
    return null;
  end if;
  perform set_config('app.content_guard_bypass', 'on', true);
  update public.questions q
     set answers_count = (select count(*) from public.answers a where a.question_id = qid)
   where q.id = qid;
  perform set_config('app.content_guard_bypass', 'off', true);
  return null;
end;
$$;

drop trigger if exists trg_sync_answers_count on public.answers;
create trigger trg_sync_answers_count after insert or delete on public.answers
  for each row execute function public.sync_answers_count();

-- 讨论「赞同」函数同步补上 bypass（原函数在 community-likes-schema.sql 里，
-- 这里原地覆盖一次，避免被新的字段保护触发器拦住 likes 更新）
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
  perform set_config('app.content_guard_bypass', 'on', true);
  update public.software_discussions set likes = n where id = p_id;
  perform set_config('app.content_guard_bypass', 'off', true);
  return n;
end;
$$;
revoke all on function public.toggle_discussion_like(bigint) from public;
grant execute on function public.toggle_discussion_like(bigint) to authenticated;

-- 回填一次回答数
update public.questions q
   set answers_count = (select count(*) from public.answers a where a.question_id = q.id)
 where q.answers_count is distinct from (select count(*) from public.answers a where a.question_id = q.id);

-- 12.3 行级安全加固（restrictive 策略与原有策略取「且」，不会误伤读接口）──
-- 公告：只有管理员能新增 / 修改（含置顶）/ 删除
drop policy if exists ann_guard_ins on public.announcements;
create policy ann_guard_ins on public.announcements as restrictive
  for insert to anon, authenticated
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true));

drop policy if exists ann_guard_upd on public.announcements;
create policy ann_guard_upd on public.announcements as restrictive
  for update to anon, authenticated
  using      (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true));

drop policy if exists ann_guard_del on public.announcements;
create policy ann_guard_del on public.announcements as restrictive
  for delete to anon, authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true));

-- 提问：必须登录且只能以自己的身份发布；本人或管理员可改；删除只给管理员
drop policy if exists q_guard_ins on public.questions;
create policy q_guard_ins on public.questions as restrictive
  for insert to anon, authenticated
  with check (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true)
    or (auth.uid() is not null and user_id = auth.uid())
  );

drop policy if exists q_guard_upd on public.questions;
create policy q_guard_upd on public.questions as restrictive
  for update to anon, authenticated
  using (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true)
    or (auth.uid() is not null and user_id = auth.uid())
  )
  with check (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true)
    or (auth.uid() is not null and user_id = auth.uid())
  );

drop policy if exists q_guard_del on public.questions;
create policy q_guard_del on public.questions as restrictive
  for delete to anon, authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true));

-- 回答：同上
drop policy if exists ans_guard_ins on public.answers;
create policy ans_guard_ins on public.answers as restrictive
  for insert to anon, authenticated
  with check (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true)
    or (auth.uid() is not null and user_id = auth.uid())
  );

drop policy if exists ans_guard_upd on public.answers;
create policy ans_guard_upd on public.answers as restrictive
  for update to anon, authenticated
  using (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true)
    or (auth.uid() is not null and user_id = auth.uid())
  )
  with check (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true)
    or (auth.uid() is not null and user_id = auth.uid())
  );

drop policy if exists ans_guard_del on public.answers;
create policy ans_guard_del on public.answers as restrictive
  for delete to anon, authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true));

-- 讨论帖：只有管理员能改（含点赞列）和删；发布必须本人（默认值 auth.uid() 或前端带的 user_id）
drop policy if exists disc_guard_ins on public.software_discussions;
create policy disc_guard_ins on public.software_discussions as restrictive
  for insert to anon, authenticated
  with check (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true)
    or (auth.uid() is not null and user_id = auth.uid())
  );

drop policy if exists disc_guard_upd on public.software_discussions;
create policy disc_guard_upd on public.software_discussions as restrictive
  for update to anon, authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true));

drop policy if exists disc_guard_del on public.software_discussions;
create policy disc_guard_del on public.software_discussions as restrictive
  for delete to anon, authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin = true));

-- ── 13. 作者删除自己的内容（问答 / 回答 / 讨论 / 回复）────────
-- 用 SECURITY DEFINER 绕过 restrictive RLS，但函数内严格校验 user_id = auth.uid()，
-- 作者只能删自己的；管理员仍走 admin_delete_content 删任何人的。
create or replace function public.delete_own_content(p_type text, p_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid   uuid := auth.uid();
  owner uuid;
  n     integer := 0;
  qid   uuid;
begin
  if uid is null then
    raise exception '请先登录' using errcode = '28000';
  end if;

  if p_type = 'question' then
    select user_id into owner from public.questions where id::text = p_id;
    if owner is null then raise exception '内容不存在或已删除' using errcode = 'P0002'; end if;
    if owner <> uid then raise exception '只能删除自己的内容' using errcode = '42501'; end if;
    delete from public.answer_votes where answer_id in (select id from public.answers where question_id::text = p_id);
    delete from public.answers where question_id::text = p_id;
    delete from public.question_votes where question_id::text = p_id;
    delete from public.questions where id::text = p_id;
    get diagnostics n = row_count;

  elsif p_type = 'answer' then
    select user_id, question_id into owner, qid from public.answers where id::text = p_id;
    if owner is null then raise exception '内容不存在或已删除' using errcode = 'P0002'; end if;
    if owner <> uid then raise exception '只能删除自己的内容' using errcode = '42501'; end if;
    delete from public.answer_votes where answer_id::text = p_id;
    delete from public.answers where id::text = p_id;
    get diagnostics n = row_count;
    if qid is not null then
      update public.questions q set answers_count = (select count(*) from public.answers a where a.question_id = q.id) where q.id = qid;
    end if;

  elsif p_type in ('post','reply') then
    select user_id into owner from public.software_discussions where id::text = p_id;
    if owner is null then raise exception '内容不存在或已删除' using errcode = 'P0002'; end if;
    if owner <> uid then raise exception '只能删除自己的内容' using errcode = '42501'; end if;
    -- 删讨论/回复时连同其子回复一起删（作者只能删自己的根帖；子回复里别人的由各自作者删）
    with recursive tree as (
      select id from public.software_discussions where id::text = p_id
      union all
      select d.id from public.software_discussions d join tree t on d.parent_id = t.id
    )
    delete from public.discussion_likes where discussion_id in (select id from tree);
    with recursive tree2 as (
      select id from public.software_discussions where id::text = p_id
      union all
      select d.id from public.software_discussions d join tree2 t on d.parent_id = t.id
    )
    delete from public.software_discussions where id in (select id from tree2);
    get diagnostics n = row_count;

  else
    raise exception '不支持的内容类型' using errcode = 'P0001';
  end if;

  return jsonb_build_object('status', 'ok', 'deleted', n);
end;
$$;
revoke all on function public.delete_own_content(text, text) from public;
grant execute on function public.delete_own_content(text, text) to authenticated;

-- 管理员置顶讨论帖：后台用管理员身份 PATCH is_pinned，不受 restrictive RLS 限制（触发器对管理员放行）。

-- ── 15. 完成 ────────────────────────────────────────────────
-- 验证：select count(*), kind from public.moderation_terms group by kind;
--       select count(*) from public.content_reports;
--       select proname from pg_proc where proname in ('vote_question','vote_answer','bump_question_view','delete_own_content');
