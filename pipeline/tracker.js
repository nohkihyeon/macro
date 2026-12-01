// ─────────────────────────────────────────────────────────────────────────────
// pipeline/tracker.js — 지표추적 (이동평균선 위치 · 돌파/이탈 · 주봉 꼬리 · 매물대 · 수급 · 매물 소화 판독)
//
// 일별 히스토리 하나로 한 종목/지표의 '선 위치'를 계산한다.
//  · 일봉 5 · 20 · 60 · 120일선, 주봉 20 · 60주선: 현재가가 위/아래인지, 이격, 마지막으로 선을 넘은 게 며칠 전인지
//  · 이평선끼리의 골든/데드크로스, 5·20·60일선이 한곳에 모인 수렴 상태
//  · 이번 주 주봉 모양(윗꼬리·아랫꼬리), 매물대(가격대별 거래량)
//  · RSI(14), 거래량 배수, 일간 급락(-7%) 뒤 반등, 거래량 없는 반등
//  · 수급 주체(외국인·개인·기관) 5일 합계와 조합
//  · 추천 기준선(전고점·전저점·52주·매물대·라운드 피겨)과 '매물 소화 판독'
// 지지·저항 기준선은 사용자가 정하는 값이라 브라우저에서 계산한다.
// ─────────────────────────────────────────────────────────────────────────────
const A = require('./analytics');

const DAILY_PERIODS = [5, 20, 60];   // 정배열/역배열 판단에 쓰는 일봉 이평선
const LONG_PERIOD = 120;
const WEEKLY_PERIOD = 20;
const LONG_WEEKLY_PERIOD = 60;
const SERIES_TAIL = 260;     // 차트용으로 돌려줄 최근 거래일 수 (1년)
const WEEKLY_TAIL = 80;      // 주봉 차트용 최근 주 수
const WICK_ALERT = 0.5;      // 꼬리가 주봉 전체 범위의 절반 이상이면 의미 있는 꼬리로 본다
const PLUNGE_PCT = -7;       // 하루 -7% 이하면 투매로 본다
const PROFILE_BINS = 24;     // 매물대 가격 구간 수
const PROFILE_RANGES = { '1m': 22, '3m': 66, '6m': 130 };  // 화면의 1달·3달·6달과 같은 봉 수

// 이동평균 시계열 (앞쪽 n-1 개는 null)
function maSeries(values, n) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

// 마지막 값 기준 선 위치 + 마지막으로 선을 넘은 시점 (ago = 몇 봉 전, 0 = 오늘/이번 주)
function linePosition(values, ma) {
  const last = values.length - 1;
  if (last < 0 || ma[last] == null) return null;
  const above = values[last] >= ma[last];
  let ago = null;
  for (let i = last; i > 0; i--) {
    if (ma[i - 1] == null) break;
    if ((values[i] >= ma[i]) !== (values[i - 1] >= ma[i - 1])) { ago = last - i; break; }
  }
  const value = ma[last];
  return {
    value: A.round(value, 4),
    above,
    diff: A.round(values[last] - value, 4),
    dist_pct: value ? A.round(((values[last] - value) / Math.abs(value)) * 100, 2) : null,
    cross: ago == null ? null : { dir: above ? 'up' : 'down', ago },
  };
}

// 이평선끼리의 교차: 빠른 선이 느린 선을 위로 뚫으면 golden, 아래로 뚫으면 dead (최근 maxAgo 봉 안)
function crossBetween(fast, slow, maxAgo = 5) {
  const last = fast.length - 1;
  for (let ago = 0; ago <= maxAgo; ago++) {
    const i = last - ago;
    if (i < 1 || fast[i] == null || slow[i] == null || fast[i - 1] == null || slow[i - 1] == null) break;
    const now = fast[i] - slow[i], before = fast[i - 1] - slow[i - 1];
    if (before <= 0 && now > 0) return { dir: 'golden', ago };
    if (before >= 0 && now < 0) return { dir: 'dead', ago };
  }
  return null;
}

// 5·20·60일선이 얼마나 모여 있나. 최근 120일 중 하위 25% 폭이면 수렴(밀집)
function convergence(maCols) {
  const spreads = [];
  for (let i = 0; i < maCols[60].length; i++) {
    const v = [maCols[5][i], maCols[20][i], maCols[60][i]];
    if (v.some(x => x == null)) continue;
    spreads.push(((Math.max(...v) - Math.min(...v)) / Math.abs(maCols[20][i] || 1)) * 100);
  }
  if (spreads.length < 40) return null;
  const recent = spreads.slice(-120);
  const now = recent[recent.length - 1];
  const sorted = [...recent].sort((a, b) => a - b);
  const p25 = sorted[Math.floor((sorted.length - 1) * 0.25)];
  return { spread_pct: A.round(now, 2), converged: now <= p25 };
}

// 일봉 → 주봉 (월요일 키). OHLC 가 없으면 종가로 고저를 만든다
function toWeekly(rows) {
  const weeks = [];
  for (const r of rows) {
    if (r.close == null) continue;
    const week = A.mondayOf(r.date);
    const hi = r.high != null ? r.high : r.close;
    const lo = r.low != null ? r.low : r.close;
    const cur = weeks[weeks.length - 1];
    if (!cur || cur.week !== week) {
      weeks.push({ week, open: r.open != null ? r.open : r.close, high: hi, low: lo, close: r.close, days: 1 });
    } else {
      cur.high = Math.max(cur.high, hi);
      cur.low = Math.min(cur.low, lo);
      cur.close = r.close;
      cur.days += 1;
    }
  }
  return weeks;
}

// 주봉 모양: 몸통·꼬리 비율과 한 줄 해석
function candleShape(bar) {
  if (!bar) return null;
  const range = bar.high - bar.low;
  const top = Math.max(bar.open, bar.close), bottom = Math.min(bar.open, bar.close);
  const upper = range > 0 ? (bar.high - top) / range : 0;
  const lower = range > 0 ? (bottom - bar.low) / range : 0;
  const body = range > 0 ? (top - bottom) / range : 0;
  let shape = 'flat', label = '보합권';
  if (range > 0) {
    if (upper >= WICK_ALERT) { shape = 'upper_wick'; label = '윗꼬리 (위에서 매도 압력)'; }
    else if (lower >= WICK_ALERT) { shape = 'lower_wick'; label = '아랫꼬리 (아래에서 매수 유입)'; }
    else if (body >= 0.6) { shape = bar.close >= bar.open ? 'long_up' : 'long_down'; label = bar.close >= bar.open ? '장대 양봉' : '장대 음봉'; }
    else { shape = bar.close >= bar.open ? 'up' : 'down'; label = bar.close >= bar.open ? '양봉' : '음봉'; }
  }
  return {
    week: bar.week, open: bar.open, high: bar.high, low: bar.low, close: bar.close, days: bar.days,
    upper_wick: A.round(upper, 2), lower_wick: A.round(lower, 2), body: A.round(body, 2), shape, label,
  };
}

// 매물대: 최근 n봉의 거래량을 가격대별로 쌓는다. 하루 거래량은 그날 저가~고가 구간에 고르게 나눈다.
// 거래량이 없는 지표(지수·환율 등)나 거래량 있는 봉이 80% 미만이면 null.
// 반환: { from, to, poc, bins:[{lo, hi, share(최대 구간=1), pct(전체 대비 %)}] }
function volumeProfile(rows, n, binCount = PROFILE_BINS) {
  const win = rows.slice(-n);
  const used = win.filter(r => r.volume > 0);
  if (used.length < 5 || used.length < win.length * 0.8) return null;
  const lowOf = r => (r.low != null ? r.low : r.close);
  const highOf = r => (r.high != null ? r.high : r.close);
  const lo = Math.min(...used.map(lowOf)), hi = Math.max(...used.map(highOf));
  if (!(hi > lo)) return null;
  const step = (hi - lo) / binCount;
  const idx = p => Math.min(binCount - 1, Math.max(0, Math.floor((p - lo) / step)));
  const vols = new Array(binCount).fill(0);
  for (const r of used) {
    // 고가가 구간 경계에 정확히 걸리면 윗 구간으로 번지지 않게 올림 - 1
    const a = idx(lowOf(r));
    const b = Math.min(binCount - 1, Math.max(a, Math.ceil((highOf(r) - lo) / step) - 1));
    for (let i = a; i <= b; i++) vols[i] += r.volume / (b - a + 1);
  }
  const total = vols.reduce((s, v) => s + v, 0);
  const max = Math.max(...vols);
  const bins = vols.map((v, i) => ({
    lo: A.round(lo + step * i, 4), hi: A.round(lo + step * (i + 1), 4),
    share: A.round(v / max, 3), pct: A.round((v / total) * 100, 1),
  }));
  const poc = bins[vols.indexOf(max)];
  return { from: used[0].date, to: used[used.length - 1].date, poc, bins };
}

function alignment(ma) {
  const [a, b, c] = DAILY_PERIODS.map(p => ma[`ma${p}`] && ma[`ma${p}`].value);
  if (a == null || b == null || c == null) return null;
  if (a > b && b > c) return 'bull';
  if (a < b && b < c) return 'bear';
  return 'mixed';
}

// RSI(14), Wilder 방식
function rsi(values, n = 14) {
  if (values.length <= n) return null;
  let gain = 0, loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  let ag = gain / n, al = loss / n;
  for (let i = n + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    ag = (ag * (n - 1) + Math.max(d, 0)) / n;
    al = (al * (n - 1) + Math.max(-d, 0)) / n;
  }
  if (al === 0) return 100;
  return A.round(100 - 100 / (1 + ag / al), 1);
}

// 오늘 거래량 / 직전 20일 평균. 장중이면 아직 덜 쌓인 값이라 partial 로 표시
function volumeStats(rows, partial) {
  const last = rows[rows.length - 1];
  if (!(last.volume > 0)) return null;
  const prior = rows.slice(-21, -1).map(r => r.volume).filter(v => v > 0);
  if (prior.length < 15) return null;
  const avg = prior.reduce((s, v) => s + v, 0) / prior.length;
  return { ratio: A.round(last.volume / avg, 2), partial: !!partial };
}

// 최근 lookback 봉 안에 하루 -7% 이하 급락이 있었나
function recentPlunge(closes, threshold = PLUNGE_PCT, lookback = 3) {
  let out = null;
  for (let ago = 0; ago < lookback; ago++) {
    const i = closes.length - 1 - ago;
    if (i < 1 || !closes[i - 1]) break;
    const pct = (closes[i] / closes[i - 1] - 1) * 100;
    if (pct <= threshold && (!out || pct < out.pct)) out = { ago, pct: A.round(pct, 2) };
  }
  return out;
}

// 수급 주체 요약. rows: [{date, foreign, individual, institution, hold_ratio?}] 오래된 순, 단위 억원
function supplyStats(rows) {
  const clean = (rows || []).filter(r => r && r.date && r.foreign != null && r.individual != null);
  if (clean.length < 3) return null;
  const sum = (key, n) => A.round(clean.slice(-n).reduce((s, r) => s + (r[key] || 0), 0), 1);
  const combo = (f, i) => (f > 0 && i < 0 ? 'foreign_buy_retail_sell'
    : f < 0 && i > 0 ? 'foreign_sell_retail_buy'
    : f > 0 && i > 0 ? 'both_buy' : f < 0 && i < 0 ? 'both_sell' : 'mixed');
  const last = clean[clean.length - 1];
  let streak = 0;
  const dir = Math.sign(last.foreign);
  if (dir) for (let k = clean.length - 1; k >= 0 && Math.sign(clean[k].foreign) === dir; k--) streak += dir;
  const f5 = sum('foreign', 5), i5 = sum('individual', 5);
  const withHold = clean.filter(r => r.hold_ratio != null);
  const hold = withHold.length ? withHold[withHold.length - 1].hold_ratio : null;
  const hold5 = withHold.length > 5 ? withHold[withHold.length - 6].hold_ratio : null;
  return {
    date: last.date,
    today: { foreign: last.foreign, individual: last.individual, institution: last.institution == null ? null : last.institution },
    foreign5: f5, individual5: i5, institution5: sum('institution', 5),
    foreign20: sum('foreign', 20), individual20: sum('individual', 20),
    foreign_streak: streak,
    combo: combo(f5, i5),
    combo_today: combo(last.foreign, last.individual),
    hold_ratio: hold,
    hold_change5: hold != null && hold5 != null ? A.round(hold - hold5, 2) : null,
  };
}

// 가까운 '둥근 숫자' (5,000 · 20만 · 100만 처럼 사람들이 의식하는 가격). 한 자릿수의 절반 단위
function roundFigures(price) {
  if (!(price > 0)) return null;
  const mag = Math.pow(10, Math.floor(Math.log10(price) + 1e-9));
  const step = mag / 2;
  let below = Math.floor(price / step + 1e-9) * step;
  if (below >= price) below -= step;
  const above = below + step;
  const fix = v => Number(v.toPrecision(10));
  return { below: fix(below), above: fix(above) };
}

// 추천 기준선: 전고점·전저점, 52주 고저, 매물대 최다 구간, 라운드 피겨 (가격이 겹치면 앞선 것만)
function suggestLevels(rows, price, profile) {
  const out = [];
  const hiOf = r => (r.high != null ? r.high : r.close);
  const loOf = r => (r.low != null ? r.low : r.close);
  const push = (key, label, value, type) => {
    if (value == null || !Number.isFinite(value) || value <= 0) return;
    if (out.some(o => Math.abs(o.price - value) / value < 0.003)) return;
    out.push({ key, label, price: A.round(value, 4), type, dist_pct: price ? A.round(((value - price) / price) * 100, 2) : null });
  };
  const span = n => rows.slice(-n);
  const hi = n => Math.max(...span(n).map(hiOf)), lo = n => Math.min(...span(n).map(loOf));
  if (rows.length >= 20) {
    push('high52w', rows.length >= 240 ? '52주 최고' : `${rows.length}일 최고`, hi(260), 'resistance');
    push('low52w', rows.length >= 240 ? '52주 최저' : `${rows.length}일 최저`, lo(260), 'support');
  }
  if (rows.length >= 30) { push('high3m', '3달 고점', hi(66), 'resistance'); push('low3m', '3달 저점', lo(66), 'support'); }
  if (rows.length >= 60) { push('high6m', '6달 고점', hi(130), 'resistance'); push('low6m', '6달 저점', lo(130), 'support'); }
  const poc = profile && profile['3m'] && profile['3m'].poc;
  if (poc) push('poc3m', '3달 매물대 최다', (poc.lo + poc.hi) / 2, 'pivot');
  const rf = roundFigures(price);
  if (rf) { push('round_up', '라운드 피겨', rf.above, 'resistance'); push('round_down', '라운드 피겨', rf.below, 'support'); }
  return out.sort((a, b) => b.price - a.price);
}

// 매물 소화 판독: 알상무 기준 (20일선 안착 · 거래량 동반 · 외국인 매수/개인 매도 · 투매 소진)
function digest(a) {
  const checks = [];
  const m20 = a.ma.ma20;
  if (m20) {
    const settled = a.settled20;
    checks.push({
      key: 'trend', label: '20일선 위 안착',
      state: settled ? 'ok' : m20.above ? 'warn' : 'bad',
      detail: settled ? `2일 연속 위 (${m20.dist_pct}%)` : m20.above ? '올라섰지만 아직 하루' : `아래 (${m20.dist_pct}%)`,
    });
  }
  if (a.vol_ratio != null && !a.vol_partial) {
    checks.push({
      key: 'volume', label: '거래량 동반',
      state: a.vol_ratio >= 1 ? 'ok' : a.vol_ratio < 0.8 ? 'bad' : 'warn',
      detail: `20일 평균의 ${a.vol_ratio}배${a.weak_rebound ? ' · 거래량 없는 반등' : ''}`,
    });
  }
  const s = a.supply;
  if (s) {
    checks.push({
      key: 'supply', label: '외국인 매수 · 개인 매도',
      state: s.combo === 'foreign_buy_retail_sell' ? 'ok' : s.foreign5 < 0 ? 'bad' : 'warn',
      detail: `5일 외국인 ${s.foreign5 >= 0 ? '+' : ''}${s.foreign5}억 · 개인 ${s.individual5 >= 0 ? '+' : ''}${s.individual5}억`,
    });
  }
  if (a.plunge) {
    checks.push({
      key: 'flush', label: '투매 소진 (-7% 급락 뒤)',
      state: a.plunge.ago > 0 && a.change > 0 ? 'ok' : 'warn',
      detail: `${a.plunge.ago === 0 ? '오늘' : `${a.plunge.ago}일 전`} ${a.plunge.pct}%${a.plunge.ago > 0 && a.change > 0 ? ' 뒤 반등' : ''}`,
    });
  }
  if (!checks.length) return null;
  const ok = checks.filter(c => c.state === 'ok').length;
  const ratio = ok / checks.length;
  return { checks, ok, total: checks.length, label: ratio >= 0.75 ? '매물 소화 진행' : ratio >= 0.4 ? '관망' : '매물 부담' };
}

// rows: [{date, close, (open, high, low, volume)}] 오래된 순
// opts: { series(차트용 시계열 포함 여부, 기본 true), partial(오늘 봉이 장중), rate(금리: 급락 판정 제외), flows(수급 rows) }
function analyze(rows, opts = {}) {
  const clean = (rows || []).filter(r => r && r.date && Number.isFinite(r.close));
  if (clean.length < 2) return null;
  const closes = clean.map(r => r.close);
  const last = clean[clean.length - 1];
  const prev = clean[clean.length - 2];
  const ohlc = clean.slice(-30).every(r => r.high != null && r.low != null && r.open != null);

  const daily = {}, maCols = {};
  for (const p of [...DAILY_PERIODS, LONG_PERIOD]) {
    maCols[p] = maSeries(closes, p);
    daily[`ma${p}`] = linePosition(closes, maCols[p]);
  }

  const weeks = toWeekly(clean);
  const wCloses = weeks.map(w => w.close);
  const wMa = maSeries(wCloses, WEEKLY_PERIOD);
  const wMaLong = maSeries(wCloses, LONG_WEEKLY_PERIOD);
  const ma20w = linePosition(wCloses, wMa);
  const ma60w = linePosition(wCloses, wMaLong);
  const weekMaByKey = new Map(weeks.map((w, i) => [w.week, wMa[i]]));
  const weekLongByKey = new Map(weeks.map((w, i) => [w.week, wMaLong[i]]));

  const lines = [daily.ma5, daily.ma20, daily.ma60, daily.ma120, ma20w, ma60w].filter(Boolean);
  const profile = (() => {
    const out = {};
    for (const [k, n] of Object.entries(PROFILE_RANGES)) out[k] = volumeProfile(clean, n);
    return out['6m'] || out['3m'] || out['1m'] ? out : null;
  })();

  const change = A.round(last.close - prev.close, 4);
  const vol = volumeStats(clean, opts.partial);
  const plunge = opts.rate ? null : recentPlunge(closes);
  const m20 = maCols[20];
  const settled20 = m20[closes.length - 1] != null && m20[closes.length - 2] != null
    && closes[closes.length - 1] >= m20[closes.length - 1] && closes[closes.length - 2] >= m20[closes.length - 2];
  const weakRebound = !!(vol && !vol.partial && last.close > prev.close && daily.ma20 && !daily.ma20.above && vol.ratio < 0.8);

  const out = {
    date: last.date,
    price: last.close,
    change,
    change_pct: prev.close ? A.round(((last.close - prev.close) / Math.abs(prev.close)) * 100, 2) : null,
    ohlc,
    ma: { ...daily, ma20w, ma60w },
    alignment: alignment(daily),
    above_count: lines.filter(l => l.above).length,
    line_count: lines.length,
    crosses: { ma5_20: crossBetween(maCols[5], maCols[20]), ma20_60: crossBetween(maCols[20], maCols[60]) },
    converge: convergence(maCols),
    rsi: rsi(closes),
    vol_ratio: vol ? vol.ratio : null,
    vol_partial: vol ? vol.partial : false,
    plunge,
    weak_rebound: weakRebound,
    settled20,
    week: candleShape(weeks[weeks.length - 1]),
    prev_week: candleShape(weeks[weeks.length - 2]),
    profile,
    supply: supplyStats(opts.flows),
    suggest: suggestLevels(clean, last.close, profile),
  };
  out.digest = digest(out);

  if (opts.series !== false) {
    const tail = clean.slice(-SERIES_TAIL);
    const offset = clean.length - tail.length;
    out.series = tail.map((r, i) => {
      const p = {
        date: r.date, close: r.close,
        ma5: A.round(maCols[5][offset + i], 4), ma20: A.round(maCols[20][offset + i], 4),
        ma60: A.round(maCols[60][offset + i], 4), ma120: A.round(maCols[120][offset + i], 4),
        ma20w: A.round(weekMaByKey.get(A.mondayOf(r.date)), 4), ma60w: A.round(weekLongByKey.get(A.mondayOf(r.date)), 4),
      };
      if (ohlc) { p.open = r.open; p.high = r.high; p.low = r.low; }
      return p;
    });
    out.weekly_series = weeks.slice(-WEEKLY_TAIL).map((w, k, arr) => {
      const gi = weeks.length - arr.length + k;
      return { date: w.week, open: w.open, high: w.high, low: w.low, close: w.close, ma20w: A.round(wMa[gi], 4), ma60w: A.round(wMaLong[gi], 4) };
    });
  }
  return out;
}

module.exports = {
  analyze, maSeries, linePosition, toWeekly, candleShape, volumeProfile, crossBetween, convergence, rsi,
  volumeStats, recentPlunge, supplyStats, roundFigures, suggestLevels, digest,
  DAILY_PERIODS, WEEKLY_PERIOD, WICK_ALERT, PLUNGE_PCT,
};
