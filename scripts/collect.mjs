// 国际金当日分时采集（GitHub Actions 定时运行）
// 输出 data/intraday.json：{ date, fx, unit, pts: [{t:'HH:mm', c:美元/盎司}] }
// 优先抓完整分钟线；抓不到则以实时价增量累积（在服务端累积，非浏览器本地）

import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';

const OZ = 31.1034768;
const DATA_DIR = 'data';
const DATA_FILE = `${DATA_DIR}/intraday.json`;

function beijing() {
  return new Date(Date.now() + 8 * 3600 * 1000);
}
function dateStr() {
  return beijing().toISOString().slice(0, 10);
}
function hhmm() {
  return beijing().toISOString().slice(11, 16);
}

async function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' timeout')), ms)),
  ]);
}

// 源1：东财 COMEX 黄金主连当日分钟线（需 Referer，浏览器带不了，服务端可以）
async function fromEastmoney() {
  try {
    const url =
      'https://push2.eastmoney.com/api/qt/stock/trends2/get' +
      '?secid=101.GC00Y&fields1=f1,f2,f3&fields2=f51,f53&ndays=1';
    const res = await withTimeout(
      fetch(url, {
        headers: {
          Referer: 'https://quote.eastmoney.com/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        },
      }),
      15000,
      'eastmoney'
    );
    if (!res.ok) return null;
    const d = await res.json();
    const rows = d?.data?.trends || [];
    if (rows.length < 5) return null;
    const pts = [];
    for (const row of rows) {
      const parts = String(row).split(',');
      const t = parts[0];
      const c = parseFloat(parts[1]);
      if (!t || !isFinite(c)) continue;
      const m = t.match(/(\d{2}):(\d{2})/);
      pts.push({ t: m ? m[0] : t.slice(-5), c });
    }
    return pts.length >= 5 ? pts : null;
  } catch (e) {
    console.log('eastmoney failed:', e.message);
    return null;
  }
}

// 源2：gold-api 实时价（几乎必通，用于增量累积）
async function fromGoldApi() {
  try {
    const res = await withTimeout(
      fetch('https://api.gold-api.com/price/XAU'),
      12000,
      'goldapi'
    );
    if (!res.ok) return null;
    const d = await res.json();
    const c = parseFloat(d.price);
    return isFinite(c) ? c : null;
  } catch (e) {
    console.log('gold-api failed:', e.message);
    return null;
  }
}

async function getFx() {
  try {
    const res = await withTimeout(
      fetch('https://api.frankfurter.app/latest?from=USD&to=CNY'),
      10000,
      'fx'
    );
    if (res.ok) {
      const d = await res.json();
      const v = parseFloat(d?.rates?.CNY);
      if (isFinite(v)) return v;
    }
  } catch (e) {}
  try {
    const res = await withTimeout(
      fetch('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json'),
      10000,
      'fx2'
    );
    if (res.ok) {
      const d = await res.json();
      const v = parseFloat(d?.usd?.cny);
      if (isFinite(v)) return v;
    }
  } catch (e) {}
  return null;
}

function loadExisting() {
  try {
    if (!existsSync(DATA_FILE)) return null;
    const o = JSON.parse(readFileSync(DATA_FILE, 'utf8'));
    return o && o.date === dateStr() && Array.isArray(o.pts) ? o : null;
  } catch (e) {
    return null;
  }
}

async function main() {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });

  const fx = await getFx();
  const prev = loadExisting();
  let pts = prev ? prev.pts.slice() : [];
  let src = 'carry';

  // 先尝试抓完整分钟线
  const full = await fromEastmoney();
  if (full && full.length > pts.length) {
    pts = full;
    src = 'eastmoney';
  } else {
    // 退化：用实时价增量累积（服务端累积）
    const spot = await fromGoldApi();
    if (spot) {
      const now = hhmm();
      if (!pts.length || pts[pts.length - 1].t !== now) {
        pts.push({ t: now, c: spot });
      } else {
        pts[pts.length - 1].c = spot;
      }
      src = 'gold-api';
    }
  }

  // 只保留当日、上限 1440 点
  if (pts.length > 1440) pts = pts.slice(-1440);

  const out = {
    date: dateStr(),
    updated: new Date().toISOString(),
    fx: fx || (prev && prev.fx) || null,
    unit: 'USD/oz',
    src,
    pts,
  };

  writeFileSync(DATA_FILE, JSON.stringify(out), 'utf8');
  console.log(`[${out.date}] src=${src} pts=${pts.length} fx=${out.fx}`);
}

main().catch((e) => {
  console.error('fatal', e);
  process.exit(1);
});
