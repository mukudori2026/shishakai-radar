#!/usr/bin/env node
/* 試写会レーダー 個別ページ生成スクリプト
   public/data/movies.json + screenings.json と templates/movie.html から、
   作品ごとの静的個別ページ（public/movies/<作品ID>/index.html）と
   public/sitemap.xml を生成する。
   決定性ルール（設計書10.5）：同じ入力からはバイト単位で同一の出力を返す。
   生成日時やランダム値は埋め込まない。並び順は作品IDで固定する。
   sitemap の lastmod は作品の updatedAt（内容変更時にだけ更新される）のみを使う。 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE_BASE = "https://shishakai-radar.mukudori2026.workers.dev";

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}
function formatDateFull(iso) {
  const d = new Date(iso);
  const w = ["日", "月", "火", "水", "木", "金", "土"][d.getDay()];
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${w}）`;
}
function formatDateTime(iso) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return formatDateFull(iso); /* 時刻未公表 */
  const d = new Date(iso);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${formatDateFull(iso)} ${hh}:${mm}`;
}
function isoDuration(min) {
  if (!min) return null;
  const h = Math.floor(min / 60), m = min % 60;
  return `PT${h ? h + "H" : ""}${m ? m + "M" : ""}` || null;
}

const movies = JSON.parse(readFileSync(join(ROOT, "public/data/movies.json"), "utf8"));
const screenings = JSON.parse(readFileSync(join(ROOT, "public/data/screenings.json"), "utf8"));
const template = readFileSync(join(ROOT, "templates/movie.html"), "utf8");

const sortedMovies = [...movies].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
const screeningsByMovie = new Map();
for (const sc of screenings) {
  if (!screeningsByMovie.has(sc.movieId)) screeningsByMovie.set(sc.movieId, []);
  screeningsByMovie.get(sc.movieId).push(sc);
}

function windowCard(w, sc) {
  const tags = (w.effortTags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join("");
  const snsTags = [];
  if (w.sns) {
    const map = { follow: "フォロー必須", repost: "リポスト応募", quote: "引用リポスト", reply: "リプライ応募", hashtag: "ハッシュタグ投稿", like: "いいね応募" };
    for (const a of w.sns.actions || []) if (map[a]) snsTags.push(`<span class="tag">${map[a]}</span>`);
  }
  const deadline = w.deadlineAt ? `締切： ${esc(formatDateTime(w.deadlineAt))}` : "締切未確認";
  const closed = w.deadlineAt && new Date(w.deadlineAt).getTime() < Date.now();
  let links = "";
  if (!closed) {
    if (w.sns && w.sns.postUrl) links += `<a class="btn-sub" href="${esc(w.sns.postUrl)}" target="_blank" rel="noopener">元の投稿を確認</a> `;
    if (w.url) links += `<a class="btn-primary" href="${esc(w.url)}" target="_blank" rel="noopener">応募ページへ</a>`;
  }
  const snsInfo = w.sns
    ? `<p class="meta">対象アカウント： ${esc(w.sns.accountName || "")}${(w.sns.requiredHashtags || []).length ? " ｜ 必須ハッシュタグ： " + esc(w.sns.requiredHashtags.join(" ")) : ""}</p>`
    : "";
  const picker = ["none", "applied", "won", "lost"].map((s) => {
    const label = { none: "未応募", applied: "応募済み", won: "当選", lost: "落選" }[s];
    return `<button data-set="${s}">${label}</button>`;
  }).join("");
  return `<div class="window-card">
    <p><strong>${esc(w.name)}</strong>${w.organizer ? ` <span class="meta">（${esc(w.organizer)}）</span>` : ""}</p>
    <p class="meta">${deadline}${w.conditions ? " ｜ 条件： " + esc(w.conditions) : ""}</p>
    ${snsTags.length || tags ? `<p class="meta">${snsTags.join("")}${tags}</p>` : ""}
    ${snsInfo}
    <p>${links} <button class="chip" data-status="none" data-window="${esc(w.id)}">未応募</button></p>
    <div class="status-picker" data-picker="${esc(w.id)}">${picker}</div>
    <p class="small-note">出典： ${esc(w.sourceUrl || sc.sourceUrl || "")} ／ 最終確認： ${esc(w.verifiedAt || sc.verifiedAt || "未取得")}</p>
  </div>`;
}

function buildPage(movie) {
  const canonical = `${SITE_BASE}/movies/${movie.id}/`;
  const pageTitle = `${movie.title}の試写会・応募窓口まとめ｜試写会レーダー`;
  const descParts = [];
  if (movie.releaseDate) descParts.push(`公開日：${formatDateFull(movie.releaseDate)}`);
  if (movie.synopsis) descParts.push(movie.synopsis.slice(0, 80));
  const description = `${movie.title}の試写会・舞台挨拶の応募窓口、締切、配信情報をまとめたページ。${descParts.join("。")}`;
  const ogp = movie.posterUrl || `${SITE_BASE}/assets/ogp-default.png`;

  const basic = [];
  if (movie.releaseDate) basic.push(`公開日： ${formatDateFull(movie.releaseDate)}`);
  if (movie.runtimeMin) basic.push(`上映時間： ${movie.runtimeMin}分`);
  if (movie.officialUrl) basic.push(`<a href="${esc(movie.officialUrl)}" target="_blank" rel="noopener">公式サイト</a>`);

  const poster = movie.posterUrl
    ? `<img class="poster-detail" src="${esc(movie.posterUrl)}" alt="${esc(movie.title)} ポスター">`
    : `<div class="poster-detail"></div>`;
  const synopsis = movie.synopsis ? `<h2 class="section-title">あらすじ</h2><p>${esc(movie.synopsis)}</p>` : "";
  const castBits = [];
  if (movie.director) castBits.push(`監督： ${esc(movie.director)}`);
  if ((movie.cast || []).length) castBits.push(`出演： ${movie.cast.map(esc).join("、")}`);
  const cast = castBits.length ? `<h2 class="section-title">キャスト・監督</h2><p>${castBits.join("<br>")}</p>` : "";
  const trailer = movie.trailerYoutubeId
    ? `<h2 class="section-title">公式予告編</h2><div style="position:relative;padding-top:56.25%;"><iframe src="https://www.youtube.com/embed/${esc(movie.trailerYoutubeId)}" title="公式予告編" style="position:absolute;inset:0;width:100%;height:100%;border:0;" allowfullscreen loading="lazy"></iframe></div>`
    : "";

  const myScreenings = (screeningsByMovie.get(movie.id) || []);
  const windows = myScreenings.length
    ? myScreenings.map((sc) => {
        const head = `<h3 style="margin:14px 0 4px;">${esc(sc.type)}${sc.eventDate ? `（${esc(formatDateTime(sc.eventDate))}）` : ""}</h3>`;
        const sorted = [...(sc.windows || [])].sort((a, b) => {
          if (!a.deadlineAt) return 1;
          if (!b.deadlineAt) return -1;
          return new Date(a.deadlineAt) - new Date(b.deadlineAt);
        });
        return head + sorted.map((w) => windowCard(w, sc)).join("");
      }).join("")
    : `<p class="empty-note">現在、募集中の試写会・応募窓口はありません。</p>`;

  let streaming = "";
  const groups = { flatrate: "見放題", rent: "レンタル", buy: "購入" };
  const entries = movie.streaming || [];
  if (entries.length) {
    const byType = {};
    for (const e of entries) (byType[e.type] = byType[e.type] || []).push(e);
    const inner = Object.keys(groups).filter((k) => byType[k]).map((k) => {
      const items = byType[k].map((e) => {
        const price = e.price != null ? `¥${e.price.toLocaleString("ja-JP")}` : "価格未取得";
        const start = e.startDate ? `（${esc(e.startDate)} 配信開始）` : "";
        const name = e.url ? `<a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.service)}</a>` : esc(e.service);
        return `<li>${name}： ${price}${start}</li>`;
      }).join("");
      return `<div class="streaming-group"><strong>${groups[k]}</strong><ul style="margin:4px 0 0;padding-left:20px;">${items}</ul></div>`;
    }).join("");
    streaming = `<h2 class="section-title">配信で観る</h2>${inner}`;
  }

  /* JSON-LD：取得済み項目のみ（未取得は推測で入れない） */
  const ld = { "@context": "https://schema.org", "@type": "Movie", name: movie.title };
  if (movie.synopsis) ld.description = movie.synopsis;
  if (movie.releaseDate) ld.datePublished = movie.releaseDate;
  const dur = isoDuration(movie.runtimeMin);
  if (dur) ld.duration = dur;
  if (movie.posterUrl) ld.image = movie.posterUrl;
  if (movie.director) ld.director = { "@type": "Person", name: movie.director };
  if ((movie.cast || []).length) ld.actor = movie.cast.map((c) => ({ "@type": "Person", name: c }));
  const jsonld = [ld];
  for (const sc of myScreenings) {
    if (!sc.eventDate) continue;
    const ev = { "@context": "https://schema.org", "@type": "Event", name: `${movie.title} ${sc.type}`, startDate: sc.eventDate };
    if (sc.venue) ev.location = { "@type": "Place", name: sc.venue };
    jsonld.push(ev);
  }

  return template
    .replaceAll("{{PAGE_TITLE}}", esc(pageTitle))
    .replaceAll("{{PAGE_DESCRIPTION}}", esc(description))
    .replaceAll("{{CANONICAL}}", canonical)
    .replaceAll("{{OGP_IMAGE}}", esc(ogp))
    .replaceAll("{{JSONLD}}", JSON.stringify(jsonld.length === 1 ? jsonld[0] : jsonld))
    .replaceAll("{{MOVIE_ID}}", movie.id)
    .replaceAll("{{MOVIE_TITLE}}", esc(movie.title))
    .replaceAll("{{BASIC_INFO}}", basic.join(" ｜ "))
    .replaceAll("{{POSTER_BLOCK}}", poster)
    .replaceAll("{{SYNOPSIS_BLOCK}}", synopsis)
    .replaceAll("{{CAST_BLOCK}}", cast)
    .replaceAll("{{TRAILER_BLOCK}}", trailer)
    .replaceAll("{{WINDOWS_BLOCK}}", windows)
    .replaceAll("{{STREAMING_BLOCK}}", streaming)
    .replaceAll("{{SOURCE_LINE}}", `出典： ${esc(movie.sourceUrl || "未取得")} ／ 最終更新： ${esc(movie.updatedAt || "未取得")}`);
}

/* 生成（既存の生成物で、データに無い作品IDのディレクトリは掃除する） */
const moviesDir = join(ROOT, "public/movies");
mkdirSync(moviesDir, { recursive: true });
const keep = new Set(sortedMovies.map((m) => m.id));
for (const name of readdirSync(moviesDir)) {
  if (!keep.has(name)) rmSync(join(moviesDir, name), { recursive: true, force: true });
}
for (const movie of sortedMovies) {
  const dir = join(moviesDir, movie.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.html"), buildPage(movie));
}

/* sitemap：lastmod は updatedAt の日付部分のみ */
const urls = [
  { loc: `${SITE_BASE}/` },
  { loc: `${SITE_BASE}/list.html` },
  ...sortedMovies.map((m) => ({
    loc: `${SITE_BASE}/movies/${m.id}/`,
    lastmod: m.updatedAt ? String(m.updatedAt).slice(0, 10) : null
  }))
];
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  urls.map((u) => `  <url>\n    <loc>${u.loc}</loc>${u.lastmod ? `\n    <lastmod>${u.lastmod}</lastmod>` : ""}\n  </url>`).join("\n") +
  `\n</urlset>\n`;
writeFileSync(join(ROOT, "public/sitemap.xml"), sitemap);

console.log(`generated ${sortedMovies.length} movie page(s) + sitemap.xml`);
