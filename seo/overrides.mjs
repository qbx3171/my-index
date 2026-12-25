/**
 * 软件表字段定点覆盖表（生成层 & 选题器共用）
 *
 * 背景：software 表对公开 anon key 只开了 SELECT，后台改不动个别脏记录
 * （促销标题、含提取码的描述、1 条目的薄分类），只能在渲染/工具层定点重写。
 * 2026-11-26 从 generate.mjs 抽成独立模块：seo/tutorial-pick.mjs 判断
 * 「排期软件是否在库」时也必须看到同一套展示名，否则会把库内存在的软件
 * 误判为「不在库」（2026-11-17 Bandizip、2026-11-26 Driver Booster 均因此误报）。
 *
 * 待有后台/服务端权限时改数据库并删除这里的条目，避免两处维护不一致。
 */

// 描述重写：源描述含采集噪声（提取码）或过短，按软件公开功能重写为事实性描述
export const DESC_OVERRIDES = {
  // Keka：源描述为「一款Mac上好用又免费的文件解压缩软件软件详情：提取码：x13i」
  "mrt05wkthp9y":
    "Keka 是 macOS 平台免费好用的解压缩工具，支持 7z、Zip、Tar、Gzip 等常见压缩格式的创建与解压，也可解压 RAR 分卷压缩包，支持设置密码保护与分卷压缩，把文件拖到程序图标即可开始处理，适合日常压缩传输与接收解压场景。",
  // Driver Booster：源描述是「新设备无法正常使用？…」营销问答体
  "847f51b9ebfb78661faf5bde":
    "Driver Booster 13 Pro 是 IObit 出品的 Windows 驱动更新工具，可自动扫描显卡、声卡、网卡、主板等硬件的过时或缺失驱动并一键更新，支持驱动备份与还原、离线驱动包安装，适合系统更新后出现无声、断网、蓝屏或游戏卡顿的设备快速排查修复。",
};

// 名称重写：源名称是促销文案，会被直接当成 SERP 标题展示，属低质信号
export const NAME_OVERRIDES = {
  // 「电脑驱动更新工具 Driver Booster 13 Pro，限时 7 折特惠快入手！」
  "847f51b9ebfb78661faf5bde": "Driver Booster 13 Pro 驱动更新工具",
};

// 分类重写：原分类「驱动管理」只有这 1 条记录，生成的是 1 条目的薄分类页
export const CATEGORY_OVERRIDES = {
  "847f51b9ebfb78661faf5bde": "实用工具",
};

// 版本号定点更新（2026-12-22 核实）：仅收录能从官方 Release / 官方更新日志
// 精确核实到版本号的软件，库表 version 为空且 software 表对后台账号只读，
// 故在渲染层覆盖。无权威来源的空版本/「最新」等模糊值保持原状，不臆造。
export const VERSION_OVERRIDES = {
  // OBS Studio：GitHub obsproject/obs-studio releases/latest = 33.0.3（2026-11-22）
  "cc0e506f38bff061cd1142a5": "33.0.3",
  // OCRmyPDF：GitHub ocrmypdf/OCRmyPDF releases/latest = v17.15.1（2026-12-06）
  "f929b77f7ff54ee766bb0668": "17.15.1",
  // supervision：GitHub roboflow/supervision releases/latest = 0.34.1（2026-12-18）
  "b79d544a88cac24849ee1a45": "0.34.1",
  // Zotero：官网 zotero.org/support/changelog 最新稳定版 10.0.11（2026-12-16）
  "76450621b99bf1385198c573": "10.0.11",
  // 2026-12-25 核实补录：仅收录官网下载页 / JSON-LD softwareVersion / GitHub
  // releases/latest 可精确核实的版本；国内免费软件官网无可靠客户端版本号的保持空串，
  // 由前端友好显示「以官网为准」，绝不臆造或伪造 1.0。
  // LibreOffice：官网下载页 version_heading 与 stable 路径 = 26.8.4
  "209ccc20159ecb555929d53b": "26.8.4",
  // Inkscape：官网 inkscape.org/release/ 标题「Download Inkscape 1.4.4」= 1.4.4
  "c87cf4e5ff79b31eb48f20fd": "1.4.4",
  // Bandizip：官网 JSON-LD softwareVersion "v8.03" = 8.03
  "4f69dca2224aa6fcf11275b4": "8.03",
  // rtk：官网 JSON-LD softwareVersion "1.4.0" = 1.4.0
  "3dcce3f4c5e0767f514e8c63": "1.4.0",
  // super-productivity：GitHub super-productivity/super-productivity releases/latest = v20.4.0
  "c8d35af208c00cb3f5f52f80": "20.4.0",
  // hoppscotch：GitHub hoppscotch/hoppscotch releases/latest = 2026.11.1
  "c40df5e15b62d0c802e81070": "2026.11.1",
  // kkFileView：GitHub kekingcn/kkFileView releases/latest = v5.0.3
  "4c0f58d5e08eeba965c51c79": "5.0.3",
  // it-tools：GitHub CorentinTh/it-tools releases/latest = v2024.10.22-7ca5933（取日期版本，去 commit hash）
  "7b79cf1f9b55bcc5c7638546": "2024.10.22",
  // QEMU：官网 qemu.org/download/ 最新稳定版 11.2.0（2026-12-16）
  "5624b083d2bf625e7ad16995": "11.2.0",
  // IrfanView：官网下载包 iview476_setup.exe = 4.76
  "df85e2d498e6297707063513": "4.76",
  // 清除旧版 detectVersion 正则误抓资源 hash 留下的伪版本（非真实客户端版本号）
  "57367bdf5c300fd7a8e5a617": "", // WPS Office 原 3.25C12
  "80f71a93e842d63cab7ee2e7": "", // 剪映 原 3.666l6
  "9186aa11d53c3b8b73d47849": "", // ToDesk 原 50.5H
};
