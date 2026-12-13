"use strict";

// ---------------------------------------------------------------- data

const DATA = { index: null, seasons: {} };

// The league comes from the address (?league=euroleague), else the last one picked, else GBL.
const LEAGUE = (() => {
  const asked = new URLSearchParams(location.search).get("league") || localStorage.getItem("league") || "gbl";
  return /^[a-z]+$/.test(asked) ? asked : "gbl";
})();
const BASE = `data/${LEAGUE}/`;
const LG = () => DATA.index.league;            // {key, name, short, source, source_url}

async function loadIndex() {
  const r = await fetch(BASE + "index.json", { cache: "no-cache" });
  if (!r.ok && LEAGUE !== "gbl") { localStorage.removeItem("league"); location.search = "?league=gbl"; return; }
  DATA.index = await r.json();
  localStorage.setItem("league", LEAGUE);
  try { DATA.leagues = await (await fetch("data/leagues.json", { cache: "no-cache" })).json(); }
  catch { DATA.leagues = [LG()]; }
}

async function loadSeason(key) {
  if (!DATA.seasons[key]) {
    const r = await fetch(`${BASE}season_${key}.json`, { cache: "no-cache" });
    const s = await r.json();
    s.key = key;
    s.teamById = Object.fromEntries(s.teams.map(t => [t.team_id, t]));
    s.gameById = Object.fromEntries(s.games.map(g => [g.game_id, g]));
    const c = s.log_cols;
    s.logRows = s.logs.map(a => Object.fromEntries(c.map((k, i) => [k, a[i]])));
    s.teamRowByGame = {};
    for (const t of s.team_rows) s.teamRowByGame[`${t.game_id}_${t.team_id}`] = t;
    DATA.seasons[key] = s;
  }
  return DATA.seasons[key];
}

const allPhases = () => DATA.index.seasons.flatMap(s => s.phases.map(p => ({ ...p, season: s.name, cid: s.championship_id })));
const defaultKey = () => allPhases()[0]?.key;
const phaseByKey = key => allPhases().find(p => p.key === key);

const playerName = id => DATA.index.players[id] || id;
const teamName = id => (id === "TOT" ? "2 teams" : DATA.index.teams[id] || id);
function teamShort(id) {
  const n = teamName(id);
  return n.length <= 14 ? n : n.split(" ")[0];
}

// ---------------------------------------------------------------- formatting

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const isNum = v => typeof v === "number" && isFinite(v);
const F = {
  int: v => (isNum(v) ? String(Math.round(v)) : ""),
  f1: v => (isNum(v) ? v.toFixed(1) : ""),
  f2: v => (isNum(v) ? v.toFixed(2) : ""),
  pct3: v => (isNum(v) ? (v >= 1 ? v.toFixed(3) : v.toFixed(3).replace(/^0/, "").replace(/^-0/, "-")) : ""),
  pct1: v => (isNum(v) ? v.toFixed(1) : ""),
  sgn1: v => (isNum(v) ? (v > 0 ? "+" : "") + v.toFixed(1) : ""),
  min: v => (isNum(v) ? `${Math.floor(v / 60)}:${String(Math.round(v % 60)).padStart(2, "0")}` : ""),
};
const signClass = v => (isNum(v) ? (v > 0 ? "pos" : v < 0 ? "neg" : "") : "");

function playerLink(id, s) { return `<a href="#/player/${id}${s ? `?s=${s}` : ""}">${esc(playerName(id))}</a>`; }
function teamLink(id, s, short = true) {
  if (id === "TOT") return "TOT";
  return `<a href="#/team/${id}?s=${s}" title="${esc(teamName(id))}">${esc(short ? teamShort(id) : teamName(id))}</a>`;
}

// ---------------------------------------------------------------- sortable tables

const SORT = {};   // table id -> {key, asc}

function table(id, cols, rows, opts = {}) {
  const st = SORT[id] || (SORT[id] = { key: opts.sortKey ?? null, asc: opts.asc ?? false });
  let data = rows.slice();
  if (st.key) {
    const col = cols.find(c => c.key === st.key);
    if (col) {
      const get = col.sort || col.get || (r => r[col.key]);
      data.sort((a, b) => {
        const x = get(a), y = get(b);
        if (x == null && y == null) return 0;
        if (x == null) return 1;
        if (y == null) return -1;
        const d = typeof x === "string" ? x.localeCompare(y) : x - y;
        return st.asc ? d : -d;
      });
    }
  }
  const head = cols.map(c => {
    const cls = [c.l ? "l" : "", st.key === c.key ? "sorted" : "", st.key === c.key && st.asc ? "asc" : "", c.nosort ? "nosort" : ""].join(" ");
    return `<th class="${cls}" data-key="${c.key}" title="${esc(c.title || GLOSSARY[c.label]?.[0] || c.label)}">${esc(c.label)}</th>`;
  }).join("");
  const body = data.map((r, i) => `<tr class="${r._cls || ""}">${cols.map(c => {
    const v = c.get ? c.get(r) : r[c.key];
    const html = c.html ? c.html(r, i) : c.fmt ? c.fmt(v) : esc(v);
    const cls = [c.l ? "l" : "", c.cls ? (typeof c.cls === "function" ? c.cls(v, r) : c.cls) : ""].join(" ");
    return `<td class="${cls}">${html}</td>`;
  }).join("")}</tr>`).join("");
  const foot = opts.foot ? `<tfoot>${opts.foot}</tfoot>` : "";
  return `<div class="table-wrap"><table class="stats" data-table="${id}"><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table></div>`;
}

document.addEventListener("click", e => {
  const th = e.target.closest("table.stats th");
  if (!th || th.classList.contains("nosort")) return;
  const id = th.closest("table").dataset.table;
  const key = th.dataset.key;
  const st = SORT[id] || (SORT[id] = {});
  if (st.key === key) st.asc = !st.asc;
  else { st.key = key; st.asc = th.classList.contains("l"); }
  route();
});

// ---------------------------------------------------------------- column sets

const rk = { key: "_rk", label: "#", nosort: true, html: (r, i) => i + 1, cls: "rk" };
const perGame = (k, d = 1) => ({ key: k + "_pg", label: k.toUpperCase(), get: r => r[k] / r.g, fmt: d === 1 ? F.f1 : F.f2 });

function basicCols(mode) {
  // mode: per_game | totals | per40
  const val = (r, k) => (mode === "totals" ? r[k] : mode === "per40" ? (r.mp ? (r[k] * 40) / r.mp : null) : r[k] / r.g);
  const fmt = mode === "totals" ? F.int : F.f1;
  const c = (k, label) => ({ key: `${mode}_${k}`, label, get: r => val(r, k), fmt });
  return [
    { key: "g", label: "G", fmt: F.int },
    mode === "per_game" ? { key: "mpg", label: "MP", get: r => r.mp / r.g, fmt: F.f1 } : { key: "mp", label: "MP", fmt: F.int },
    c("fg", "FG"), c("fga", "FGA"), { key: "fg_pct", label: "FG%", fmt: F.pct3 },
    c("fg3", "3P"), c("fg3a", "3PA"), { key: "fg3_pct", label: "3P%", fmt: F.pct3 },
    { key: `${mode}_fg2`, label: "2P", get: r => val({ ...r, fg2: r.fg - r.fg3, g: r.g, mp: r.mp }, "fg2"), fmt },
    { key: `${mode}_fg2a`, label: "2PA", get: r => val({ ...r, fg2a: r.fga - r.fg3a }, "fg2a"), fmt },
    { key: "fg2_pct", label: "2P%", get: r => (r.fga - r.fg3a ? (r.fg - r.fg3) / (r.fga - r.fg3a) : null), fmt: F.pct3 },
    { key: "efg_pct", label: "eFG%", fmt: F.pct3 },
    c("ft", "FT"), c("fta", "FTA"), { key: "ft_pct", label: "FT%", fmt: F.pct3 },
    c("orb", "ORB"), c("drb", "DRB"), c("trb", "TRB"), c("ast", "AST"), c("stl", "STL"),
    c("blk", "BLK"), c("tov", "TOV"), c("pf", "PF"), c("pfd", "PFD"), c("pts", "PTS"),
  ];
}

const advancedCols = () => [
  { key: "g", label: "G", fmt: F.int },
  { key: "mp", label: "MP", fmt: F.int },
  { key: "per", label: "PER", fmt: F.f1 },
  { key: "ts_pct", label: "TS%", fmt: F.pct3 },
  { key: "fg3a_rate", label: "3PAr", fmt: F.pct3 },
  { key: "fta_rate", label: "FTr", fmt: F.pct3 },
  { key: "orb_pct", label: "ORB%", fmt: F.pct1 },
  { key: "drb_pct", label: "DRB%", fmt: F.pct1 },
  { key: "trb_pct", label: "TRB%", fmt: F.pct1 },
  { key: "ast_pct", label: "AST%", fmt: F.pct1 },
  { key: "stl_pct", label: "STL%", fmt: F.pct1 },
  { key: "blk_pct", label: "BLK%", fmt: F.pct1 },
  { key: "tov_pct", label: "TOV%", fmt: F.pct1 },
  { key: "usg_pct", label: "USG%", fmt: F.pct1 },
  { key: "ortg", label: "ORtg", fmt: F.int },
  { key: "drtg", label: "DRtg", fmt: F.int },
  { key: "ows", label: "OWS", fmt: F.f1 },
  { key: "dws", label: "DWS", fmt: F.f1 },
  { key: "ws", label: "WS", fmt: F.f1 },
  { key: "ws_40", label: "WS/40", fmt: F.pct3 },
  { key: "obpm", label: "OBPM", fmt: F.sgn1, cls: signClass },
  { key: "dbpm", label: "DBPM", fmt: F.sgn1, cls: signClass },
  { key: "bpm", label: "BPM", fmt: F.sgn1, cls: signClass },
  { key: "vorp", label: "VORP", fmt: F.f1 },
];

// ---------------------------------------------------------------- routing helpers

function parseHash() {
  const h = location.hash.replace(/^#\/?/, "");
  const [path, q] = h.split("?");
  const parts = path.split("/").filter(Boolean);
  const params = Object.fromEntries(new URLSearchParams(q || ""));
  return { parts, params };
}
function hashWith(params) {
  const { parts, params: cur } = parseHash();
  const merged = { ...cur, ...params };
  Object.keys(merged).forEach(k => (merged[k] === "" || merged[k] == null) && delete merged[k]);
  const qs = new URLSearchParams(merged).toString();
  return `#/${parts.join("/")}${qs ? "?" + qs : ""}`;
}
const app = () => document.getElementById("app");

function setNav(section) {
  document.querySelectorAll("nav a").forEach(a => a.classList.toggle("active", a.dataset.nav === section));
}

function seasonTitle(s) { return `${s.season} · ${s.phase}`; }

function qualified(s, r) {
  // leaders: at least 15 minutes per team game and half of the team's games
  const tg = r.team_id === "TOT" ? Math.max(...s.teams.map(t => t.g)) : s.teamById[r.team_id]?.g || 0;
  return r.mp >= 15 * tg && r.g >= tg / 2;
}

// ---------------------------------------------------------------- pages

async function pageHome(key) {
  const s = await loadSeason(key);
  setNav("");
  const rows = s.players.filter(r => r.stint !== "partial" && qualified(s, r));
  const card = (title, k, fmt, desc = true) => {
    const top = rows.slice().sort((a, b) => (desc ? b[k] - a[k] : a[k] - b[k])).slice(0, 8);
    return `<div class="card"><h3 title="${esc(GLOSSARY[title]?.[0] || "")}">${title}</h3><ol>${top.map(r =>
      `<li><span>${playerLink(r.player_id, key)}<span class="t">${esc(teamShort(r.team_id))}</span></span><span class="v">${fmt(r[k])}</span></li>`).join("")}</ol></div>`;
  };
  const ppg = rows.map(r => ({ ...r, ppg: r.pts / r.g, rpg: r.trb / r.g, apg: r.ast / r.g }));
  const cardPg = (title, k) => {
    const top = ppg.slice().sort((a, b) => b[k] - a[k]).slice(0, 8);
    return `<div class="card"><h3>${title}</h3><ol>${top.map(r =>
      `<li><span>${playerLink(r.player_id, key)}<span class="t">${esc(teamShort(r.team_id))}</span></span><span class="v">${F.f1(r[k])}</span></li>`).join("")}</ol></div>`;
  };
  app().innerHTML = `
    ${hero(s, key)}
    <h2>Leaders · ${esc(s.season)} ${esc(s.phase)}</h2>
    <p class="subtitle">${s.games.length} games played · leaders need 15 min per team game and half the team's games</p>
    <div class="grid">
      ${card("PER", "per", F.f1)}
      ${card("WS", "ws", F.f1)}
      ${card("BPM", "bpm", F.sgn1)}
      ${card("VORP", "vorp", F.f1)}
      ${card("WS/40", "ws_40", F.pct3)}
      ${card("TS%", "ts_pct", F.pct3)}
      ${card("USG%", "usg_pct", F.pct1)}
      ${card("OBPM", "obpm", F.sgn1)}
      ${card("DBPM", "dbpm", F.sgn1)}
      ${cardPg("Points per game", "ppg")}
      ${cardPg("Rebounds per game", "rpg")}
      ${cardPg("Assists per game", "apg")}
    </div>
    <h2>Team ratings</h2>
    ${teamTable(s, "home-teams")}
    <p class="note">Ratings are points per 100 possessions. Adj Net is adjusted for strength of schedule and is what team BPMs add up to.</p>`;
}

// Home page banner: giant word over orbit lines, halftone ball on a black band.
function hero(s, key) {
  const rings = [300, 420, 540, 660, 780].map(r => `<circle cx="800" cy="900" r="${r}"/>`).join("");
  const marker = (x, y) => `<circle class="mark" cx="${x}" cy="${y}" r="6"/>
    <path class="bracket" d="M${x - 13} ${y - 7}v-6h6M${x + 7} ${y - 13}h6v6M${x + 13} ${y + 7}v6h-6M${x - 7} ${y + 13}h-6v-6"/>`;
  const seams = `<path d="M50 0V100M0 50H100"/>
    <path d="M15 8C38 30 38 70 15 92"/><path d="M85 8C62 30 62 70 85 92"/>`;
  return `<section class="hero">
    <svg class="orbits" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      ${rings}<line x1="110" y1="480" x2="270" y2="720"/><line x1="1470" y1="500" x2="1310" y2="700"/>
      ${marker(110, 480)}${marker(1470, 500)}
    </svg>
    <div class="band"></div>
    <div class="hero-meta left">Advanced stats for the ${esc(LG().name)}, worked out from every ${esc(LG().source)} box score</div>
    <div class="hero-meta right">${esc(s.season)} · ${esc(s.phase)}<br>${s.games.length} games · ${s.teams.length} teams</div>
    <h1 class="mega${LG().short.length > 4 ? " long" : ""}">${LG().short.length > 4 ? esc(LG().short) : esc(LG().short) + " Stats"}</h1>
    <div class="ball"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${seams}</svg></div>
    <div class="hero-copy">
      <span class="tag">Beyond the box score</span>
      <p>PER, true shooting, usage, win shares and box plus/minus for every player in the league</p>
      <div class="btns"><a class="btn" href="#/players?s=${key}">Players</a><a class="btn accent" href="#/career">Career leaders</a></div>
    </div>
  </section>`;
}

function teamTable(s, id) {
  const cols = [
    rk,
    { key: "name", label: "Team", l: true, get: r => teamName(r.team_id), html: r => teamLink(r.team_id, s.key, false) },
    { key: "g", label: "G", fmt: F.int },
    { key: "w", label: "W", fmt: F.int },
    { key: "l", label: "L", fmt: F.int },
    { key: "pts_pg", label: "PTS", get: r => r.pts / r.g, fmt: F.f1 },
    { key: "opp_pg", label: "Opp PTS", get: r => r.opp_pts / r.g, fmt: F.f1 },
    { key: "mov", label: "MOV", fmt: F.sgn1, cls: signClass },
    { key: "pace", label: "Pace", fmt: F.f1 },
    { key: "ortg", label: "ORtg", fmt: F.f1 },
    { key: "drtg", label: "DRtg", fmt: F.f1 },
    { key: "nrtg", label: "NRtg", fmt: F.sgn1, cls: signClass },
    { key: "adj_o", label: "Adj O", fmt: F.sgn1, cls: signClass, title: "Offense vs league average per 100, adjusted for opponents" },
    { key: "adj_d", label: "Adj D", fmt: F.sgn1, cls: signClass, title: "Defense vs league average per 100 (positive = better), adjusted for opponents" },
    { key: "adj_net", label: "Adj Net", fmt: F.sgn1, cls: signClass, title: "Adjusted net rating per 100 possessions" },
    { key: "ts", label: "TS%", get: r => r.pts / (2 * (r.fga + 0.44 * r.fta)), fmt: F.pct3 },
    { key: "efg", label: "eFG%", get: r => (r.fg + 0.5 * r.fg3) / r.fga, fmt: F.pct3 },
    { key: "tovp", label: "TOV%", get: r => (100 * r.tov) / (r.fga + 0.44 * r.fta + r.tov), fmt: F.pct1 },
    { key: "orbp", label: "ORB%", get: r => (100 * r.orb) / (r.orb + r.opp_drb), fmt: F.pct1 },
    { key: "ftr", label: "FT/FGA", get: r => r.ft / r.fga, fmt: F.pct3 },
    { key: "oefg", label: "Opp eFG%", get: r => (r.opp_fg + 0.5 * r.opp_fg3) / r.opp_fga, fmt: F.pct3 },
    { key: "otov", label: "Opp TOV%", get: r => (100 * r.opp_tov) / (r.opp_fga + 0.44 * r.opp_fta + r.opp_tov), fmt: F.pct1 },
    { key: "drbp", label: "DRB%", get: r => (100 * r.drb) / (r.drb + r.opp_orb), fmt: F.pct1 },
    { key: "oftr", label: "Opp FT/FGA", get: r => r.opp_ft / r.opp_fga, fmt: F.pct3 },
  ];
  return table(id, cols, s.teams, { sortKey: "adj_net" });
}

async function pagePlayers(key, params) {
  const s = await loadSeason(key);
  setNav("players");
  const view = params.view || "advanced";
  const minMp = params.min != null ? Number(params.min) : 50;
  const team = params.team || "";
  let rows = s.players.filter(r => (team ? r.team_id === team : r.stint !== "partial") && r.mp >= minMp);
  const base = [rk,
    { key: "player", label: "Player", l: true, get: r => playerName(r.player_id), html: r => playerLink(r.player_id, key) },
    { key: "team", label: "Team", l: true, get: r => teamShort(r.team_id), html: r => teamLink(r.team_id, key) }];
  const cols = base.concat(view === "advanced" ? advancedCols() : basicCols(view));
  const tabs = [["advanced", "Advanced"], ["per_game", "Per game"], ["totals", "Totals"], ["per40", "Per 40 min"]]
    .map(([v, l]) => `<a href="${hashWith({ view: v })}" class="${v === view ? "active" : ""}">${l}</a>`).join("");
  const teamOpts = s.teams.slice().sort((a, b) => teamName(a.team_id).localeCompare(teamName(b.team_id)))
    .map(t => `<option value="${t.team_id}" ${t.team_id === team ? "selected" : ""}>${esc(teamName(t.team_id))}</option>`).join("");
  app().innerHTML = `
    <h1>Player stats</h1>
    <p class="subtitle">${esc(seasonTitle(s))}</p>
    <div class="controls">
      <div class="tabs">${tabs}</div>
      <label class="inline">Team <select id="f-team"><option value="">All teams</option>${teamOpts}</select></label>
      <label class="inline">Min. minutes <input id="f-min" type="number" min="0" step="10" value="${minMp}"></label>
      <span class="muted">${rows.length} players</span>
    </div>
    ${table("players-" + view, cols, rows, { sortKey: view === "advanced" ? "ws" : `${view}_pts` })}
    <p class="note">Players who changed teams have a combined row (team "TOT"). Hover a column header for its definition.</p>`;
  document.getElementById("f-team").onchange = e => (location.hash = hashWith({ team: e.target.value }));
  document.getElementById("f-min").onchange = e => (location.hash = hashWith({ min: e.target.value }));
}

async function pageTeams(key) {
  const s = await loadSeason(key);
  setNav("teams");
  app().innerHTML = `<h1>Teams</h1><p class="subtitle">${esc(seasonTitle(s))}</p>
    ${teamTable(s, "teams")}
    <p class="note">The last eight columns are Dean Oliver's four factors (eFG%, TOV%, ORB%, FT/FGA) for offense and then for defense.</p>`;
}

function rankOf(list, value, desc = true) {
  const sorted = list.slice().sort((a, b) => (desc ? b - a : a - b));
  return sorted.indexOf(value) + 1;
}

async function pageTeam(id, key) {
  const s = await loadSeason(key);
  setNav("teams");
  const t = s.teamById[id];
  if (!t) { app().innerHTML = `<h1>${esc(teamName(id))}</h1><p>No games in ${esc(seasonTitle(s))}.</p>`; return; }
  const stat = (k, label, fmt, desc = true) =>
    `<div class="stat"><div class="k">${label}</div><div class="v">${fmt(t[k])}</div><div class="r">${ordinal(rankOf(s.teams.map(x => x[k]), t[k], desc))} of ${s.teams.length}</div></div>`;
  const roster = s.players.filter(r => r.team_id === id);
  const base = [rk, { key: "player", label: "Player", l: true, get: r => playerName(r.player_id), html: r => playerLink(r.player_id, key) }];
  const games = s.games.filter(g => g.home_team_id === id || g.away_team_id === id);
  let w = 0, l = 0;
  const gameRows = games.map(g => {
    const home = g.home_team_id === id;
    const opp = home ? g.away_team_id : g.home_team_id;
    const us = home ? g.home_pts : g.away_pts, them = home ? g.away_pts : g.home_pts;
    us > them ? w++ : l++;
    return { ...g, opp, home, us, them, win: us > them, rec: `${w}-${l}` };
  });
  const gcols = [
    { key: "round", label: "Rd", fmt: v => String(Number(v)) },
    { key: "game_date", label: "Date", l: true },
    { key: "ha", label: "", l: true, nosort: true, get: r => (r.home ? "" : "@") },
    { key: "opp", label: "Opponent", l: true, get: r => teamName(r.opp), html: r => teamLink(r.opp, key, false) },
    { key: "res", label: "Result", l: true, get: r => r.us - r.them,
      html: r => `<span class="${r.win ? "w" : "L"}">${r.win ? "W" : "L"}</span> <a href="#/game/${r.game_id}?s=${key}">${r.us}-${r.them}${r.num_ot ? ` (${r.num_ot}OT)` : ""}</a>` },
    { key: "rec", label: "Record", nosort: true },
  ];
  app().innerHTML = `
    <h1>${esc(teamName(id))}</h1>
    <p class="subtitle">${esc(seasonTitle(s))} · ${t.w}-${t.l}</p>
    <div class="summary">
      ${stat("adj_net", "Adj Net", F.sgn1)}${stat("nrtg", "Net Rtg", F.sgn1)}${stat("ortg", "Off Rtg", F.f1)}
      ${stat("drtg", "Def Rtg", F.f1, false)}${stat("pace", "Pace", F.f1)}${stat("mov", "MOV", F.sgn1)}
    </div>
    <h2>Advanced</h2>
    ${table("team-adv", base.concat(advancedCols()), roster, { sortKey: "mp" })}
    <h2>Per game</h2>
    ${table("team-pg", base.concat(basicCols("per_game")), roster, { sortKey: "per_game_pts" })}
    <h2>Games</h2>
    ${table("team-games", gcols, gameRows, { sortKey: "game_date", asc: true })}`;
}

function ordinal(n) { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }

function gameScore(r) {
  const fg = r.fg2m + r.fg3m, fga = r.fg2a + r.fg3a;
  return r.pts + 0.4 * fg - 0.7 * fga - 0.4 * (r.fta - r.ftm) + 0.7 * r.oreb + 0.3 * r.dreb + r.stl + 0.7 * r.ast + 0.7 * r.blk - 0.4 * r.fouls_committed - r.tov;
}

const boxCols = () => [
  { key: "seconds", label: "MP", fmt: F.min },
  { key: "fg", label: "FG", get: r => r.fg2m + r.fg3m, fmt: F.int },
  { key: "fga", label: "FGA", get: r => r.fg2a + r.fg3a, fmt: F.int },
  { key: "fg3m", label: "3P", fmt: F.int },
  { key: "fg3a", label: "3PA", fmt: F.int },
  { key: "ftm", label: "FT", fmt: F.int },
  { key: "fta", label: "FTA", fmt: F.int },
  { key: "oreb", label: "ORB", fmt: F.int },
  { key: "dreb", label: "DRB", fmt: F.int },
  { key: "reb", label: "TRB", fmt: F.int },
  { key: "ast", label: "AST", fmt: F.int },
  { key: "stl", label: "STL", fmt: F.int },
  { key: "blk", label: "BLK", fmt: F.int },
  { key: "tov", label: "TOV", fmt: F.int },
  { key: "fouls_committed", label: "PF", fmt: F.int },
  { key: "pts", label: "PTS", fmt: F.int },
  { key: "ts", label: "TS%", get: r => { const a = r.fg2a + r.fg3a + 0.44 * r.fta; return a ? r.pts / (2 * a) : null; }, fmt: F.pct3 },
  { key: "gmsc", label: "GmSc", get: gameScore, fmt: F.f1 },
];

async function pagePlayer(id, key) {
  setNav("players");
  const keys = DATA.index.player_seasons[id] || [];
  if (!keys.length) { app().innerHTML = `<h1>${esc(playerName(id))}</h1><p>No stats.</p>`; return; }
  const career = await (await fetch(`${BASE}players/${id}.json`, { cache: "no-cache" })).json();
  const order = allPhases().map(p => p.key);
  const label = k => { const p = phaseByKey(k); return p ? `${p.season} ${p.name === "Playoffs" ? "Playoffs" : ""}`.trim() : k; };
  const rows = career
    .map(r => ({ ...r, _season: label(r.key), _key: r.key, _cls: r.stint === "partial" ? "partial" : "" }))
    .sort((a, b) => order.indexOf(b._key) - order.indexOf(a._key) || (a.stint === "total" ? -1 : 1));
  const regular = rows.filter(r => !r._season.endsWith("Playoffs"));
  const playoffs = rows.filter(r => r._season.endsWith("Playoffs"));
  const sel = key && keys.includes(key) ? key : keys[0];
  const cur = await loadSeason(sel);
  const main = rows.filter(r => r._key === sel && r.stint !== "partial")[0];
  const seasonCol = [{ key: "_season", label: "Season", l: true },
    { key: "team", label: "Team", l: true, get: r => teamShort(r.team_id), html: r => teamLink(r.team_id, r._key) }];
  const stat = (label, v, fmt) => `<div class="stat"><div class="k">${label}</div><div class="v">${fmt(v)}</div></div>`;

  const log = cur.logRows.filter(r => r.player_id === id && r.seconds > 0).map(r => {
    const g = cur.gameById[r.game_id];
    const home = g.home_team_id === r.team_id;
    const us = home ? g.home_pts : g.away_pts, them = home ? g.away_pts : g.home_pts;
    return { ...r, date: g.game_date, round: g.round, opp: home ? g.away_team_id : g.home_team_id, home, us, them };
  });
  const logCols = [
    { key: "date", label: "Date", l: true },
    { key: "ha", label: "", nosort: true, get: r => (r.home ? "" : "@") },
    { key: "opp", label: "Opp", l: true, get: r => teamShort(r.opp), html: r => teamLink(r.opp, sel) },
    { key: "res", label: "Result", l: true, get: r => r.us - r.them,
      html: r => `<span class="${r.us > r.them ? "w" : "L"}">${r.us > r.them ? "W" : "L"}</span> <a href="#/game/${r.game_id}?s=${sel}">${r.us}-${r.them}</a>` },
  ].concat(boxCols());

  const seasonOpts = keys.slice().sort((a, b) => order.indexOf(a) - order.indexOf(b))
    .map(k => `<option value="${k}" ${k === sel ? "selected" : ""}>${esc(label(k) + (label(k).endsWith("Playoffs") ? "" : " Regular season"))}</option>`).join("");
  const careerRow = list => {
    const t = list.filter(r => r.stint !== "partial");
    if (t.length < 2) return "";
    const sum = k => t.reduce((a, r) => a + (r[k] || 0), 0);
    const g = sum("g"), mp = sum("mp");
    const wavg = k => t.reduce((a, r) => a + (r[k] || 0) * r.mp, 0) / mp;
    return { g, mp, pts: sum("pts"), trb: sum("trb"), ast: sum("ast"), ws: sum("ws"), vorp: sum("vorp"),
      per: wavg("per"), bpm: wavg("bpm"), ts: sum("pts") / (2 * (sum("fga") + 0.44 * sum("fta"))), seasons: t.length };
  };
  const careerLine = (list, title) => {
    const c = careerRow(list);
    return c ? `<p class="note"><b>${title}:</b> ${c.seasons} seasons, ${c.g} games, ${F.f1(c.pts / c.g)} pts, ${F.f1(c.trb / c.g)} reb, ${F.f1(c.ast / c.g)} ast per game ·
      TS% ${F.pct3(c.ts)} · PER ${F.f1(c.per)} · WS ${F.f1(c.ws)} · BPM ${F.sgn1(c.bpm)} · VORP ${F.f1(c.vorp)}</p>` : "";
  };
  app().innerHTML = `
    <h1>${esc(playerName(id))}</h1>
    <p class="subtitle">${main ? `${esc(teamName(main.team_id))} · ${esc(seasonTitle(cur))}` : ""}</p>
    ${main ? `<div class="summary">
      ${stat("PTS", main.pts / main.g, F.f1)}${stat("TRB", main.trb / main.g, F.f1)}${stat("AST", main.ast / main.g, F.f1)}
      ${stat("MP", main.mp / main.g, F.f1)}${stat("TS%", main.ts_pct, F.pct3)}${stat("PER", main.per, F.f1)}
      ${stat("WS", main.ws, F.f1)}${stat("BPM", main.bpm, F.sgn1)}${stat("VORP", main.vorp, F.f1)}
    </div>` : ""}
    <p class="note">Estimated position ${main ? F.f1(main.position) : "–"} (1 = point guard, 5 = center) · offensive role ${main ? F.f1(main.off_role) : "–"} (1 = creator, 5 = receiver), as used by BPM.</p>
    <h2>Per game</h2>
    ${table("pl-pg", seasonCol.concat(basicCols("per_game")), regular, { sortKey: null })}
    ${careerLine(regular, "Career, regular season")}
    <h2>Advanced</h2>
    ${table("pl-adv", seasonCol.concat(advancedCols()), regular, { sortKey: null })}
    ${playoffs.length ? `<h2>Playoffs: per game</h2>
    ${table("pl-po-pg", seasonCol.concat(basicCols("per_game")), playoffs, { sortKey: null })}
    ${careerLine(playoffs, "Career, playoffs")}
    <h2>Playoffs: advanced</h2>
    ${table("pl-po-adv", seasonCol.concat(advancedCols()), playoffs, { sortKey: null })}` : ""}
    <h2>Game log ${keys.length > 1 ? `<select id="log-season">${seasonOpts}</select>` : `<span class="muted">· ${esc(seasonTitle(cur))}</span>`}</h2>
    ${table("pl-log", logCols, log, { sortKey: "date", asc: true })}`;
  const ls = document.getElementById("log-season");
  if (ls) ls.onchange = e => (location.hash = hashWith({ s: e.target.value }));
}

async function pageGames(key) {
  const s = await loadSeason(key);
  setNav("games");
  const byRound = {};
  for (const g of s.games) (byRound[g.round] = byRound[g.round] || []).push(g);
  const rounds = Object.keys(byRound).sort().reverse();
  app().innerHTML = `<h1>Games</h1><p class="subtitle">${esc(seasonTitle(s))}</p>` + rounds.map(r => `
    <h2>${esc(byRound[r][0].round_label || "Round " + Number(r))}</h2>
    <div class="table-wrap"><table class="stats"><tbody>${byRound[r].map(g => {
      const hw = g.home_pts > g.away_pts;
      return `<tr><td class="l" style="width:110px">${esc(g.game_date || "")}</td>
        <td class="l">${hw ? "<b>" : ""}${teamLink(g.home_team_id, key, false)}${hw ? "</b>" : ""}</td>
        <td>${g.home_pts}</td><td class="l">–</td><td class="l">${g.away_pts}</td>
        <td class="l">${!hw ? "<b>" : ""}${teamLink(g.away_team_id, key, false)}${!hw ? "</b>" : ""}</td>
        <td class="l">${g.num_ot ? g.num_ot + "OT" : ""}</td>
        <td><a href="#/game/${g.game_id}?s=${key}">Box score</a></td></tr>`;
    }).join("")}</tbody></table></div>`).join("");
}

async function pageGame(id, key) {
  const s = await loadSeason(key);
  setNav("games");
  const g = s.gameById[id];
  if (!g) { app().innerHTML = "<p>Game not found.</p>"; return; }
  const sideTable = tid => {
    const rows = s.logRows.filter(r => r.game_id === id && r.team_id === tid);
    const played = rows.filter(r => r.seconds > 0);
    const sum = k => played.reduce((a, r) => a + (r[k] || 0), 0);
    const team = s.teamRowByGame[`${id}_${tid}`] || {};
    const tot = Object.fromEntries(s.log_cols.slice(3).map(k => [k, sum(k)]));
    tot.oreb += team.oreb || 0; tot.dreb += team.dreb || 0; tot.reb += team.reb || 0; tot.tov += team.tov || 0;
    const cols = [{ key: "player", label: "Player", l: true, get: r => playerName(r.player_id), html: r => playerLink(r.player_id, key) }].concat(boxCols());
    const footCells = (r, label) => `<tr><td class="l">${label}</td>${boxCols().map(c => {
      if (["ts", "gmsc"].includes(c.key) && label !== "Totals") return "<td></td>";
      if (c.key === "gmsc") return "<td></td>";
      const v = c.get ? c.get(r) : r[c.key];
      return `<td>${c.key === "seconds" ? F.int(Math.round(v / 60)) : c.fmt(v)}</td>`;
    }).join("")}</tr>`;
    const teamFoot = `<tr><td class="l">Team</td>${boxCols().map(c =>
      `<td>${{ oreb: team.oreb, dreb: team.dreb, reb: team.reb, tov: team.tov }[c.key] ?? ""}</td>`).join("")}</tr>`;
    return `<h2>${teamLink(tid, key, false)}</h2>` + table(`box-${tid}`, cols, rows.filter(r => r.seconds > 0), { sortKey: "seconds", foot: teamFoot + footCells(tot, "Totals") });
  };
  const periods = g.periods || [];
  const pCols = periods.map((_, i) => `<th>${i < 4 ? "Q" + (i + 1) : "OT" + (i - 3 > 1 ? i - 3 : "")}</th>`).join("");
  const pRow = (tid, idx, pts) => `<tr><td class="l">${teamLink(tid, key, false)}</td>${periods.map(p => `<td>${p[idx]}</td>`).join("")}<td><b>${pts}</b></td></tr>`;
  app().innerHTML = `
    <p class="subtitle">${esc(g.round_label)} · ${esc(g.game_date || "")} ${esc(g.time_text || "")} · ${esc(g.venue || "")}</p>
    <div class="score"><span>${teamLink(g.home_team_id, key, false)}</span><span class="pts">${g.home_pts} – ${g.away_pts}</span><span>${teamLink(g.away_team_id, key, false)}</span></div>
    <div class="table-wrap" style="max-width:520px"><table class="stats"><thead><tr><th class="l nosort">Team</th>${pCols}<th class="nosort">T</th></tr></thead>
      <tbody>${pRow(g.home_team_id, 0, g.home_pts)}${pRow(g.away_team_id, 1, g.away_pts)}</tbody></table></div>
    ${sideTable(g.home_team_id)}${sideTable(g.away_team_id)}
    <p class="note">GmSc is John Hollinger's Game Score. "Team" lists rebounds and turnovers that ${esc(LG().source)} credits to the team rather than a player.</p>`;
}

async function pageCareer(params) {
  setNav("career");
  if (!DATA.career) DATA.career = await (await fetch(BASE + "career.json", { cache: "no-cache" })).json();
  const phase = params.phase === "playoffs" ? "00000002" : "00000001";
  // default cut: 50 regular-season / 10 playoff games, lowered when the data holds fewer (a new league or season)
  const mostG = Math.max(0, ...DATA.career.filter(r => r.phase_id === phase).map(r => r.g));
  const minG = params.ming != null ? Number(params.ming)
    : Math.min(phase === "00000001" ? 50 : 10, Math.max(1, Math.round(mostG * 0.4)));
  const rows = DATA.career.filter(r => r.phase_id === phase && r.g >= minG);
  const pg = (k, label) => ({ key: k + "_pg", label, get: r => r[k] / r.g, fmt: F.f1 });
  const cols = [rk,
    { key: "player", label: "Player", l: true, get: r => playerName(r.player_id), html: r => playerLink(r.player_id) },
    { key: "years", label: "Seasons", l: true, get: r => r.first, html: r => `${r.first}–${String((r.last + 1) % 100).padStart(2, "0")}`, title: "First and last season" },
    { key: "seasons", label: "Yrs", fmt: F.int, title: "Seasons played" },
    { key: "g", label: "G", fmt: F.int }, { key: "mp", label: "MP", fmt: F.int },
    { key: "pts", label: "PTS", fmt: F.int }, { key: "trb", label: "TRB", fmt: F.int }, { key: "ast", label: "AST", fmt: F.int },
    { key: "stl", label: "STL", fmt: F.int }, { key: "blk", label: "BLK", fmt: F.int },
    pg("pts", "PTS/G"), pg("trb", "TRB/G"), pg("ast", "AST/G"),
    { key: "ts_pct", label: "TS%", fmt: F.pct3 }, { key: "per", label: "PER", fmt: F.f1 },
    { key: "ows", label: "OWS", fmt: F.f1 }, { key: "dws", label: "DWS", fmt: F.f1 }, { key: "ws", label: "WS", fmt: F.f1 },
    { key: "ws_40", label: "WS/40", fmt: F.pct3 },
    { key: "obpm", label: "OBPM", fmt: F.sgn1, cls: signClass }, { key: "dbpm", label: "DBPM", fmt: F.sgn1, cls: signClass },
    { key: "bpm", label: "BPM", fmt: F.sgn1, cls: signClass }, { key: "vorp", label: "VORP", fmt: F.f1 },
  ];
  const first = DATA.index.seasons.at(-1)?.name, last = DATA.index.seasons[0]?.name;
  app().innerHTML = `<h1>Career leaders</h1>
    <p class="subtitle">Seasons ${esc(first)} to ${esc(last)} · totals add up every season; PER and BPM are minutes-weighted averages</p>
    <div class="controls">
      <div class="tabs"><a href="${hashWith({ phase: "" })}" class="${phase === "00000001" ? "active" : ""}">Regular season</a><a href="${hashWith({ phase: "playoffs" })}" class="${phase === "00000002" ? "active" : ""}">Playoffs</a></div>
      <label class="inline">Min. games <input id="f-ming" type="number" min="0" step="10" value="${minG}"></label>
      <span class="muted">${rows.length} players</span>
    </div>
    ${table("career-" + phase, cols, rows, { sortKey: "ws" })}`;
  document.getElementById("f-ming").onchange = e => (location.hash = hashWith({ ming: e.target.value }));
}

const GLOSSARY = {
  "G": ["Games played"],
  "MP": ["Minutes played"],
  "PER": ["Player Efficiency Rating: per-minute production adjusted for pace, league average = 15 (John Hollinger)."],
  "TS%": ["True shooting percentage: shooting efficiency that counts 3-pointers and free throws.", "PTS / (2 × (FGA + 0.44 × FTA))"],
  "eFG%": ["Effective field goal percentage: FG% that gives a 3-pointer 1.5 times the credit of a 2-pointer.", "(FG + 0.5 × 3P) / FGA"],
  "3PAr": ["3-point attempt rate: share of field goal attempts that are 3-pointers.", "3PA / FGA"],
  "FTr": ["Free throw attempt rate.", "FTA / FGA"],
  "ORB%": ["Offensive rebound percentage: share of available offensive rebounds the player grabbed while on the court."],
  "DRB%": ["Defensive rebound percentage: share of available defensive rebounds the player grabbed while on the court."],
  "TRB%": ["Total rebound percentage: share of all available rebounds the player grabbed while on the court."],
  "AST%": ["Assist percentage: share of teammate field goals the player assisted while on the court."],
  "STL%": ["Steal percentage: share of opponent possessions ending in a steal by the player while on the court."],
  "BLK%": ["Block percentage: share of opponent 2-point attempts the player blocked while on the court."],
  "TOV%": ["Turnover percentage: turnovers per 100 plays.", "TOV / (FGA + 0.44 × FTA + TOV)"],
  "USG%": ["Usage percentage: share of team plays used by the player while on the court."],
  "ORtg": ["Offensive rating: points produced per 100 possessions used (Dean Oliver)."],
  "DRtg": ["Defensive rating: points allowed per 100 possessions while on the court (Dean Oliver). Lower is better."],
  "OWS": ["Offensive Win Shares: wins contributed by the player's offense."],
  "DWS": ["Defensive Win Shares: wins contributed by the player's defense."],
  "WS": ["Win Shares: estimated wins contributed (OWS + DWS). Team totals come close to actual wins."],
  "WS/40": ["Win Shares per 40 minutes. League average is about .100."],
  "OBPM": ["Offensive Box Plus/Minus: offensive points per 100 possessions above a league-average player."],
  "DBPM": ["Defensive Box Plus/Minus: defensive points per 100 possessions above a league-average player."],
  "BPM": ["Box Plus/Minus 2.0: points per 100 possessions above a league-average player (0.0). +5 is all-league level, -2 is replacement level."],
  "VORP": ["Value Over Replacement Player: BPM above replacement level (-2.0) times share of team minutes, scaled to a full 26-game season."],
  "Pace": ["Possessions per 40 minutes."],
  "NRtg": ["Net rating: ORtg − DRtg (team points per 100 possessions minus opponent points per 100)."],
  "MOV": ["Margin of victory: average point differential per game."],
  "GmSc": ["Game Score: single-game productivity (John Hollinger); 10 is average, 40 is outstanding."],
  "PFD": ["Personal fouls drawn"],
  "PF": ["Personal fouls committed"],
};

function pageGlossary() {
  setNav("glossary");
  app().innerHTML = `<h1>Glossary</h1>
    <p class="subtitle">Formulas follow Basketball-Reference, adapted to 40-minute games. Team rebounds are excluded from rebounding percentages.</p>
    <dl class="glossary">${Object.entries(GLOSSARY).map(([k, [d, f]]) => `<dt>${esc(k)}</dt><dd>${esc(d)}${f ? `<br><code>${esc(f)}</code>` : ""}</dd>`).join("")}</dl>
    <h2>Notes</h2>
    <p>BPM, Win Shares and PER use weights fitted on NBA data, applied unchanged to the ${esc(LG().name)}: they rank its players
    against each other well, but the values are not directly comparable to NBA values. ${esc(LG().source)} does not list positions,
    so BPM estimates each player's position and offensive role from his stats. Early in a season, small samples make all rate stats noisy.</p>`;
}

// ---------------------------------------------------------------- router

async function route() {
  const { parts, params } = parseHash();
  const key = params.s && phaseByKey(params.s) ? params.s : defaultKey();
  const sel = document.getElementById("season-select");
  if (sel.value !== key) sel.value = key;
  const scrollKeep = window.scrollY;
  const sameView = route._last === location.hash;
  route._last = location.hash;
  try {
    switch (parts[0]) {
      case undefined: case "": await pageHome(key); break;
      case "players": await pagePlayers(key, params); break;
      case "teams": await pageTeams(key); break;
      case "team": await pageTeam(parts[1], key); break;
      case "player": await pagePlayer(parts[1], params.s); break;
      case "games": await pageGames(key); break;
      case "game": await pageGame(parts[1], key); break;
      case "glossary": pageGlossary(); break;
      case "career": await pageCareer(params); break;
      case "fantasy": await pageFantasy(params); break;
      default: app().innerHTML = "<h1>Not found</h1>";
    }
  } catch (err) {
    console.error(err);
    app().innerHTML = `<h1>Something went wrong</h1><p class="muted">${esc(err.message)}</p>`;
  }
  window.scrollTo(0, sameView ? scrollKeep : 0);
}

function leagueChrome() {
  const lg = LG();
  document.title = `${lg.short} Advanced Stats`;
  document.querySelector(".brand").innerHTML = `${esc(lg.short)} Stats<span>advanced</span>`;
  const src = document.getElementById("source");
  src.href = lg.source_url; src.textContent = lg.source;
  // league switch: open the same kind of page in the other league (season ids differ between leagues)
  const box = document.getElementById("league-switch");
  const keep = ["players", "teams", "games", "career", "glossary"];
  box.innerHTML = DATA.leagues.map(l => `<a href="?league=${esc(l.key)}#/" data-league="${esc(l.key)}"
    class="${l.key === LEAGUE ? "active" : ""}" title="${esc(l.name)}">${esc(l.short)}</a>`).join("");
  box.querySelectorAll("a").forEach(a => (a.onclick = e => {
    e.preventDefault();
    const page = parseHash().parts[0];
    location.href = `?league=${a.dataset.league}#/${keep.includes(page) ? page : ""}`;
  }));
  box.hidden = DATA.leagues.length < 2;
  document.getElementById("nav-fantasy").hidden = LEAGUE !== "euroleague";
}

async function init() {
  await loadIndex();
  if (!DATA.index) return;
  leagueChrome();
  const sel = document.getElementById("season-select");
  sel.innerHTML = allPhases().map(p => `<option value="${p.key}">${esc(p.season)} · ${esc(p.name)}</option>`).join("");
  sel.onchange = () => (location.hash = hashWith({ s: sel.value }));
  const dl = document.getElementById("player-list");
  const byName = {};
  for (const [id, n] of Object.entries(DATA.index.players)) if (DATA.index.player_seasons[id]) byName[n] = id;
  dl.innerHTML = Object.keys(byName).sort().map(n => `<option value="${esc(n)}">`).join("");
  const search = document.getElementById("search");
  search.onchange = () => { const id = byName[search.value]; if (id) { location.hash = `#/player/${id}`; search.value = ""; } };
  if (DATA.index.updated) document.getElementById("updated").textContent = `Data updated ${DATA.index.updated} UTC`;
  window.addEventListener("hashchange", route);
  route();
}

// wait for every script (fantasy.js) before routing
if (document.readyState === "complete") init(); else window.addEventListener("load", init);

// ---------------------------------------------------------------- light / dark theme
(function themeToggle() {
  const btn = document.getElementById("theme-toggle");
  const paint = () => {
    const dark = document.documentElement.dataset.theme === "dark";
    btn.textContent = dark ? "☀" : "☾";
    btn.title = btn.ariaLabel = dark ? "Switch to light theme" : "Switch to dark theme";
  };
  btn.onclick = () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("theme", next);
    paint();
  };
  paint();
})();
