# 乐哲软件 SEO 优化方案

日期：2026-12-14　站点：https://www.lezhesoft.cn/

---

## 一、体检结论：技术底子不差，卡在三个外部环节

我把仓库里 257 个 HTML、243 条 sitemap、线上响应头、robots 逐项过了一遍：

| 检查项 | 实测结果 | 判定 |
|---|---|---|
| sitemap.xml | 243 条 URL，与磁盘文件 0 缺失 | 正常 |
| canonical | 251 个页面全覆盖，指向 www 规范域 | 正常 |
| title | 242 个页面唯一，无重复堆叠 | 正常 |
| meta robots | 索引页 index,follow；preview/text1/all/404/admin 均 noindex | 正常 |
| 结构化数据 | 165 个软件内页含 SoftwareApplication + Offer + BreadcrumbList | 优于同类站 |
| http→https / 裸域→www | 均 301 | 正常 |
| **robots.txt** | Cloudflare 托管片段含 `User-agent: Baiduspider` + `Disallow: /` | **致命** |
| 百度收录 | `site:` 约 1 条 | 结果符合上一条 |

也就是说：豆包说的"百度没收录"，主因不是页面质量，而是**百度蜘蛛被 robots 挡在门外**；其次是**从未在百度资源平台提交**；第三才是新域名（2026-04-13 注册）本身的信任期。

---

## 二、Cloudflare 侧（你操作，约 5 分钟，最关键）

线上 robots.txt 现在长这样（前 200 行是 CF 自动插入的）：

```
# BEGIN Cloudflare Managed content
User-agent: *
Content-Signal: search=yes,ai-train=no,use=reference
Allow: /
...
User-agent: Baiduspider
Disallow: /          ← 问题在这里
...
# END Cloudflare Managed Content

User-agent: Baiduspider   ← 我们自己文件里的规则，排在后面
Allow: /
```

同一个 Baiduspider 出现两次、规则相反，多数爬虫取"最严格"，等于全站禁抓。

**操作路径**：Cloudflare 控制台 → 选中 lezhesoft.cn → 左侧 **AI Crawl Control**（旧版在 **Bots** → **Managed robots.txt** / **Content Signals Policy**）→ 关闭「托管 robots.txt / Managed robots.txt」。

关闭后立即验证（仓库里已备好脚本）：

```bash
node seo/robots-lint.mjs
```

期望输出全部 ✓：

```
○ 百度 Baiduspider：未单独声明，走 * 规则
✓ Sitemap：https://www.lezhesoft.cn/sitemap.xml
Cloudflare 托管片段：无
```

> 只要还看到"托管片段：有"或"规则冲突"，就说明开关没关干净（有的账号 AI Crawl Control 与 Bots 两处都有开关，都要关）。

---

## 三、百度侧（你操作，约 10 分钟）

1. 打开 https://zhanzhang.baidu.com → 添加站点 `https://www.lezhesoft.cn/`
2. 验证方式选 **HTML 标签**：把百度给的 `<meta name="baidu-site-verification" content="xxx">` 发我，我加到首页 `<head>` 后推送；用 **CNAME** 验证也行。
3. 验证通过后：
   - **普通收录 → sitemap**：提交 `https://www.lezhesoft.cn/sitemap.xml`
   - **普通收录 → 手动提交**：先提交首页 + 6 个分类页（`/cat/*.html`）
   - **抓取诊断**：分别诊断首页、一个分类页、一个软件内页，看返回码与抓取时间
4. 顺手在 **robots 检测** 里贴线上 robots.txt 地址，确认百度解析结果里没有 Disallow: /

> 小提醒：`.cn` 域名国内访问建议尽早备案；备案 + 国内 CDN 对百度抓取频次有实际帮助，但**不是收录的前提**，robots 修好就能开始收录。

---

## 四、仓库里我已经改的

| 文件 | 改动 |
|---|---|
| `robots.txt` | 从"只声明百度 + 通配"扩展为显式声明百度/百度图片/谷歌/必应/360/搜狗/神马/头条 8 组，各带 `Allow: /` + 后台目录 Disallow；百度组加 `Clean-param: ref /`（去掉推广参数造成的重复 URL）；文件头加注释说明 CF 托管片段的坑 |
| `seo/robots-lint.mjs` | 新增。按 UA 分组解析线上 robots.txt，检测重复声明、Disallow 冲突、Sitemap 声明、CF 托管片段；有阻断项退出码 1，可挂到每日巡检 |

改完 robots.txt 后**必须等 CF 开关关闭才会真正生效**——源站文件只是"准备好"，拼接是 CF 在边缘做的。

---

## 五、首页 TDK 与 H1 建议（待你点头，和改版一起做）

| 位置 | 现在 | 建议 | 理由 |
|---|---|---|---|
| title | 乐哲软件官网 - 软件下载与安装教程 | 乐哲软件 - Adobe/Office/设计软件下载与安装教程 | 大词"软件下载"红海，加品牌词 + 品类词更容易起量 |
| H1 | 探索 · 乐哲软件 | 软件下载 · 安装教程 · 每日更新 | 现在 H1 是纯品牌口号，浪费最重的权重位 |
| description | 105 字泛描述 | 前 60 字放"Adobe 插件、Office、AE 模板、设计软件免费下载 + 安装教程"，后接品牌与更新承诺 | 百度摘录更可能命中长尾 |

内页（165 个软件页）的 title/description 由 `seo/generate.mjs` 自动生成，格式已经是「软件名 + 版本 + 分类 | 乐哲软件」，质量合格，**不建议动**。

---

## 六、URL 语义化：两档方案，我推荐先做 A

现在内页是 `/soft/0ab445afed2ee4e9d80f2a02.html`（24 位十六进制），对蜘蛛和用户都没有语义。

**方案 A：增量语义化（低风险，今天就能上）**
- 规则：`/soft/<英文名或拼音>-<分类短名>.html`，如 `/soft/photoagent-ai-chajian.html`、`/soft/cleanpilot.html`
- 只对**新入库**软件生效，老 URL 完全不动
- 成本：改 `generate.mjs` 的文件名生成逻辑，无需重定向，无排名风险
- 收益：新内容从一开始就带关键词，2–3 个月后可见

**方案 B：全量迁移（收益最大，但要 CF 配合）**
1. `generate.mjs` 同时产出 `<slug>.html`（内容相同，canonical 指向自己）
2. 生成 `seo/redirects.csv`，用 Cloudflare **Bulk Redirects** 把 165 条老 URL 301 到新 URL
3. sitemap 全量替换为新 URL，旧文件保留 30 天后删除
4. 风险点：GitHub Pages 不能做 301，必须依赖 CF Redirect Rules；一旦规则漏配，老外链会 404。**建议 A 跑顺了再做 B。**

需要哪一档，说一声我就动手（B 我会先出 CSV 给你核对，不直接上线）。

---

## 七、内容与外链节奏（接下来 4 周）

| 周 | 动作 | 目标 |
|---|---|---|
| 第 1 周 | 关 CF 托管 robots → 百度验证 → 提交 sitemap → 抓取诊断 3 页 | 索引量从 1 涨到 20+ |
| 第 2 周 | 首页 TDK/H1 改写 + 6 个分类页 description 补长尾词 | 首页开始有展现 |
| 第 3 周 | 补 5–8 篇「安装教程」长尾（AE 插件怎么装、Office 激活失败排查…），每篇内链到对应软件页 | 长尾词进前 50 |
| 第 4 周 | 外链：V2EX / 少数派 / 知乎专栏 / 开源中国各 1 篇带链接的实操贴；友链互换 2–3 个同量级站 | 起步反链，缩短信任期 |

**别做的事**：买链、批量采集、关键词堆砌。新域名前 3 个月最容易被算法标记，慢就是快。

---

## 八、执行记录（2026-12-14 已落地，commit 7db1bfa）

### 已完成（代码层，已上线）

| 项目 | 改动 | 生效位置 |
|---|---|---|
| 首页 title | `乐哲软件官网 - 软件下载与安装教程` → `乐哲软件官网 - Adobe/Office/设计软件下载与安装教程` | index.html，已线上验证 |
| 首页 description | 前段直接给 Adobe/Office/AE 插件/设计开发媒体工具 + 安装教程 + 全平台 + 每日更新 | 同上 |
| 首页 keywords | 换成 Adobe下载 / Office下载 / AE插件 / PS插件 等真实搜索词 | 同上 |
| 首页 H1 | `探索 · 乐哲软件` → `软件下载 · 安装教程 · 每日更新` | 已线上验证，桌面与 390px 移动端均单行不折、不溢出 |
| 首页副标题 | `乐哲软件官网 · 精选高效工具，赋能创作者生态` → `乐哲软件 · 精选高效工具，全平台覆盖，每日上新` | 移动端不再折行 |
| og / twitter / itemprop | 与 title、description 同步 | 社交分享卡片与结构化数据一致 |
| 分类页 description | 修掉 `7款安卓软件软件`、`47款实用工具软件` 这类重复词（6 个分类页 + 模板 render.js） | 已线上验证 |

### 体检复跑结果（改完后）

```
qa.mjs        258 个 HTML / 246 可索引 / 0 重复 title / 0 重复 desc / 0 短描述 / 5357 条链接 0 死链
optimize.mjs  237 页 / 正文中位数 650 字 / 0 薄页(<300字) / 0 孤岛页 / 平均入链 10.6
              0 超长 title / 0 超长 desc / 0 多 H1 / 0 缺结构化数据
```

图片 alt 仅 admin.html（noindex 后台）缺 9 张，可索引页面 100% 有 alt。

### 已通知搜索引擎

IndexNow 已强制提交 8 条（首页 + 6 个改动分类页 + sitemap 入口），必应 / Yandex 分钟级重抓，HTTP 200。

---

## 九、观测方式

```bash
# 每周一跑一次
node seo/robots-lint.mjs                 # robots 是否仍然放行
curl -s https://www.lezhesoft.cn/sitemap.xml | grep -c "<loc>"   # sitemap 条数
```

百度侧每周看三个数：`site:www.lezhesoft.cn` 的索引量、资源平台的"抓取频次"、以及"索引量"曲线。合理预期：robots 修好后 2–4 周索引爬到 30–80 条，3 个月左右开始有长尾词排名，权重 0→1 通常要 4–6 个月。
