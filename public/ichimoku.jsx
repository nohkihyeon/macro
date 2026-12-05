// ─────────────────────────────────────────────────────────────────────────────
// ichimoku.jsx — 일목균형표 중심 기술적 분석 차트 스튜디오
//   · 일목균형표 (전환선 · 기준선 · 선행스팬1/2 양운/음운 구름대(+26 선행) · 후행스팬(-26))
//   · 옵션 오버레이: 볼린저밴드(20, 2σ) · 이동평균선(5/20/60/120) · 구간 고/저점 표시
//   · 옵션 보조지표: MACD(12,26,9) · RSI(14, Sig 9) · 거래량
//   · 일봉/주봉/월봉 리샘플링 · 마우스 휠 줌 & 드래그 팬 · HTS 스타일 크로스헤어 HUD
//   · 삼역호전/삼역역전 등 일목균형표 핵심 시그널 자동 진단
// ─────────────────────────────────────────────────────────────────────────────
const { useState: iState, useEffect: iEffect, useMemo: iMemo, useRef: iRef, useCallback: iCb, useContext: iContext } = React;

const ICHI_LS_KEY = 'signalboard-ichimoku-v1';

// 빠른 선택 프리셋 (국내·글로벌·원자재·환율 대표 지표)
const ICHI_PRESETS = [
  { id: 'gold',   label: '국제 금' },
  { id: 'kospi',  label: '코스피' },
  { id: 'kosdaq', label: '코스닥' },
  { id: 'spx',    label: 'S&P 500' },
  { id: 'ixic',   label: '나스닥' },
  { id: 'sox',    label: '반도체(SOX)' },
  { id: 'usdkrw', label: '원/달러' },
  { id: 'wti',    label: 'WTI 원유' },
  { id: 'dxy',    label: '달러인덱스' },
  { id: 'silver', label: '은' },
  { id: 'copper', label: '구리' },
];

const ICHI_TIMEFRAMES = [
  { key: 'day',   label: '일봉' },
  { key: 'week',  label: '주봉' },
  { key: 'month', label: '월봉' },
];

const ICHI_VIEW_RANGES = [
  { key: '3m',  label: '3개월', dayBars: 66,   weekBars: 26,  monthBars: 18 },
  { key: '6m',  label: '6개월', dayBars: 130,  weekBars: 52,  monthBars: 24 },
  { key: '1y',  label: '1년',   dayBars: 252,  weekBars: 96,  monthBars: 36 },
  { key: '2y',  label: '2년',   dayBars: 504,  weekBars: 130, monthBars: 48 },
  { key: '5y',  label: '전체',  dayBars: 1260, weekBars: 265, monthBars: 65 },
];

const ICHI_PARAM_PRESETS = [
  { label: '표준 (9·26·52)', tenkan: 9, kijun: 26, senkouB: 52, shift: 26 },
  { label: '단기 (7·22·44)', tenkan: 7, kijun: 22, senkouB: 44, shift: 22 },
  { label: '장기 (20·60·120)', tenkan: 20, kijun: 60, senkouB: 120, shift: 30 },
];

const MA_CONFIG = [
  { period: 5,   colorLight: '#7A8699', colorDark: '#9CA3AF' },
  { period: 20,  colorLight: '#E06C75', colorDark: '#F87171' },
  { period: 60,  colorLight: '#4CA66B', colorDark: '#4ADE80' },
  { period: 120, colorLight: '#B565C9', colorDark: '#C084FC' },
];

const DEFAULT_ICHI_OPTS = {
  symbol: 'gold',
  symbolName: '국제 금',
  symbolDec: 2,
  symbolUnit: '$',
  timeframe: 'week',
  viewRange: '1y',
  chartType: 'candle', // 'candle' | 'line'
  // 일목균형표 옵션
  ichimoku: true,
  showTenkan: true,
  showKijun: true,
  showCloud: true,
  showChikou: true,
  tenkan: 9,
  kijun: 26,
  senkouB: 52,
  shift: 26,
  // 추가 오버레이 옵션
  bb: false,
  bbPeriod: 20,
  bbMult: 2,
  ma: true,
  maPeriods: [5, 20, 60, 120],
  highLow: true,
  // 보조지표 서브패널 옵션
  macd: true,
  rsi: true,
  volume: false,
};

function loadIchiOpts() {
  const saved = loadLocal(ICHI_LS_KEY, null);
  return saved ? { ...DEFAULT_ICHI_OPTS, ...saved } : { ...DEFAULT_ICHI_OPTS };
}

// ─── 데이터 정규화 & 리샘플링 (일봉 → 주봉 / 월봉) ───────────────────────────
function normalizeOhlc(rows) {
  if (!rows || !rows.length) return { bars: [], hasRealOhlc: false, hasVolume: false };
  let realCount = 0;
  let volCount = 0;
  const bars = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.close == null || !Number.isFinite(r.close)) continue;
    const prevClose = bars.length ? bars[bars.length - 1].close : r.close;
    const hasOhlc = r.open != null && r.high != null && r.low != null;
    if (hasOhlc) realCount++;
    const open = r.open != null ? r.open : prevClose;
    const close = r.close;
    const high = r.high != null ? Math.max(r.high, open, close) : Math.max(open, close);
    const low = r.low != null ? Math.min(r.low, open, close) : Math.min(open, close);
    const volume = r.volume != null && Number.isFinite(r.volume) ? r.volume : null;
    if (volume != null && volume > 0) volCount++;
    bars.push({ date: r.date, open, high, low, close, volume });
  }
  return {
    bars,
    hasRealOhlc: realCount >= Math.max(3, bars.length * 0.3),
    hasVolume: volCount >= Math.max(3, bars.length * 0.2),
  };
}

function isoWeekKey(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = (dt.getUTCDay() + 6) % 7; // Mon=0..Sun=6
  dt.setUTCDate(dt.getUTCDate() - day);
  return dt.toISOString().slice(0, 10);
}

function resampleBars(dailyBars, timeframe) {
  if (timeframe === 'day' || !dailyBars.length) return dailyBars;
  // 이미 주봉 간격(평균 >= 5일)인 데이터(예: 5년 종목 차트)는 주봉 재집계 시 그대로 유지
  if (timeframe === 'week' && dailyBars.length > 5) {
    const d0 = new Date(dailyBars[0].date).getTime();
    const d1 = new Date(dailyBars[dailyBars.length - 1].date).getTime();
    const avgGap = (d1 - d0) / ((dailyBars.length - 1) * 86400000);
    if (avgGap >= 5.5) return dailyBars;
  }
  const buckets = new Map();
  for (const b of dailyBars) {
    const key = timeframe === 'week' ? isoWeekKey(b.date) : b.date.slice(0, 7);
    let cur = buckets.get(key);
    if (!cur) {
      cur = { date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume };
      buckets.set(key, cur);
    } else {
      cur.date = b.date; // 해당 주/월의 마지막 거래일
      if (b.high > cur.high) cur.high = b.high;
      if (b.low < cur.low) cur.low = b.low;
      cur.close = b.close;
      if (b.volume != null) cur.volume = (cur.volume || 0) + b.volume;
    }
  }
  return [...buckets.values()];
}

// 샘플 모드용 OHLC 합성 (서버 미연결 시에도 일목차트 체험 가능)
function buildSampleOhlc(ind) {
  const s = getSeries(ind || IND_BY_ID.gold);
  const rand = mulberry32((ind ? ind.seed || 42 : 42) + 777);
  const rows = [];
  for (let i = 0; i < s.values.length; i++) {
    const close = s.values[i];
    const prev = i > 0 ? s.values[i - 1] : close;
    const spread = Math.max(Math.abs(close - prev), close * 0.008);
    const open = prev + (rand() - 0.5) * spread * 0.35;
    const high = Math.max(open, close) + rand() * spread * 0.65;
    const low = Math.min(open, close) - rand() * spread * 0.65;
    const date = s.dates[i] instanceof Date ? s.dates[i].toISOString().slice(0, 10) : String(s.dates[i]);
    rows.push({ date, open, high, low, close, volume: Math.round(50000 + rand() * 150000) });
  }
  return rows;
}

// 미래 날짜 추정 (선행 구름대 위 크로스헤어 표시용)
function estimateFutureDate(lastYmd, barsAhead, timeframe) {
  if (!lastYmd) return '';
  const [y, m, d] = lastYmd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (timeframe === 'month') {
    dt.setUTCMonth(dt.getUTCMonth() + barsAhead);
  } else if (timeframe === 'week') {
    dt.setUTCDate(dt.getUTCDate() + barsAhead * 7);
  } else {
    // 영업일 근사 (주 5일)
    let left = barsAhead;
    while (left > 0) {
      dt.setUTCDate(dt.getUTCDate() + 1);
      const w = dt.getUTCDay();
      if (w !== 0 && w !== 6) left--;
    }
  }
  return dt.toISOString().slice(0, 10);
}

// ─── 기술적 지표 계산 엔진 ────────────────────────────────────────────────────
function donchianMid(bars, endIdx, period) {
  if (endIdx < period - 1) return null;
  let hi = -Infinity, lo = Infinity;
  for (let j = endIdx - period + 1; j <= endIdx; j++) {
    if (bars[j].high > hi) hi = bars[j].high;
    if (bars[j].low < lo) lo = bars[j].low;
  }
  return (hi + lo) / 2;
}

function calcSmaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function calcEmaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  let ema = null;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) continue;
    if (ema == null) {
      sum += v;
      count++;
      if (count === period) {
        ema = sum / period;
        out[i] = ema;
      }
    } else {
      ema = v * k + ema * (1 - k);
      out[i] = ema;
    }
  }
  return out;
}

function computeIndicators(bars, opts) {
  const n = bars.length;
  const closes = bars.map(b => b.close);

  // 1. 일목균형표 (한국 HTS 표준: 당일 포함 shift봉 선행/후행 → offset = shift - 1)
  const tenkanP = Math.max(2, Number(opts.tenkan) || 9);
  const kijunP = Math.max(2, Number(opts.kijun) || 26);
  const senkouBP = Math.max(2, Number(opts.senkouB) || 52);
  const shift = Math.max(1, Number(opts.shift) || 26);
  const offset = Math.max(1, shift - 1);

  const totalLen = n + offset;
  const tenkan = new Array(n).fill(null);
  const kijun = new Array(n).fill(null);
  const spanAPlot = new Array(totalLen).fill(null);
  const spanBPlot = new Array(totalLen).fill(null);
  const spanARaw = new Array(n).fill(null); // 당일 계산 선행스팬1 (HUD 표기용)
  const spanBRaw = new Array(n).fill(null); // 당일 계산 선행스팬2 (HUD 표기용)
  const chikouPlot = new Array(n).fill(null);

  for (let i = 0; i < n; i++) {
    const tk = donchianMid(bars, i, tenkanP);
    const kj = donchianMid(bars, i, kijunP);
    const sb = donchianMid(bars, i, senkouBP);
    tenkan[i] = tk;
    kijun[i] = kj;
    if (tk != null && kj != null) {
      const sa = (tk + kj) / 2;
      spanARaw[i] = sa;
      spanAPlot[i + offset] = sa;
    }
    if (sb != null) {
      spanBRaw[i] = sb;
      spanBPlot[i + offset] = sb;
    }
    if (i - offset >= 0) {
      chikouPlot[i - offset] = closes[i];
    }
  }

  // 2. 볼린저밴드
  const bbP = Math.max(5, Number(opts.bbPeriod) || 20);
  const bbM = Math.max(0.5, Number(opts.bbMult) || 2);
  const bbMid = calcSmaSeries(closes, bbP);
  const bbUpper = new Array(n).fill(null);
  const bbLower = new Array(n).fill(null);
  const bbPctB = new Array(n).fill(null);
  const bbWidth = new Array(n).fill(null);
  for (let i = bbP - 1; i < n; i++) {
    const m = bbMid[i];
    let sq = 0;
    for (let j = i - bbP + 1; j <= i; j++) {
      const d = closes[j] - m;
      sq += d * d;
    }
    const sd = Math.sqrt(sq / bbP);
    const u = m + bbM * sd;
    const l = m - bbM * sd;
    bbUpper[i] = u;
    bbLower[i] = l;
    bbPctB[i] = u > l ? ((closes[i] - l) / (u - l)) * 100 : 50;
    bbWidth[i] = m ? ((u - l) / m) * 100 : 0;
  }

  // 3. 이동평균선
  const maMap = {};
  for (const cfg of MA_CONFIG) {
    maMap[cfg.period] = calcSmaSeries(closes, cfg.period);
  }

  // 4. MACD (12, 26, 9)
  const ema12 = calcEmaSeries(closes, 12);
  const ema26 = calcEmaSeries(closes, 26);
  const macdLine = closes.map((_, i) => (ema12[i] != null && ema26[i] != null ? ema12[i] - ema26[i] : null));
  const macdSignal = calcEmaSeries(macdLine, 9);
  const macdOsc = macdLine.map((v, i) => (v != null && macdSignal[i] != null ? v - macdSignal[i] : null));

  // 5. RSI (14) + Signal (9) — Wilder smoothing
  const rsiP = 14;
  const rsiLine = new Array(n).fill(null);
  if (n > rsiP) {
    let avgG = 0, avgL = 0;
    for (let i = 1; i <= rsiP; i++) {
      const diff = closes[i] - closes[i - 1];
      if (diff >= 0) avgG += diff; else avgL -= diff;
    }
    avgG /= rsiP;
    avgL /= rsiP;
    rsiLine[rsiP] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
    for (let i = rsiP + 1; i < n; i++) {
      const diff = closes[i] - closes[i - 1];
      const g = diff > 0 ? diff : 0;
      const l = diff < 0 ? -diff : 0;
      avgG = (avgG * (rsiP - 1) + g) / rsiP;
      avgL = (avgL * (rsiP - 1) + l) / rsiP;
      rsiLine[i] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
    }
  }
  const rsiSignal = new Array(n).fill(null);
  const rsiSigP = 9;
  for (let i = rsiP + rsiSigP - 1; i < n; i++) {
    let s = 0, ok = true;
    for (let j = i - rsiSigP + 1; j <= i; j++) {
      if (rsiLine[j] == null) { ok = false; break; }
      s += rsiLine[j];
    }
    if (ok) rsiSignal[i] = s / rsiSigP;
  }

  return {
    offset, totalLen,
    ichimoku: { tenkan, kijun, spanAPlot, spanBPlot, spanARaw, spanBRaw, chikouPlot },
    bb: { upper: bbUpper, mid: bbMid, lower: bbLower, pctB: bbPctB, width: bbWidth },
    ma: maMap,
    macd: { line: macdLine, signal: macdSignal, osc: macdOsc },
    rsi: { line: rsiLine, signal: rsiSignal },
  };
}

// ─── 일목균형표 시그널 진단 ───────────────────────────────────────────────────
function diagnoseIchimoku(bars, calc, dec) {
  const n = bars.length;
  if (n < 30) return null;
  const i = n - 1;
  const price = bars[i].close;
  const { tenkan, kijun, spanAPlot, spanBPlot, spanARaw, spanBRaw } = calc.ichimoku;
  const offset = calc.offset;

  const tk = tenkan[i], kj = kijun[i];
  const curA = spanAPlot[i], curB = spanBPlot[i];
  const futA = spanARaw[i], futB = spanBRaw[i];
  const pastIdx = i - offset;
  const pastClose = pastIdx >= 0 ? bars[pastIdx].close : null;

  // 1. 구름대 대비 주가 위치
  let cloudPos = 'na', cloudLabel = '데이터 부족', cloudDesc = '';
  let cloudTop = null, cloudBot = null;
  if (curA != null && curB != null) {
    cloudTop = Math.max(curA, curB);
    cloudBot = Math.min(curA, curB);
    if (price > cloudTop) {
      cloudPos = 'bull';
      const gap = ((price / cloudTop) - 1) * 100;
      cloudLabel = '구름대 상단 돌파';
      cloudDesc = `구름 상단(${fmtNum(cloudTop, dec)}) 대비 +${gap.toFixed(1)}% · 지지 우위`;
    } else if (price < cloudBot) {
      cloudPos = 'bear';
      const gap = ((price / cloudBot) - 1) * 100;
      cloudLabel = '구름대 하단 이탈';
      cloudDesc = `구름 하단(${fmtNum(cloudBot, dec)}) 대비 ${gap.toFixed(1)}% · 저항 우위`;
    } else {
      cloudPos = 'neutral';
      cloudLabel = '구름대 내부 (변곡 구간)';
      cloudDesc = `${fmtNum(cloudBot, dec)} ~ ${fmtNum(cloudTop, dec)} 사이 횡보·방향 탐색`;
    }
  }

  // 2. 전환선 vs 기준선 (호전/역전)
  let tkPos = 'na', tkLabel = '데이터 부족', tkDesc = '';
  if (tk != null && kj != null) {
    const prevTk = tenkan[i - 1], prevKj = kijun[i - 1];
    const crossUp = prevTk != null && prevKj != null && prevTk <= prevKj && tk > kj;
    const crossDown = prevTk != null && prevKj != null && prevTk >= prevKj && tk < kj;
    const diffPct = ((tk / kj) - 1) * 100;
    if (tk > kj) {
      tkPos = 'bull';
      tkLabel = crossUp ? '전환선 골든크로스 (호전)' : '전환선 > 기준선 (호전)';
      tkDesc = `전환 ${fmtNum(tk, dec)} / 기준 ${fmtNum(kj, dec)} (${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(2)}%)`;
    } else if (tk < kj) {
      tkPos = 'bear';
      tkLabel = crossDown ? '전환선 데드크로스 (역전)' : '전환선 < 기준선 (역전)';
      tkDesc = `전환 ${fmtNum(tk, dec)} / 기준 ${fmtNum(kj, dec)} (${diffPct.toFixed(2)}%)`;
    } else {
      tkPos = 'neutral';
      tkLabel = '전환선·기준선 밀착';
      tkDesc = `전환·기준 동일 (${fmtNum(tk, dec)})`;
    }
  }

  // 3. 후행스팬 위치
  let ckPos = 'na', ckLabel = '데이터 부족', ckDesc = '';
  if (pastClose != null) {
    const diffPct = ((price / pastClose) - 1) * 100;
    if (price > pastClose) {
      ckPos = 'bull';
      ckLabel = '후행스팬 주가 상회';
      ckDesc = `${offset + 1}봉 전(${bars[pastIdx].date.slice(2).replace(/-/g, '/')}) 종가 대비 +${diffPct.toFixed(1)}%`;
    } else {
      ckPos = 'bear';
      ckLabel = '후행스팬 주가 하회';
      ckDesc = `${offset + 1}봉 전(${bars[pastIdx].date.slice(2).replace(/-/g, '/')}) 종가 대비 ${diffPct.toFixed(1)}%`;
    }
  }

  // 4. 미래 구름대 (선행 구름 & 구름 교차 감지)
  let futPos = 'na', futLabel = '데이터 부족', futDesc = '';
  if (futA != null && futB != null) {
    // 향후 구름 구간 중 양운↔음운 교차(트위스트) 여부 확인
    let twistAt = null;
    for (let k = i + 1; k < n + offset; k++) {
      const a0 = spanAPlot[k - 1], b0 = spanBPlot[k - 1];
      const a1 = spanAPlot[k], b1 = spanBPlot[k];
      if (a0 != null && b0 != null && a1 != null && b1 != null && (a0 - b0) * (a1 - b1) < 0) {
        twistAt = { barsAhead: k - i, toBull: a1 > b1 };
        break;
      }
    }
    if (futA >= futB) {
      futPos = 'bull';
      futLabel = '미래 구름대 양운';
      futDesc = twistAt
        ? `${twistAt.barsAhead}봉 후 ${twistAt.toBull ? '양운 전환' : '음운 전환'} 변곡 예정`
        : `선행1(${fmtNum(futA, dec)}) > 선행2(${fmtNum(futB, dec)})`;
    } else {
      futPos = 'bear';
      futLabel = '미래 구름대 음운';
      futDesc = twistAt
        ? `${twistAt.barsAhead}봉 후 ${twistAt.toBull ? '양운 전환' : '음운 전환'} 변곡 예정`
        : `선행1(${fmtNum(futA, dec)}) < 선행2(${fmtNum(futB, dec)})`;
    }
  }

  // 5. 종합 판정 (삼역호전 / 삼역역전 / 혼조)
  const bullCount = [cloudPos, tkPos, ckPos].filter(x => x === 'bull').length;
  const bearCount = [cloudPos, tkPos, ckPos].filter(x => x === 'bear').length;
  let verdict = { tone: 'neutral', title: '추세 전환·혼조 구간', sub: '일목 3요소(전환·구름·후행)가 엇갈려 방향 확인이 필요해요' };
  if (bullCount === 3) {
    verdict = { tone: 'bull', title: '삼역호전 (강한 상승 배열)', sub: '전환선 > 기준선 · 주가 > 구름대 · 후행스팬 > 주가 3요소 모두 상승' };
  } else if (bearCount === 3) {
    verdict = { tone: 'bear', title: '삼역역전 (강한 하락 배열)', sub: '전환선 < 기준선 · 주가 < 구름대 · 후행스팬 < 주가 3요소 모두 하락' };
  } else if (bullCount === 2) {
    verdict = { tone: 'bull', title: '상승 우위 (호전 2/3)', sub: '상승 신호가 우세하며 잔여 1요소 돌파 여부를 주시하세요' };
  } else if (bearCount === 2) {
    verdict = { tone: 'bear', title: '하락 우위 (역전 2/3)', sub: '하락 압력이 우세하며 기준선·구름대 저항 여부를 확인하세요' };
  }

  // 6. 볼린저밴드 · RSI · MACD 요약
  const pctB = calc.bb.pctB[i];
  const bw = calc.bb.width[i];
  const rsiV = calc.rsi.line[i];
  const rsiS = calc.rsi.signal[i];
  const macdV = calc.macd.line[i];
  const macdS = calc.macd.signal[i];
  const macdO = calc.macd.osc[i];

  return {
    verdict,
    items: [
      { key: 'cloud', title: '구름대 위치', tone: cloudPos, label: cloudLabel, desc: cloudDesc },
      { key: 'tk',    title: '전환·기준선', tone: tkPos,    label: tkLabel,    desc: tkDesc },
      { key: 'ck',    title: '후행스팬',    tone: ckPos,    label: ckLabel,    desc: ckDesc },
      { key: 'fut',   title: '선행 구름대', tone: futPos,   label: futLabel,   desc: futDesc },
    ],
    extra: {
      bb: pctB != null ? {
        pctB, width: bw, upper: calc.bb.upper[i], mid: calc.bb.mid[i], lower: calc.bb.lower[i],
        tone: pctB >= 85 ? 'warn' : pctB <= 15 ? 'ok' : 'neutral',
        label: pctB >= 100 ? '상단 돌파 (과열)' : pctB >= 80 ? '상단 근접' : pctB <= 0 ? '하단 이탈 (과매도)' : pctB <= 20 ? '하단 근접' : '밴드 중심권',
      } : null,
      rsi: rsiV != null ? {
        value: rsiV, signal: rsiS,
        tone: rsiV >= 70 ? 'warn' : rsiV <= 30 ? 'ok' : 'neutral',
        label: rsiV >= 70 ? '과매수 (70↑)' : rsiV <= 30 ? '과매도 (30↓)' : rsiS != null && rsiV > rsiS ? '시그널 상회' : '중립/약세',
      } : null,
      macd: macdV != null && macdS != null ? {
        value: macdV, signal: macdS, osc: macdO,
        tone: macdO >= 0 ? 'bull' : 'bear',
        label: macdO >= 0 ? (macdV >= 0 ? '강세 (+권)' : '반등 시도') : (macdV < 0 ? '약세 (-권)' : '모멘텀 둔화'),
      } : null,
    },
  };
}

// ─── 고해상도 캔버스 차트 렌더러 ──────────────────────────────────────────────
function niceTicks(min, max, count) {
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return [min];
  const rawStep = span / Math.max(2, count);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const first = Math.ceil(min / step) * step;
  const ticks = [];
  for (let v = first; v <= max + step * 1e-6; v += step) {
    ticks.push(v);
    if (ticks.length > 20) break;
  }
  return ticks;
}

function fmtShortDate(ymd) {
  if (!ymd) return '';
  return ymd.slice(2).replace(/-/g, '/');
}

function fmtAxisNum(v, dec) {
  if (v == null || !Number.isFinite(v)) return '';
  const abs = Math.abs(v);
  if (abs >= 1e8) return `${(v / 1e8).toFixed(1)}억`;
  if (abs >= 1e5 && dec === 0) return `${(v / 1e4).toFixed(1)}만`;
  const d = dec > 2 && abs >= 100 ? 1 : abs >= 1000 && dec > 1 ? 1 : dec;
  return fmtNum(v, d);
}

function IchimokuCanvas({ bars, calc, opts, colors, themeKey, dec, unit, onHoverChange }) {
  const [wrapRef, width] = useWidth();
  const canvasRef = iRef(null);

  // 뷰포트: [startIdx, endIdx] (totalSlots 기준 — 미래 구름대 슬롯 포함)
  const n = bars.length;
  const futureSlots = opts.ichimoku && opts.showCloud ? calc.offset : 4;
  const totalSlots = n + futureSlots;

  const defaultVisibleBars = iMemo(() => {
    const spec = ICHI_VIEW_RANGES.find(r => r.key === opts.viewRange) || ICHI_VIEW_RANGES[2];
    const base = opts.timeframe === 'week' ? spec.weekBars : opts.timeframe === 'month' ? spec.monthBars : spec.dayBars;
    return Math.min(Math.max(30, base), Math.max(30, n));
  }, [opts.viewRange, opts.timeframe, n]);

  const [view, setView] = iState({ start: 0, count: 120 });
  const dragRef = iRef(null);
  const [hover, setHover] = iState(null); // { slotIdx, mouseX, mouseY }

  // 심볼/주기/범위 바뀌면 뷰포트 리셋 (우측 끝 = 현재 + 미래 구름대)
  iEffect(() => {
    const count = Math.min(totalSlots, defaultVisibleBars + futureSlots);
    const start = Math.max(0, totalSlots - count);
    setView({ start, count });
  }, [n, opts.viewRange, opts.timeframe, futureSlots, defaultVisibleBars, totalSlots]);

  const showVol = opts.volume && bars.some(b => b.volume != null && b.volume > 0);
  const subPanels = iMemo(() => {
    const list = [];
    if (showVol) list.push({ key: 'volume', h: 78, title: '거래량' });
    if (opts.macd) list.push({ key: 'macd', h: 108, title: 'MACD(12, 26, 9)' });
    if (opts.rsi) list.push({ key: 'rsi', h: 104, title: 'RSI(14, Sig 9)' });
    return list;
  }, [showVol, opts.macd, opts.rsi]);

  const mainH = width && width < 640 ? 310 : 410;
  const xAxisH = 26;
  const subGap = 6;
  const totalH = mainH + subPanels.reduce((s, p) => s + p.h + subGap, 0) + xAxisH;
  const padL = 10;
  const padR = width && width < 640 ? 64 : 84;
  const plotW = Math.max(60, (width || 800) - padL - padR);

  // 각 패널 y 범위 계산
  const layout = iMemo(() => {
    const panes = [{ key: 'main', top: 6, bottom: mainH - 6, h: mainH - 12 }];
    let curY = mainH;
    for (const sp of subPanels) {
      curY += subGap;
      panes.push({ key: sp.key, top: curY, bottom: curY + sp.h, h: sp.h });
      curY += sp.h;
    }
    return { panes, xAxisTop: curY };
  }, [mainH, subPanels]);

  // 가시 범위 내 가격 min/max 및 각 서브패널 스케일
  const scales = iMemo(() => {
    const sIdx = Math.max(0, Math.floor(view.start));
    const eIdx = Math.min(totalSlots - 1, Math.ceil(view.start + view.count));
    let pLo = Infinity, pHi = -Infinity;
    let hiBar = null, loBar = null;

    for (let k = sIdx; k <= eIdx; k++) {
      if (k < n) {
        const b = bars[k];
        if (b.low < pLo) { pLo = b.low; }
        if (b.high > pHi) { pHi = b.high; }
        if (!hiBar || b.high > hiBar.val) hiBar = { idx: k, val: b.high, date: b.date };
        if (!loBar || b.low < loBar.val) loBar = { idx: k, val: b.low, date: b.date };

        if (opts.ichimoku) {
          if (opts.showTenkan && calc.ichimoku.tenkan[k] != null) { pLo = Math.min(pLo, calc.ichimoku.tenkan[k]); pHi = Math.max(pHi, calc.ichimoku.tenkan[k]); }
          if (opts.showKijun && calc.ichimoku.kijun[k] != null) { pLo = Math.min(pLo, calc.ichimoku.kijun[k]); pHi = Math.max(pHi, calc.ichimoku.kijun[k]); }
          if (opts.showChikou && calc.ichimoku.chikouPlot[k] != null) { pLo = Math.min(pLo, calc.ichimoku.chikouPlot[k]); pHi = Math.max(pHi, calc.ichimoku.chikouPlot[k]); }
        }
        if (opts.bb) {
          if (calc.bb.upper[k] != null) pHi = Math.max(pHi, calc.bb.upper[k]);
          if (calc.bb.lower[k] != null) pLo = Math.min(pLo, calc.bb.lower[k]);
        }
        if (opts.ma) {
          for (const p of opts.maPeriods) {
            const mv = calc.ma[p] && calc.ma[p][k];
            if (mv != null) { pLo = Math.min(pLo, mv); pHi = Math.max(pHi, mv); }
          }
        }
      }
      if (opts.ichimoku && opts.showCloud) {
        const sa = calc.ichimoku.spanAPlot[k], sb = calc.ichimoku.spanBPlot[k];
        if (sa != null) { pLo = Math.min(pLo, sa); pHi = Math.max(pHi, sa); }
        if (sb != null) { pLo = Math.min(pLo, sb); pHi = Math.max(pHi, sb); }
      }
    }
    if (!Number.isFinite(pLo) || !Number.isFinite(pHi) || pHi <= pLo) { pLo = 0; pHi = 100; }
    const pPad = (pHi - pLo) * 0.09;
    pLo -= pPad; pHi += pPad;

    // MACD 스케일
    let macdMax = 0;
    let volMax = 0;
    for (let k = sIdx; k <= Math.min(eIdx, n - 1); k++) {
      const ml = calc.macd.line[k], ms = calc.macd.signal[k], mo = calc.macd.osc[k];
      if (ml != null) macdMax = Math.max(macdMax, Math.abs(ml));
      if (ms != null) macdMax = Math.max(macdMax, Math.abs(ms));
      if (mo != null) macdMax = Math.max(macdMax, Math.abs(mo));
      if (bars[k].volume != null) volMax = Math.max(volMax, bars[k].volume);
    }
    macdMax = macdMax > 0 ? macdMax * 1.15 : 1;

    return { sIdx, eIdx, pLo, pHi, hiBar, loBar, macdMax, volMax: volMax || 1 };
  }, [bars, calc, view, totalSlots, n, opts]);

  // 호버 슬롯 변경을 부모 HUD 로 알림
  iEffect(() => {
    if (onHoverChange) onHoverChange(hover ? hover.slotIdx : null);
  }, [hover && hover.slotIdx]);

  // 캔버스 실제 그리기
  iEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !width) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(totalH * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isDark = document.documentElement.dataset.theme === 'dark';
    const upColor = resolveColor(colors.up);
    const downColor = resolveColor(colors.down);
    const accentColor = cssVar('--accent') || '#3B6EF5';
    const text1 = cssVar('--text') || (isDark ? '#ECEFF2' : '#191F28');
    const text2 = cssVar('--text-2') || (isDark ? '#AEB6C0' : '#4E5968');
    const text3 = cssVar('--text-3') || (isDark ? '#6E7682' : '#8B95A1');
    const lineColor = cssVar('--line') || (isDark ? '#2A2D34' : '#E8EAED');
    const cardBg = cssVar('--card') || (isDark ? '#1B1D22' : '#FFFFFF');

    ctx.clearRect(0, 0, width, totalH);
    ctx.fillStyle = cardBg;
    ctx.fillRect(0, 0, width, totalH);

    const slotW = plotW / Math.max(1, view.count);
    const xOf = idx => padL + (idx - view.start + 0.5) * slotW;
    const mainPane = layout.panes[0];
    const yPrice = v => mainPane.top + (1 - (v - scales.pLo) / (scales.pHi - scales.pLo)) * mainPane.h;

    const { sIdx, eIdx } = scales;

    // ── 유틸: 클리핑된 경로 그리기 ──────────────────────────────────────────
    const drawLineSeries = (arr, yFn, stroke, lineWidth = 1.5, dash = [], from = sIdx, to = eIdx) => {
      ctx.save();
      ctx.beginPath();
      let started = false;
      for (let k = from; k <= to; k++) {
        const v = arr[k];
        if (v == null || !Number.isFinite(v)) { started = false; continue; }
        const x = xOf(k), y = yFn(v);
        if (!started) { ctx.moveTo(x, y); started = true; } else { ctx.lineTo(x, y); }
      }
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash(dash);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    };

    // ── 1. X축 눈금 & 연도 경계선 (겹침 방지) ────────────────────────────────
    const step = Math.max(1, Math.ceil(view.count / (width < 640 ? 6 : 11)));
    let prevYear = null;
    const xLabels = [];
    for (let k = sIdx; k <= eIdx; k++) {
      const dateStr = k < n ? bars[k].date : estimateFutureDate(bars[n - 1].date, k - (n - 1), opts.timeframe);
      const yr = dateStr.slice(0, 4);
      const x = xOf(k);
      const isNewYear = prevYear && yr !== prevYear && k < n;
      prevYear = yr;

      if (isNewYear) {
        ctx.save();
        ctx.strokeStyle = isDark ? 'rgba(255,255,255,.14)' : 'rgba(25,31,40,.15)';
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, mainPane.top);
        ctx.lineTo(Math.round(x) + 0.5, layout.xAxisTop);
        ctx.stroke();
        ctx.restore();
      }
      if ((k - sIdx) % step === 0 || isNewYear) {
        if (x > padL + 18 && x < padL + plotW - 18) {
          const lbl = isNewYear ? yr : (opts.timeframe === 'day' ? dateStr.slice(5).replace('-', '/') : dateStr.slice(2, 7).replace('-', '/'));
          xLabels.push({ x, lbl, priority: isNewYear ? 2 : 1 });
        }
      }
    }
    // 연도 라벨 우선 배치, 52px 이내 겹치는 일반 눈금은 생략
    const placedX = [];
    ctx.font = '600 10.5px Pretendard, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const item of [...xLabels].sort((a, b) => b.priority - a.priority || a.x - b.x)) {
      if (placedX.some(px => Math.abs(px - item.x) < 52)) continue;
      placedX.push(item.x);
      ctx.fillStyle = item.priority === 2 ? text1 : text3;
      ctx.fillText(item.lbl, item.x, layout.xAxisTop + 7);
    }

    // ── 2. 메인 차트 수평 그리드 & 우측 가격 축 ──────────────────────────────
    const pTicks = niceTicks(scales.pLo, scales.pHi, 6);
    ctx.font = '600 10.5px Pretendard, -apple-system, sans-serif';
    for (const tv of pTicks) {
      const y = Math.round(yPrice(tv)) + 0.5;
      if (y < mainPane.top + 8 || y > mainPane.bottom - 8) continue;
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillStyle = text3;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(fmtAxisNum(tv, dec), padL + plotW + 7, y);
    }

    // 우측 축 경계선
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL + plotW + 0.5, mainPane.top);
    ctx.lineTo(padL + plotW + 0.5, layout.xAxisTop);
    ctx.stroke();

    // ── 메인 차트 클리핑 시작 ────────────────────────────────────────────────
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, mainPane.top, plotW, mainPane.h);
    ctx.clip();

    // ── 3. 일목균형표 구름대 (양운 오렌지 / 음운 파랑 + 교차점 정확 분할) ──────
    if (opts.ichimoku && opts.showCloud) {
      const sa = calc.ichimoku.spanAPlot;
      const sb = calc.ichimoku.spanBPlot;
      const bullFill = isDark ? 'rgba(245, 158, 66, 0.24)' : 'rgba(247, 178, 103, 0.36)';
      const bearFill = isDark ? 'rgba(96, 165, 250, 0.24)' : 'rgba(116, 185, 255, 0.34)';

      for (let k = Math.max(0, sIdx - 1); k < Math.min(calc.totalLen - 1, eIdx + 1); k++) {
        const a0 = sa[k], b0 = sb[k], a1 = sa[k + 1], b1 = sb[k + 1];
        if (a0 == null || b0 == null || a1 == null || b1 == null) continue;
        const x0 = xOf(k), x1 = xOf(k + 1);
        const ya0 = yPrice(a0), yb0 = yPrice(b0), ya1 = yPrice(a1), yb1 = yPrice(b1);
        const d0 = a0 - b0, d1 = a1 - b1;

        if ((d0 >= 0 && d1 >= 0) || (d0 <= 0 && d1 <= 0)) {
          ctx.fillStyle = (d0 + d1) >= 0 ? bullFill : bearFill;
          ctx.beginPath();
          ctx.moveTo(x0, ya0);
          ctx.lineTo(x1, ya1);
          ctx.lineTo(x1, yb1);
          ctx.lineTo(x0, yb0);
          ctx.closePath();
          ctx.fill();
        } else {
          // 구름대 교차 (트위스트): 정확한 교차점 (xm, ym) 에서 두 삼각형으로 분리
          const t = d0 / (d0 - d1);
          const xm = x0 + (x1 - x0) * t;
          const ym = ya0 + (ya1 - ya0) * t;

          ctx.fillStyle = d0 >= 0 ? bullFill : bearFill;
          ctx.beginPath();
          ctx.moveTo(x0, ya0);
          ctx.lineTo(xm, ym);
          ctx.lineTo(x0, yb0);
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = d1 >= 0 ? bullFill : bearFill;
          ctx.beginPath();
          ctx.moveTo(xm, ym);
          ctx.lineTo(x1, ya1);
          ctx.lineTo(x1, yb1);
          ctx.closePath();
          ctx.fill();
        }
      }
      // 선행스팬1 · 선행스팬2 경계선
      drawLineSeries(sa, yPrice, isDark ? 'rgba(251, 176, 86, 0.85)' : 'rgba(232, 136, 46, 0.85)', 1.25, [], Math.max(0, sIdx - 1), Math.min(calc.totalLen - 1, eIdx + 1));
      drawLineSeries(sb, yPrice, isDark ? 'rgba(96, 165, 250, 0.85)' : 'rgba(72, 145, 232, 0.85)', 1.25, [], Math.max(0, sIdx - 1), Math.min(calc.totalLen - 1, eIdx + 1));
    }

    // ── 4. 볼린저밴드 (선택 옵션) ────────────────────────────────────────────
    if (opts.bb) {
      const { upper, mid, lower } = calc.bb;
      ctx.save();
      ctx.fillStyle = isDark ? 'rgba(139, 92, 246, 0.12)' : 'rgba(124, 58, 237, 0.08)';
      ctx.beginPath();
      let started = false;
      const ptsLower = [];
      for (let k = Math.max(0, sIdx - 1); k <= Math.min(n - 1, eIdx + 1); k++) {
        if (upper[k] == null || lower[k] == null) continue;
        const x = xOf(k);
        if (!started) { ctx.moveTo(x, yPrice(upper[k])); started = true; }
        else ctx.lineTo(x, yPrice(upper[k]));
        ptsLower.push([x, yPrice(lower[k])]);
      }
      for (let j = ptsLower.length - 1; j >= 0; j--) ctx.lineTo(ptsLower[j][0], ptsLower[j][1]);
      if (started) { ctx.closePath(); ctx.fill(); }
      ctx.restore();

      const bbStroke = isDark ? 'rgba(167, 139, 250, 0.85)' : 'rgba(124, 58, 237, 0.78)';
      drawLineSeries(upper, yPrice, bbStroke, 1.3, [], Math.max(0, sIdx - 1), Math.min(n - 1, eIdx + 1));
      drawLineSeries(lower, yPrice, bbStroke, 1.3, [], Math.max(0, sIdx - 1), Math.min(n - 1, eIdx + 1));
      drawLineSeries(mid, yPrice, isDark ? 'rgba(167, 139, 250, 0.55)' : 'rgba(124, 58, 237, 0.48)', 1.1, [4, 3], Math.max(0, sIdx - 1), Math.min(n - 1, eIdx + 1));
    }

    // ── 5. 이동평균선 (선택 옵션: 5/20/60/120) ───────────────────────────────
    if (opts.ma) {
      for (const cfg of MA_CONFIG) {
        if (!opts.maPeriods.includes(cfg.period)) continue;
        drawLineSeries(
          calc.ma[cfg.period], yPrice,
          isDark ? cfg.colorDark : cfg.colorLight,
          1.1, [], Math.max(0, sIdx - 1), Math.min(n - 1, eIdx + 1)
        );
      }
    }

    // ── 6. 캔들 또는 라인 차트 ───────────────────────────────────────────────
    if (opts.chartType === 'line') {
      const closes = bars.map(b => b.close);
      drawLineSeries(closes, yPrice, accentColor, 2, [], Math.max(0, sIdx - 1), Math.min(n - 1, eIdx + 1));
    } else {
      const bodyW = Math.max(1.5, Math.min(14, slotW * 0.68));
      for (let k = Math.max(0, sIdx); k <= Math.min(n - 1, eIdx); k++) {
        const b = bars[k];
        const x = xOf(k);
        const isUp = b.close >= b.open;
        const c = isUp ? upColor : downColor;
        const yO = yPrice(b.open), yC = yPrice(b.close), yH = yPrice(b.high), yL = yPrice(b.low);

        // 심지 (wick)
        ctx.strokeStyle = c;
        ctx.lineWidth = Math.max(1, Math.min(1.5, bodyW * 0.25));
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, yH);
        ctx.lineTo(Math.round(x) + 0.5, yL);
        ctx.stroke();

        // 몸통 (body)
        const top = Math.min(yO, yC);
        const h = Math.max(1.2, Math.abs(yC - yO));
        ctx.fillStyle = c;
        ctx.fillRect(x - bodyW / 2, top, bodyW, h);
      }
    }

    // ── 7. 일목균형표 선 (후행스팬 · 전환선 · 기준선) ────────────────────────
    if (opts.ichimoku) {
      if (opts.showChikou) {
        drawLineSeries(
          calc.ichimoku.chikouPlot, yPrice,
          isDark ? '#4ADE80' : '#2D9348',
          1.45, [], Math.max(0, sIdx - 1), Math.min(n - 1, eIdx + 1)
        );
      }
      if (opts.showTenkan) {
        drawLineSeries(
          calc.ichimoku.tenkan, yPrice,
          isDark ? '#D1D5DB' : '#6B7280',
          1.35, [], Math.max(0, sIdx - 1), Math.min(n - 1, eIdx + 1)
        );
      }
      if (opts.showKijun) {
        const kijunColor = isDark ? '#F3F4F6' : '#374151';
        drawLineSeries(
          calc.ichimoku.kijun, yPrice,
          kijunColor,
          2.1, [], Math.max(0, sIdx - 1), Math.min(n - 1, eIdx + 1)
        );
        // HTS 기준선 포인트 마커 (간격마다 작은 사각 점)
        const markEvery = Math.max(6, Math.round(view.count / 12));
        ctx.fillStyle = kijunColor;
        for (let k = Math.max(0, sIdx); k <= Math.min(n - 1, eIdx); k += markEvery) {
          const kv = calc.ichimoku.kijun[k];
          if (kv == null) continue;
          ctx.fillRect(xOf(k) - 2.2, yPrice(kv) - 2.2, 4.4, 4.4);
        }
      }
    }

    // ── 8. 구간 최고가 / 최저가 콜아웃 (HTS 스타일 + 가독성 배경) ─────────────
    if (opts.highLow && scales.hiBar && scales.loBar) {
      ctx.font = '700 10.5px Pretendard, -apple-system, sans-serif';
      const drawCallout = (bar, isHigh) => {
        const x = xOf(bar.idx);
        const y = yPrice(bar.val);
        const label = `${fmtNum(bar.val, dec)}(${fmtShortDate(bar.date)})`;
        const col = isHigh ? upColor : downColor;
        const tw = ctx.measureText(label).width;
        const goLeft = x > padL + plotW * 0.62;
        const tx = goLeft ? x - 12 : x + 12;
        const bx = goLeft ? tx - tw - 7 : tx + 2;
        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(tx, y);
        ctx.stroke();
        ctx.fillStyle = isDark ? 'rgba(27,29,34,0.82)' : 'rgba(255,255,255,0.86)';
        ctx.beginPath();
        ctx.roundRect(bx, y - 8, tw + 6, 16, 4);
        ctx.fill();
        ctx.fillStyle = col;
        ctx.textAlign = goLeft ? 'right' : 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, goLeft ? tx - 4 : tx + 5, y);
      };
      drawCallout(scales.hiBar, true);
      drawCallout(scales.loBar, false);
    }

    // 현재가 점선
    if (n > 0) {
      const lastPrice = bars[n - 1].close;
      const ly = Math.round(yPrice(lastPrice)) + 0.5;
      ctx.save();
      ctx.strokeStyle = isDark ? 'rgba(91, 156, 246, 0.35)' : 'rgba(59, 110, 245, 0.32)';
      ctx.setLineDash([2, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, ly);
      ctx.lineTo(padL + plotW, ly);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore(); // 메인 차트 클리핑 끝

    // 현재가 우측 축 태그
    if (n > 0) {
      const last = bars[n - 1];
      const prev = bars[n - 2];
      const pct = prev && prev.close ? ((last.close / prev.close) - 1) * 100 : null;
      const ly = Math.max(mainPane.top + 14, Math.min(mainPane.bottom - 14, yPrice(last.close)));
      const tagH = pct != null ? 26 : 18;
      ctx.fillStyle = accentColor;
      ctx.beginPath();
      ctx.roundRect(padL + plotW + 2, ly - tagH / 2, padR - 4, tagH, 4);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 10.5px Pretendard, -apple-system, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(fmtAxisNum(last.close, dec), padL + plotW + 6, pct != null ? ly - 5 : ly);
      if (pct != null) {
        ctx.font = '600 9.5px Pretendard, -apple-system, sans-serif';
        ctx.fillText(`${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`, padL + plotW + 6, ly + 6);
      }
    }

    // ── 9. 하단 보조지표 서브패널 (거래량 · MACD · RSI) ──────────────────────
    for (let pi = 1; pi < layout.panes.length; pi++) {
      const pane = layout.panes[pi];
      // 상단 구분선
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, pane.top - 0.5);
      ctx.lineTo(padL + plotW + padR, pane.top - 0.5);
      ctx.stroke();

      const innerTop = pane.top + 18;
      const innerBot = pane.bottom - 6;
      const innerH = Math.max(20, innerBot - innerTop);

      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, pane.top, plotW, pane.h);
      ctx.clip();

      if (pane.key === 'volume') {
        const yVol = v => innerBot - (v / scales.volMax) * innerH;
        const barW = Math.max(1.2, Math.min(10, slotW * 0.65));
        for (let k = Math.max(0, sIdx); k <= Math.min(n - 1, eIdx); k++) {
          const v = bars[k].volume;
          if (v == null) continue;
          const isUp = bars[k].close >= bars[k].open;
          ctx.fillStyle = isUp ? `${upColor}88` : `${downColor}88`;
          const y = yVol(v);
          ctx.fillRect(xOf(k) - barW / 2, y, barW, innerBot - y);
        }
      } else if (pane.key === 'macd') {
        const mMax = scales.macdMax;
        const yMacd = v => innerTop + (1 - (v + mMax) / (2 * mMax)) * innerH;
        const yZero = Math.round(yMacd(0)) + 0.5;
        ctx.strokeStyle = lineColor;
        ctx.beginPath();
        ctx.moveTo(padL, yZero);
        ctx.lineTo(padL + plotW, yZero);
        ctx.stroke();

        // Oscillator 막대
        const barW = Math.max(1.2, Math.min(8, slotW * 0.56));
        for (let k = Math.max(0, sIdx); k <= Math.min(n - 1, eIdx); k++) {
          const o = calc.macd.osc[k];
          if (o == null) continue;
          const y = yMacd(o);
          ctx.fillStyle = o >= 0 ? `${upColor}80` : `${downColor}80`;
          ctx.fillRect(xOf(k) - barW / 2, Math.min(y, yZero), barW, Math.max(1, Math.abs(y - yZero)));
        }
        drawLineSeries(calc.macd.line, yMacd, upColor, 1.35, [], Math.max(0, sIdx - 1), Math.min(n - 1, eIdx + 1));
        drawLineSeries(calc.macd.signal, yMacd, isDark ? '#9CA3AF' : '#4B5563', 1.15, [], Math.max(0, sIdx - 1), Math.min(n - 1, eIdx + 1));
      } else if (pane.key === 'rsi') {
        const yRsi = v => innerTop + (1 - v / 100) * innerH;
        // 70 / 50 / 30 기준선
        for (const lvl of [70, 50, 30]) {
          const y = Math.round(yRsi(lvl)) + 0.5;
          ctx.strokeStyle = lvl === 50 ? lineColor : (isDark ? 'rgba(255,255,255,.12)' : 'rgba(25,31,40,.13)');
          ctx.setLineDash(lvl === 50 ? [] : [3, 3]);
          ctx.beginPath();
          ctx.moveTo(padL, y);
          ctx.lineTo(padL + plotW, y);
          ctx.stroke();
        }
        ctx.setLineDash([]);

        // 과매수(>=70 오렌지) & 과매도(<=30 파랑) 음영
        const shadeZone = (thresh, above, fill) => {
          const yT = yRsi(thresh);
          ctx.save();
          ctx.fillStyle = fill;
          ctx.beginPath();
          let open = false;
          for (let k = Math.max(0, sIdx); k <= Math.min(n - 1, eIdx); k++) {
            const v = calc.rsi.line[k];
            const hit = v != null && (above ? v >= thresh : v <= thresh);
            if (hit) {
              const x = xOf(k), y = yRsi(v);
              if (!open) { ctx.moveTo(x, yT); ctx.lineTo(x, y); open = true; }
              else ctx.lineTo(x, y);
            } else if (open) {
              ctx.lineTo(xOf(k - 1), yT);
              ctx.closePath();
              ctx.fill();
              ctx.beginPath();
              open = false;
            }
          }
          if (open) {
            ctx.lineTo(xOf(Math.min(n - 1, eIdx)), yT);
            ctx.closePath();
            ctx.fill();
          }
          ctx.restore();
        };
        shadeZone(70, true, isDark ? 'rgba(245, 158, 66, 0.35)' : 'rgba(245, 158, 66, 0.42)');
        shadeZone(30, false, isDark ? 'rgba(96, 165, 250, 0.35)' : 'rgba(96, 165, 250, 0.42)');

        drawLineSeries(calc.rsi.line, yRsi, upColor, 1.35, [], Math.max(0, sIdx - 1), Math.min(n - 1, eIdx + 1));
        drawLineSeries(calc.rsi.signal, yRsi, isDark ? '#9CA3AF' : '#4B5563', 1.1, [], Math.max(0, sIdx - 1), Math.min(n - 1, eIdx + 1));
      }

      ctx.restore();

      // 서브패널 인라인 라벨 (호버 시점 또는 최신 시점 값 표시)
      const refIdx = hover && hover.slotIdx < n ? hover.slotIdx : n - 1;
      ctx.font = '600 10.5px Pretendard, -apple-system, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      let lblText = '';
      if (pane.key === 'volume') {
        const vv = bars[refIdx] && bars[refIdx].volume;
        lblText = `거래량  ${vv != null ? fmtAxisNum(vv, 0) : '–'}`;
      } else if (pane.key === 'macd') {
        const ml = calc.macd.line[refIdx], ms = calc.macd.signal[refIdx], mo = calc.macd.osc[refIdx];
        lblText = `MACD(12,26,9)  Osc ${mo != null ? mo.toFixed(2) : '–'}  MACD ${ml != null ? ml.toFixed(2) : '–'}  Signal ${ms != null ? ms.toFixed(2) : '–'}`;
      } else if (pane.key === 'rsi') {
        const rv = calc.rsi.line[refIdx], rs = calc.rsi.signal[refIdx];
        lblText = `RSI(14) ${rv != null ? rv.toFixed(2) : '–'}   Signal(9) ${rs != null ? rs.toFixed(2) : '–'}`;
      }
      ctx.fillStyle = text2;
      ctx.fillText(lblText, padL + 6, pane.top + 4);

      // 서브패널 우측 눈금 (현재값과 겹치는 기준 눈금은 숨김)
      ctx.font = '600 10px Pretendard, -apple-system, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      if (pane.key === 'rsi') {
        const yRsi = v => innerTop + (1 - v / 100) * innerH;
        const rv = calc.rsi.line[n - 1];
        const yCur = rv != null ? Math.max(innerTop + 8, Math.min(innerBot - 8, yRsi(rv))) : null;
        ctx.fillStyle = text3;
        if (yCur == null || Math.abs(yRsi(70) - yCur) > 13) ctx.fillText('70', padL + plotW + 7, yRsi(70));
        if (yCur == null || Math.abs(yRsi(30) - yCur) > 13) ctx.fillText('30', padL + plotW + 7, yRsi(30));
        if (rv != null) {
          ctx.fillStyle = accentColor;
          ctx.beginPath();
          ctx.roundRect(padL + plotW + 2, yCur - 8, 44, 16, 4);
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.font = '700 10px Pretendard, -apple-system, sans-serif';
          ctx.fillText(rv.toFixed(1), padL + plotW + 7, yCur);
        }
      } else if (pane.key === 'macd') {
        const mMax = scales.macdMax;
        const yMacd = v => innerTop + (1 - (v + mMax) / (2 * mMax)) * innerH;
        const ml = calc.macd.line[n - 1];
        const yCur = ml != null ? Math.max(innerTop + 8, Math.min(innerBot - 8, yMacd(ml))) : null;
        ctx.fillStyle = text3;
        if (yCur == null || Math.abs(yMacd(0) - yCur) > 13) ctx.fillText('0', padL + plotW + 7, yMacd(0));
        if (ml != null) {
          ctx.fillStyle = ml >= 0 ? upColor : downColor;
          ctx.beginPath();
          ctx.roundRect(padL + plotW + 2, yCur - 8, Math.min(padR - 4, 56), 16, 4);
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.font = '700 10px Pretendard, -apple-system, sans-serif';
          ctx.fillText(ml.toFixed(1), padL + plotW + 6, yCur);
        }
      }
    }

    // ── 10. 인터랙티브 크로스헤어 & 축 배지 (HTS 스타일) ─────────────────────
    if (hover && hover.slotIdx >= sIdx && hover.slotIdx <= eIdx) {
      const cx = Math.round(xOf(hover.slotIdx)) + 0.5;
      const cy = Math.round(hover.mouseY) + 0.5;
      ctx.save();
      ctx.strokeStyle = isDark ? 'rgba(74, 222, 128, 0.55)' : 'rgba(22, 132, 74, 0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      // 수직선 (전체 패널 관통)
      ctx.beginPath();
      ctx.moveTo(cx, mainPane.top);
      ctx.lineTo(cx, layout.xAxisTop);
      ctx.stroke();

      // 수평선 (마우스 위치)
      if (cy >= mainPane.top && cy <= layout.xAxisTop) {
        ctx.beginPath();
        ctx.moveTo(padL, cy);
        ctx.lineTo(padL + plotW, cy);
        ctx.stroke();
      }
      ctx.restore();

      // 메인 패널 안이면 우측 Y축에 커서 가격 + 현재가 대비 등락% 표시
      if (cy >= mainPane.top && cy <= mainPane.bottom && n > 0) {
        const cursorPrice = scales.pLo + (1 - (cy - mainPane.top) / mainPane.h) * (scales.pHi - scales.pLo);
        const curClose = bars[n - 1].close;
        const diffPct = curClose ? ((cursorPrice / curClose) - 1) * 100 : null;
        const tagH = diffPct != null ? 26 : 18;
        ctx.fillStyle = isDark ? '#2B3445' : '#1E293B';
        ctx.beginPath();
        ctx.roundRect(padL + plotW + 2, cy - tagH / 2, padR - 4, tagH, 4);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 10.5px Pretendard, -apple-system, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(fmtAxisNum(cursorPrice, dec), padL + plotW + 6, diffPct != null ? cy - 5 : cy);
        if (diffPct != null) {
          ctx.font = '600 9.5px Pretendard, -apple-system, sans-serif';
          ctx.fillStyle = '#CBD5E1';
          ctx.fillText(`(${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(2)}%)`, padL + plotW + 6, cy + 6);
        }
      }

      // 하단 X축 날짜 배지
      const dateStr = hover.slotIdx < n
        ? bars[hover.slotIdx].date
        : estimateFutureDate(bars[n - 1].date, hover.slotIdx - (n - 1), opts.timeframe);
      const pillLabel = hover.slotIdx < n ? fmtShortDate(dateStr) : `선행 ${fmtShortDate(dateStr)}`;
      ctx.font = '700 10.5px Pretendard, -apple-system, sans-serif';
      const tw = ctx.measureText(pillLabel).width + 14;
      const px = Math.max(padL, Math.min(padL + plotW - tw, cx - tw / 2));
      ctx.fillStyle = isDark ? '#16A34A' : '#15803D';
      ctx.beginPath();
      ctx.roundRect(px, layout.xAxisTop + 3, tw, 19, 4);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pillLabel, px + tw / 2, layout.xAxisTop + 12.5);
    }
  }, [width, totalH, bars, calc, view, scales, layout, opts, colors, themeKey, hover, dec, plotW, padR, n]);

  // ── 마우스 인터랙션 (크로스헤어 · 드래그 팬 · 휠 줌) ───────────────────────
  const getSlotAt = (clientX) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const x = clientX - rect.left - padL;
    const raw = view.start + (x / plotW) * view.count - 0.5;
    return {
      slotIdx: Math.max(0, Math.min(totalSlots - 1, Math.round(raw))),
      x: clientX - rect.left,
    };
  };

  const onMouseDown = e => {
    if (e.button !== 0) return;
    dragRef.current = { x: e.clientX, start: view.start, count: view.count };
  };

  const onMouseMove = e => {
    const rect = canvasRef.current.getBoundingClientRect();
    const my = e.clientY - rect.top;
    if (dragRef.current) {
      const dx = e.clientX - dragRef.current.x;
      const deltaSlots = -(dx / plotW) * dragRef.current.count;
      const nextStart = Math.max(0, Math.min(totalSlots - dragRef.current.count, dragRef.current.start + deltaSlots));
      setView(v => ({ ...v, start: nextStart }));
    }
    const { slotIdx, x } = getSlotAt(e.clientX);
    setHover({ slotIdx, mouseX: x, mouseY: my });
  };

  const onMouseUp = () => { dragRef.current = null; };
  const onMouseLeave = () => { dragRef.current = null; setHover(null); };

  const onWheel = iCb(e => {
    e.preventDefault();
    const rect = canvasRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - padL) / plotW));
    setView(v => {
      const factor = e.deltaY > 0 ? 1.15 : 0.87;
      const nextCount = Math.max(24, Math.min(totalSlots, v.count * factor));
      const anchor = v.start + ratio * v.count;
      const nextStart = Math.max(0, Math.min(totalSlots - nextCount, anchor - ratio * nextCount));
      return { start: nextStart, count: nextCount };
    });
  }, [plotW, totalSlots]);

  iEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [onWheel]);

  const onDoubleClick = () => {
    const count = Math.min(totalSlots, defaultVisibleBars + futureSlots);
    setView({ start: Math.max(0, totalSlots - count), count });
  };

  return (
    <div ref={wrapRef} className="ichi-canvas-wrap" style={{ height: totalH }}>
      <canvas
        ref={canvasRef}
        style={{ width: width || '100%', height: totalH, display: 'block', cursor: dragRef.current ? 'grabbing' : 'crosshair' }}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseLeave}
        onDoubleClick={onDoubleClick}
      />
    </div>
  );
}

// ─── 종목 선택 + 검색 바 ──────────────────────────────────────────────────────
function SymbolPicker({ opts, onSelect }) {
  const ui = iContext(UiContext);
  const sample = useLive((s, i) => i.sample);
  const [query, setQuery] = iState('');
  const [results, setResults] = iState([]);
  const [openSearch, setOpenSearch] = iState(false);

  // 히스토리가 있는 전체 지표 목록 (셀렉트용)
  const allIndicators = iMemo(() => INDICATORS.filter(ind => !ind.kind && !ind.noHistory), []);

  iEffect(() => {
    const q = query.trim();
    if (!q || sample) { setResults([]); return; }
    const t = setTimeout(() => {
      fetchJSON(`/api/stocks/search?q=${encodeURIComponent(q)}`).then(d => setResults(d.items || [])).catch(() => setResults([]));
    }, 220);
    return () => clearTimeout(t);
  }, [query, sample]);

  const pickIndicator = id => {
    const ind = IND_BY_ID[id];
    if (!ind) return;
    onSelect({ symbol: ind.id, symbolName: ind.name, symbolDec: ind.dec, symbolUnit: ind.unit || '' });
  };

  const pickStock = item => {
    onSelect({ symbol: item.code, symbolName: item.name, symbolDec: 0, symbolUnit: '원' });
    setQuery('');
    setResults([]);
    setOpenSearch(false);
  };

  return (
    <div className="ichi-picker">
      <div className="ichi-presets" role="group" aria-label="대표 종목 빠른 선택">
        {ICHI_PRESETS.map(p => (
          <button key={p.id} className={`ichi-chip ${opts.symbol === p.id ? 'active' : ''}`} onClick={() => pickIndicator(p.id)}>
            {p.label}
          </button>
        ))}
        {ui.watch && ui.watch.map(w => (
          <button key={w.code} className={`ichi-chip watch ${opts.symbol === w.code ? 'active' : ''}`} onClick={() => pickStock(w)}>
            ★ {w.name}
          </button>
        ))}
      </div>
      <div className="ichi-picker-right">
        <select
          className="ichi-select"
          aria-label="전체 지표 선택"
          value={IND_BY_ID[opts.symbol] ? opts.symbol : ''}
          onChange={e => e.target.value && pickIndicator(e.target.value)}
        >
          <option value="">전체 지표 ({allIndicators.length}종)…</option>
          {['market', 'global', 'commodity', 'fx', 'rates', 'sentiment'].map(cat => (
            <optgroup key={cat} label={CAT_LABELS[cat]}>
              {allIndicators.filter(i => i.cat === cat).map(i => (
                <option key={i.id} value={i.id}>{i.name}</option>
              ))}
            </optgroup>
          ))}
        </select>
        <div className="ichi-search-wrap">
          <input
            type="text"
            className="ichi-search-input"
            placeholder="국내 종목 검색 (예: 삼성전자)"
            value={query}
            onFocus={() => setOpenSearch(true)}
            onBlur={() => setTimeout(() => setOpenSearch(false), 180)}
            onChange={e => setQuery(e.target.value)}
            disabled={sample}
          />
          {openSearch && results.length > 0 && (
            <div className="ichi-search-list">
              {results.slice(0, 7).map(it => (
                <button key={it.code} className="ichi-search-item" onMouseDown={() => pickStock(it)}>
                  <span>{it.name}</span>
                  <em>{it.code}{it.market ? ` · ${it.market}` : ''}</em>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── 메인 일목균형표 차트 스튜디오 패널 ───────────────────────────────────────
function IchimokuStudioPanel({ colors, themeKey }) {
  const [opts, setOptsState] = iState(loadIchiOpts);
  const [paramOpen, setParamOpen] = iState(false);
  const [hoverIdx, setHoverIdx] = iState(null);

  const patchOpts = iCb(patch => {
    setOptsState(prev => {
      const next = typeof patch === 'function' ? patch(prev) : { ...prev, ...patch };
      saveLocal(ICHI_LS_KEY, next);
      return next;
    });
  }, []);

  const sample = useLive((s, i) => i.sample);
  const version = useLive(s => (s.series ? s.series.version : 0));
  const isStock = /^\d{6}$/.test(opts.symbol);
  const liveQuote = useLive(s => (isStock ? s.stocks[opts.symbol] : s.quotes[opts.symbol]));

  // 충분한 워밍업(52+26, MA120) 확보를 위해 항상 깊은 히스토리 요청
  const fetchRange = isStock ? (opts.timeframe === 'day' ? '3y' : '5y') : '5y';
  const res = useResource(sample ? null : `/api/history/${opts.symbol}?range=${fetchRange}`, version);

  const { bars, hasRealOhlc, hasVolume } = iMemo(() => {
    const rawRows = sample
      ? buildSampleOhlc(IND_BY_ID[opts.symbol])
      : mergeLiveRows(res.data && res.data.rows, liveQuote);
    const norm = normalizeOhlc(rawRows);
    const resampled = resampleBars(norm.bars, opts.timeframe);
    return { bars: resampled, hasRealOhlc: norm.hasRealOhlc, hasVolume: norm.hasVolume };
  }, [sample, res.data, liveQuote, opts.symbol, opts.timeframe]);

  const calc = iMemo(() => computeIndicators(bars, opts), [bars, opts.tenkan, opts.kijun, opts.senkouB, opts.shift, opts.bbPeriod, opts.bbMult]);
  const diag = iMemo(() => diagnoseIchimoku(bars, calc, opts.symbolDec), [bars, calc, opts.symbolDec]);

  const n = bars.length;
  const activeIdx = hoverIdx != null && hoverIdx < n ? hoverIdx : n - 1;
  const activeBar = n > 0 ? bars[activeIdx] : null;
  const prevBar = activeIdx > 0 ? bars[activeIdx - 1] : null;
  const barPct = activeBar && prevBar && prevBar.close ? ((activeBar.close / prevBar.close) - 1) * 100 : null;
  const dec = opts.symbolDec;

  const isFutureHover = hoverIdx != null && hoverIdx >= n;
  const futSpanA = isFutureHover ? calc.ichimoku.spanAPlot[hoverIdx] : null;
  const futSpanB = isFutureHover ? calc.ichimoku.spanBPlot[hoverIdx] : null;

  const toggleMaPeriod = p => {
    patchOpts(prev => {
      const has = prev.maPeriods.includes(p);
      const next = has ? prev.maPeriods.filter(x => x !== p) : [...prev.maPeriods, p].sort((a, b) => a - b);
      return { ...prev, ma: next.length > 0, maPeriods: next };
    });
  };

  return (
    <div className="ichi-studio">
      {/* 1. 종목/지표 선택 바 */}
      <SymbolPicker opts={opts} onSelect={sel => patchOpts(sel)} />

      {/* 2. 차트 툴바 (봉 주기 · 표시 기간 · 캔들/라인 · 지표 옵션 토글 · 파라미터 설정) */}
      <div className="ichi-toolbar">
        <div className="ichi-tool-group">
          <div className="mini-seg" role="tablist" aria-label="봉 주기">
            {ICHI_TIMEFRAMES.map(tf => (
              <button key={tf.key} className={opts.timeframe === tf.key ? 'active' : ''} onClick={() => patchOpts({ timeframe: tf.key })}>
                {tf.label}
              </button>
            ))}
          </div>
          <div className="mini-seg" role="tablist" aria-label="표시 기간">
            {ICHI_VIEW_RANGES.map(r => (
              <button key={r.key} className={opts.viewRange === r.key ? 'active' : ''} onClick={() => patchOpts({ viewRange: r.key })}>
                {r.label}
              </button>
            ))}
          </div>
          <div className="mini-seg" role="tablist" aria-label="차트 형태">
            <button className={opts.chartType === 'candle' ? 'active' : ''} onClick={() => patchOpts({ chartType: 'candle' })}>캔들</button>
            <button className={opts.chartType === 'line' ? 'active' : ''} onClick={() => patchOpts({ chartType: 'line' })}>라인</button>
          </div>
        </div>

        <div className="ichi-tool-group ichi-toggles">
          <button className={`ichi-opt-btn primary ${opts.ichimoku ? 'on' : ''}`} onClick={() => patchOpts({ ichimoku: !opts.ichimoku })}>
            일목균형표
          </button>
          {opts.ichimoku && (
            <span className="ichi-sub-pills">
              <button className={`ichi-pill ${opts.showTenkan ? 'on' : ''}`} onClick={() => patchOpts({ showTenkan: !opts.showTenkan })} title="전환선 (단기 균형)">전환</button>
              <button className={`ichi-pill ${opts.showKijun ? 'on' : ''}`} onClick={() => patchOpts({ showKijun: !opts.showKijun })} title="기준선 (중기 추세)">기준</button>
              <button className={`ichi-pill ${opts.showCloud ? 'on' : ''}`} onClick={() => patchOpts({ showCloud: !opts.showCloud })} title="선행스팬1·2 구름대 (+26 선행)">구름대</button>
              <button className={`ichi-pill ${opts.showChikou ? 'on' : ''}`} onClick={() => patchOpts({ showChikou: !opts.showChikou })} title="후행스팬 (-26 후행)">후행</button>
            </span>
          )}
          <span className="ichi-divider"></span>
          <button className={`ichi-opt-btn bb ${opts.bb ? 'on' : ''}`} onClick={() => patchOpts({ bb: !opts.bb })}>
            볼린저밴드
          </button>
          <button className={`ichi-opt-btn ${opts.ma ? 'on' : ''}`} onClick={() => patchOpts({ ma: !opts.ma })}>
            이동평균
          </button>
          <button className={`ichi-opt-btn ${opts.macd ? 'on' : ''}`} onClick={() => patchOpts({ macd: !opts.macd })}>
            MACD
          </button>
          <button className={`ichi-opt-btn ${opts.rsi ? 'on' : ''}`} onClick={() => patchOpts({ rsi: !opts.rsi })}>
            RSI
          </button>
          {hasVolume && (
            <button className={`ichi-opt-btn ${opts.volume ? 'on' : ''}`} onClick={() => patchOpts({ volume: !opts.volume })}>
              거래량
            </button>
          )}
          <button className={`ichi-opt-btn ${opts.highLow ? 'on' : ''}`} onClick={() => patchOpts({ highLow: !opts.highLow })} title="화면 구간 최고가·최저가 표기">
            고/저점
          </button>
          <button className={`ichi-opt-btn gear ${paramOpen ? 'on' : ''}`} onClick={() => setParamOpen(p => !p)} title="지표 기간·세부 옵션 설정">
            ⚙ 설정
          </button>
        </div>
      </div>

      {/* 2-1. 세부 파라미터 드로어 (접기/펼치기) */}
      {paramOpen && (
        <div className="ichi-params">
          <div className="ichi-param-block">
            <div className="ichi-param-title">일목균형표 기간</div>
            <div className="ichi-param-inputs">
              <label>전환선 <input type="number" min="2" max="60" value={opts.tenkan} onChange={e => patchOpts({ tenkan: Math.max(2, +e.target.value || 9) })} /></label>
              <label>기준선 <input type="number" min="5" max="120" value={opts.kijun} onChange={e => patchOpts({ kijun: Math.max(5, +e.target.value || 26) })} /></label>
              <label>선행B <input type="number" min="10" max="240" value={opts.senkouB} onChange={e => patchOpts({ senkouB: Math.max(10, +e.target.value || 52) })} /></label>
              <label>선행이동 <input type="number" min="5" max="60" value={opts.shift} onChange={e => patchOpts({ shift: Math.max(5, +e.target.value || 26) })} /></label>
            </div>
            <div className="ichi-param-presets">
              {ICHI_PARAM_PRESETS.map(pr => (
                <button key={pr.label} className="ichi-mini-btn" onClick={() => patchOpts({ tenkan: pr.tenkan, kijun: pr.kijun, senkouB: pr.senkouB, shift: pr.shift })}>
                  {pr.label}
                </button>
              ))}
            </div>
          </div>

          <div className="ichi-param-block">
            <div className="ichi-param-title">볼린저밴드</div>
            <div className="ichi-param-inputs">
              <label>기간 <input type="number" min="5" max="100" value={opts.bbPeriod} onChange={e => patchOpts({ bbPeriod: Math.max(5, +e.target.value || 20) })} /></label>
              <label>표준편차(σ) <input type="number" step="0.5" min="0.5" max="4" value={opts.bbMult} onChange={e => patchOpts({ bbMult: Math.max(0.5, +e.target.value || 2) })} /></label>
            </div>
          </div>

          <div className="ichi-param-block">
            <div className="ichi-param-title">이동평균선 선택</div>
            <div className="ichi-param-presets">
              {MA_CONFIG.map(cfg => (
                <button
                  key={cfg.period}
                  className={`ichi-mini-btn ${opts.ma && opts.maPeriods.includes(cfg.period) ? 'active' : ''}`}
                  onClick={() => toggleMaPeriod(cfg.period)}
                >
                  <i className="ichi-dot" style={{ background: cfg.colorLight }}></i>MA{cfg.period}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 3. HTS 스타일 실시간 수치 HUD 레전드 바 */}
      {activeBar && (
        <div className="ichi-hud">
          <div className="ichi-hud-row primary">
            <span className="ichi-hud-name">{opts.symbolName}</span>
            <span className="ichi-hud-date">
              {isFutureHover
                ? `선행 구름대 (+${hoverIdx - (n - 1)}봉 · ${estimateFutureDate(bars[n - 1].date, hoverIdx - (n - 1), opts.timeframe)})`
                : activeBar.date}
            </span>
            {!isFutureHover ? (
              <>
                <span className="ichi-hud-ohlc">
                  시 <b>{fmtNum(activeBar.open, dec)}</b>
                  고 <b>{fmtNum(activeBar.high, dec)}</b>
                  저 <b>{fmtNum(activeBar.low, dec)}</b>
                  종 <b style={{ color: barPct == null ? 'var(--text)' : (barPct >= 0 ? colors.up : colors.down) }}>
                    {fmtNum(activeBar.close, dec)}{opts.symbolUnit === '$' ? '' : opts.symbolUnit}
                  </b>
                  {barPct != null && (
                    <em style={{ color: barPct >= 0 ? colors.up : colors.down }}>
                      ({barPct >= 0 ? '+' : ''}{barPct.toFixed(2)}%)
                    </em>
                  )}
                </span>
                {!hasRealOhlc && opts.chartType === 'candle' && (
                  <span className="ichi-hud-note">종가 기반 캔들</span>
                )}
              </>
            ) : (
              <span className="ichi-hud-ohlc">
                선행스팬1 <b style={{ color: '#E8882E' }}>{futSpanA != null ? fmtNum(futSpanA, dec) : '–'}</b>
                선행스팬2 <b style={{ color: '#4891E8' }}>{futSpanB != null ? fmtNum(futSpanB, dec) : '–'}</b>
                {futSpanA != null && futSpanB != null && (
                  <em style={{ color: futSpanA >= futSpanB ? '#E8882E' : '#4891E8' }}>
                    {futSpanA >= futSpanB ? '양운' : '음운'}
                  </em>
                )}
              </span>
            )}
          </div>

          {!isFutureHover && (
            <div className="ichi-hud-row indicators">
              {opts.ichimoku && (
                <span className="ichi-hud-group">
                  <strong>일목({opts.tenkan},{opts.kijun},{opts.senkouB})</strong>
                  {opts.showTenkan && <span className="ichi-lg"><i style={{ background: '#6B7280' }}></i>전환 {calc.ichimoku.tenkan[activeIdx] != null ? fmtNum(calc.ichimoku.tenkan[activeIdx], dec) : '–'}</span>}
                  {opts.showKijun && <span className="ichi-lg bold"><i style={{ background: 'var(--text)' }}></i>기준 {calc.ichimoku.kijun[activeIdx] != null ? fmtNum(calc.ichimoku.kijun[activeIdx], dec) : '–'}</span>}
                  {opts.showCloud && <span className="ichi-lg"><i style={{ background: '#E8882E' }}></i>선행1 {calc.ichimoku.spanARaw[activeIdx] != null ? fmtNum(calc.ichimoku.spanARaw[activeIdx], dec) : '–'}</span>}
                  {opts.showCloud && <span className="ichi-lg"><i style={{ background: '#4891E8' }}></i>선행2 {calc.ichimoku.spanBRaw[activeIdx] != null ? fmtNum(calc.ichimoku.spanBRaw[activeIdx], dec) : '–'}</span>}
                  {opts.showChikou && <span className="ichi-lg"><i style={{ background: '#2D9348' }}></i>후행 {fmtNum(activeBar.close, dec)}</span>}
                </span>
              )}
              {opts.bb && (
                <span className="ichi-hud-group">
                  <strong>볼린저({opts.bbPeriod},{opts.bbMult})</strong>
                  <span className="ichi-lg"><i style={{ background: '#7C3AED' }}></i>상단 {calc.bb.upper[activeIdx] != null ? fmtNum(calc.bb.upper[activeIdx], dec) : '–'}</span>
                  <span className="ichi-lg">중심 {calc.bb.mid[activeIdx] != null ? fmtNum(calc.bb.mid[activeIdx], dec) : '–'}</span>
                  <span className="ichi-lg">하단 {calc.bb.lower[activeIdx] != null ? fmtNum(calc.bb.lower[activeIdx], dec) : '–'}</span>
                  {calc.bb.pctB[activeIdx] != null && <span className="ichi-lg">%B {calc.bb.pctB[activeIdx].toFixed(0)}%</span>}
                </span>
              )}
              {opts.ma && opts.maPeriods.length > 0 && (
                <span className="ichi-hud-group">
                  <strong>이평</strong>
                  {MA_CONFIG.filter(c => opts.maPeriods.includes(c.period)).map(cfg => (
                    <span key={cfg.period} className="ichi-lg">
                      <i style={{ background: cfg.colorLight }}></i>{cfg.period}({calc.ma[cfg.period][activeIdx] != null ? fmtNum(calc.ma[cfg.period][activeIdx], dec) : '–'})
                    </span>
                  ))}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* 4. 메인 차트 캔버스 */}
      <div className="ichi-chart-box">
        {res.loading && bars.length < 2 ? (
          <ChartLoading height={460} />
        ) : bars.length < 2 ? (
          <ChartEmpty height={460} text="이 종목의 히스토리 데이터를 불러올 수 없어요" />
        ) : (
          <IchimokuCanvas
            bars={bars}
            calc={calc}
            opts={opts}
            colors={colors}
            themeKey={themeKey}
            dec={dec}
            unit={opts.symbolUnit}
            onHoverChange={setHoverIdx}
          />
        )}
        <div className="ichi-chart-hint">
          <span>마우스 휠: 확대/축소 · 드래그: 좌우 이동 · 더블클릭: 보기 초기화</span>
          <span>양운(주황): 상승 구름 · 음운(파랑): 하락 구름 · 우측 여백: 선행 {opts.shift}봉 미래 구름대</span>
        </div>
      </div>

      {/* 5. 일목균형표 핵심 신호 자동 진단 */}
      {diag && (
        <div className="ichi-diag">
          <div className={`ichi-verdict ${diag.verdict.tone}`}>
            <div className="ichi-verdict-badge">
              {diag.verdict.tone === 'bull' ? '강세 배열' : diag.verdict.tone === 'bear' ? '약세 배열' : '혼조·변곡'}
            </div>
            <div className="ichi-verdict-main">
              <strong>{diag.verdict.title}</strong>
              <span>{diag.verdict.sub}</span>
            </div>
            <div className="ichi-verdict-extras">
              {diag.extra.bb && (
                <div className="ichi-extra-pill" title={`상단 ${fmtNum(diag.extra.bb.upper, dec)} / 중심 ${fmtNum(diag.extra.bb.mid, dec)} / 하단 ${fmtNum(diag.extra.bb.lower, dec)} · 밴드폭 ${diag.extra.bb.width.toFixed(1)}%`}>
                  <span>볼린저 %B</span>
                  <b>{diag.extra.bb.pctB.toFixed(0)}%</b>
                  <em>{diag.extra.bb.label}</em>
                </div>
              )}
              {diag.extra.rsi && (
                <div className="ichi-extra-pill">
                  <span>RSI(14)</span>
                  <b>{diag.extra.rsi.value.toFixed(1)}</b>
                  <em>{diag.extra.rsi.label}</em>
                </div>
              )}
              {diag.extra.macd && (
                <div className="ichi-extra-pill">
                  <span>MACD</span>
                  <b style={{ color: diag.extra.macd.osc >= 0 ? colors.up : colors.down }}>
                    {diag.extra.macd.osc >= 0 ? '+' : ''}{diag.extra.macd.osc.toFixed(2)}
                  </b>
                  <em>{diag.extra.macd.label}</em>
                </div>
              )}
            </div>
          </div>

          <div className="ichi-diag-grid">
            {diag.items.map(it => (
              <div key={it.key} className={`ichi-diag-card ${it.tone}`}>
                <div className="ichi-diag-head">
                  <span>{it.title}</span>
                  <i className={`ichi-tone-dot ${it.tone}`}></i>
                </div>
                <div className="ichi-diag-label">{it.label}</div>
                <div className="ichi-diag-desc">{it.desc}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

window.IchimokuPanels = {
  'ichimoku-studio': IchimokuStudioPanel,
};
