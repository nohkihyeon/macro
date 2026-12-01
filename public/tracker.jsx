// ─────────────────────────────────────────────────────────────────────────────
// tracker.jsx — 지표추적 탭 (알상무 '지표추적자' 방식)
//   이동평균선 보드 · 오늘의 체크포인트 · 이평선/기준선 차트 · 지지·저항 기준선 관리
//   서버 /api/tracker 가 5·20·60일선, 20주선, 이번 주 주봉 모양을 계산하고
//   지지·저항 기준선은 사용자가 정해 브라우저(localStorage)에 보관한다.
// ─────────────────────────────────────────────────────────────────────────────
const { useState: tState, useMemo: tMemo, useEffect: tEffect, useRef: tRef } = React;

const TRACKER_KEY = 'signalboard-tracker-v1';
const TRK_STOCK = /^(?=.*\d)[0-9A-Z]{6}$/;

// 기본값: 영상(지표추적자 1110)에서 짚은 지표와 선
const TRACKER_DEFAULT = {
  items: [
    { id: 'kospi' }, { id: 'kosdaq' }, { id: 'ixic' }, { id: 'n225' },
    { id: 'usdkrw' }, { id: 'usdjpy' }, { id: 'ktb3' }, { id: 'us10y' },
    { id: 'wti' }, { id: 'gold' },
    { id: '005930', name: '삼성전자' }, { id: '000660', name: 'SK하이닉스' },
    { id: 'btc' }, { id: 'usdidr' }, { id: 'orcl' }, { id: 'softbank' },
  ],
  levels: [
    { id: 'lv1', target: 'kospi', price: 5000, type: 'support', note: '지지 확인 구간', alert: true },
    { id: 'lv2', target: 'kospi', price: 5200, type: 'resistance', note: '반등 목표, 5일선 저항', alert: true },
    { id: 'lv3', target: 'kosdaq', price: 666, type: 'pivot', note: '666 아래 매수, 위 분할매도', alert: true },
    { id: 'lv4', target: 'ixic', price: 26000, type: 'support', note: '20일선·20주선 겹치는 자리', alert: true },
    { id: 'lv5', target: 'n225', price: 60000, type: 'resistance', note: '매물대', alert: true },
    { id: 'lv6', target: 'usdjpy', price: 158, type: 'pivot', note: '2주째 158 횡보', alert: true },
    { id: 'lv7', target: '005930', price: 200000, type: 'resistance', note: '20만원 저항', alert: true },
    { id: 'lv8', target: '000660', price: 1200000, type: 'resistance', note: '120만원 터치 후 밀림', alert: true },
  ],
  selected: 'kospi',
};

// 참고용 지표 모음: 지표추적자 영상에서 짚은 지표와, 시장 참여자들이 흔히 같이 보는 지표를 테마별로 묶었다.
// 눌러서 추적 대상에 추가한다 (이미 있으면 표시만). id 는 지표 카탈로그·TRK_EXTRA·종목코드와 같다.
const TRACKER_PRESETS = [
  { key: 'video', label: '지표추적자 영상 기본', note: '영상에서 짚은 지표 전체', ids: TRACKER_DEFAULT.items.map(i => i.id) },
  { key: 'kr', label: '한국 증시', note: '코스피·코스닥과 대형주, 외국인 눈치 보는 환율', ids: ['kospi', 'kosdaq', 'kpi200', '005930', '000660', 'usdkrw'] },
  { key: 'us', label: '미국 증시', note: '주요 지수와 반도체, 공포지수', ids: ['spx', 'ixic', 'ndx', 'dji', 'sox', 'vix'] },
  { key: 'asia', label: '아시아 증시', note: '일본·중화권·유럽 지수', ids: ['n225', 'hsi', 'ssec', 'dax'] },
  { key: 'fx', label: '환율·달러', note: '달러 강약, 엔 캐리, 원화', ids: ['dxy', 'usdkrw', 'usdjpy', 'jpykrw', 'usdidr'] },
  { key: 'rates', label: '금리', note: '미국채·국고채 만기별', ids: ['us2y', 'us10y', 'us30y', 'ktb3', 'ktb10'] },
  { key: 'commod', label: '원자재', note: '유가·금·은·구리·가스', ids: ['wti', 'brent', 'gold', 'silver', 'copper', 'natgas'] },
  { key: 'bigtech', label: '빅테크·AI', note: 'AI 투자 심리를 보는 종목', ids: ['nvda', 'orcl', 'softbank', 'sox'] },
  { key: 'crypto', label: '가상자산', note: '위험자산 선호도', ids: ['btc', 'eth'] },
];

const TrackerStore = (() => {
  let state = loadLocal(TRACKER_KEY, null) || TRACKER_DEFAULT;
  const listeners = new Set();
  return {
    get: () => state,
    set(fn) {
      state = typeof fn === 'function' ? fn(state) : fn;
      saveLocal(TRACKER_KEY, state);
      listeners.forEach(l => l());
    },
    reset() { this.set(TRACKER_DEFAULT); },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
})();
function useTracker() { return React.useSyncExternalStore(TrackerStore.subscribe, TrackerStore.get); }

const LEVEL_TYPES = { support: '지지', resistance: '저항', pivot: '기준' };
const MA_COLS = [['ma5', '5일'], ['ma20', '20일'], ['ma60', '60일'], ['ma20w', '20주']];
const ALIGN_LABELS = { bull: '정배열', bear: '역배열', mixed: '혼조' };
const SHAPE_LABELS = { upper_wick: '윗꼬리', lower_wick: '아랫꼬리', long_up: '장대양봉', long_down: '장대음봉', up: '양봉', down: '음봉', flat: '보합' };

// 지표추적 전용 추가 지표 (서버가 Yahoo 일봉으로 계산, 실시간 시세 없이 15분 단위 갱신)
const TRK_EXTRA = {
  btc: { name: '비트코인', dec: 0 }, eth: { name: '이더리움', dec: 0 }, usdidr: { name: '달러/루피아', dec: 0 },
  orcl: { name: '오라클', dec: 2 }, nvda: { name: '엔비디아', dec: 2 }, softbank: { name: '소프트뱅크그룹', dec: 0 },
};
const trName = (item, row) => (item && item.name) || (IND_BY_ID[item ? item.id : ''] || TRK_EXTRA[item ? item.id : ''] || {}).name || (row && row.name) || (item && item.id);
const trDec = id => (TRK_STOCK.test(id) ? 0 : IND_BY_ID[id] ? IND_BY_ID[id].dec : TRK_EXTRA[id] ? TRK_EXTRA[id].dec : 2);
const trIsRate = row => row && (row.unit === 'pct' || row.unit === '%');
const trLivePrice = (id, quotes, stocks, row) =>
  quotes[id] && quotes[id].price != null ? quotes[id].price
    : stocks[id] && stocks[id].price != null ? stocks[id].price
    : row ? row.price : null;

// 기준선 대비 현재 위치
function levelStatus(lv, price) {
  if (price == null || !lv.price) return null;
  const above = price >= lv.price;
  const dist = ((price - lv.price) / Math.abs(lv.price)) * 100;
  const text = lv.type === 'support' ? (above ? '지지 위' : '지지 이탈')
    : lv.type === 'resistance' ? (above ? '저항 돌파' : '저항 아래')
    : (above ? '기준선 위' : '기준선 아래');
  const tone = lv.type === 'support' && !above ? 'down' : lv.type === 'resistance' && above ? 'up' : 'neutral';
  return { above, dist, text, tone };
}

// 이평선 이격 표시: 금리는 bp, 나머지는 %
function maGap(pos, row) {
  if (!pos) return '–';
  if (trIsRate(row)) return `${pos.diff >= 0 ? '+' : ''}${Math.round(pos.diff * 100)}bp`;
  return fmtPct(pos.dist_pct, 1);
}
function crossText(pos, weekly) {
  if (!pos || !pos.cross) return '';
  const limit = weekly ? 3 : 5;
  if (pos.cross.ago > limit) return '';
  const when = pos.cross.ago === 0 ? (weekly ? '이번 주' : '오늘') : `${pos.cross.ago}${weekly ? '주' : '일'} 전`;
  return `${when} ${pos.cross.dir === 'up' ? '돌파' : '이탈'}`;
}

function useTrackerData() {
  const tr = useTracker();
  const sample = useLive((s, i) => i.sample);
  const version = useLive(s => (s.series ? s.series.version : 0));
  const tick = useTick(60);
  const ids = tr.items.map(i => i.id);
  const res = useResource(sample || !ids.length ? null : `/api/tracker?ids=${ids.join(',')}`, `${version}:${tick}`);
  const byId = tMemo(() => {
    const m = {};
    for (const it of (res.data && res.data.items) || []) m[it.id] = it;
    return m;
  }, [res.data]);
  return { tr, sample, res, byId };
}

function TrkNeedServer({ height = 160 }) {
  return <ChartEmpty height={height} text="서버에 연결되면 이동평균선 위치를 계산해요" />;
}

// ─── 이동평균선 보드 ──────────────────────────────────────────────────────────
function TrackerBoardPanel({ colors }) {
  const { tr, sample, res, byId } = useTrackerData();
  const quotes = useLive(s => s.quotes);
  const stocks = useLive(s => s.stocks);
  if (sample) return <TrkNeedServer height={300} />;
  if (res.loading && !res.data) return <ChartLoading height={300} />;
  if (!tr.items.length) return <ChartEmpty height={200} text="기준선 관리에서 추적할 지표를 추가하세요" />;
  const tone = v => (v == null || v === 0 ? 'var(--text-2)' : v > 0 ? colors.up : colors.down);
  return (
    <div className="trk-wrap">
      <table className="trk-table">
        <thead>
          <tr>
            <th>지표</th><th>현재가</th>
            {MA_COLS.map(([k, label]) => <th key={k}>{label}선</th>)}
            <th>배열</th><th>이번 주</th><th>가까운 기준선</th>
          </tr>
        </thead>
        <tbody>
          {tr.items.map(item => {
            const row = byId[item.id];
            const name = trName(item, row);
            const sel = tr.selected === item.id;
            const pick = () => TrackerStore.set(s => ({ ...s, selected: item.id }));
            if (!row || row.error) {
              return (
                <tr key={item.id} className={sel ? 'sel' : ''} onClick={pick}>
                  <td className="trk-name">{name}</td>
                  <td colSpan={8} className="trk-muted">{row ? row.error : '불러오는 중…'}</td>
                </tr>
              );
            }
            const price = trLivePrice(item.id, quotes, stocks, row);
            const dec = trDec(item.id);
            const levels = tr.levels.filter(l => l.target === item.id)
              .map(l => ({ l, st: levelStatus(l, price) })).filter(x => x.st)
              .sort((a, b) => Math.abs(a.st.dist) - Math.abs(b.st.dist));
            const near = levels[0];
            const wk = row.week;
            return (
              <tr key={item.id} className={sel ? 'sel' : ''} onClick={pick} title="누르면 아래 차트에 표시">
                <td className="trk-name">{name}{row.stale && <em className="trk-muted"> 지연</em>}</td>
                <td>
                  <b>{fmtNum(price, dec)}</b>
                  <small style={{ color: tone(row.change) }}>{trIsRate(row) ? `${row.change >= 0 ? '+' : ''}${Math.round(row.change * 100)}bp` : fmtPct(row.change_pct)}</small>
                </td>
                {MA_COLS.map(([k]) => {
                  const pos = row.ma[k];
                  const cross = crossText(pos, k === 'ma20w');
                  return (
                    <td key={k} className="trk-ma" title={pos ? `${k === 'ma20w' ? '20주' : k.slice(2) + '일'}선 ${fmtNum(pos.value, dec)}` : '데이터 부족'}>
                      {pos ? <b style={{ color: pos.above ? colors.up : colors.down }}>{pos.above ? '▲' : '▼'} {maGap(pos, row)}</b> : <b className="trk-muted">–</b>}
                      {cross && <small className={pos.cross.dir === 'up' ? 'trk-cross-up' : 'trk-cross-down'} style={{ color: pos.cross.dir === 'up' ? colors.up : colors.down }}>{cross}</small>}
                    </td>
                  );
                })}
                <td><span className="trk-tag">{ALIGN_LABELS[row.alignment] || '–'}</span><small>{row.above_count}/{row.line_count}선 위</small></td>
                <td title={row.ohlc ? '' : '시가·고가·저가가 없는 지표라 일별 종가로 만든 근사 주봉'}>
                  {wk ? <span className={`trk-tag ${wk.shape === 'upper_wick' || wk.shape === 'lower_wick' ? 'hot' : ''}`}>{row.ohlc ? '' : '≈'}{SHAPE_LABELS[wk.shape]}</span> : '–'}
                </td>
                <td>
                  {near ? (
                    <>
                      <b style={{ color: near.st.tone === 'up' ? colors.up : near.st.tone === 'down' ? colors.down : 'var(--text)' }}>{fmtNum(near.l.price, dec)} {near.st.text}</b>
                      <small>{fmtPct(near.st.dist, 1)}</small>
                    </>
                  ) : <span className="trk-muted">–</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ─── 오늘의 체크포인트 (자동 브리핑) ──────────────────────────────────────────
function buildCheckpoints(tr, byId, quotes, stocks) {
  const out = [];
  for (const item of tr.items) {
    const row = byId[item.id];
    if (!row || row.error) continue;
    const name = trName(item, row);
    const dec = trDec(item.id);
    const price = trLivePrice(item.id, quotes, stocks, row);
    for (const [k, label] of MA_COLS) {
      const pos = row.ma[k];
      const weekly = k === 'ma20w';
      if (!pos || !pos.cross || pos.cross.ago > (weekly ? 1 : 2)) continue;
      const when = pos.cross.ago === 0 ? (weekly ? '이번 주' : '오늘') : `${pos.cross.ago}${weekly ? '주' : '일'} 전`;
      out.push({
        name, prio: weekly ? 3 : k === 'ma60' ? 2.5 : 2, tone: pos.cross.dir === 'up' ? 'up' : 'down',
        msg: `${when} ${label}선 ${pos.cross.dir === 'up' ? '위로 돌파' : '아래로 이탈'} (${label}선 ${fmtNum(pos.value, dec)})`,
      });
    }
    for (const l of tr.levels.filter(x => x.target === item.id)) {
      const st = levelStatus(l, price);
      if (!st || Math.abs(st.dist) > 2) continue;
      out.push({
        name, prio: Math.abs(st.dist) < 0.5 ? 4 : 3.5, tone: st.tone,
        msg: `${fmtNum(l.price, dec)} ${LEVEL_TYPES[l.type]}선 ${st.text} (${fmtPct(st.dist, 1)})${l.note ? ` · ${l.note}` : ''}`,
      });
    }
    // 주 초반(2거래일 이하)엔 이번 주 봉이 아직 의미가 없어 지난주 봉을 본다
    const wk = row.week && row.week.days <= 2 && row.prev_week ? row.prev_week : row.week;
    const wkName = wk === row.week ? '이번 주' : '지난주';
    if (wk && (wk.shape === 'upper_wick' || wk.shape === 'lower_wick')) {
      const pct = Math.round((wk.shape === 'upper_wick' ? wk.upper_wick : wk.lower_wick) * 100);
      out.push({
        name, prio: 1.5, tone: wk.shape === 'upper_wick' ? 'down' : 'up',
        msg: `${wkName} ${row.ohlc ? '' : '(종가 기준) '}${wk.shape === 'upper_wick' ? '윗꼬리' : '아랫꼬리'} ${pct}%${wk.shape === 'upper_wick' ? ' · 위에서 팔렸다' : ' · 아래에서 받쳤다'}`,
      });
    }
  }
  return out.sort((a, b) => b.prio - a.prio);
}

function TrackerBriefPanel({ colors }) {
  const { tr, sample, res, byId } = useTrackerData();
  const quotes = useLive(s => s.quotes);
  const stocks = useLive(s => s.stocks);
  const points = tMemo(() => buildCheckpoints(tr, byId, quotes, stocks), [tr, byId, quotes, stocks]);
  if (sample) return <TrkNeedServer />;
  if (res.loading && !res.data) return <ChartLoading height={180} />;
  if (!points.length) return <ChartEmpty height={160} text="최근 이평선 돌파·이탈이나 기준선 근접이 없어요" />;
  const color = t => (t === 'up' ? colors.up : t === 'down' ? colors.down : 'var(--gauge-mid)');
  return (
    <div className="signals">
      {points.slice(0, 12).map((p, i) => (
        <div key={i} className="signal-row trk-point">
          <span className="signal-dot" style={{ background: color(p.tone) }}></span>
          <span className="signal-label">{p.name}</span>
          <span className="signal-msg">{p.msg}</span>
        </div>
      ))}
    </div>
  );
}

// ─── 이평선 + 기준선 차트 ─────────────────────────────────────────────────────
const TRK_DAILY_RANGES = [['1m', '1달', 22], ['3m', '3달', 66], ['6m', '6달', 130], ['1y', '1년', 260]];
const TRK_WEEKLY_RANGES = [['6m', '6달', 26], ['1y', '1년', 52], ['all', '전체', 80]];
const TRK_MA_DAY = [
  { key: 'ma5', label: '5일', color: '#F59E0B', width: 1.35, dash: null },
  { key: 'ma20', label: '20일', color: '#E5484D', width: 2.0, dash: null },
  { key: 'ma60', label: '60일', color: '#10B981', width: 1.5, dash: null },
  { key: 'ma120', label: '120일', color: '#64748B', width: 1.35, dash: null },
  { key: 'ma20w', label: '20주', color: '#8B5CF6', width: 1.7, dash: '5 3' },
];
const TRK_MA_WEEK = [
  { key: 'ma20w', label: '20주', color: '#8B5CF6', width: 2.0, dash: null },
  { key: 'ma60w', label: '60주', color: '#10B981', width: 1.6, dash: null },
];
const TRK_LVL_COLOR = { support: '#16A34A', resistance: '#E5484D', pivot: '#64748B' };

function trkMaPath(view, key, x, y) {
  let d = '';
  let pen = false;
  for (let i = 0; i < view.length; i++) {
    const v = view[i][key];
    if (v == null || !Number.isFinite(v)) { pen = false; continue; }
    d += `${pen ? 'L' : 'M'} ${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
    pen = true;
  }
  return d;
}

function trkFmtAxisDate(d, long) {
  if (!d) return '';
  return long ? d.slice(2, 7).replace('-', '.') : d.slice(5).replace('-', '.');
}

function TrackerSvgChart({ id, view, levels, vp, effMode, activeMas, dec, height, tf, range, colors, hoverIdx, onHover }) {
  const [wrapRef, W] = useWidth();
  const n = view.length;
  const PAD = { t: 16, b: 26, l: 10, r: 76 };

  const layout = tMemo(() => {
    const prices = [];
    for (const r of view) {
      if (effMode === 'candle' && r.low != null && r.high != null) {
        prices.push(r.low, r.high);
      } else if (r.close != null) {
        prices.push(r.close);
      }
      for (const m of activeMas) {
        const v = r[m.key];
        if (v != null && Number.isFinite(v)) prices.push(v);
      }
    }
    const lo = Math.min(...prices), hi = Math.max(...prices);
    const baseSpan = (hi - lo) || Math.abs(hi) * 0.02 || 1;
    const shown = levels.filter(l => l.price >= lo - baseSpan * 0.45 && l.price <= hi + baseSpan * 0.45);
    const hidden = levels.filter(l => !shown.includes(l));
    let yLo = lo, yHi = hi;
    for (const l of shown) { yLo = Math.min(yLo, l.price); yHi = Math.max(yHi, l.price); }
    const pad = (yHi - yLo || baseSpan) * 0.08;
    yLo -= pad; yHi += pad;
    return { yLo, yHi, ySpan: (yHi - yLo) || 1, shown, hidden };
  }, [view, levels, effMode, activeMas]);

  const plotW = Math.max(10, W - PAD.l - PAD.r);
  const plotH = Math.max(10, height - PAD.t - PAD.b);
  const plotRight = W - PAD.r;
  const plotBottom = height - PAD.b;
  const x = i => PAD.l + (effMode === 'candle' ? ((i + 0.5) / n) * plotW : (i / (n - 1)) * plotW);
  const y = v => PAD.t + (1 - (v - layout.yLo) / layout.ySpan) * plotH;

  const pickIdx = clientX => {
    if (!wrapRef.current || W <= PAD.l + PAD.r) return;
    const rect = wrapRef.current.getBoundingClientRect();
    const rx = clientX - rect.left - PAD.l;
    const raw = effMode === 'candle' ? Math.floor((rx / plotW) * n) : Math.round((rx / plotW) * (n - 1));
    onHover(Math.max(0, Math.min(n - 1, raw)));
  };

  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => layout.yLo + layout.ySpan * f);
  const longDate = tf === 'week' || range === '1y';
  const xTickCount = Math.min(6, n);
  const xIdxs = Array.from({ length: xTickCount }, (_, k) => Math.round((k / Math.max(1, xTickCount - 1)) * (n - 1)));
  const last = view[n - 1], prev = view[n - 2] || last;
  const lastColor = last.close >= prev.close ? colors.up : colors.down;
  const lastY = Math.max(PAD.t + 9, Math.min(plotBottom - 9, y(last.close)));
  const gid = `trk-area-${String(id).replace(/[^a-zA-Z0-9_-]/g, '')}`;

  // 왼쪽 기준선 라벨 겹침 방지
  const levelBadges = [];
  if (W > 0 && layout.shown.length) {
    const sorted = layout.shown.map(l => ({ l, rawY: y(l.price) })).sort((a, b) => a.rawY - b.rawY);
    for (let i = 0; i < sorted.length; i++) {
      let py = Math.max(PAD.t + 10, Math.min(plotBottom - 10, sorted[i].rawY));
      if (i > 0 && py - levelBadges[i - 1].pillY < 18) py = levelBadges[i - 1].pillY + 18;
      levelBadges.push({ ...sorted[i], pillY: py });
    }
    for (let i = levelBadges.length - 1; i >= 0; i--) {
      const maxY = i === levelBadges.length - 1 ? plotBottom - 10 : levelBadges[i + 1].pillY - 18;
      if (levelBadges[i].pillY > maxY) levelBadges[i].pillY = Math.max(PAD.t + 10, maxY);
    }
  }

  const cw = Math.max(2, Math.min(11, (plotW / n) * 0.64));
  const maxVpW = Math.min(96, plotW * 0.16);
  const hv = hoverIdx != null ? view[hoverIdx] : null;
  const hvY = hv ? Math.max(PAD.t + 9, Math.min(plotBottom - 9, y(hv.close))) : 0;

  return (
    <div ref={wrapRef} className="trk-svg-wrap" style={{ height }}
         onMouseMove={e => pickIdx(e.clientX)} onMouseLeave={() => onHover(null)}
         onTouchMove={e => e.touches[0] && pickIdx(e.touches[0].clientX)} onTouchEnd={() => onHover(null)}>
      {W > 0 && (
        <svg width={W} height={height} style={{ display: 'block' }}>
          <defs>
            <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--text)" stopOpacity="0.1" />
              <stop offset="100%" stopColor="var(--text)" stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* 가로 그리드 + 우측 Y축 눈금 */}
          {ticks.map((tv, i) => (
            <g key={i}>
              <line x1={PAD.l} x2={plotRight} y1={y(tv)} y2={y(tv)} stroke="var(--line)" strokeDasharray="3 3" />
              <text x={plotRight + 6} y={y(tv) + 3.5} fontSize="10.5" fill="var(--text-3)">{fmtNum(tv, dec)}</text>
            </g>
          ))}

          {/* 우측 매물대 히스토그램 (차트 배경을 가리지 않게 오른쪽 16%에만 배치) */}
          {vp && vp.bins.map((b, i) => {
            if (b.hi < layout.yLo || b.lo > layout.yHi) return null;
            const yTop = Math.max(PAD.t, y(b.hi)), yBot = Math.min(plotBottom, y(b.lo));
            const bh = Math.max(1.5, yBot - yTop - 1);
            const bw = Math.max(2, b.share * maxVpW);
            const isPoc = b === vp.poc;
            return (
              <g key={i}>
                <rect x={plotRight - bw} y={yTop} width={bw} height={bh} rx="1.5"
                      fill={isPoc ? '#7A5AE0' : 'var(--text-3)'}
                      opacity={isPoc ? 0.28 : 0.09 + 0.13 * b.share} />
                {isPoc && (() => {
                  const midY = y((b.lo + b.hi) / 2);
                  return (
                    <>
                      <line x1={PAD.l} x2={plotRight} y1={midY} y2={midY} stroke="#7A5AE0" strokeOpacity="0.45" strokeDasharray="2 3" />
                      {midY >= PAD.t + 12 && midY <= plotBottom - 6 && (
                        <text x={plotRight - 4} y={midY - 4} textAnchor="end" fontSize="10" fontWeight="700" fill="#7A5AE0">
                          매물대 최다 · {b.pct}%
                        </text>
                      )}
                    </>
                  );
                })()}
              </g>
            );
          })}

          {/* 사용자 지지·저항 기준선 */}
          {levelBadges.map(({ l, rawY, pillY }) => {
            const c = TRK_LVL_COLOR[l.type] || '#64748B';
            const note = l.note ? ` · ${l.note.slice(0, 14)}${l.note.length > 14 ? '…' : ''}` : '';
            const txt = `${LEVEL_TYPES[l.type]} ${fmtNum(l.price, dec)}${note}`;
            const pw = Math.min(plotW * 0.72, txt.length * 6.4 + 14);
            return (
              <g key={l.id}>
                <line x1={PAD.l} x2={plotRight} y1={rawY} y2={rawY} stroke={c} strokeWidth="1.2" strokeDasharray="4 3" opacity="0.85" />
                <rect x={PAD.l + 2} y={pillY - 9} width={pw} height="17" rx="4" fill={c} opacity="0.92" />
                <text x={PAD.l + 7} y={pillY + 3} fontSize="10" fontWeight="700" fill="#fff">{txt}</text>
              </g>
            );
          })}

          {/* 호버 컬럼 하이라이트 */}
          {hv && (
            <rect x={x(hoverIdx) - Math.max(cw, 6) / 2} y={PAD.t} width={Math.max(cw, 6)} height={plotH} fill="var(--text)" opacity="0.05" />
          )}

          {/* 가격: OHLC 캔들 또는 대비감 있는 종가 라인 */}
          {effMode === 'candle' ? view.map((r, i) => {
            const cx = x(i);
            const up = r.close >= r.open;
            const c = up ? colors.up : colors.down;
            const yTop = y(Math.max(r.open, r.close));
            const yBot = y(Math.min(r.open, r.close));
            const bh = Math.max(1.2, yBot - yTop);
            return (
              <g key={r.date} opacity={hoverIdx == null || hoverIdx === i ? 1 : 0.72}>
                <line x1={cx} x2={cx} y1={y(r.high)} y2={y(r.low)} stroke={c} strokeWidth="1.1" />
                <rect x={cx - cw / 2} y={yTop} width={cw} height={bh} rx="0.8" fill={c} />
              </g>
            );
          }) : (() => {
            const lp = trkMaPath(view, 'close', x, y);
            return (
              <>
                <path d={`${lp} L ${x(n - 1).toFixed(1)} ${plotBottom} L ${x(0).toFixed(1)} ${plotBottom} Z`} fill={`url(#${gid})`} />
                <path d={lp} fill="none" stroke="var(--text)" strokeWidth="2.3" strokeLinejoin="round" strokeLinecap="round" />
              </>
            );
          })()}

          {/* 활성화된 이동평균선 */}
          {activeMas.map(m => {
            const d = trkMaPath(view, m.key, x, y);
            return d ? (
              <path key={m.key} d={d} fill="none" stroke={m.color} strokeWidth={m.width}
                    strokeDasharray={m.dash || undefined} strokeLinejoin="round" strokeLinecap="round" />
            ) : null;
          })}

          {/* 현재가 기준선 + 우측 축 가격 배지 */}
          <line x1={PAD.l} x2={plotRight} y1={y(last.close)} y2={y(last.close)} stroke={lastColor} strokeWidth="1" strokeDasharray="2 2" opacity="0.55" />
          <rect x={plotRight + 4} y={lastY - 9} width={PAD.r - 8} height="18" rx="4" fill={lastColor} />
          <text x={plotRight + PAD.r / 2} y={lastY + 3.5} textAnchor="middle" fontSize="10.5" fontWeight="700" fill="#fff">
            {fmtNum(last.close, dec)}
          </text>

          {/* 하단 X축 날짜 눈금 */}
          {xIdxs.map((idx, k) => (
            <text key={k} x={x(idx)} y={height - 7}
                  textAnchor={k === 0 ? 'start' : k === xIdxs.length - 1 ? 'end' : 'middle'}
                  fontSize="10.5" fill="var(--text-3)">
              {trkFmtAxisDate(view[idx].date, longDate)}
            </text>
          ))}

          {/* 크로스헤어 + 우측/하단 포인터 배지 */}
          {hv && (
            <g pointerEvents="none">
              <line x1={x(hoverIdx)} x2={x(hoverIdx)} y1={PAD.t} y2={plotBottom} stroke="var(--text-3)" strokeDasharray="3 3" opacity="0.7" />
              <line x1={PAD.l} x2={plotRight} y1={y(hv.close)} y2={y(hv.close)} stroke="var(--text-3)" strokeDasharray="3 3" opacity="0.5" />
              {effMode === 'line' && (
                <circle cx={x(hoverIdx)} cy={y(hv.close)} r="4" fill="var(--text)" stroke="var(--card)" strokeWidth="2" />
              )}
              <rect x={plotRight + 4} y={hvY - 9} width={PAD.r - 8} height="18" rx="4" fill="var(--text)" />
              <text x={plotRight + PAD.r / 2} y={hvY + 3.5} textAnchor="middle" fontSize="10.5" fontWeight="700" fill="var(--card)">
                {fmtNum(hv.close, dec)}
              </text>
              {(() => {
                const bx = Math.max(PAD.l + 32, Math.min(plotRight - 32, x(hoverIdx)));
                return (
                  <g>
                    <rect x={bx - 32} y={plotBottom + 3} width="64" height="17" rx="4" fill="var(--text)" />
                    <text x={bx} y={plotBottom + 14.5} textAnchor="middle" fontSize="10" fontWeight="700" fill="var(--card)">
                      {hv.date.slice(2).replace(/-/g, '.')}
                    </text>
                  </g>
                );
              })()}
            </g>
          )}
        </svg>
      )}
    </div>
  );
}

function TrackerChartPanel({ compact, colors }) {
  const { tr, sample, res, byId } = useTrackerData();
  const [tf, setTf] = tState('day');
  const [range, setRange] = tState('3m');
  const [chartMode, setChartMode] = tState('candle');
  const [showVp, setShowVp] = tState(true);
  const [maOn, setMaOn] = tState({ ma5: true, ma20: true, ma60: true, ma120: false, ma20w: true, ma60w: true });
  const [hoverIdx, setHoverIdx] = tState(null);

  const id = tr.items.some(i => i.id === tr.selected) ? tr.selected : tr.items[0] && tr.items[0].id;
  const row = byId[id];
  const height = compact ? 330 : 410;
  const levels = tMemo(() => tr.levels.filter(l => l.target === id), [tr.levels, id]);

  tEffect(() => { setHoverIdx(null); }, [id, tf, range]);

  const canWeekly = !!(row && row.weekly_series && row.weekly_series.length >= 2);
  const effTf = tf === 'week' && canWeekly ? 'week' : 'day';
  const rangeList = effTf === 'week' ? TRK_WEEKLY_RANGES : TRK_DAILY_RANGES;
  const effRange = rangeList.some(r => r[0] === range) ? range : (effTf === 'week' ? 'all' : '3m');
  const hasOhlc = effTf === 'week' ? canWeekly : !!(row && row.ohlc);
  const effMode = chartMode === 'candle' && hasOhlc ? 'candle' : 'line';

  const view = tMemo(() => {
    const src = effTf === 'week' ? (row && row.weekly_series) : (row && row.series);
    if (!src || !src.length) return null;
    const count = (rangeList.find(r => r[0] === effRange) || rangeList[1])[2];
    return src.slice(-count);
  }, [row, effTf, effRange]);

  const prof = effTf === 'day' && row && row.profile ? (row.profile[effRange] || (effRange === '1y' ? row.profile['6m'] : null)) : null;
  const vp = showVp && prof ? prof : null;
  const maDefs = effTf === 'week' ? TRK_MA_WEEK : TRK_MA_DAY;
  const activeMas = tMemo(() => maDefs.filter(m => maOn[m.key]), [maDefs, maOn]);

  const switchTf = nextTf => {
    setTf(nextTf);
    const list = nextTf === 'week' ? TRK_WEEKLY_RANGES : TRK_DAILY_RANGES;
    if (!list.some(r => r[0] === range)) setRange(nextTf === 'week' ? 'all' : '3m');
  };
  const toggleMa = key => setMaOn(prev => ({ ...prev, [key]: !prev[key] }));

  if (sample) return <TrkNeedServer height={height} />;
  const dec = trDec(id || '');
  const isRate = trIsRate(row);

  const tools = (
    <div className="dl-chart-tools trk-tools">
      <select className="trk-select" value={id || ''} onChange={e => TrackerStore.set(s => ({ ...s, selected: e.target.value }))}>
        {tr.items.map(i => <option key={i.id} value={i.id}>{trName(i, byId[i.id])}</option>)}
      </select>
      <div className="mini-seg">
        <button className={effTf === 'day' ? 'active' : ''} onClick={() => switchTf('day')}>일봉</button>
        <button className={effTf === 'week' ? 'active' : ''} disabled={!canWeekly} onClick={() => switchTf('week')}>주봉</button>
      </div>
      <div className="mini-seg">
        {rangeList.map(([k, label]) => (
          <button key={k} className={effRange === k ? 'active' : ''} onClick={() => setRange(k)}>{label}</button>
        ))}
      </div>
      <div className="mini-seg">
        <button className={effMode === 'candle' ? 'active' : ''} disabled={!hasOhlc}
          title={hasOhlc ? '시가·고가·저가·종가 캔들' : 'OHLC 데이터가 없는 지표는 라인만 지원해요'}
          onClick={() => setChartMode('candle')}>캔들</button>
        <button className={effMode === 'line' ? 'active' : ''} onClick={() => setChartMode('line')}>라인</button>
      </div>
      <div className="mini-seg">
        <button className={showVp && prof ? 'active' : ''} disabled={!prof} onClick={() => setShowVp(v => !v)}
          title={prof ? '우측 가격대별 거래량 분포' : '일봉 거래량이 있는 종목·지수에서만 표시돼요'}>매물대</button>
      </div>
    </div>
  );

  if (!view || view.length < 2) {
    return <div>{tools}{res.loading ? <ChartLoading height={height} /> : <ChartEmpty height={height} text={row && row.error ? row.error : '데이터 없음'} />}</div>;
  }

  const activeIdx = hoverIdx != null && hoverIdx < view.length ? hoverIdx : view.length - 1;
  const bar = view[activeIdx];
  const prevBar = view[Math.max(0, activeIdx - 1)];
  const chgDiff = bar && prevBar && activeIdx > 0 ? bar.close - prevBar.close : null;
  const chgPct = chgDiff != null && prevBar.close ? (chgDiff / Math.abs(prevBar.close)) * 100 : null;
  const up = chgDiff != null ? chgDiff >= 0 : true;

  // 범위 밖 기준선 요약 (배지 툴팁용)
  const priceVals = view.flatMap(r => (effMode === 'candle' && r.low != null && r.high != null ? [r.low, r.high] : [r.close]));
  const pLo = Math.min(...priceVals), pHi = Math.max(...priceVals), pPad = (pHi - pLo || Math.abs(pHi) * 0.02 || 1) * 0.45;
  const hiddenLevels = levels.filter(l => l.price < pLo - pPad || l.price > pHi + pPad);

  return (
    <div>
      {tools}
      <div className="trk-readout">
        <span className="trk-ro-date">{bar.date.replace(/-/g, '.')}{effTf === 'week' ? ' 주' : ''}</span>
        <b className="trk-ro-close">{fmtNum(bar.close, dec)}</b>
        {chgDiff != null && (
          <span className="trk-ro-chg" style={{ color: chgDiff === 0 ? 'var(--text-3)' : up ? colors.up : colors.down }}>
            {isRate
              ? `${chgDiff >= 0 ? '+' : ''}${Math.round(chgDiff * 100)}bp`
              : `${chgDiff >= 0 ? '▲' : '▼'} ${fmtNum(Math.abs(chgDiff), dec)} (${fmtPct(chgPct)})`}
          </span>
        )}
        {hasOhlc && bar.open != null && (
          <span className="trk-ro-ohlc">
            시 {fmtNum(bar.open, dec)} · 고 {fmtNum(bar.high, dec)} · 저 {fmtNum(bar.low, dec)} · 종 {fmtNum(bar.close, dec)}
          </span>
        )}
        {hiddenLevels.length > 0 && (
          <span className="trk-ro-hidden" title={hiddenLevels.map(l => `${LEVEL_TYPES[l.type]} ${fmtNum(l.price, dec)}`).join(', ')}>
            범위 밖 기준선 {hiddenLevels.length}개
          </span>
        )}
      </div>
      <div className="trk-ma-pills">
        {maDefs.map(m => {
          const val = bar[m.key];
          const gap = val != null && bar.close != null
            ? (isRate ? `${bar.close - val >= 0 ? '+' : ''}${Math.round((bar.close - val) * 100)}bp`
              : fmtPct(((bar.close - val) / Math.abs(val || 1)) * 100, 1))
            : null;
          const on = !!maOn[m.key];
          return (
            <button key={m.key} type="button" className={`trk-ma-pill ${on ? '' : 'off'}`} onClick={() => toggleMa(m.key)}
                    title={on ? `${m.label}선 숨기기` : `${m.label}선 표시`}>
              <span className={`trk-ma-swatch ${m.dash ? 'dashed' : ''}`} style={{ borderColor: m.color }}></span>
              <span>{m.label}</span>
              {val != null && <b>{fmtNum(val, dec)}</b>}
              {gap != null && <small style={{ color: bar.close >= val ? colors.up : colors.down }}>{gap}</small>}
            </button>
          );
        })}
      </div>
      <TrackerSvgChart
        id={id} view={view} levels={levels} vp={vp} effMode={effMode} activeMas={activeMas}
        dec={dec} height={height} tf={effTf} range={effRange} colors={colors}
        hoverIdx={hoverIdx} onHover={setHoverIdx}
      />
    </div>
  );
}

// ─── 지지·저항 기준선 + 추적 대상 관리 ────────────────────────────────────────
function TrackerLevelsPanel({ colors }) {
  const { tr, byId, sample } = useTrackerData();
  const quotes = useLive(s => s.quotes);
  const stocks = useLive(s => s.stocks);
  const [form, setForm] = tState({ target: '', price: '', type: 'support', note: '' });
  const [q, setQ] = tState('');
  const [results, setResults] = tState([]);
  const target = tr.items.some(i => i.id === form.target) ? form.target : tr.selected || (tr.items[0] && tr.items[0].id) || '';
  const addable = [
    ...INDICATORS.filter(i => !i.kind && !i.noHistory),
    ...Object.entries(TRK_EXTRA).map(([id, x]) => ({ id, name: `${x.name} (일봉)` })),
  ].filter(i => !tr.items.some(x => x.id === i.id));

  tEffect(() => {
    const term = q.trim();
    if (!term || sample) { setResults([]); return; }
    let alive = true;
    const timer = setTimeout(() => {
      fetchJSON(`/api/stocks/search?q=${encodeURIComponent(term)}`).then(r => alive && setResults(r.slice(0, 6))).catch(() => alive && setResults([]));
    }, 250);
    return () => { alive = false; clearTimeout(timer); };
  }, [q, sample]);

  const addLevel = () => {
    const price = parseFloat(String(form.price).replace(/,/g, ''));
    if (!target || !Number.isFinite(price)) return;
    TrackerStore.set(s => ({ ...s, levels: [...s.levels, { id: `lv${Date.now()}`, target, price, type: form.type, note: form.note.trim(), alert: true }] }));
    setForm({ ...form, target, price: '', note: '' });
  };
  const patchLevel = (lid, patch) => TrackerStore.set(s => ({ ...s, levels: s.levels.map(l => (l.id === lid ? { ...l, ...patch } : l)) }));
  const removeLevel = lid => TrackerStore.set(s => ({ ...s, levels: s.levels.filter(l => l.id !== lid) }));
  const addItem = it => {
    if (!it || tr.items.some(x => x.id === it.id) || tr.items.length >= 40) return;
    TrackerStore.set(s => ({ ...s, items: [...s.items, it] }));
    setQ(''); setResults([]);
  };
  const [openPreset, setOpenPreset] = tState(false);
  const presetName = id => trName({ id, name: id === '005930' ? '삼성전자' : id === '000660' ? 'SK하이닉스' : undefined }, byId[id]);
  const addMany = ids => TrackerStore.set(s => {
    const have = new Set(s.items.map(i => i.id));
    const next = [...s.items];
    for (const id of ids) if (!have.has(id) && next.length < 40) { next.push(id === '005930' ? { id, name: '삼성전자' } : id === '000660' ? { id, name: 'SK하이닉스' } : { id }); have.add(id); }
    return { ...s, items: next };
  });
  const removeItem = id => TrackerStore.set(s => ({ ...s, items: s.items.filter(x => x.id !== id), levels: s.levels.filter(l => l.target !== id) }));
  const itemName = id => trName(tr.items.find(i => i.id === id), byId[id]);

  return (
    <div className="trk-levels">
      <div className="trk-form">
        <select value={target} onChange={e => setForm({ ...form, target: e.target.value })}>
          {tr.items.map(i => <option key={i.id} value={i.id}>{itemName(i.id)}</option>)}
        </select>
        <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}>
          {Object.entries(LEVEL_TYPES).map(([k, v]) => <option key={k} value={k}>{v}선</option>)}
        </select>
        <input type="text" inputMode="decimal" placeholder="가격" value={form.price} onChange={e => setForm({ ...form, price: e.target.value })} onKeyDown={e => e.key === 'Enter' && addLevel()} />
        <input type="text" placeholder="메모 (선택)" value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} onKeyDown={e => e.key === 'Enter' && addLevel()} />
        <button className="primary-btn" onClick={addLevel}>추가</button>
      </div>

      <div className="trk-level-list">
        {!tr.levels.length && <p className="trk-muted">기준선이 없어요. 지지·저항 가격을 넣으면 넘나들 때 알려 드려요.</p>}
        {tr.items.flatMap(item => tr.levels.filter(l => l.target === item.id).sort((a, b) => b.price - a.price).map(l => {
          const st = levelStatus(l, trLivePrice(item.id, quotes, stocks, byId[item.id]));
          const dec = trDec(item.id);
          return (
            <div key={l.id} className="trk-level">
              <span className="trk-level-name">{itemName(item.id)}</span>
              <span className={`trk-tag type-${l.type}`}>{LEVEL_TYPES[l.type]}</span>
              <b className="trk-level-price">{fmtNum(l.price, dec)}</b>
              <span className="trk-level-st" style={{ color: st && st.tone === 'up' ? colors.up : st && st.tone === 'down' ? colors.down : 'var(--text-2)' }}>
                {st ? `${st.text} ${fmtPct(st.dist, 1)}` : '–'}
              </span>
              <span className="trk-level-note" title={l.note}>{l.note}</span>
              <button className={`icon-btn trk-bell ${l.alert ? 'on' : ''}`} title={l.alert ? '넘나들면 알림 (끄기)' : '알림 꺼짐 (켜기)'} onClick={() => patchLevel(l.id, { alert: !l.alert })}>
                <svg width="13" height="13" viewBox="0 0 16 16"><path d="M8 2.2a4 4 0 0 0-4 4v2.6L2.8 11h10.4L12 8.8V6.2a4 4 0 0 0-4-4Z M6.4 12.6a1.7 1.7 0 0 0 3.2 0" fill={l.alert ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"></path></svg>
              </button>
              <button className="icon-btn trk-x" title="기준선 삭제" onClick={() => removeLevel(l.id)}>
                <svg width="10" height="10" viewBox="0 0 12 12"><path d="M2 2 L10 10 M10 2 L2 10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"></path></svg>
              </button>
            </div>
          );
        }))}
      </div>

      <div className="trk-items">
        <div className="trk-subhead">추적 대상 <span className="trk-muted">{tr.items.length}/40</span>
          <button className="text-btn" onClick={() => { if (confirm('추적 대상과 기준선을 영상 기본값으로 되돌릴까요?')) TrackerStore.reset(); }}>기본값으로</button>
        </div>
        <div className="trk-chips">
          {tr.items.map(i => (
            <span key={i.id} className="trk-chip">{itemName(i.id)}
              <button title="추적 대상에서 빼기 (기준선도 함께 삭제)" onClick={() => removeItem(i.id)}>×</button>
            </span>
          ))}
        </div>
        <div className="trk-presets">
          <button className="text-btn" onClick={() => setOpenPreset(v => !v)}>{openPreset ? '▾' : '▸'} 참고용 지표 모음 (사람들이 주로 보는 지표)</button>
          {openPreset && TRACKER_PRESETS.map(g => {
            const missing = g.ids.filter(id => !tr.items.some(x => x.id === id));
            return (
              <div key={g.key} className="trk-preset">
                <div className="trk-preset-head">
                  <b>{g.label}</b><span className="trk-muted">{g.note}</span>
                  <button className="text-btn" disabled={!missing.length} onClick={() => addMany(g.ids)}>{missing.length ? `모두 추가 (${missing.length})` : '모두 추가됨'}</button>
                </div>
                <div className="trk-chips">
                  {g.ids.map(id => {
                    const on = tr.items.some(x => x.id === id);
                    return <button key={id} className={`trk-chip trk-chip-pick ${on ? 'on' : ''}`} disabled={on} onClick={() => addMany([id])}>{on ? '✓ ' : '+ '}{presetName(id)}</button>;
                  })}
                </div>
              </div>
            );
          })}
        </div>
        <div className="trk-add">
          <select value="" onChange={e => e.target.value && addItem({ id: e.target.value })}>
            <option value="">+ 지표 추가</option>
            {addable.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
          <div className="watch-search">
            <input type="text" placeholder={sample ? '서버 연결 시 종목 검색' : '+ 종목 검색 (예: 삼성전자)'} value={q} disabled={sample}
                   onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && results[0]) addItem({ id: results[0].code, name: results[0].name }); }} />
            {results.length > 0 && (
              <div className="watch-results">
                {results.map(r => (
                  <button key={r.code} className="watch-result" onClick={() => addItem({ id: r.code, name: r.name })}>
                    <span>{r.name}</span><span className="watch-code">{r.code} · {r.market}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── 기준선 돌파/이탈 알림 (App 에서 항상 실행) ───────────────────────────────
// 실시간 시세가 기준선을 '넘는 순간'에만 알린다. 첫 값은 기준 상태로만 기록
function useTrackerAlerts() {
  const tr = useTracker();
  const quotes = useLive(s => s.quotes);
  const stocks = useLive(s => s.stocks);
  const sides = tRef(new Map());
  tEffect(() => {
    for (const l of tr.levels) {
      if (!l.alert) { sides.current.delete(l.id); continue; }
      const q = quotes[l.target] || stocks[l.target];
      if (!q || q.price == null || q.stale) continue;
      const above = q.price >= l.price;
      const was = sides.current.get(l.id);
      sides.current.set(l.id, above);
      if (was == null || was === above) continue;
      const item = tr.items.find(i => i.id === l.target);
      const name = trName(item || { id: l.target }, null);
      const dec = trDec(l.target);
      const title = `${name} ${fmtNum(l.price, dec)} ${LEVEL_TYPES[l.type]}선 ${above ? '상향 돌파' : '하향 이탈'}`;
      const body = `현재 ${fmtNum(q.price, dec)}${l.note ? ` · ${l.note}` : ''}`;
      toast({ title, body });
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification(title, { body, tag: l.id });
    }
  }, [quotes, stocks, tr.levels]);
}

// 추적 대상 중 종목코드 (실시간 시세를 받으려고 관심종목 구독에 합친다)
const trackerStockCodes = tr => tr.items.map(i => i.id).filter(id => TRK_STOCK.test(id));

window.TrackerPanels = {
  tracker: TrackerBoardPanel,
  'tracker-brief': TrackerBriefPanel,
  'tracker-chart': TrackerChartPanel,
  'tracker-levels': TrackerLevelsPanel,
};
Object.assign(window, { TrackerStore, useTracker, useTrackerAlerts, trackerStockCodes, levelStatus, buildCheckpoints });
