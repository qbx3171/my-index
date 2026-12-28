// 移动端 UI 回归断言（A2）：390/360/320 三档
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://127.0.0.1:8931';
const VIEWPORTS = [390, 360, 320];
const PAGES = [
  { path: '/', name: '首页' },
  { path: '/cat/kaiyuan-ruanjian.html', name: '分类页' },
  { path: '/soft/0ab445afed2ee4e9d80f2a02.html', name: '软件页' },
  { path: '/ai/index.html', name: 'AI工具集首页' },
];
const results = [];
let fail = 0;
function rec(page, vp, item, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'} [${vp}] ${page} ${item}${detail ? ' — ' + detail : ''}`);
  if (!ok) fail++;
}

const browser = await chromium.launch();
for (const vp of VIEWPORTS) {
  for (const p of PAGES) {
    const ctx = await browser.newContext({ viewport: { width: vp, height: 780 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    const errors = [];
    const cfBeaconSeen = { v: false }; // CF beacon 上报端点 /cdn-cgi/rum 由生产边缘接管；本地静态服务器可能返回 404/501，属环境假阳性
    page.on('response', r => { if (r.url().includes('/cdn-cgi/rum')) cfBeaconSeen.v = true; });
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => {
      if (m.type() !== 'error') return;
      if (cfBeaconSeen.v && /^Failed to load resource/.test(m.text())) { cfBeaconSeen.v = false; return; } // 该失败即 CF beacon，豁免
      errors.push('console: ' + m.text());
    });
    try {
      await page.goto(BASE + p.path, { waitUntil: 'load', timeout: 30000 });
      await page.waitForTimeout(1200);

      // 1) 零横向溢出
      const ov = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      rec(p.name, vp, '零横向溢出', ov.sw <= ov.cw, `scrollWidth=${ov.sw} clientWidth=${ov.cw}`);

      // 2) 顶栏导航常驻可见（非汉堡），可横向滑动；汉堡隐藏
      const nav = await page.evaluate(() => {
        const nl = document.querySelector('.nav-links');
        if (!nl) return { exists: false };
        const cs = getComputedStyle(nl);
        const r = nl.getBoundingClientRect();
        const overflowX = nl.scrollWidth > nl.clientWidth;
        const scrollable = getComputedStyle(nl).overflowX;
        // 汉堡类按钮搜索
        const ham = [...document.querySelectorAll('button, .hamburger, [class*=menu-toggle], [class*=hamburger]')]
          .filter(el => { const c = (el.className || '').toString().toLowerCase(); return c.includes('hamburger') || c.includes('menu-toggle'); });
        const hamVisible = ham.some(el => { const s = getComputedStyle(el); return s.display !== 'none' && s.visibility !== 'hidden'; });
        return { exists: true, visible: cs.display !== 'none' && r.width > 0 && r.height > 0,
          inTop: r.top >= 0 && r.top < 200, overflowX, scrollable, hamVisible };
      });
      rec(p.name, vp, '顶栏导航常驻可见', nav.exists && nav.visible && nav.inTop, JSON.stringify(nav));
      rec(p.name, vp, '汉堡按钮移动端隐藏', !nav.hamVisible);

      // 4) AI按钮归属与样式
      const ai = await page.evaluate(() => {
        const a = document.querySelector('a.nav-ai');
        if (!a) return { exists: false };
        const cs = getComputedStyle(a);
        const bg = cs.backgroundImage;
        const isGradientActive = a.classList.contains('active') && bg.includes('gradient') && cs.backgroundSize.includes('100%');
        const color = cs.color;
        return { exists: true, active: a.classList.contains('active'), bg, bgSize: cs.backgroundSize, color, isGradientActive };
      });
      const isAiPage = p.path.startsWith('/ai/');
      if (isAiPage) {
        rec(p.name, vp, 'AI页 nav-ai 点亮(渐变+白字)', ai.exists && ai.isGradientActive,
          `bgSize=${ai.bgSize} color=${ai.color}`);
      } else {
        // 2026-11-16 加固：原断言只查类名不含 active，若某次改动让渐变常亮（background-size 100%）
        // 或文字变白，仍会误判 PASS。这里直接查「渐变当前不可见（宽度 0）」且「文字非白」。
        const gradHidden = /^0(%|px)?\b/.test(ai.bgSize.trim()) || ai.bgSize.trim() === "0px";
        rec(p.name, vp, '非AI页 nav-ai 灰字无底色', ai.exists && !ai.active && gradHidden && ai.color !== "rgb(255, 255, 255)",
          `bgSize=${ai.bgSize} color=${ai.color}`);
      }

      // 4b) 软件详情页 active 归属：应高亮「软件库」
      if (p.path.startsWith('/soft/')) {
        const act = await page.evaluate(() => {
          const a = document.querySelector('.nav-links a.active');
          return a ? a.textContent.trim() : null;
        });
        rec(p.name, vp, '软件页 active=软件库', !!act && act.includes('软件'), `active="${act}"`);
      }

      // 5) 模拟长账号名下顶栏元素不重叠、均在屏内
      const header = await page.evaluate(() => {
        const auth = document.querySelector('#authNav');
        if (auth) { auth.classList.remove('avatar-only'); auth.textContent = '超级长的测试账号名称 demonstrations'; }
        const sels = ['.logo, [class*=logo]', '.nav-donate-btn', '#authNav', '#headerBellBtn', '#headerThemeBtn'];
        const els = [];
        for (const s of sels) { const el = document.querySelector(s); if (el) els.push({ s, r: el.getBoundingClientRect(), vis: getComputedStyle(el).display !== 'none' }); }
        let overlap = [];
        for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) {
          const a = els[i].r, b = els[j].r;
          if (!els[i].vis || !els[j].vis) continue;
          const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
          const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
          if (ix > 2 && iy > 2) overlap.push(`${els[i].s}×${els[j].s}`);
        }
        const out = els.filter(e => e.vis && (e.r.right > window.innerWidth + 1 || e.r.left < -1)).map(e => e.s);
        return { overlap, out };
      });
      rec(p.name, vp, '长账号名下顶栏无重叠', header.overlap.length === 0, header.overlap.join(','));
      rec(p.name, vp, '长账号名下顶栏元素均在屏内', header.out.length === 0, header.out.join(','));

      // 6) 零 JS 错误
      rec(p.name, vp, 'pageerror+console error=0', errors.length === 0, errors.slice(0, 3).join(' | '));

      // 3) 首页下拉层点击空白收起（移动端 .nav-more 有意 display:none，无下拉层则跳过）
      if (p.path === '/') {
        const dd = await page.evaluate(() => {
          const more = document.querySelector('.nav-more');
          if (!more) return { has: false };
          return { has: true, visible: getComputedStyle(more).display !== 'none', open: more.classList.contains('open') };
        });
        if (dd.has && dd.visible) {
          await page.click('.nav-more');
          await page.waitForTimeout(300);
          const afterOpen = await page.evaluate(() => document.querySelector('.nav-more').classList.contains('open'));
          await page.mouse.click(20, 500); // 空白处
          await page.waitForTimeout(300);
          const afterBlank = await page.evaluate(() => document.querySelector('.nav-more').classList.contains('open'));
          await page.click('.nav-more');
          await page.waitForTimeout(200);
          await page.evaluate(() => { const m = document.querySelector('.nav-more-panel'); if (m) m.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
          await page.waitForTimeout(200);
          const afterInside = await page.evaluate(() => document.querySelector('.nav-more').classList.contains('open'));
          rec(p.name, vp, '下拉层点击空白收起', afterOpen && !afterBlank, `open=${afterOpen} afterBlank=${afterBlank}`);
          rec(p.name, vp, '下拉层点击内部不收起', afterInside, `afterInside=${afterInside}`);
        } else rec(p.name, vp, '下拉层(移动端隐藏或不存在,跳过)', true, JSON.stringify(dd));
      }
    } catch (e) {
      rec(p.name, vp, '页面加载', false, e.message.slice(0, 100));
    }
    await ctx.close();
  }
}
await browser.close();
console.log(results.join('\n'));
console.log(`\n==== ${fail === 0 ? 'ALL PASS' : fail + ' FAILURES'} ====`);
process.exit(fail === 0 ? 0 : 2);
