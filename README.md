# 乐哲软件 · 网站源码仓库

[www.lezhesoft.cn](https://www.lezhesoft.cn/) 的静态站点源码与 SEO 工具链。站点面向中文用户整理常用电脑软件、安装教程与 AI 工具导航，内容每日更新。

## 站点板块

- **软件下载** — 165 款常用电脑软件详情页与 14 个分类聚合页，含版本说明、安装步骤与截图。
- **图文教程** — 39 篇安装与使用教程，与软件详情页双向交叉引用。
- **[AI 工具集](https://www.lezhesoft.cn/ai/)** — 按 AI 对话、写作、图像、视频音频、编程开发、办公效率、设计、图文等场景整理国内外 AI 工具，逐个提供官网入口、logo、介绍与官网截图，每日新增 1–5 款并有独立详情页。
- **[乐哲社区](https://www.lezhesoft.cn/community.html)** — 软件使用提问、教程分享与问答互助。
- **[网站地图](https://www.lezhesoft.cn/sitemap.html)** — 全站可索引页面的完整链接索引。

## 工具链（`seo/`）

| 脚本 | 用途 |
| --- | --- |
| `generate.mjs` | 合并后台数据与每日追加层，生成全部静态页、sitemap、AI 图标与详情页 |
| `qa.mjs` | 全站链接、乱码、重复标题描述与短描述门禁 |
| `audit.mjs` | canonical、H1、JSON-LD、og:image、sitemap 双向一致性审计 |
| `security-check.mjs` | 安全配置扫描 |
| `robots-lint.mjs` | 多 UA 抓取规则校验 |
| `indexnow-push.mjs` / `bing-push.mjs` / `baidu-push.mjs` | 搜索引擎主动推送 |
| `api-push.mjs` | 内容级去重的上线提交 |

## 技术栈

纯静态 HTML + GitHub Pages + Cloudflare CDN；数据层为 Supabase（经 CloudBase `supabase-proxy`），后台 `admin.html` 直接读写，社区与 AI 工具集另有实时渲染层。
