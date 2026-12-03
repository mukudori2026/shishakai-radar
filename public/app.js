/* 試写会レーダー 共通処理
   データ読込・localStorage状態管理・締切/鮮度/手間の判定・進捗集計・最安計算の下地。
   判定ルールの根拠は設計書（00_design.md）7〜8章。 */
(function () {
  "use strict";

  var STORAGE_KEY = "shishakai_radar_v1";
  var DATA_BASE = "/data/";

  /* ---------- データ読込 ---------- */
  function loadJSON(name) {
    return fetch(DATA_BASE + name, { cache: "no-cache" }).then(function (r) {
      if (!r.ok) throw new Error("failed to load " + name);
      return r.json();
    });
  }
  function loadAllData() {
    return Promise.all([
      loadJSON("movies.json"),
      loadJSON("screenings.json"),
      loadJSON("cinemas.json"),
      loadJSON("discounts.json")
    ]).then(function (res) {
      return { movies: res[0], screenings: res[1], cinemas: res[2], discounts: res[3] };
    });
  }

  /* ---------- ユーザー状態（localStorage） ---------- */
  function defaultState() {
    return {
      regions: [],
      wallet: [],
      applications: {},
      favoriteMovies: [],
      savedScreenings: [],
      notifications: { deadlineAlert: true }
    };
  }
  function getState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      var parsed = JSON.parse(raw);
      var base = defaultState();
      Object.keys(base).forEach(function (k) {
        if (parsed[k] === undefined) parsed[k] = base[k];
      });
      return parsed;
    } catch (e) {
      return defaultState();
    }
  }
  function saveState(state) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  /* ---------- 応募状態 ---------- */
  var STATUS_LABEL = { none: "未応募", applied: "応募済み", won: "当選", lost: "落選" };
  function getWindowStatus(state, windowId) {
    var rec = state.applications[windowId];
    return rec && rec.status ? rec.status : "none";
  }
  function setWindowStatus(state, windowId, status) {
    if (status === "none") {
      delete state.applications[windowId];
    } else {
      var prev = state.applications[windowId] || {};
      state.applications[windowId] = {
        status: status,
        appliedAt: prev.appliedAt || (status === "applied" ? new Date().toISOString() : null),
        memo: prev.memo || ""
      };
    }
    saveState(state);
  }
  /* 作品（試写会）単位の進捗内訳： {none, applied, won, lost} */
  function progressForScreening(state, screening) {
    var counts = { none: 0, applied: 0, won: 0, lost: 0 };
    (screening.windows || []).forEach(function (w) {
      counts[getWindowStatus(state, w.id)]++;
    });
    return counts;
  }
  function progressText(counts) {
    var parts = [];
    if (counts.none) parts.push("未応募" + counts.none);
    if (counts.applied) parts.push("応募済み" + counts.applied);
    if (counts.won) parts.push("当選" + counts.won);
    if (counts.lost) parts.push("落選" + counts.lost);
    return parts.join("・");
  }

  /* ---------- 日時ユーティリティ ---------- */
  function startOfDay(d) { var x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
  function diffDays(from, to) {
    return Math.round((startOfDay(to) - startOfDay(from)) / 86400000);
  }
  function formatTime(iso) {
    var d = new Date(iso);
    var hh = ("0" + d.getHours()).slice(-2);
    var mm = ("0" + d.getMinutes()).slice(-2);
    return hh + ":" + mm;
  }
  function formatDate(iso) {
    var d = new Date(iso);
    return (d.getMonth() + 1) + "/" + d.getDate();
  }
  function formatDateFull(iso) {
    var d = new Date(iso);
    var w = ["日", "月", "火", "水", "木", "金", "土"][d.getDay()];
    return d.getFullYear() + "年" + (d.getMonth() + 1) + "月" + d.getDate() + "日（" + w + "）";
  }

  /* ---------- 締切表示（設計書：本日締切／明日締切／2-3日=赤／4-7日=アンバー／8日以上=色なし） ---------- */
  function deadlineInfo(win, now) {
    now = now || new Date();
    if (!win.deadlineAt) {
      return { label: "締切未確認", level: "unknown", closed: false, days: null };
    }
    var dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(win.deadlineAt); /* 時刻未公表：その日の終わりまで有効として扱い、時刻は表示しない */
    var dl = dateOnly ? new Date(win.deadlineAt + "T23:59:59+09:00") : new Date(win.deadlineAt);
    if (dl.getTime() < now.getTime()) {
      return { label: "締切終了", level: "closed", closed: true, days: null };
    }
    var days = diffDays(now, dl);
    var time = dateOnly ? "" : formatTime(win.deadlineAt);
    if (days === 0) return { label: "本日締切" + (time ? " " + time + "まで" : ""), level: "red", closed: false, days: 0 };
    if (days === 1) return { label: "明日締切" + (time ? " " + time + "まで" : ""), level: "red", closed: false, days: 1 };
    if (days <= 3) return { label: "あと" + days + "日（" + formatDate(win.deadlineAt) + (time ? " " + time : "") + "）", level: "red", closed: false, days: days };
    if (days <= 7) return { label: "あと" + days + "日（" + formatDate(win.deadlineAt) + (time ? " " + time : "") + "）", level: "amber", closed: false, days: days };
    return { label: formatDateFull(win.deadlineAt) + (time ? " " + time : ""), level: "plain", closed: false, days: days };
  }
  /* 締切間近の対象：未応募・締切前・締切日時が判明している窓口のみ */
  function isDeadlineTarget(state, win, now) {
    if (getWindowStatus(state, win.id) !== "none") return false;
    var info = deadlineInfo(win, now);
    return !info.closed && info.level !== "unknown";
  }

  /* ---------- 割引の鮮度判定（設計書7.7：表示時に判定する） ---------- */
  function freshness(discount, now) {
    now = now || new Date();
    if (!discount.verifiedAt) return "needs_check";
    if (discount.validTo && new Date(discount.validTo).getTime() < now.getTime()) return "expired";
    var recheck = discount.recheckDays || 90;
    var elapsed = diffDays(new Date(discount.verifiedAt), now);
    if (elapsed > recheck) return "needs_check";
    return "confirmed";
  }
  var FRESHNESS_LABEL = { confirmed: "確認済み", needs_check: "確認が必要", expired: "期限切れ" };

  /* ---------- 手間の仮判定（設計書8章。effortOverride があれば優先） ---------- */
  function estimateEffort(win) {
    if (win.effortOverride) return win.effortOverride;
    var level;
    if (win.sns && win.sns.actions) {
      var a = win.sns.actions;
      var needsWriting = a.indexOf("quote") >= 0 || a.indexOf("reply") >= 0 || a.indexOf("hashtag") >= 0;
      level = needsWriting ? 2 : 1;
    } else if (win.method === "postcard") {
      level = 3;
    } else if (win.method === "app") {
      level = 2;
    } else {
      var tags = win.effortTags || [];
      var hasPersonal = tags.some(function (t) { return t.indexOf("住所") >= 0 || t.indexOf("個人情報") >= 0; });
      level = hasPersonal ? 3 : 2;
    }
    if (win.method === "app") level = Math.min(3, level + 1);
    return level;
  }
  var EFFORT_LABEL = { 1: "手間：小", 2: "手間：中", 3: "手間：大" };

  /* ---------- 地域判定（設計書8章：形式は地域判定に影響しない） ---------- */
  function matchesRegion(area, userRegions) {
    if (!userRegions || userRegions.length === 0) return true; /* 未設定時は全地域 */
    if (!area || area.scope === "nationwide") return true;
    return (area.regions || []).some(function (r) { return userRegions.indexOf(r) >= 0; });
  }

  /* ---------- 最安計算の下地（Phase 2で使用。確認済み割引のみ対象） ---------- */
  function cheapestPrice(cinema, discounts, date, now) {
    var best = { price: cinema.basePrice, discount: null };
    discounts.forEach(function (d) {
      if (freshness(d, now) !== "confirmed") return;
      var at = d.appliesTo || {};
      var hit = (at.type === "chain" && (at.ids || []).indexOf(cinema.chain) >= 0) ||
                (at.type === "cinema" && (at.ids || []).indexOf(cinema.id) >= 0);
      if (!hit) return;
      if (d.validFrom && new Date(d.validFrom) > date) return;
      if (d.validTo && new Date(d.validTo) < date) return;
      if (d.weekdays && d.weekdays.length && d.weekdays.indexOf(date.getDay()) < 0) return;
      if (d.monthDays && d.monthDays.length && d.monthDays.indexOf(date.getDate()) < 0) return;
      var price = d.price != null ? d.price : cinema.basePrice - (d.discountAmount || 0);
      if (price < best.price) best = { price: price, discount: d };
    });
    return best;
  }

  /* ---------- 公開カレンダーの期間区分（設計書5章） ---------- */
  function releasePeriod(releaseDateIso, nowPlayingIds, tmdbId, now) {
    if (!releaseDateIso) return null;
    now = now || new Date();
    var rel = new Date(releaseDateIso);
    var dayMs = 86400000;
    var monday = startOfDay(now); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    var nextMonday = new Date(monday.getTime() + 7 * dayMs);
    var afterNext = new Date(monday.getTime() + 14 * dayMs);
    if (rel >= monday && rel < nextMonday) return "this_week";
    if (rel >= nextMonday && rel < afterNext) return "next_week";
    if (rel >= afterNext) return "upcoming";
    /* 先週以前：now_playing（JP）に含まれる場合のみ「公開中」。含まれなければ対象外 */
    if (nowPlayingIds && tmdbId && nowPlayingIds.indexOf(tmdbId) >= 0) return "now_showing";
    return null;
  }
  var PERIOD_LABEL = { now_showing: "公開中", this_week: "今週公開", next_week: "来週公開", upcoming: "公開予定" };

  /* ---------- SNSタグ（actions から自動生成） ---------- */
  function snsTags(win) {
    if (!win.sns) return [];
    var map = { follow: "フォロー必須", repost: "リポスト応募", quote: "引用リポスト", reply: "リプライ応募", hashtag: "ハッシュタグ投稿", like: "いいね応募" };
    return (win.sns.actions || []).map(function (a) { return map[a]; }).filter(Boolean);
  }

  window.SR = {
    loadAllData: loadAllData,
    getState: getState,
    saveState: saveState,
    getWindowStatus: getWindowStatus,
    setWindowStatus: setWindowStatus,
    STATUS_LABEL: STATUS_LABEL,
    progressForScreening: progressForScreening,
    progressText: progressText,
    deadlineInfo: deadlineInfo,
    isDeadlineTarget: isDeadlineTarget,
    freshness: freshness,
    FRESHNESS_LABEL: FRESHNESS_LABEL,
    estimateEffort: estimateEffort,
    EFFORT_LABEL: EFFORT_LABEL,
    matchesRegion: matchesRegion,
    cheapestPrice: cheapestPrice,
    releasePeriod: releasePeriod,
    PERIOD_LABEL: PERIOD_LABEL,
    snsTags: snsTags,
    formatDate: formatDate,
    formatDateFull: formatDateFull,
    formatTime: formatTime
  };
})();
