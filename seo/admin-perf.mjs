/* 后台管理页性能实测：测 DB 各读取方法在真实浏览器 + 真实代理下的耗时。
   用法：node seo/admin-perf.mjs  （自动起本地静态服务，打开 admin.html 后在页面内计时）
   输出：每种方法 3 次的毫秒数与中位数，以及教程管理 tab 首屏渲染耗时。 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8899;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

const server = http.createServer((req, res) => {
  const p = decodeURIComponent((req.url || '/').split('?')[0]);
  const f = path.join(ROOT, p === '/' ? 'admin.html' : p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('404'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const errs = [];
page.on('pageerror', e => errs.push(String(e)));
try {
  const LIVE = process.argv.includes('--live');
  await page.goto(LIVE ? 'https://www.lezhesoft.cn/admin.html' : `http://127.0.0.1:${PORT}/admin.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  if (LIVE) console.log('（目标：线上 www.lezhesoft.cn/admin.html）');
  await page.waitForFunction(() => window.DB && window.supabaseClient, null, { timeout: 20000 });

  const TRACE = process.argv.includes('--trace');
  if (TRACE) await page.evaluate(() => {
    window.__trace = [];
    const orig = DB._t;
    DB._t = function (p, ms) {
      const t = performance.now();
      return orig.call(DB, p, ms).then(v => { window.__trace.push({ ms: Math.round(performance.now() - t), ok: !!(v && v.data) }); return v; },
        e => { window.__trace.push({ ms: Math.round(performance.now() - t), err: e.message }); throw e; });
    };
  });
  const methods = TRACE ? ['tutLite', 'tutOne'] : ['tut', 'tutLite', 'tutOne'];
  console.log('=== 后台 DB 读取耗时实测（ms） ===');
  for (const m of methods) {
    if (!(await page.evaluate(n => typeof DB[n] === 'function', m))) { console.log(`${m.padEnd(9)} (未实现，跳过)`); continue; }
    const ts = [];
    let rows = '-';
    for (let i = 0; i < 3; i++) {
      const r = await page.evaluate(async (name) => {
        const t = performance.now();
        let data;
        if (name === 'tutOne') {
          const ids = await DB.tutLite(true);
          data = ids.length ? await DB.tutOne(ids[0].id) : null;
        } else data = await DB[name](true);
        return { ms: Math.round(performance.now() - t), n: Array.isArray(data) ? data.length : (data ? 1 : 0), fffd: (JSON.stringify(data).match(/\uFFFD/g) || []).length };
      }, m);
      ts.push(r.ms); rows = `${r.n}/FFFD${r.fffd}`;
    }
    const mid = ts.slice().sort((a, b) => a - b)[1];
    console.log(`${m.padEnd(9)} rows=${String(rows).padEnd(4)} ${ts.join(' / ')} ms | 中位数 ${mid} ms`);
    if (TRACE) {
      const tr = await page.evaluate(() => { const a = window.__trace; window.__trace = []; return a; });
      console.log('   _t 明细:', tr.map(x => x.ms + 'ms' + (x.err ? '(' + x.err + ')' : '')).join(' + '), '| 请求数', tr.length);
    }
  }

  // 浏览器内直连 REST 原始耗时（区分「代理慢」与「_heal 自愈重拉」）
  console.log('=== 浏览器内 REST 原始请求 ===');
  const raws = await page.evaluate(async () => {
    const U = window.SUPABASE_URL, K = window.SUPABASE_ANON_KEY;
    const H = { apikey: K, Authorization: 'Bearer ' + K };
    const sels = ['id,title,summary,category,created_at,cover,videos,likes', '*'];
    const out = [];
    for (const sel of sels) {
      for (let i = 0; i < 3; i++) {
        const t = performance.now();
        const r = await fetch(U + '/rest/v1/tutorials?select=' + encodeURIComponent(sel) + '&order=created_at.desc', { headers: H });
        const txt = await r.text();
        out.push({ sel, ms: Math.round(performance.now() - t), bytes: txt.length, fffd: (txt.match(/\uFFFD/g) || []).length });
      }
    }
    return out;
  });
  raws.forEach(r => console.log(`${r.sel === '*' ? '全文' : '短字段'} ${r.ms} ms | ${r.bytes} 字符 | FFFD ${r.fffd}`));

  // 教程管理 tab 首屏：切 tab 到内容出现
  const tabMs = await page.evaluate(async () => {
    const t = performance.now();
    App._seq = (App._seq || 0) + 1;
    App._tab = 'tutorials';
    await App.renderTuts(document.getElementById('adminMain'));
    const grid = document.getElementById('tutGrid');
    return { ms: Math.round(performance.now() - t), cards: grid ? grid.querySelectorAll('.tutorial-card').length : -1, spinner: !grid };
  });
  console.log(`教程管理 tab 渲染: ${tabMs.ms} ms | 卡片 ${tabMs.cards} 张 | 仍在加载中=${tabMs.spinner}`);

  if (process.argv.includes('--check')) {
    console.log('=== 教程管理交互回归 ===');
    const chk = async (label, fn) => { try { const r = await fn(); console.log(`${label}: ${JSON.stringify(r)}`); } catch (e) { console.log(`${label}: ERROR ${e.message}`); } };
    await chk('查看(全文懒加载)', () => page.evaluate(async () => {
      document.querySelector('.view-btn').click();
      await new Promise(r => setTimeout(r, 2500));
      const m = document.getElementById('detailModal');
      const body = document.getElementById('detailBody');
      const content = body ? body.querySelector('.detail-row:last-child') : null;
      return { opened: !m.classList.contains('hidden'), title: document.getElementById('detailTitle').textContent.slice(0, 30), rows: body ? body.querySelectorAll('.detail-row').length : 0, fffd: (body ? (body.textContent.match(/\uFFFD/g) || []).length : -1) };
    }));
    await chk('编辑(正文回填)', () => page.evaluate(async () => {
      const m = document.getElementById('detailModal'); if (m) m.classList.add('hidden');
      document.querySelector('.edit-btn').click();
      await new Promise(r => setTimeout(r, 2500));
      const modal = document.getElementById('tutEditModal');
      const html = typeof getQuillHTML === 'function' ? getQuillHTML() : '';
      return { opened: !modal.classList.contains('hidden'), modalTitle: document.getElementById('tutEditModalTitle').textContent, title: document.getElementById('tutEditTitle').value.slice(0, 24), contentLen: html.length, fffd: (html.match(/\uFFFD/g) || []).length };
    }));
    await chk('关闭编辑器', () => page.evaluate(() => { document.getElementById('tutEditModal').classList.add('hidden'); return { closed: true }; }));
    await chk('搜索+分页', () => page.evaluate(async () => {
      const c = document.getElementById('adminMain');
      App._tutKw = '教程'; App._page = 1; await App.renderTuts(c);
      const n1 = document.querySelectorAll('#tutGrid .tutorial-card').length;
      const info = c.querySelector('.pagination .info').textContent;
      App._tutKw = ''; App._page = 1; await App.renderTuts(c);
      return { searchCards: n1, info, restored: document.querySelectorAll('#tutGrid .tutorial-card').length };
    }));
    await chk('刷新按钮', async () => {
      const t = Date.now();
      await page.evaluate(() => document.getElementById('tutRefresh').click());
      await page.waitForFunction(() => { const b = document.getElementById('tutRefresh'); return b && b.textContent === '⟳ 刷新' && !b.disabled; }, null, { timeout: 10000 });
      return { ms: Date.now() - t, btn: '⟳ 刷新', cards: await page.evaluate(() => document.querySelectorAll('#tutGrid .tutorial-card').length) };
    });
  }
  console.log('页面 JS 错误:', errs.length ? errs.slice(0, 5).join(' | ') : '0');
} finally {
  await browser.close();
  server.close();
}
