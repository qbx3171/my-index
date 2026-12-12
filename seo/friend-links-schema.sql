-- 乐哲软件：友情链接表（后台可视化管理，前台动态渲染 + 静态兜底）
-- 用法：Supabase Dashboard → SQL Editor → 整段粘贴执行一次（只需一次）。
--
-- 设计要点（沿用 ai_collections 的成熟权限模式）：
--   * anon（公开只读）：只能读 active=true 的友链——前台游客可见。
--   * authenticated（登录后后台）：全部增删改权限——admin.html「友链管理」使用。
--   * RLS 全程开启，不存在「anon 可写」的安全风险（不触发 security-check BLOCKER）。
--   * seed 数据 = 迁移前 index.html 里已有的 6 个友链，保证建表后后台立即有数据可管理、
--     前台显示与迁移前一致。之后在后台改即可，无需再动静态 HTML。
--   * logo 列留空时，前台按域名自动抓取对方网站的品牌图标（seo/friend-logos.mjs 落到
--     assets/friend-logos/，浏览器侧再兜底取站点 apple-touch-icon / favicon.ico）。

create table if not exists public.friend_links (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,                 -- 显示名称，如「GitHub」「PhotoAgent」
  url         text not null,                 -- 完整链接，含 https://
  logo        text,                          -- 图标地址（可空）。留空 = 前台自动抓取该网站自己的 logo
  sort        int  not null default 0,       -- 排序，小的在前
  active      boolean not null default true, -- 是否在前台显示
  created_at  timestamptz not null default now()
);

-- 老库升级：已建过表的话补这一列（幂等）
alter table public.friend_links add column if not exists logo text;

create index if not exists friend_links_active_sort_idx on public.friend_links(active, sort);

alter table public.friend_links enable row level security;

-- 游客只读启用的友链（先删后建，重复执行不报错）
drop policy if exists "friend_links_public_read" on public.friend_links;
create policy "friend_links_public_read" on public.friend_links
  for select using (active = true);

-- 登录后台：全部权限（先删后建，重复执行不报错）
drop policy if exists "friend_links_admin_all" on public.friend_links;
create policy "friend_links_admin_all" on public.friend_links
  for all to authenticated using (true) with check (true);

-- ============================================================
-- 种子数据：迁移前已有的 6 个友链（幂等：按 url 判重，重复执行不会产生重复行）
-- ============================================================
insert into public.friend_links (name, url, sort, active)
select v.name, v.url, v.sort, true
from (values
  ('GitHub',     'https://github.com/',       10),
  ('V2EX',       'https://www.v2ex.com/',     20),
  ('开源中国',   'https://www.oschina.net/',  30),
  ('CSDN',       'https://www.csdn.net/',     40),
  ('知乎',       'https://www.zhihu.com/',    50),
  ('PhotoAgent', 'https://photoagent.cn/',    60)
) as v(name, url, sort)
where not exists (select 1 from public.friend_links f where f.url = v.url);
