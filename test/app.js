// スタッフポータル LIFF ページ
// - 2026-12-18 一般公開: LINEログイン・LINE連携・スタッフIDは不要（本人の情報は送らない・受け取らない）。応募はシフナビで本人確認する。
// - エリアは初回に選び、この端末（localStorage）に保存する。全員がいつでも切り替えられる（?area= でも指定可）。
// - 取得: Supabase の公開用データ（sp_pub_read・選んだエリアの全タブ分を1回で）→ 無い・古い・失敗のときだけ GAS（op:'pub'）。
//   公開停止（off）のときは GAS へも行かない。表示してよいデータはサーバー（GAS の公開用データの作成処理）が決める。文字は textContent で入れる。
// - 取得済みデータは「元データの読み取りから60秒」以内だけ再利用（サーバーが返す age＝元データの古さを差し引く。エリア・ページ・月ごとに別）。
// - 催事情報は一覧と募集状況を同時に要求し、最初のタブを描いた後に他のタブを先読みする（タブ切替で待たない）。
// - 古い通信結果は捨てる（表示中のページ・エリア・月の要求と一致したものだけ描画）。
(function () {
  'use strict';
  var C = window.SP_CONFIG || {};
  var PAGES = { events: '催事情報', recruit: 'お仕事を探す', notices: 'お知らせ' };
  var WD = ['日', '月', '火', '水', '木', '金', '土'];
  var FRESH_MS = 58000;   // 元データの読み取りから（60秒−通信の余裕2秒）
  // 2026-12-18 Supabase の公開データは、サーバーが鮮度の上限（sp_pub_read: 催事・催事詳細600秒／それ以外150秒）を超えたものを返さない。画面でもその上限まで使う（60秒で捨てて GAS へ行かない）
  var SB_LIM_EV = 598000, SB_LIM = 148000;
  var AREA_KEY = 'sp_area', OFF_MSG = '現在、情報の公開を停止しています。';
  var CATS = [
    { k: 'saiji', name: '催事スタッフ募集', desc: '催事・長期催事の募集情報です。', f: function (it) { return !it.jous; } },
    { k: 'jousetsu', name: '常設スタッフ募集', desc: '常設スタッフ向けの募集情報です。催事専任スタッフは応募対象外です。', f: function (it) { return it.jous; } },
    { k: 'support', name: '催事スタッフ常設応援募集', desc: '催事スタッフも応募できる常設店舗の応援募集です。', f: function (it) { return it.support; } }
  ];
  var S = { nid: '', me: null, sbFly: {}, sbMemo: null, liffOk: false, page: 'events', area: '', areaName: '', month: '', want: '', cache: {}, pending: {},
    evTab: 'events', f: {}, fOpen: false, rcView: 'store', rcCat: 'saiji', rcLimit: 20, openN: {}, openD: {}, openJ: {}, jf: {}, jMode: 'store' };

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function add(p) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) p.appendChild(arguments[i]); return p; }
  function view() { var v = $('view'); v.textContent = ''; return v; }
  function msg(text, ng, sub, retry) {
    var v = view(), c = el('div', 'card');
    add(c, el('p', ng ? 'ng' : '', text)); if (sub) add(c, el('p', 'muted', sub));
    if (retry) { var b = el('button', 'sub', '再読み込み'); b.onclick = retry; add(c, b); }
    add(v, c);
  }
  function loading(text) { var v = view(), c = el('div', 'card loading'); add(c, el('span', 'spin'), el('span', '', text || '読み込み中…')); add(v, c); }
  /** URL の値。LIFF の転送で ?liff.state=… に入っているときも読む（liff.init を待たずに表示を始める）。 */
  function param(name) {
    var q = new URLSearchParams(location.search), v = q.get(name), ls = q.get('liff.state');
    if (v == null && ls) { var i = ls.indexOf('?'); if (i >= 0) v = new URLSearchParams(ls.slice(i)).get(name); }
    return v || '';
  }
  function pageOf() { var p = param('p'); return Object.prototype.hasOwnProperty.call(PAGES, p) ? p : 'events'; }
  function nidOf() { var x = param('id'); return /^[A-Za-z0-9_\-]{1,60}$/.test(x) ? x : ''; }   // LINEの「詳細を見る」で開くお知らせID
  function areaOk(a) { return /^[A-Z0-9_]{1,20}$/.test(a || ''); }
  function stored(k) { try { return (window.localStorage && localStorage.getItem(k)) || ''; } catch (e) { return ''; } }
  function store(k, v) { try { if (!window.localStorage) return; if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (e) { /* 保存できない端末は毎回選ぶ */ } }
  /** 外部ページを開く（LINE内は liff.openWindow・それ以外は新しいタブ）。 */
  function openUrl(url, external) {
    try { if (S.liffOk && liff.isInClient && liff.isInClient()) { liff.openWindow({ url: url, external: !!external }); return; } } catch (e) { /* 下で開く */ }
    if (window.open) window.open(url, '_blank', 'noopener');
  }

  function ymdText(s) {   // 'YYYY-MM-DD' → 'M/D(曜)'
    var p = String(s).split('-').map(Number);
    if (p.length !== 3 || !p[0]) return String(s || '');
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    return p[1] + '/' + p[2] + '(' + WD[d.getUTCDay()] + ')';
  }
  function dayText(month, d) { var p = month.split('-'); return ymdText(p[0] + '-' + p[1] + '-' + ('0' + d).slice(-2)); }
  function monthText(m) { return m ? Number(m.slice(0, 4)) + '年' + Number(m.slice(5, 7)) + '月' : ''; }

  /* ---------- 通信（キャッシュ・古い応答の破棄） ---------- */
  function keyOf(op, page, area, month) { return [op, page, area || '', page === 'recruit' ? (month || '') : '', page === 'notices' ? S.nid : ''].join('|'); }
  function fresh(k) { var x = S.cache[k]; return x && Date.now() < x.exp ? x.d : null; }
  function keep(k, d) { var age = Math.max(0, Number(d && d.age) || 0); S.cache[k] = { d: d, exp: Date.now() + (Number(d && d.lim) || FRESH_MS) - age }; }
  /** GAS（Supabase に無い・古いときだけ）。本文は ページ・エリア・月だけ（本人の情報・トークンは送らない）。 */
  function post(page, k, done) {
    if (S.pending[k]) { S.pending[k].push(done); return; }   // 同じ要求を重ねない
    S.pending[k] = [done];
    var fin = function (d, ng) { var cbs = S.pending[k] || []; delete S.pending[k]; cbs.forEach(function (f) { f(d, ng); }); };
    fetch(C.API_URL, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // 単純リクエスト（事前確認なし）
      body: JSON.stringify({ op: 'pub', page: page, area: S.area, month: page === 'recruit' ? S.month : '' }),
      credentials: 'omit', cache: 'no-store'
    }).then(function (r) { return r.json(); }).then(function (d) {
      if (d && d.ok) { if (page === 'notices' && d.area) d.data = noticeView(d.data, d.area.id, S.nid); keep(k, d); fin(d); return; }
      fin(d, true);
    }).catch(function () { fin(null, true); });
  }

  /* ---------- Supabase（公開用データ） ---------- */
  function sbOn() { return !!(C.SB_URL && C.SB_KEY); }
  /** 選んだエリアの公開データ（全タブ分＋全エリア共通の meta・お知らせ）を1回で。同時の要求は1回にまとめ、5秒以内の結果は使い回す。 */
  function sbBundle(area, done) {
    var m = S.sbMemo;
    if (m && m.area === area && Date.now() - m.at < 5000) { done(m.j); return; }
    if (S.sbFly[area]) { S.sbFly[area].push(done); return; }
    S.sbFly[area] = [done];
    var fin = function (j) { var cbs = S.sbFly[area] || []; delete S.sbFly[area]; if (j && j.s === 'ok') S.sbMemo = { area: area, at: Date.now(), j: j }; cbs.forEach(function (f) { f(j); }); };
    fetch(C.SB_URL + '/rest/v1/rpc/sp_pub_read', { method: 'POST', headers: { apikey: C.SB_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_area: area || '_' }), cache: 'no-store', credentials: 'omit'
    }).then(function (r) { return r.ok ? r.json() : null; }).then(fin).catch(function () { fin(null); });
  }
  /** 純関数: 全エリア分の公開お知らせ → 1エリア分（items）＋LINEの「詳細を見る」で指定されたお知らせ（focus／focusMissing）。 */
  function noticeView(all, area, nid) {
    if (!all || all.closed || all.error || !all.items) return all || {};
    var out = { items: all.items.filter(function (n) { return (n.areas || []).indexOf(area) >= 0; }) };
    if (nid) { var f = all.items.filter(function (n) { return n.id === nid; })[0]; if (f) out.focus = f; else out.focusMissing = true; }
    return out;
  }
  /**
   * 純関数: 催事の後追い（evextra・10分）に募集状況（evstat・2分）を重ねる。募集状況（extra・hope・apply）と応募先・引き継ぎ・欠け（partial）は evstat を正とし、
   * 詳細（シフト時間・注意事項・d）は evextra のまま。evstat に無い項目は募集状況なし（apply 空）。どちらかが準備中・失敗ならそれをそのまま返す。
   */
  function withStat(ex, st) {
    if (!ex || !st || ex.closed || ex.error || !ex.map) return ex;
    if (st.closed || st.error || !st.map) return st;
    var map = {};
    Object.keys(ex.map).forEach(function (id) {
      var a = ex.map[id] || {}, b = st.map[id] || { extra: false, hope: false, apply: [] }, o = {};
      Object.keys(a).forEach(function (k) { o[k] = a[k]; });
      o.extra = !!b.extra; o.hope = !!b.hope; o.apply = b.apply || [];
      map[id] = o;
    });
    return { map: map, applyUrl: st.applyUrl, handoff: st.handoff, partial: !!st.partial, pm: st.pm };
  }
  /** 純関数: sp_pub_read の行 → {meta, bad, map:{キャッシュキー: 応答}}（応答は GAS と同じ形・描画処理をそのまま使う）。 */
  function rowsToResp(rows, area, nid) {
    var by = {}, out = {};
    (rows || []).forEach(function (r) { by[r.area + '|' + r.kind] = r; });
    var mr = by['_|meta'];
    if (!mr || !mr.body || !mr.body.areas) return { meta: null, map: out };
    var a = mr.body.areas.filter(function (x) { return x.id === area; })[0];
    if (!a) return { meta: mr.body, bad: true, map: out };
    var me = { role: 'pub', areas: mr.body.areas.map(function (x) { return { id: x.id, name: x.name }; }) }, ar = { id: a.id, name: a.name };
    var resp = function (page, data, age, lim) { return { ok: true, me: me, area: ar, page: page, data: data, age: Number(age) || 0, lim: lim || SB_LIM }; };
    var ev = by[area + '|events'], ex = by[area + '|evextra'], nt = by['_|notices'];
    if (ev) out[keyOf('page', 'events', area, '')] = resp('events', ev.body, ev.age, SB_LIM_EV);
    // 2026-12-18 催事情報の募集状況・応募導線は evstat（募集と同じ2分）で上書きする。evstat が無い・古い（返ってこない）ときは使わない（GAS から最新を取る）
    var es = by[area + '|evstat'];
    // 使える残り時間は 詳細（600秒−evextra の古さ）と 募集状況（150秒−evstat の古さ）の短い方（どちらの上限も超えない）
    if (ex && es) out[keyOf('evextra', 'events', area, '')] = resp('events', withStat(ex.body, es.body), 0, Math.max(1, Math.min(SB_LIM_EV - (Number(ex.age) || 0), SB_LIM - (Number(es.age) || 0))));
    if (nt) out[keyOf('page', 'notices', area, '')] = resp('notices', a.notices ? noticeView(nt.body, area, nid) : { closed: true, message: a.closedMsg || 'このエリアの情報は準備中です。' }, nt.age);
    Object.keys(by).forEach(function (k) {
      var r = by[k];
      if (r.area === area && r.kind.indexOf('recruit:') === 0) out[keyOf('page', 'recruit', area, r.kind.slice(8))] = resp('recruit', r.body, r.age);
    });
    return { meta: mr.body, map: out };
  }
  /** 1ページ分の取得: Supabase → 無い・古い・失敗なら GAS。公開停止（off）は GAS へも行かない。 */
  function getPage(op, page, k, done) {
    var gas = function () { post(op === 'evextra' ? 'evextra' : page, k, done); };
    if (!sbOn() || !S.area) { gas(); return; }
    sbBundle(S.area, function (j) {
      if (j && j.s === 'off') { done({ ok: false, code: 'pub_off', message: OFF_MSG }, true); return; }
      if (!j || j.s !== 'ok') { gas(); return; }
      var R = rowsToResp(j.rows, S.area, S.nid);
      if (R.bad) { done({ ok: false, code: 'bad_area', message: 'エリアを選び直してください。' }, true); return; }
      Object.keys(R.map).forEach(function (x) { keep(x, R.map[x]); });
      if (R.map[k]) done(R.map[k]); else gas();
    });
  }
  /** エリア一覧（エリア選択用）。 */
  function getMeta(done) {
    var gas = function () {
      fetch(C.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ op: 'pub', page: 'meta' }), credentials: 'omit', cache: 'no-store' })
        .then(function (r) { return r.json(); }).then(function (d) { done(d && d.ok ? d.data : null, d); }).catch(function () { done(null, null); });
    };
    if (!sbOn()) { gas(); return; }
    sbBundle('_', function (j) {
      if (j && j.s === 'off') { done(null, { code: 'pub_off' }); return; }
      var m = j && j.s === 'ok' ? (j.rows || []).filter(function (r) { return r.area === '_' && r.kind === 'meta'; })[0] : null;
      if (m && m.body && m.body.areas) done(m.body); else gas();
    });
  }
  function setArea(id) { S.area = id; S.month = ''; S.f = {}; S.jf = {}; S.rcFocus = ''; store(AREA_KEY, id); }   // 検索条件も消す（他エリアの候補を残さない）
  /** エリア選択（初回・保存したエリアが無くなったとき）。 */
  function pickArea() {
    $('nav').hidden = true; $('area').textContent = '';
    loading('エリアを確認中…');
    getMeta(function (meta, d) {
      if (!meta || !(meta.areas || []).length) {
        if (d && d.code === 'pub_off') return msg(OFF_MSG);
        return msg('表示できませんでした。', true, '時間をおいて再読み込みしてください。', function () { pickArea(); });
      }
      var v = view(), c = el('div', 'card'), box = el('div', 'chips');
      add(c, el('p', 't', '表示するエリアを選んでください'), el('p', 'muted', '選んだエリアはこの端末に保存され、次回からそのエリアを表示します。画面上部でいつでも切り替えられます。'));
      meta.areas.forEach(function (a) { var b = el('button', '', a.name); b.onclick = function () { setArea(a.id); load(S.page || pageOf()); }; box.appendChild(b); });
      add(v, add(c, box));
    });
  }

  function load(page, force) {
    S.page = page;
    var k = keyOf('page', page, S.area, S.month);
    S.want = k;
    if (force) delete S.cache[k];
    var c = fresh(k);
    if (c) { apply(c); return; }
    loading(page === 'recruit' ? '募集情報を読み込み中…' : '読み込み中…');
    if (page === 'events') loadExtra();   // 募集状況・シフト時間も同時に要求（一覧の表示は待たせない）
    getPage('page', page, k, function (d, ng) {
      if (S.want !== k) return;   // 別のページ・エリア・月へ移った後の応答は描画しない
      if (ng) {
        if (d && d.code === 'bad_area') { store(AREA_KEY, ''); S.area = ''; return pickArea(); }   // 保存したエリアが公開対象から外れた
        if (d && d.code === 'busy') return msg(d.message || '混み合っています。', true, '', function () { load(page, true); });
        if (d && d.code) { $('nav').hidden = true; $('area').textContent = ''; return msg(d.message || '表示できませんでした。', true, '（' + d.code + '）'); }
        return msg('通信できませんでした。', true, '電波の良い場所で再読み込みしてください。', function () { load(page, true); });
      }
      var k2 = keyOf('page', page, d.area.id, page === 'recruit' && d.data && d.data.month ? d.data.month : S.month);
      if (k2 !== k && S.cache[k]) S.cache[k2] = S.cache[k];   // 既定のエリア・月で返ったときも、そのキーで再利用
      apply(d);
      prefetch();
    });
  }

  /** 最初のタブを描いた後に、他のタブを先読み（1回だけ・表示中のエリア・結果はキャッシュに置くだけで描画しない）。 */
  function prefetch() {
    if (S.prefetched) return;
    S.prefetched = true;
    setTimeout(function () {
      Object.keys(PAGES).forEach(function (p) {
        if (p === S.page) return;
        var k = keyOf('page', p, S.area, p === 'recruit' ? S.month : '');
        if (fresh(k)) return;
        getPage('page', p, k, function (d, ng) {
          if (ng || !d || !d.area) return;
          var k2 = keyOf('page', p, d.area.id, p === 'recruit' && d.data && d.data.month ? d.data.month : S.month);
          if (k2 !== k && S.cache[k]) S.cache[k2] = S.cache[k];
          if (p === 'events' && d.data && d.data.extra) loadExtra();
        });
      });
    }, 300);
  }

  function apply(d) {
    S.me = d.me; S.area = d.area.id; S.areaName = d.area.name;
    if (d.page === 'recruit' && d.data && d.data.month) S.month = d.data.month;
    S.cur = d;
    drawHeader(); drawNav(); render();
    if (d.page === 'events' && d.data && d.data.extra) loadExtra();
  }

  /** 催事情報の後追い（募集状況・シフト区分・注意事項）。一覧の表示は待たせない。 */
  function loadExtra(force, then) {   // then: 取得後に呼ぶ（2026-12-11 募集カードの催事詳細が使う）
    var k = keyOf('evextra', 'events', S.area, '');
    if (force) delete S.cache[k];
    if (fresh(k)) { if (then) then(); return; }
    S.extraErr = false;
    getPage('evextra', 'events', k, function (d, ng) {
      if (ng || !d || (d.data && d.data.error)) { if (d && d.data) delete S.cache[k]; S.extraErr = true; }
      else if (d.area && S.cache[k]) S.cache[keyOf('evextra', 'events', d.area.id, '')] = S.cache[k];   // エリア未確定で要求したときも、そのエリアのキーで使う
      if (S.page === 'events' && S.cur && S.cur.page === 'events' && S.area === (d && d.area ? d.area.id : S.area)) render();
      if (then) then();
    });
  }

  /* ---------- ヘッダー・ページ切替 ---------- */
  function drawHeader() {
    var a = $('area'); a.textContent = '';
    if (S.me.areas && S.me.areas.length > 1) {   // 2026-12-18 全員が切り替えられる（公開しているエリアの中から。最終判定はサーバー）
      var sel = el('select');
      S.me.areas.forEach(function (x) { var o = el('option', '', x.name); o.value = x.id; if (x.id === S.area) o.selected = true; sel.appendChild(o); });
      sel.onchange = function () { setArea(sel.value); load(S.page); };   // 選んだエリアは保存して次回も使う
      add(a, el('span', '', '表示エリア '), sel);
    } else {
      a.textContent = '表示エリア：' + S.areaName;
    }
  }
  function drawNav() {
    var nav = $('nav'); nav.hidden = false;
    Array.prototype.forEach.call(nav.querySelectorAll('a'), function (x) {
      var p = x.getAttribute('data-p');
      x.className = p === S.page ? 'on' : '';
      x.onclick = function () {
        if (p === S.page && S.cur && S.cur.page === p) return;
        try { history.replaceState(null, '', location.pathname + '?p=' + p); } catch (e) { /* 表示には影響しない */ }
        S.rcFocus = '';
        load(p);
        drawNav();
      };
    });
  }

  function render() {
    var d = (S.cur && S.cur.data) || {};
    if (d.closed) return msg(d.message || '準備中です。');
    if (d.error) return msg(d.message || '情報を読み込めませんでした。', true, '', function () { load(S.page, true); });
    if (S.cur.page === 'events') return renderEvents(d);
    if (S.cur.page === 'recruit') return renderRecruit(d);
    return renderNotices(d);
  }

  /* ---------- 催事情報・常設店舗 ---------- */
  function monthsOf(items) {
    var set = {};
    items.forEach(function (x) {
      var m = x.start.slice(0, 7), e = x.end.slice(0, 7), n = 0;
      while (m <= e && n++ < 24) { set[m] = true; var y = +m.slice(0, 4), mm = +m.slice(5, 7) + 1; if (mm > 12) { y++; mm = 1; } m = y + '-' + ('0' + mm).slice(-2); }
    });
    return Object.keys(set).sort().slice(0, 13);
  }
  /** シフナビの催事詳細（evDetail）と同じ項目・順。未入力は出さない。 */
  function detailBox(x, ex) {
    var d = (ex && ex.d) || x.d || {}, dl = el('dl', 'evd'), has = false;
    var row = function (k, v) { if (!v) return; has = true; add(dl, el('dt', '', k)); var dd = el('dd'); if (typeof v === 'string') dd.textContent = v; else add(dd, v); add(dl, dd); };
    var n = function (v, u) { return v === '' || v == null ? '' : v + (u || ''); };
    row('担当者', d.manager);
    if (d.carry) row('翌月繰越終了日', ymdText(d.carry));
    if (d.days || d.wdays || d.hdays) row('期間', [n(d.days, '日'), (d.wdays || d.hdays) ? '（平日 ' + (n(d.wdays, '日') || '-') + '・土日祝 ' + (n(d.hdays, '日') || '-') + '）' : ''].join(''));
    if (d.open || d.close) row('営業時間', (d.open || '-') + ' 〜 ' + (d.close || '-') + (d.hours ? '（' + d.hours + '）' : ''));
    if (ex && ex.shiftTimes && ex.shiftTimes.length) row('シフト区分・勤務時間', ex.shiftTimes.map(function (s) { return s.base + ' ' + (s.time || '時間未設定'); }).join('\n'));
    if (d.mgrW || d.mgrH) row('管理者', '平日 ' + (n(d.mgrW, '名') || '-') + '・土日祝 ' + (n(d.mgrH, '名') || '-'));
    if (d.stfW || d.stfH) row('スタッフ要員', '平日 ' + (n(d.stfW, '名') || '-') + '・土日祝 ' + (n(d.stfH, '名') || '-'));
    if (ex && ex.note) row('勤務時の注意事項', ex.note);
    return has ? dl : el('p', 'muted', '詳細情報はまだ登録されていません。');
  }
  function renderEvents(d) {
    var v = view(), list = S.evTab === 'events' ? d.events : d.jousetsu;
    var xk = keyOf('evextra', 'events', S.area, ''), X = fresh(xk), map = X && X.data && X.data.map || null;
    var tabs = el('div', 'tabs');
    [['events', '催事・長期催事', d.events.length], ['jousetsu', '常設店舗', d.jousetsu.length]].forEach(function (t) {
      var b = el('button', S.evTab === t[0] ? 'on' : '', t[1] + '（' + t[2] + '）');
      b.onclick = function () { S.evTab = t[0]; S.f.brand = ''; S.f.store = ''; render(); };   // 候補が変わるのでブランド・店舗だけ戻す
      tabs.appendChild(b);
    });
    add(v, tabs);
    // 検索・絞り込み（取得済みの公開データだけで行う＝GASへ通信しない。候補も表示中のエリア・公開分だけから作る）
    var F = S.f, recReady = !!map, uniq = function (k) { var o = {}; list.forEach(function (x) { if (x[k]) o[x[k]] = true; }); return Object.keys(o).sort(); };
    var active = ['brand', 'store', 'date', 'state', 'month', 'rec'].filter(function (k) { return F[k]; }).length;
    var shown = list.filter(function (x) {
      if (F.brand && x.brand !== F.brand) return false;
      if (F.store && x.store !== F.store) return false;
      if (F.date && !(x.start <= F.date && F.date <= x.end)) return false;   // 開始日・終了日も含む
      if (F.state && x.state !== F.state) return false;
      if (F.month && !(x.start.slice(0, 7) <= F.month && F.month <= x.end.slice(0, 7))) return false;
      if (F.rec && recReady) { var ex0 = map[x.id]; if (!ex0 || !(ex0.extra || ex0.hope)) return false; }
      return true;
    });
    var tg0 = el('button', 'searchbtn' + (active ? ' on' : ''), (S.fOpen ? '▲ ' : '▼ ') + '検索・絞り込み' + (active ? '（' + active + '件の条件）' : ''));
    tg0.onclick = function () { S.fOpen = !S.fOpen; render(); };
    add(v, tg0);
    if (S.fOpen) {
      var p = el('div', 'card search');
      var sel = function (label, key, opts) {
        var w = el('label', 'fld'), s = el('select');
        add(w, el('span', '', label));
        opts.forEach(function (x) { var o = el('option', '', x[1]); o.value = x[0]; if (x[0] === (F[key] || '')) o.selected = true; s.appendChild(o); });
        s.onchange = function () { F[key] = s.value; render(); };
        return add(w, s);
      };
      add(p, sel('メーカー・ブランド', 'brand', [['', 'すべて']].concat(uniq('brand').map(function (b) { return [b, b]; }))));
      add(p, sel('館・店舗', 'store', [['', 'すべて']].concat(uniq('store').map(function (b) { return [b, b]; }))));
      var dw = el('label', 'fld'), di = el('input');
      di.type = 'date'; di.value = F.date || '';
      di.onchange = function () { F.date = di.value; render(); };
      add(p, add(dw, el('span', '', '開催日'), di));
      add(p, sel('開催月', 'month', [['', 'すべての月']].concat(monthsOf(list).map(function (m) { return [m, monthText(m)]; }))));
      add(p, sel('開催状態', 'state', [['', 'すべて'], ['開催中', '開催中'], ['開催予定', '開催予定']]));
      add(p, sel('募集状況', 'rec', [['', 'すべて'], ['1', '募集中のみ']]));
      if (F.rec && !recReady) add(p, el('p', 'muted', S.extraErr ? '募集状況を取得できなかったため、「募集中のみ」は適用していません。' : '募集状況を確認中です。確認後に「募集中のみ」を適用します。'));
      var cl = el('button', 'sub', '条件をクリア');
      cl.onclick = function () { S.f = {}; render(); };
      add(p, cl);
      add(v, p);
    }
    if (d.extra && !map) {
      if (S.extraErr) { var r = el('p', 'muted', '募集状況・シフト時間を取得できませんでした。'); var rb = el('button', 'sub', '再取得'); rb.onclick = function () { S.extraErr = false; render(); loadExtra(true); }; add(v, add(r, rb)); }
      else add(v, add(el('p', 'muted loading'), el('span', 'spin'), el('span', '', '募集状況・シフト時間を確認中…')));
    }
    add(v, el('p', 'muted count', shown.length + '件' + (active ? '（全' + list.length + '件中）' : '')));
    if (!shown.length) return add(v, add(el('div', 'card'), el('p', 'muted', active ? '条件に該当する催事はありません。' : '該当する情報はありません。')));
    shown.forEach(function (x) {
      var ex = map ? map[x.id] : null, c = el('div', 'card');
      add(c, el('div', 't', x.brand), el('div', 's', x.store), el('div', 's muted', ymdText(x.start) + ' 〜 ' + ymdText(x.end)));
      var b = el('div', 'badges');
      add(b, el('span', 'b' + (x.state === '開催中' ? ' live' : ''), x.state), el('span', 'b', x.kind || (S.evTab === 'events' ? '催事' : '常設')),
        el('span', 'b', S.areaName), ex && ex.extra ? el('span', 'b rec', '追加募集あり') : null,
        ex && (ex.apply ? ex.apply.some(function (a) { return a.h && !a.f; }) : ex.hope) ? el('span', 'b hope', '希望シフト受付中') : null,
        ex && (ex.apply || []).some(function (a) { return a.f; }) ? el('span', 'b fill', FILLED_HEAD) : null);   // 充足済みの月だけの希望受付は「受付中」バッジにしない
      add(c, b);
      evApply(c, ex, X, x);
      var tg = el('button', 'more', S.openD[x.id] ? '詳細を閉じる ▲' : '詳細を見る ▼');
      tg.onclick = function () { S.openD[x.id] = !S.openD[x.id]; render(); };
      add(c, tg);
      if (S.openD[x.id]) add(c, detailBox(x, ex));
      add(v, c);
    });
  }

  /** 募集状況の表示（催事情報・募集シフトで共通の文言）。充足（D列）を最優先。 */
  var FILLED_HEAD = '✓ シフト充足済み';
  var FILLED_MSG = '現在、必要なスタッフ数を満たしているため、追加募集は行っておりません。今後、欠員が発生した際に追加募集を行う場合があります。';
  var NOT_OPEN = '現在募集しておりません';
  var STAT_NG = '募集状況を確認できませんでした。時間をおいて開き直してください。';   // 2026-12-18 欠けているときは「募集していない」と言い切らない
  /**
   * 純関数: この催事の期間にかかる、募集状況を読めなかった月（pm）。pm が無い古い応答で partial だけのときは、確認できない月が分からないので '?'（全体を確認できない扱い）。
   * 期間外の月が読めなかっただけなら []（その催事は「募集していない」と言ってよい）。
   */
  function ngMonths(dx, it) {
    if (!dx || !dx.partial) return [];
    if (!Array.isArray(dx.pm)) return ['?'];
    var a = it && String(it.start || '').slice(0, 7), b = it && String(it.end || '').slice(0, 7);
    return dx.pm.filter(function (m) { return !a || !b || (m >= a && m <= b); });
  }
  function stateText(x, h, s) { return x && h ? '追加募集あり・希望シフト受付中' : x ? '追加募集あり' : h ? (s ? '希望シフト受付中' : 'シフト作成中・希望シフト受付中') : NOT_OPEN; }
  /** 希望提出ボタン（既存 applyBtn）。充足済みは控えめな枠線ボタン・「（充足済み）」。 */
  function hopeBtn(d, cat, it, filled) {
    var b = applyBtn(d, cat, it, null);
    if (filled) { b.className = 'apply sub'; if (d.handoff && d.applyUrl) b.textContent = '希望シフトを提出する（充足済み）'; }
    return b;
  }

  /**
   * 催事情報の募集状況と応募導線。募集状況（evextra）の apply＝募集シフトと同じ判定結果（月・月別 Event ID・常設か・追加募集・希望受付・D充足・E公開）だけを使う。
   * 取得前・取得失敗は何も出さない。月ごとに判定・表示する（月をまたぐ催事で、ある月の充足を別の月に広げない。表示用の項目 id は使わない）。
   */
  function evApply(c, ex, X, it) {
    var dx = X && X.data;
    if (!dx || !ex || !ex.apply) return;   // 判定結果が無い応答では何も言わない
    var ap = ex.apply || [], box = el('div', 'evapply'), ng = ngMonths(dx, it);
    if (!ap.length) { add(box, el('div', 'st muted', ng.length ? STAT_NG : NOT_OPEN)); return add(c, box); }
    var ms = {}; ap.forEach(function (a) { ms[a.m] = true; });
    var multi = Object.keys(ms).length > 1, xMulti = Object.keys(ap.filter(function (a) { return a.x; }).reduce(function (o, a) { o[a.m] = 1; return o; }, {})).length > 1, hopeN = 0;
    ap.forEach(function (a) {
      var blk = el('div', 'apblk' + (a.f ? ' filled' : '')), mt = multi ? monthText(a.m) + '：' : '';
      if (a.f) add(blk, el('div', 'fh', mt + FILLED_HEAD), el('p', 'muted', FILLED_MSG));
      else add(blk, el('div', 'st', mt + stateText(a.x, a.h, a.s)));
      if (a.h && (dx.handoff || !hopeN++)) {   // 引き継ぎOFF: 従来どおりシフナビを開くだけ（1つ）
        var b = hopeBtn({ applyUrl: dx.applyUrl, handoff: dx.handoff, month: a.m }, { k: a.j ? 'jousetsu' : 'saiji' }, { eventId: a.e }, a.f);
        if (!a.f && dx.handoff && multi) b.textContent += '（' + monthText(a.m) + '）';
        add(blk, b);
      }
      if (a.x && dx.handoff && dx.applyUrl) {   // 2026-12-18 シフナビの追加募集（その月・その店舗）へ直接。日程・シフト区分はシフナビで選ぶ
        var rb = applyBtn({ applyUrl: dx.applyUrl, handoff: dx.handoff, month: a.m }, { k: a.j ? 'jousetsu' : 'saiji' }, { eventId: a.e }, 'red');
        if (xMulti) rb.textContent += '（' + monthText(a.m) + '）';
        add(blk, rb);
      } else if (a.x) {   // 引き継ぎOFF: 従来どおり募集シフトへ
        var xb = el('button', 'apply sub', '追加募集のシフトを確認する' + (xMulti ? '（' + monthText(a.m) + '）' : ''));
        xb.onclick = function () { goRecruit(a); };
        add(blk, xb);
      }
      add(box, blk);
    });
    if (ng.length) add(box, el('p', 'muted', (ng[0] === '?' ? '一部の月' : ng.map(monthText).join('・')) + 'の募集状況を確認できませんでした。'));
    add(c, box);
  }
  /** 募集シフトへ移動（対象月・区分・店舗を選んだ状態。データは取得済みなら再利用）。 */
  function goRecruit(a) {
    S.month = a.m; S.rcCat = a.j ? 'jousetsu' : 'saiji'; S.jMode = 'store'; S.jf = {}; S.rcLimit = STEP; S.rcFocus = a.e;
    try { history.replaceState(null, '', location.pathname + '?p=recruit'); } catch (e) { /* 表示には影響しない */ }
    load('recruit');
    drawNav();
    try { window.scrollTo(0, 0); } catch (e) { /* 表示には影響しない */ }
  }

  /* ---------- 募集シフト ---------- */
  /**
   * シフナビへのボタン。d.handoff（管理DB ③基本設定 SHIFNAVI_HANDOFF・シフナビ側の公開後にON）のときだけ、店舗・日程を引き継ぐ。
   * URL に入れるのは 種別・月・Event ID・区分（催事/常設）・日・シフト区分だけ（個人情報・トークンは入れない）。応募できるかはシフナビが判定する。
   * s: 日程 {d, label}（その日・区分を選んだ状態）／'red'（2026-12-18 追加募集を店舗だけ・日程と区分はシフナビで選ぶ）／なし（希望シフト）。
   */
  function applyBtn(d, cat, it, s) {
    var red = s === 'red', slot = red ? null : s;
    var url = d.applyUrl, ho = !!(d.handoff && url && it && it.eventId);
    var b = el('button', 'apply', ho ? (slot ? '応募する' : red ? '追加募集のシフトに応募する' : '希望シフトを提出する') : 'シフナビで確認する');
    b.onclick = function () {
      if (!url) return;
      var who = cat.k === 'jousetsu' ? '\n※常設スタッフ向けの募集です。催事専任スタッフは応募対象外です。' : '';
      var go = url;
      if (ho) {
        var q = { ap: slot || red ? 'red' : 'hope', am: d.month, ae: it.eventId, as: cat.k === 'jousetsu' ? '常設' : '催事' };
        if (slot) { q.ad = String(slot.d); q.al = slot.label; }
        go = url + (url.indexOf('?') >= 0 ? '&' : '?') + Object.keys(q).map(function (k) { return k + '=' + encodeURIComponent(q[k]); }).join('&');
        if (!window.confirm('シフナビを開きます。\nログイン後、' + (red ? '選んだ店舗の追加募集の日程が表示されます。日程・シフト区分を選んで提出してください。' : (slot ? '選んだ店舗・日程・シフト区分' : '選んだ店舗') + 'が選択された状態で表示されます。内容を確認して提出してください。') + '\n応募できるかどうかはシフナビで確認されます。' + who)) return;
      } else if (!window.confirm('シフナビを開きます。\n店舗・日付・区分は自動では選択されません。シフナビでログイン後、「募集中のシフトに応募する」から選んでください。\n応募できるかどうかはシフナビで確認されます。' + who)) return;
      openUrl(go, false);
    };
    return b;
  }
  function slotRow(text, sub, d, cat, it, s) {
    var r = el('div', 'slot'), w = el('div', 'w');
    add(w, el('div', '', text), sub ? el('div', 'muted', sub) : null);
    return add(r, w, applyBtn(d, cat, it, s));
  }
  var STEP = 20;   // 一度に描くカード数（「さらに表示」で増やす）
  function more(v, rest) {
    if (rest <= 0) return;
    var b = el('button', 'sub morebtn', 'さらに表示（残り ' + rest + '）');
    b.onclick = function () { S.rcLimit += STEP; render(); };
    add(v, b);
  }
  /* ---------- お仕事を探す（2026-12-04・シフナビの「お仕事を探す」と同じ表示条件・同じ分類） ----------
   * サーバーが返すのは 公開(B)・シフト空き募集(C) ON・充足(D) OFF・中止でない店舗だけ（E「店舗シフト公開可否」は問わない＝公開前／公開済みの分類にだけ使う）。
   * 赤セルが無くても月間希望受付中なら「勤務希望受付中」として残す。絞り込み・開閉はすべて画面の中だけ（通信しない）。 */
  var BANDS = ['早番', '中番', '遅番', '時短', 'その他'];
  /** 正式な勤務区分名 → 勤務時間帯（複数可・名前は変えない）。早/中/遅/時短を含まない区分（通し・撤収・事務・時刻だけ等）は「その他」（欠落させない）。 */
  function jobBands(label) {
    var l = String(label || ''), o = [];
    if (/早/.test(l)) o.push('早番');
    if (/中番|中フォロー|中時短|^中$/.test(l)) o.push('中番');
    if (/遅/.test(l)) o.push('遅番');
    if (/時短/.test(l)) o.push('時短');
    return o.length ? o : ['その他'];
  }
  function bandOk(label, band) { return !band || jobBands(label).indexOf(band) >= 0; }
  function ymdOf(month, d) { return month + '-' + ('0' + d).slice(-2); }
  function lastDay(month) { var p = month.split('-').map(Number); return new Date(Date.UTC(p[0], p[1], 0)).getUTCDate(); }
  /** 絞り込み後のカード（reds＝この条件で表示する募集日程）。null＝表示しない。 */
  function jobView(it, F, mode, month) {
    var reds = it.reds.filter(function (s) { return (mode !== 'date' || s.d === F.day) && bandOk(s.label, F.band); });
    var hope = !!it.hope && (!F.band || (it.shiftTimes || []).some(function (x) { return bandOk(x.base, F.band); }))
      && (mode !== 'date' || !it.reds.length && (!it.start || it.start <= ymdOf(month, F.day)) && (!it.end || ymdOf(month, F.day) <= it.end));   // 勤務日: 赤セルのある店舗はその日の募集だけ
    if (!reds.length && !hope) return null;
    return { it: it, reds: reds, hope: hope };
  }
  function uniqOf(list, k) { var o = {}; list.forEach(function (x) { if (x[k]) o[x[k]] = true; }); return Object.keys(o).sort(); }
  function renderRecruit(d) {
    var v = view(), all = d.items || [], F = S.jf = S.jf || {}, mode = S.jMode = S.jMode || 'store';
    add(v, el('h2', 'ptitle', 'お仕事を探す'));
    // 募集区分（応援募集は0件なら出さない）
    var cats = CATS.filter(function (c) { return c.k !== 'support' || all.some(c.f); });
    if (!cats.some(function (c) { return c.k === S.rcCat; })) S.rcCat = 'saiji';
    var cat = cats.filter(function (c) { return c.k === S.rcCat; })[0];
    var cb = el('div', 'cats');
    cats.forEach(function (c) {
      var b = el('button', c.k === S.rcCat ? 'on' : '');
      add(b, el('span', 'cn', c.name), el('span', 'cc', all.filter(c.f).length + '店舗'));
      b.onclick = function () { S.rcCat = c.k; S.rcLimit = STEP; S.rcFocus = ''; render(); };
      cb.appendChild(b);
    });
    add(v, cb, el('div', 'note', cat.desc));
    // 検索方法
    var tabs = el('div', 'tabs');
    [['store', '店舗から探す'], ['date', '勤務日から探す']].forEach(function (t) {
      var b = el('button', mode === t[0] ? 'on' : '', t[1]); b.onclick = function () { S.jMode = t[0]; S.rcLimit = STEP; render(); }; tabs.appendChild(b);
    });
    add(v, tabs);
    // 連動する候補（対象月 → エリア → ブランド → 勤務地）。条件の変更で無くなった選択は解除する
    var base = all.filter(cat.f);
    var areas = uniqOf(base, 'area'); if (F.area && areas.indexOf(F.area) < 0) F.area = '';
    var l1 = base.filter(function (it) { return !F.area || it.area === F.area; });
    var brands = uniqOf(l1, 'brand'); if (F.brand && brands.indexOf(F.brand) < 0) F.brand = '';
    var l2 = l1.filter(function (it) { return !F.brand || it.brand === F.brand; });
    var stores = uniqOf(l2, 'store'); if (F.store && stores.indexOf(F.store) < 0) F.store = '';
    var l3 = l2.filter(function (it) { return (!F.store || it.store === F.store) && (!F.st || (F.st === 'pub') === !!it.shiftOpen); });
    // 勤務日（今月は今日以降）。既定＝条件に合う募集がある最初の日
    var cur = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10), first = d.month === cur.slice(0, 7) ? Number(cur.slice(8, 10)) : 1, days = [];
    for (var dd = first; dd <= lastDay(d.month); dd++) days.push(dd);
    var cnt = function (day) { return l3.filter(function (it) { return jobView(it, { day: day, band: F.band }, 'date', d.month); }).length; };
    if (mode === 'date' && days.indexOf(F.day) < 0) F.day = days.filter(function (x) { return cnt(x) > 0; })[0] || days[0];
    var p = el('div', 'card search jf');
    var sel = function (label, key, opts, onch) {
      var w = el('label', 'fld'), s2 = el('select');
      add(w, el('span', '', label));
      opts.forEach(function (x) { var o = el('option', '', x[1]); o.value = x[0]; if (String(x[0]) === String(key ? (F[key] || '') : d.month)) o.selected = true; s2.appendChild(o); });
      s2.onchange = function () { onch ? onch(s2.value) : (F[key] = key === 'day' ? Number(s2.value) : s2.value); if (!onch) { S.rcLimit = STEP; render(); } };
      return add(w, s2);
    };
    if (mode === 'date') add(p, sel('勤務日', 'day', days.map(function (x) { var n = cnt(x); return [x, dayText(d.month, x) + (n ? '　' + n + '店舗' : '　募集なし')]; })));
    if (d.months && d.months.length) add(p, sel('対象月', '', d.months.map(function (m) { return [m, monthText(m)]; }), function (m) { if (m === S.month) return; S.month = m; S.rcLimit = STEP; S.rcFocus = ''; F.day = 0; load('recruit'); }));
    add(p, sel('エリア', 'area', [['', 'すべて']].concat(areas.map(function (x) { return [x, x]; }))));
    add(p, sel('ブランド', 'brand', [['', 'すべて']].concat(brands.map(function (x) { return [x, x]; }))));
    add(p, sel('勤務地（館）', 'store', [['', 'すべて']].concat(stores.map(function (x) { return [x, x]; }))));
    add(p, sel('募集状況', 'st', [['', 'すべての募集'], ['pre', 'シフト公開前店舗'], ['pub', 'シフト公開済み店舗']]));
    add(p, sel('勤務時間帯', 'band', [['', 'すべて']].concat(BANDS.map(function (x) { return [x, x]; }))));
    var cl = el('button', 'sub', '条件をクリア'); cl.onclick = function () { S.jf = { day: F.day }; S.rcLimit = STEP; render(); };
    add(p, cl);
    add(v, p);
    if (d.partial) add(v, el('p', 'muted', '一部の店舗の情報を読み込めませんでした。'));
    var list = l3.map(function (it) { return jobView(it, F, mode, d.month); }).filter(Boolean), focus = S.rcFocus;
    if (focus) {   // 催事情報から移動: 選んだ店舗を先頭に
      var fi = list.filter(function (x) { return x.it.eventId === focus; });
      list = fi.concat(list.filter(function (x) { return fi.indexOf(x) < 0; }));
      add(v, el('p', 'muted focusnote', fi.length ? '催事情報から選んだ店舗を先頭に表示しています。' : '選んだ店舗の募集は、現在この条件では表示されません（募集が終了した可能性があります）。'));
    }
    add(v, el('p', 'muted count', (mode === 'date' ? dayText(d.month, F.day) + '　' : monthText(d.month) + '　') + list.length + '店舗'));
    if (!list.length) return add(v, add(el('div', 'card'), el('p', 'muted', '条件に該当する募集はありません。')));
    var lim = S.rcLimit || STEP;
    list.slice(0, lim).forEach(function (x) { add(v, jobCard(x, d, cat, mode)); });
    more(v, list.length - lim);
  }
  /** 募集カード（主な項目は常時表示・募集日程の詳細だけ Event ID ごとに開閉）。 */
  function jobCard(x, d, cat, mode) {
    var it = x.it, c = el('div', 'card job' + (S.rcFocus && it.eventId === S.rcFocus ? ' focus' : ''));
    add(c, el('div', 't', it.brand));
    var b = el('div', 'badges');
    add(b, el('span', 'b', it.jous ? '常設' : (it.kind || '催事')), el('span', 'b ' + (it.shiftOpen ? 'pub' : 'pre'), it.shiftOpen ? 'シフト公開済み' : 'シフト公開前'),
      x.reds.length ? el('span', 'b rec', '追加募集あり') : null, x.hope ? el('span', 'b hope', '勤務希望受付中') : null);
    add(c, b);
    var dl = el('dl', 'jd'), row = function (k, val) { add(dl, el('dt', '', k)); var dd = el('dd'); dd.textContent = val; add(dl, dd); };
    var dt = it.d || {};
    row('勤務地（館）', it.store);
    row('エリア', it.area || '未設定');
    row('開催期間', it.start || it.end ? (it.start ? ymdText(it.start) : '-') + ' 〜 ' + (it.end ? ymdText(it.end) : '-') : '未設定');
    row('営業時間', dt.open || dt.close ? (dt.open || '-') + ' 〜 ' + (dt.close || '-') + (dt.hours ? '（' + dt.hours + '）' : '') : '未設定');
    if (x.reds.length) {
      var seen = {}, kinds = [];   // 同じ区分・同じ時間は1つに（日によって時間が違えば別に出す）
      x.reds.forEach(function (s) { var k = s.label + '|' + (s.time || ''); if (!seen[k]) { seen[k] = 1; kinds.push(s.label + (s.time ? '　' + s.time : '　（時間未設定）')); } });
      var dayN = {}; x.reds.forEach(function (s) { dayN[s.d] = 1; });
      row('募集シフト区分・勤務時間', kinds.join('\n'));
      row('募集日数', Object.keys(dayN).length + '日');
    } else {
      row('募集', '勤務希望受付中（具体的な募集日程はまだありません）');
      var st = (it.shiftTimes || []).map(function (s) { return s.base + (s.time ? '　' + s.time : ''); });
      if (st.length) row('シフト区分・勤務時間', st.join('\n'));
    }
    add(c, dl);
    if (!it.shiftOpen) add(c, el('p', 'jnote', 'シフト公開前の募集は「勤務希望の受付」です。応募しても勤務が確定するものではありません。'));
    var btns = el('div', 'jbtns');
    if (x.hope) add(btns, hopeBtn(d, { k: it.jous ? 'jousetsu' : 'saiji' }, it, false));
    if (x.reds.length) {
      var ob = el('button', 'apply', S.openJ[it.eventId] ? '募集日程を閉じる ▲' : '日程を選んで応募する ▼');
      ob.onclick = function () { S.openJ[it.eventId] = !S.openJ[it.eventId]; render(); };
      add(btns, ob);
    }
    var db = el('button', 'sub dtl', '催事詳細を見る');
    db.onclick = function () { openDetail(it, d.month); };
    add(btns, db);
    add(c, btns);
    if (x.reds.length && S.openJ[it.eventId]) {   // 開閉は Event ID ごと（同じブランドの別店舗に影響しない）
      var box = el('div', 'jdays');
      x.reds.slice().sort(function (a, b2) { return a.d - b2.d || (a.label < b2.label ? -1 : 1); }).forEach(function (s) { add(box, slotRow(dayText(d.month, s.d) + '　' + s.label, s.time, d, cat, it, s)); });
      add(c, box);
    }
    return c;
  }

  /* ---------- 募集カード → 催事詳細（2026-12-11） ----------
   * 催事情報タブと同じ詳細（detailBox＝シフナビ evDetail と同じ項目・順）を、同じデータ（evextra・同じキャッシュ）で重ねて表示する。
   * 新しい通信・新しいサーバー処理はない。照合は「対象月＋月別 Event ID」の完全一致だけ（ブランド・店舗名では照合しない）。
   * 閉じる: ✕ ／「募集一覧に戻る」／外側タップ／端末の戻る（履歴を1つ積む）。一覧は描き直さない（位置・開閉はそのまま）。 */
  /** 純関数: 募集（対象月・月別 Event ID）に対応する催事情報の項目（evextra の map 値）。無ければ null（掲載前・掲載終了・中止・他エリア）。 */
  function evFind(map, month, eventId) {
    if (!map || !month || !eventId) return null;
    var ids = Object.keys(map);
    for (var i = 0; i < ids.length; i++) if ((map[ids[i]].apply || []).some(function (a) { return a.m === month && a.e === eventId; })) return map[ids[i]];
    return null;
  }
  var DT = null;   // 開いている催事詳細 {it:募集の項目, month, k:evextra のキー, pushed}
  function openDetail(it, month) {
    var k = keyOf('evextra', 'events', S.area, '');
    if (DT) { DT.it = it; DT.month = month; DT.k = k; }
    else {
      DT = { it: it, month: month, k: k, pushed: false };
      try { history.pushState({ spd: 1 }, '', location.href); DT.pushed = true; } catch (e) { /* 戻るボタンで閉じられないだけ */ }
    }
    drawDetail();
    loadExtra(false, function () { if (DT && DT.k === k) drawDetail(); });
  }
  function drawDetail() {
    if (!DT) return;
    var o = $('evdlg');
    if (!o) { o = el('div', 'dlg'); o.id = 'evdlg'; o.onclick = function (e) { if (e.target === o) closeDetail(); }; document.body.appendChild(o); }
    o.textContent = '';
    var it = DT.it, X = fresh(DT.k), map = X && X.data && X.data.map, box = el('div', 'dlgbox');
    var head = el('div', 'dlghead'), cb = el('button', 'dlgclose', '✕ 閉じる');
    cb.onclick = function () { closeDetail(); };
    add(box, add(head, el('div', 'dlgttl', '催事詳細'), cb));
    add(box, el('div', 't', it.brand), el('div', 's', it.store),
      it.start || it.end ? el('div', 's muted', (it.start ? ymdText(it.start) : '-') + ' 〜 ' + (it.end ? ymdText(it.end) : '-')) : null);
    if (!map) {
      if (S.extraErr) {
        var rb = el('button', 'sub', '再取得');
        rb.onclick = function () { var k = DT.k; S.extraErr = false; drawDetail(); loadExtra(true, function () { if (DT && DT.k === k) drawDetail(); }); };
        add(box, add(el('p', 'ng', '催事詳細を取得できませんでした。'), rb));
      } else add(box, add(el('p', 'muted loading'), el('span', 'spin'), el('span', '', '催事詳細を読み込み中…')));
    } else {
      var ex = evFind(map, DT.month, it.eventId);
      if (ex) add(box, detailBox({ d: {} }, ex));
      else add(box, el('p', 'muted', 'この催事の詳細は現在公開されていません（催事情報への掲載前、または掲載が終了した可能性があります）。'));
    }
    var bk = el('button', 'apply sub dlgback', '募集一覧に戻る');
    bk.onclick = function () { closeDetail(); };
    add(o, add(box, bk));
    document.body.classList.add('dlgopen');
  }
  function closeDetail(fromPop) {
    if (!DT) return;
    var pushed = DT.pushed, o = $('evdlg');
    DT = null;
    if (o) o.parentNode.removeChild(o);
    document.body.classList.remove('dlgopen');
    if (pushed && !fromPop) { try { history.back(); } catch (e) { /* 表示には影響しない */ } }   // 積んだ履歴を戻す（popstate では DT が無いので何もしない）
  }
  if (window.addEventListener) window.addEventListener('popstate', function () { if (DT) closeDetail(true); });   // 端末・LINEの戻る

  /* ---------- お知らせ ---------- */
  function renderNotices(d) {
    var v = view(), list = d.items || [];
    if (d.focusMissing) add(v, add(el('div', 'card'), el('p', 'ng', 'このお知らせは表示できません。'), el('p', 'muted', '掲載が終了したか、公開されていないか、あなたが対象ではない可能性があります。')));
    if (d.focus) { S.openN[d.focus.id] = true; list = [d.focus].concat(list.filter(function (x) { return x.id !== d.focus.id; })); }   // 指定のお知らせを先頭に開いて表示
    if (!list.length) return add(v, add(el('div', 'card'), el('p', 'muted', '現在、お知らせはありません。')));
    list.forEach(function (n) {
      var c = el('div', d.focus && n.id === d.focus.id ? 'card focus' : 'card'), b = el('div', 'badges');
      add(b, n.important ? el('span', 'b imp', '重要') : null, n.cat ? el('span', 'b', n.cat) : null, el('span', 'b', n.area), n.date ? el('span', 'muted', n.date) : null);
      add(c, el('div', 't', n.title), b);
      if (S.openN[n.id]) {
        add(c, el('div', 'body', n.body));
        if (n.link) { var a = el('a', 'link', '添付リンクを開く'); a.href = '#'; a.onclick = function (e) { e.preventDefault(); openUrl(n.link, true); }; add(c, a); }
      } else add(c, el('div', 'muted', '▼ タップして本文を表示'));
      c.onclick = function (e) { if (e.target.tagName === 'A') return; S.openN[n.id] = !S.openN[n.id]; render(); };
      add(v, c);
    });
  }

  /* ---------- 起動 ---------- */
  function start() {
    if (!C.API_URL) { msg('設定が完了していません（API URL）。', true); return; }
    if (C.ENV_LABEL) {   // テスト環境（/test/ の config.js だけに ENV_LABEL がある）: 本番と見分ける帯。本番の config.js には無いので表示しない
      var bar = el('div', 'envbar', C.ENV_LABEL); document.body.insertBefore(bar, document.body.firstChild);
      try { document.title = '【テスト】' + document.title; } catch (e) { /* 表示には影響しない */ }
    }
    // LIFF はシフナビ・リンクを LINE 内で開くためだけに使う（ログインしない・待たない。初期化できなくても閲覧できる）
    try { if (C.LIFF_ID && window.liff) liff.init({ liffId: C.LIFF_ID }).then(function () { S.liffOk = true; }).catch(function () { S.liffOk = false; }); } catch (e) { S.liffOk = false; }
    S.nid = nidOf();
    S.page = pageOf();
    var ua = param('area').toUpperCase();
    if (areaOk(ua)) store(AREA_KEY, ua);   // URL で指定されたエリアも保存する
    var sa = ua && areaOk(ua) ? ua : stored(AREA_KEY);
    if (!areaOk(sa)) { pickArea(); return; }
    S.area = sa;
    load(S.page);
  }
  start();
})();
