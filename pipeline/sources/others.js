// ─────────────────────────────────────────────────────────────────────────────
// pipeline/sources/others.js — 보조 소스
//
//  · TradingView 스캐너: V-KOSPI 선물(KRX:VKI1!) 현재가 — 네이버·야후 미보유 (20분 지연)
//  · KRX OpenAPI (선택): VKOSPI 지수 일별 — KRX_API_KEY 가 있을 때만
//  · Yahoo Finance: 네이버 히스토리가 실패했을 때만 쓰는 대체 소스 (자주 429 를 준다)
// ─────────────────────────────────────────────────────────────────────────────
const { num } = require('./naver');
const { USER_AGENT, SourceUnavailable } = require('../http');
const { isKrxTradingDay, addDays } = require('../market-hours');

const parseDelayed = mode => (/delayed_streaming_(\d+)/.test(mode || '') ? Number(RegExp.$1) / 60 : 0);

function parseTvFrames(raw) {
  const frames = [];
  for (let i = 0; i < raw.length;) {
    if (!raw.startsWith('~m~', i)) break;
    const sep = raw.indexOf('~m~', i + 3);
    if (sep < 0) break;
    const len = Number(raw.slice(i + 3, sep));
    if (!Number.isFinite(len) || len < 0) break;
    const start = sep + 3;
    frames.push(raw.slice(start, start + len));
    i = start + len;
  }
  return frames;
}

// ── TradingView WebSocket 단일 심볼 ──────────────────────────────────────────
async function tvWsQuote(http, symbol, { host = 'data.tradingview.com', WebSocketImpl } = {}) {
  const WS = WebSocketImpl || globalThis.WebSocket;
  if (typeof WS !== 'function') throw new Error('WebSocket 미지원');
  const h = http.source(host);
  if (http.breakerOpen(host)) {
    throw new SourceUnavailable(`${host}: 연속 실패로 ${Math.ceil((h.openUntil - Date.now()) / 1000)}초간 호출 중단`);
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    let ws;
    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (ws) ws.close(); } catch (_) {}
      if (err) {
        http.recordFailure(host, err, true);
        reject(err);
      } else {
        http.recordSuccess(host);
        resolve(result);
      }
    };
    timer = setTimeout(() => finish(new Error(`${host}: 타임아웃`)), http.timeout || 8000);
    try {
      ws = new WS(`wss://${host}/socket.io/websocket`, {
        headers: { Origin: 'https://www.tradingview.com', 'User-Agent': USER_AGENT },
      });
    } catch (e) {
      finish(e);
      return;
    }
    const send = (m, p) => {
      const s = JSON.stringify({ m, p });
      ws.send(`~m~${s.length}~m~${s}`);
    };
    const sess = 'qs_' + Math.random().toString(36).slice(2, 12);
    const v = {};
    ws.onopen = () => {
      try {
        send('set_auth_token', ['unauthorized_user_token']);
        send('quote_create_session', [sess]);
        send('quote_set_fields', [sess, 'lp', 'ch', 'chp', 'prev_close_price', 'update_mode']);
        send('quote_add_symbols', [sess, symbol]);
      } catch (e) {
        finish(e);
      }
    };
    ws.onmessage = (ev) => {
      for (const frame of parseTvFrames(String(ev.data))) {
        if (frame.startsWith('~h~')) {
          try { ws.send(`~m~${frame.length}~m~${frame}`); } catch (_) {}
          continue;
        }
        let msg;
        try { msg = JSON.parse(frame); } catch (_) { continue; }
        if (msg.m === 'qsd' && msg.p && msg.p[1] && msg.p[1].n === symbol) {
          if (msg.p[1].s === 'error') {
            finish(new Error(`${symbol}: ${msg.p[1].errmsg || '시세 없음'}`));
            return;
          }
          Object.assign(v, msg.p[1].v || {});
        }
        const completed = msg.m === 'quote_completed' && msg.p && msg.p[1] === symbol;
        const ready = v.lp != null && v.ch != null && v.chp != null && v.update_mode != null;
        if (completed || ready) {
          if (v.lp == null) {
            finish(new Error(`${symbol}: 시세 없음`));
            return;
          }
          const price = v.lp;
          const change = v.ch ?? (v.prev_close_price != null ? v.lp - v.prev_close_price : null);
          const change_percent = v.chp ?? (v.prev_close_price ? ((v.lp - v.prev_close_price) / v.prev_close_price) * 100 : null);
          finish(null, { price, change, change_percent, delayed: parseDelayed(v.update_mode) });
          return;
        }
      }
    };
    ws.onerror = () => finish(new Error(`${host}: WebSocket 연결 실패`));
    ws.onclose = () => finish(new Error(`${host}: WebSocket 종료`));
  });
}

// ── TradingView 스캐너 단일 심볼 ──────────────────────────────────────────────
async function tvScannerQuote(http, symbol) {
  const data = await http.getJson('https://scanner.tradingview.com/symbol', {
    params: { symbol, fields: 'close,change,change_abs,description,update_mode' },
    headers: { Referer: 'https://www.tradingview.com/' },
  });
  if (!data || data.close == null) throw new Error(`${symbol}: 시세 없음`);
  return {
    price: data.close,
    change: data.change_abs ?? null,
    change_percent: data.change ?? null,
    delayed: parseDelayed(data.update_mode),
  };
}

// ── TradingView 웹페이지 HTML 폴백 ────────────────────────────────────────────
async function tvHtmlQuote(http, symbol) {
  const html = await http.getText(`https://www.tradingview.com/symbols/${symbol.replace(':', '-')}/`, {
    headers: { Referer: 'https://www.tradingview.com/', Accept: 'text/html,application/xhtml+xml' },
  });
  const m = html.match(/"name"\s*:\s*"daily_bar_close"[^}]*"value"\s*:\s*([0-9]+(?:\.[0-9]+)?)/)
    || html.match(/trades at[^0-9]*([0-9]+(?:\.[0-9]+)?)/i);
  const price = m ? Number(m[1]) : NaN;
  if (!Number.isFinite(price) || price <= 0) throw new Error(`${symbol}: HTML 시세 없음`);
  return { price, change: null, change_percent: null, delayed: 20 };
}

// ── TradingView 시세 (WebSocket → 스캐너 → HTML 순으로 폴백) ───────────────────
async function tvQuote(http, symbol, opts = {}) {
  const candidates = [];
  if (opts.WebSocket || (typeof globalThis.WebSocket === 'function' && http.fetch === globalThis.fetch)) {
    candidates.push(
      () => tvWsQuote(http, symbol, { host: 'data.tradingview.com', WebSocketImpl: opts.WebSocket }),
      () => tvWsQuote(http, symbol, { host: 'widgetdata.tradingview.com', WebSocketImpl: opts.WebSocket }),
    );
  }
  candidates.push(
    () => tvScannerQuote(http, symbol),
    () => tvHtmlQuote(http, symbol),
  );
  let lastErr;
  for (const fn of candidates) {
    try { return await fn(); } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

// ── KRX OpenAPI — VKOSPI (파생상품지수 시세정보 이용 신청 필요) ────────────────
// 일별 데이터라 당일 값이 없으면 직전 영업일로 거슬러 올라간다.
async function krxVkospi(http, apiKey, today) {
  let day = today;
  for (let i = 0; i < 10; i++, day = addDays(day, -1)) {
    if (!isKrxTradingDay(day)) continue;
    const data = await http.getJson('https://data-dbg.krx.co.kr/svc/apis/idx/drvprod_dd_trd', {
      params: { basDd: day.replace(/-/g, '') },
      headers: { AUTH_KEY: apiKey },
    });
    for (const row of data.OutBlock_1 || []) {
      const name = row.IDX_NM || '';
      if (name.includes('변동성') && name.includes('200')) {
        return {
          name, price: num(row.CLSPRC_IDX), change: num(row.CMPPREVDD_IDX),
          change_percent: num(row.FLUC_RT), date: day,
        };
      }
    }
  }
  return null;
}

// ── Yahoo Finance 일봉 (대체 소스) ────────────────────────────────────────────
async function yahooDaily(http, ticker, start, mult = 1) {
  return (await yahooSeries(http, ticker, start, mult)).rows;
}

// 일봉 + 종목 이름·통화 (지표추적에서 임의 티커를 받을 때 쓴다)
async function yahooSeries(http, ticker, start, mult = 1) {
  const period1 = Math.floor(new Date(`${start}T00:00:00Z`).getTime() / 1000);
  const data = await http.getJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}`, {
    params: { period1, period2: Math.floor(Date.now() / 1000), interval: '1d' },
    headers: { Referer: 'https://finance.yahoo.com/' },
  });
  const r = data && data.chart && data.chart.result && data.chart.result[0];
  if (!r) throw new Error(`${ticker}: 빈 응답`);
  const q = (r.indicators.quote || [])[0] || {};
  const offset = (r.meta && r.meta.gmtoffset) || 0;  // 거래소 현지 날짜로 맞춘다
  const rows = [];
  (r.timestamp || []).forEach((ts, i) => {
    const close = q.close && q.close[i];
    if (close == null) return;
    const v = x => (x == null ? close * mult : x * mult);
    rows.push({
      date: new Date((ts + offset) * 1000).toISOString().slice(0, 10),
      open: v(q.open && q.open[i]), high: v(q.high && q.high[i]), low: v(q.low && q.low[i]),
      close: close * mult, volume: (q.volume && q.volume[i]) ?? null,
    });
  });
  if (!rows.length) throw new Error(`${ticker}: 시세 없음`);
  const meta = r.meta || {};
  return { name: meta.longName || meta.shortName || ticker, currency: meta.currency || null, rows };
}

// Yahoo 종목 검색 (해외 주식·ETF·지수·코인·선물). 반환 [{ticker, name, type, exchange}]
const YAHOO_TYPES = new Set(['EQUITY', 'ETF', 'INDEX', 'CRYPTOCURRENCY', 'CURRENCY', 'FUTURE', 'MUTUALFUND']);
async function yahooSearch(http, query) {
  const data = await http.getJson('https://query1.finance.yahoo.com/v1/finance/search', {
    params: { q: query, quotesCount: 8, newsCount: 0, lang: 'en-US' },
    headers: { Referer: 'https://finance.yahoo.com/' },
  });
  return (data.quotes || [])
    .filter(q => q.symbol && YAHOO_TYPES.has(q.quoteType))
    .map(q => ({ ticker: q.symbol, name: q.longname || q.shortname || q.symbol, type: q.quoteType, exchange: q.exchDisp || q.exchange || null }));
}

module.exports = { tvQuote, tvWsQuote, tvScannerQuote, tvHtmlQuote, krxVkospi, yahooDaily, yahooSeries, yahooSearch };
