"use strict";
// EuroLeague Fantasy roster builder: projections come from fantasy.json (fantasy.py); the roster search runs here.

const FANTASY = { data: null };
const FSTORE = "elf-v1";
const fstate = () => {
  const s = JSON.parse(localStorage.getItem(FSTORE) || "{}");
  return Object.assign({ prices: {}, locks: [], outs: [], mine: null, horizon: 1, budget: 100, bank: 0, transfers: 4, built: null }, s);
};
const fsave = s => localStorage.setItem(FSTORE, JSON.stringify(s));

async function loadFantasy() {
  if (!FANTASY.data) {
    const r = await fetch(BASE + "fantasy.json", { cache: "no-cache" });
    if (!r.ok) throw new Error("No fantasy projections yet: run python fantasy.py");
    const d = await r.json();
    d.all = [...d.players, ...d.coaches];
    d.byId = Object.fromEntries(d.all.map(p => [p.id, p]));
    FANTASY.data = d;
  }
  return FANTASY.data;
}

const fPrice = (p, st) => st.prices[p.id] ?? p.price_est;
// Expected price change after the next round, by the game's rule: players (points - 1.1 x price) / 25,
// coaches (points - price) / 40, never below 4 credits.
const fDelta = (p, st) => {
  const price = fPrice(p, st), pts = st.outs.includes(p.id) ? 0 : p.proj[0];
  const next = price + (p.pos === "HC" ? (pts - price) / 40 : (pts - 1.1 * price) / 25);
  return Math.max(4, next) - price;
};
const deltaTxt = v => (Math.abs(v) < 0.05 ? "±0" : `${v > 0 ? "▲" : "▼"}${Math.abs(v).toFixed(1)}`);
const fProj = (p, st, h = st.horizon) => (st.outs.includes(p.id) ? 0 : p.proj.slice(0, h).reduce((a, b) => a + b, 0));

// ---------------------------------------------------------------- scoring a roster

// Best lineup for one round: formation, starters, sixth man (100%), bench (50%), captain (double).
function bestLineup(players, r, st, rules) {
  const v = p => (st.outs.includes(p.id) ? 0 : p.proj[r] || 0);
  const by = pos => players.filter(p => p.pos === pos).sort((a, b) => v(b) - v(a));
  const G = by("G"), Fw = by("F"), C = by("C");
  let best = null;
  for (const [g, f, c] of rules.formations) {
    if (G.length < g || Fw.length < f || C.length < c) continue;
    const starters = [...G.slice(0, g), ...Fw.slice(0, f), ...C.slice(0, c)];
    const rest = [...G.slice(g), ...Fw.slice(f), ...C.slice(c)].sort((a, b) => v(b) - v(a));
    const sixth = rest[0], bench = rest.slice(1);
    const captain = starters.reduce((a, b) => (v(b) > v(a) ? b : a));
    const total = starters.reduce((s, p) => s + v(p), 0) + (sixth ? v(sixth) : 0)
      + rules.bench_weight * bench.reduce((s, p) => s + v(p), 0) + Math.max(0, v(captain)) * (rules.captain_weight - 1);
    if (!best || total > best.total) best = { total, formation: [g, f, c], starters, sixth, bench, captain };
  }
  return best || { total: 0, starters: [], bench: players, formation: null };
}

function rosterScore(ids, st, d) {
  const ps = ids.map(id => d.byId[id]);
  const players = ps.filter(p => p.pos !== "HC"), coach = ps.find(p => p.pos === "HC");
  let total = 0;
  for (let r = 0; r < st.horizon; r++) {
    total += bestLineup(players, r, st, d.rules).total + (coach && !st.outs.includes(coach.id) ? coach.proj[r] || 0 : 0);
  }
  return total;
}

function feasible(ids, st, d, budget) {
  const need = d.rules.roster, cnt = { G: 0, F: 0, C: 0, HC: 0 }, club = {};
  let cost = 0;
  for (const id of ids) {
    const p = d.byId[id];
    cnt[p.pos]++;
    if (p.pos !== "HC") club[p.team] = (club[p.team] || 0) + 1;
    cost += fPrice(p, st);
  }
  if (Object.keys(need).some(k => cnt[k] !== need[k])) return false;
  if (Object.values(club).some(n => n > d.rules.max_per_club)) return false;
  return cost <= budget + 1e-9;
}

// ---------------------------------------------------------------- search

// Candidates: the best per position by projection and by projection per credit, plus every locked player.
function candidates(st, d) {
  const pool = d.all.filter(p => !st.outs.includes(p.id) || st.locks.includes(p.id));
  const out = new Set(st.locks);
  for (const pos of ["G", "F", "C", "HC"]) {
    const ps = pool.filter(p => p.pos === pos);
    const n = pos === "HC" ? 20 : 30;
    [...ps].sort((a, b) => fProj(b, st) - fProj(a, st)).slice(0, n).forEach(p => out.add(p.id));
    [...ps].sort((a, b) => fProj(b, st) / fPrice(b, st) - fProj(a, st) / fPrice(a, st)).slice(0, n).forEach(p => out.add(p.id));
  }
  return [...out].map(id => d.byId[id]);
}

// A starting roster: highest (projection - lambda x price) per slot, lambda raised until it fits the budget.
function greedyStart(cands, st, d, budget, lambda) {
  const need = { ...d.rules.roster }, club = {}, ids = [...st.locks];
  let cost = 0;
  for (const id of ids) {
    const p = d.byId[id];
    need[p.pos]--; cost += fPrice(p, st);
    if (p.pos !== "HC") club[p.team] = (club[p.team] || 0) + 1;
  }
  const order = cands.filter(p => !ids.includes(p.id))
    .sort((a, b) => (fProj(b, st) - lambda * fPrice(b, st)) - (fProj(a, st) - lambda * fPrice(a, st)));
  // the cheapest way to fill what is still needed, to keep the start feasible
  const cheapest = pos => cands.filter(p => p.pos === pos && !ids.includes(p.id)).map(p => fPrice(p, st)).sort((a, b) => a - b);
  for (const p of order) {
    if (need[p.pos] <= 0) continue;
    if (p.pos !== "HC" && (club[p.team] || 0) >= d.rules.max_per_club) continue;
    need[p.pos]--;
    let reserve = 0;
    for (const pos in need) reserve += cheapest(pos).filter((_, i) => i < need[pos]).reduce((a, b) => a + b, 0);
    if (cost + fPrice(p, st) + reserve > budget) { need[p.pos]++; continue; }
    ids.push(p.id); cost += fPrice(p, st);
    if (p.pos !== "HC") club[p.team] = (club[p.team] || 0) + 1;
  }
  return feasible(ids, st, d, budget) ? ids : null;
}

// Improve by the best single swap, then the best pair swap, until neither helps. maxChanges limits swaps
// away from `from` (for transfer suggestions).
function improve(ids, cands, st, d, budget, from = null, maxChanges = Infinity) {
  let cur = ids.slice(), score = rosterScore(cur, st, d);
  const changes = arr => (from ? arr.filter(id => !from.includes(id)).length : 0);
  const byPos = pos => cands.filter(p => p.pos === pos);
  for (let loop = 0; loop < 40; loop++) {
    let best = null;
    // single swaps
    for (let i = 0; i < cur.length; i++) {
      const out = d.byId[cur[i]];
      if (st.locks.includes(out.id)) continue;
      for (const inn of byPos(out.pos)) {
        if (cur.includes(inn.id)) continue;
        const next = cur.slice(); next[i] = inn.id;
        if (changes(next) > maxChanges || !feasible(next, st, d, budget)) continue;
        const s = rosterScore(next, st, d);
        if (s > score + 1e-6 && (!best || s > best.s)) best = { s, next };
      }
    }
    // pair swaps (a downgrade that pays for an upgrade), on the best candidates only
    if (!best) {
      const top = pos => byPos(pos).sort((a, b) => fProj(b, st) - fProj(a, st)).slice(0, 14)
        .concat(byPos(pos).sort((a, b) => fProj(b, st) / fPrice(b, st) - fProj(a, st) / fPrice(a, st)).slice(0, 8));
      const tops = { G: top("G"), F: top("F"), C: top("C"), HC: top("HC") };
      for (let i = 0; i < cur.length; i++) for (let j = i + 1; j < cur.length; j++) {
        const a = d.byId[cur[i]], b = d.byId[cur[j]];
        if (st.locks.includes(a.id) || st.locks.includes(b.id)) continue;
        for (const x of tops[a.pos]) {
          if (cur.includes(x.id)) continue;
          for (const y of tops[b.pos]) {
            if (y.id === x.id || cur.includes(y.id)) continue;
            const next = cur.slice(); next[i] = x.id; next[j] = y.id;
            if (changes(next) > maxChanges || !feasible(next, st, d, budget)) continue;
            const s = rosterScore(next, st, d);
            if (s > score + 1e-6 && (!best || s > best.s)) best = { s, next };
          }
        }
      }
    }
    if (!best) break;
    cur = best.next; score = best.s;
  }
  return { ids: cur, score };
}

function buildBest(st, d) {
  const cands = candidates(st, d);
  let best = null;
  for (const lambda of [0, 0.3, 0.6, 1, 1.5, 2.5, 4]) {
    const start = greedyStart(cands, st, d, st.budget, lambda);
    if (!start) continue;
    const r = improve(start, cands, st, d, st.budget);
    if (!best || r.score > best.score) best = r;
  }
  // Swaps of one or two players can get stuck. Kick the search: force each player out in turn (best
  // affordable replacement), re-optimise without him, then with him allowed back; keep any better roster.
  const t0 = performance.now();
  for (let more = !!best; more && performance.now() - t0 < 2500;) {
    more = false;
    for (const id of best.ids) {
      if (st.locks.includes(id) || performance.now() - t0 > 2500) continue;
      const i = best.ids.indexOf(id), pos = d.byId[id].pos, without = cands.filter(p => p.id !== id);
      const start = best.ids.slice();
      const repl = without.filter(p => p.pos === pos && !start.includes(p.id)).sort((a, b) => fProj(b, st) - fProj(a, st))
        .find(p => { const n = start.slice(); n[i] = p.id; return feasible(n, st, d, st.budget); });
      if (!repl) continue;
      start[i] = repl.id;
      const r = improve(improve(start, without, st, d, st.budget).ids, cands, st, d, st.budget);
      if (r.score > best.score + 1e-6) { best = r; more = true; break; }
    }
  }
  return best;
}

function suggestTransfers(st, d) {
  const mine = st.mine;
  const budget = mine.reduce((s, id) => s + fPrice(d.byId[id], st), 0) + Number(st.bank || 0);
  const cands = candidates(st, d);
  mine.forEach(id => { if (!cands.find(p => p.id === id)) cands.push(d.byId[id]); });
  const before = rosterScore(mine, st, d);
  const r = improve(mine, cands, st, d, budget, mine, st.transfers);
  return { ...r, before, budget };
}

// ---------------------------------------------------------------- price import

const normName = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z ]/g, " ")
  .split(/\s+/).filter(Boolean).sort().join(" ");

// Accepts "Sasha Vezenkov, 19.9", "Vezenkov Sasha 19.9" or the game's own "S. Vezenkov 19.9".
const plain = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
// The game's club codes where they differ from the EuroLeague's.
const GAME_TEAM = { BAY: "MUN", BJK: "BES", CZV: "RED", EFS: "IST", FBT: "ULK", KBA: "BAS", MTA: "TEL", PAO: "PAN", PBB: "PRS", RMB: "MAD", VBC: "PAM" };
// a price is an estimate unless it came from the game file or the user typed it
const isEst = (p, st) => st.prices[p.id] == null && !p.price_real;

function findPlayer(name, d) {
  // an optional club code after the name ("C. Jones PAR") settles players with the same name
  let team = null;
  const t = name.match(/^(.*\S)\s+([A-Z]{3})$/);
  if (t) { name = t[1]; team = GAME_TEAM[t[2]] || t[2]; }
  const pick = hits => {
    const inTeam = team ? hits.filter(p => p.team === team) : hits;
    return inTeam.length === 1 ? inTeam[0] : hits.length === 1 ? hits[0] : null;
  };
  const full = pick(d.all.filter(p => normName(p.name) === normName(name)));
  if (full) return full;
  const m = plain(name).match(/^([a-z])[a-z]*\.\s*(.+)$/);          // initial + surname
  if (!m) return null;
  const sur = m[2].replace(/[^a-z ]/g, " ").trim();
  return pick(d.all.filter(p => {
    const words = plain(p.name).replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean);
    return words[0]?.startsWith(m[1]) && words.slice(1).join(" ").endsWith(sur);
  }));
}

function importPrices(text, st, d) {
  let ok = 0; const missed = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(.*?)[\s,;:\t]+(\d+(?:[.,]\d+)?)\s*(?:cr)?\s*$/i);
    if (!m) continue;
    const p = findPlayer(m[1].trim(), d);
    if (p) { st.prices[p.id] = Number(m[2].replace(",", ".")); ok++; } else missed.push(m[1].trim());
  }
  return { ok, missed };
}

// ---------------------------------------------------------------- page

function fCard(p, st, d, role, extra = "") {
  const proj1 = st.outs.includes(p.id) ? 0 : p.proj[0] || 0;
  const g = p.games.find(x => x.r === 0);
  const opp = g ? `${g.home ? "vs" : "@"} ${esc(d.teams[g.opp] ? teamShort(g.opp) : g.opp)}` : "no game";
  const est = isEst(p, st) ? " est" : "";
  return `<div class="fcard ${role}">
    <div class="fc-top"><span class="fc-pos">${p.pos}</span>${extra}<span class="fc-price">${fPrice(p, st).toFixed(1)}${est}</span></div>
    <div class="fc-name">${esc(p.name)}</div>
    <div class="fc-meta">${esc(teamShort(p.team))} · ${opp}</div>
    <div class="fc-proj">${proj1.toFixed(1)}<span>pts</span></div>
  </div>`;
}

function fWhy(p, st, d) {
  if (p.pos === "HC") {
    const g = p.games.find(x => x.r === 0);
    return g ? `expected margin ${F.sgn1(g.margin)} ${g.home ? "at home vs" : "away at"} ${teamShort(g.opp)}` : "no game";
  }
  const g = p.games.find(x => x.r === 0);
  const bits = [`${p.pir40} PIR/40`, `~${p.mp_proj} min${p.mp_extra ? ` (${p.mp_extra > 0 ? "+" : ""}${p.mp_extra} with teammates out)` : ""}`];
  if (g) bits.push(`${g.home ? "home vs" : "at"} ${teamShort(g.opp)} (${Math.round(g.p_win * 100)}% win, opp. factor ${g.opp_factor.toFixed(2)})`);
  if (p.injury) bits.push(`${p.injury.status === "out" || p.p_play < 0.6 ? "⚠" : "✚"} ${p.status} (${p.injury.source}; ${Math.round(p.p_play * 100)}% to play)`);
  else if (p.p_play < 0.9) bits.push(`⚠ ${p.status}`);
  return bits.join(" · ");
}

function rosterView(ids, st, d, title, note = "") {
  const ps = ids.map(id => d.byId[id]);
  const players = ps.filter(p => p.pos !== "HC"), coach = ps.find(p => p.pos === "HC");
  const lu = bestLineup(players, 0, st, d.rules);
  const cost = ps.reduce((s, p) => s + fPrice(p, st), 0);
  const score = rosterScore(ids, st, d);
  const round1 = lu.total + (coach ? (st.outs.includes(coach.id) ? 0 : coach.proj[0] || 0) : 0);
  const rnd = d.rounds[0]?.round;
  const cap = p => (p === lu.captain ? `<span class="fc-cap" title="Captain: double points">C</span>` : "");
  const rows = [lu.captain, ...lu.starters.filter(p => p !== lu.captain), lu.sixth, ...lu.bench, coach].filter(Boolean);
  const role = p => (p === coach ? "Coach" : p === lu.captain ? "Captain (×2)" : lu.starters.includes(p) ? "Starter" : p === lu.sixth ? "Sixth man" : "Bench (×½)");
  return `<section class="froster">
    <div class="froster-head">
      <h2>${title}</h2>
      <div class="summary">
        <div class="stat"><div class="k">Round ${esc(rnd)} pts</div><div class="v">${round1.toFixed(1)}</div><div class="r">best lineup</div></div>
        ${st.horizon > 1 ? `<div class="stat"><div class="k">Next ${st.horizon} rounds</div><div class="v">${score.toFixed(1)}</div><div class="r">projected</div></div>` : ""}
        <div class="stat"><div class="k">Credits</div><div class="v">${cost.toFixed(1)}</div><div class="r">of ${Number(st.budget).toFixed(1)}</div></div>
        <div class="stat"><div class="k">Formation</div><div class="v">${lu.formation ? lu.formation.join("-") : "-"}</div><div class="r">G-F-C</div></div>
      </div>
    </div>
    ${note}
    <div class="court">
      <div class="court-row">${lu.starters.map(p => fCard(p, st, d, "starter", cap(p))).join("")}</div>
      <div class="court-row second">
        ${lu.sixth ? fCard(lu.sixth, st, d, "sixth", `<span class="fc-tag">6th</span>`) : ""}
        ${lu.bench.map(p => fCard(p, st, d, "bench", `<span class="fc-tag">½</span>`)).join("")}
        ${coach ? fCard(coach, st, d, "coach", `<span class="fc-tag">HC</span>`) : ""}
      </div>
    </div>
    <details class="fwhy"><summary>Why these picks</summary>
      ${table("fwhy", [
        { key: "role", label: "Role", l: true, nosort: true, get: role },
        { key: "name", label: "Player", l: true, nosort: true },
        { key: "team", label: "Team", l: true, nosort: true, get: p => teamShort(p.team) },
        { key: "price", label: "Credits", nosort: true, get: p => fPrice(p, st), fmt: F.f1 },
        { key: "p1", label: `R${rnd}`, nosort: true, get: p => (st.outs.includes(p.id) ? 0 : p.proj[0]), fmt: F.f1, title: "Projected fantasy points next round" },
        { key: "why", label: "Reasoning", l: true, nosort: true, get: p => fWhy(p, st, d) },
      ], rows)}
    </details>
  </section>`;
}

async function pageFantasy(params) {
  setNav("fantasy");
  if (LEAGUE !== "euroleague") { app().innerHTML = `<h1>Fantasy</h1><p>The roster builder is for the EuroLeague: <a href="?league=euroleague#/fantasy">switch to EuroLeague</a>.</p>`; return; }
  const d = await loadFantasy();
  const st = fstate();
  st.horizon = Math.min(st.horizon, d.rounds.length || 1);
  const rnd = d.rounds[0];
  const tab = params.view || "build";
  const pos = params.pos || "";

  let main = "";
  if (tab === "build") {
    main = st.built
      ? rosterView(st.built, st, d, "Best roster", `<p class="note">Built for ${st.horizon === 1 ? `round ${esc(rnd.round)}` : `rounds ${esc(d.rounds[0].round)}–${esc(d.rounds[st.horizon - 1].round)}`} with ${Number(st.budget).toFixed(1)} credits. <a href="#" id="f-keep">Save as my team</a></p>`)
      : `<p class="subtitle">Press <b>Build best roster</b>. It tries every sensible combination of 4 guards, 4 forwards, 2 centers and a coach
         within your budget and the 6-per-club limit, and picks the lineup, sixth man and captain for each round.</p>`;
  } else if (tab === "mine") {
    if (!st.mine) {
      main = `<p class="subtitle">No team saved yet. Build a roster and press <b>Save as my team</b>, or lock your 11 (4 guards, 4 forwards, 2 centers, coach) in the pool below and press <b>Set locked as my team</b>.</p>`;
    } else {
      const sug = suggestTransfers(st, d);
      const order = { G: 0, F: 1, C: 2, HC: 3 }, byPos = (a, b) => order[d.byId[a].pos] - order[d.byId[b].pos];
      const outs = st.mine.filter(id => !sug.ids.includes(id)).sort(byPos), ins = sug.ids.filter(id => !st.mine.includes(id)).sort(byPos);
      const swaps = outs.map((o, i) => `<li><span class="neg">out</span> ${esc(d.byId[o].name)} (${fPrice(d.byId[o], st).toFixed(1)}) → <span class="pos">in</span> ${esc(d.byId[ins[i]].name)} (${fPrice(d.byId[ins[i]], st).toFixed(1)}, ${esc(teamShort(d.byId[ins[i]].team))})
        <span class="muted" title="Expected price change after the next round (out → in)">· price ${deltaTxt(fDelta(d.byId[o], st))} → ${deltaTxt(fDelta(d.byId[ins[i]], st))}</span></li>`).join("");
      const value = ids => ids.reduce((a, id) => a + fDelta(d.byId[id], st), 0);
      main = rosterView(st.mine, st, d, "My team") + `
        <section class="froster"><h2>Suggested transfers</h2>
        <div class="controls">
          <label class="inline">Max transfers <input id="f-transfers" type="number" min="0" max="10" value="${st.transfers}"></label>
          <label class="inline">Credits in the bank <input id="f-bank" type="number" step="0.1" value="${st.bank}"></label>
        </div>
        ${swaps ? `<ol class="fswaps">${swaps}</ol><p class="note">Projected gain over ${st.horizon === 1 ? "next round" : `the next ${st.horizon} rounds`}:
          <b class="pos">${F.sgn1(sug.score - sug.before)}</b> points (${sug.before.toFixed(1)} → ${sug.score.toFixed(1)}).
          Expected team value change after the next round: ${F.sgn1(value(st.mine))} credits now, ${F.sgn1(value(sug.ids))} after these transfers.
          <a href="#" id="f-apply">Apply to my team</a></p>` : `<p>No transfer improves your team's projection within ${st.transfers} transfer(s) and your budget.</p>`}
        </section>`;
    }
  }

  // pool table
  const pool = d.all.filter(p => !pos || p.pos === pos);
  const h = st.horizon;
  const box = (cls, id, on, title) => `<input type="checkbox" class="${cls}" data-id="${id}" ${on ? "checked" : ""} title="${title}">`;
  const cols = [
    { key: "lock", label: "Lock", nosort: true, html: p => box("f-lock", p.id, st.locks.includes(p.id), "Always include"), title: "Always include this player" },
    { key: "out", label: "Out", nosort: true, html: p => box("f-out", p.id, st.outs.includes(p.id), "Injured or not playing"), title: "Mark as not playing (injured, rested)" },
    { key: "name", label: "Player", l: true, html: p => (p.pos === "HC" ? esc(p.name) : playerLink(p.id)) },
    { key: "team", label: "Team", l: true, get: p => teamShort(p.team) },
    { key: "pos", label: "Pos", l: true },
    { key: "price", label: "Credits", get: p => fPrice(p, st),
      html: p => `<input class="f-price" data-id="${p.id}" type="number" step="0.1" min="0" value="${fPrice(p, st).toFixed(1)}" title="${isEst(p, st) ? "Estimated: type the real price" : st.prices[p.id] != null ? "Your price" : "Price from the game"}" ${isEst(p, st) ? 'data-est="1"' : ""}>` },
    { key: "p1", label: `R${rnd?.round ?? ""}`, get: p => (st.outs.includes(p.id) ? 0 : p.proj[0]), fmt: F.f1, title: "Projected fantasy points next round" },
    ...(h > 1 ? [{ key: "ph", label: `Next ${h}`, get: p => fProj(p, st), fmt: F.f1, title: `Projected fantasy points, next ${h} rounds` }] : []),
    { key: "delta", label: "Δ cr", get: p => fDelta(p, st), fmt: v => deltaTxt(v), cls: v => (v >= 0.05 ? "pos" : v <= -0.05 ? "neg" : ""),
      title: "Expected price change after the next round, from the game's rule: (points - 1.1 x price) / 25 for players, (points - price) / 40 for coaches; a rising player is cheaper to buy now" },
    { key: "value", label: "Pts/cr", get: p => fProj(p, st) / h / fPrice(p, st), fmt: F.f2, title: "Projected points per round per credit" },
    { key: "fp_avg", label: "Avg", fmt: F.f1, title: "Fantasy points per game this season (coach: per game)" },
    { key: "fp_last5", label: "Last 5", fmt: F.f1, title: "Fantasy points per game, last 5 played" },
    { key: "mpg", label: "MPG", fmt: F.f1 },
    { key: "pir40", label: "PIR/40", fmt: F.f1, title: "Projected PIR per 40 minutes (this season, last season and position average blended)" },
    { key: "p_play", label: "Play %", get: p => (p.pos === "HC" ? null : p.p_play * 100), fmt: v => (v == null ? "" : Math.round(v)), cls: v => (v == null ? "" : v < 50 ? "neg" : v >= 90 ? "" : "warn"),
      title: "Chance he plays in the next round: from injury reports (BasketNews, RotoWire) when he's listed, else from missed games" },
    { key: "status", label: "Status", l: true, get: p => (p.pos === "HC" ? "" : p.status),
      cls: (v, p) => (!v || v.startsWith("played") ? "" : p && p.injury && p.p_play >= 0.85 ? "pos" : "neg"),
      title: "Injury report (source in the tooltip of each row's player) or the model's own read of missed games" },
  ];
  const nGames = rnd ? rnd.games.length : 0;
  app().innerHTML = `
    <section class="fhero">
      <div class="fhero-text">
        <h1>Fantasy<br><span>roster builder</span></h1>
        <p>EuroLeague Fantasy Challenge · ${esc(d.season_label)} · next: round ${esc(rnd?.round ?? "-")}${rnd?.first_date ? ` (from ${esc(rnd.first_date)}, ${nGames} games)` : ""}</p>
      </div>
      <div class="fhero-controls">
        <label class="inline">Plan for <select id="f-horizon">${d.rounds.map((r, i) =>
          `<option value="${i + 1}" ${st.horizon === i + 1 ? "selected" : ""}>${i === 0 ? `next round (R${esc(r.round)})` : `next ${i + 1} rounds`}</option>`).join("")}</select></label>
        <label class="inline">Budget <input id="f-budget" type="number" step="0.1" value="${st.budget}"></label>
        <button id="f-build" class="btn accent">Build best roster</button>
      </div>
    </section>
    <div class="controls">
      <div class="tabs"><a href="${hashWith({ view: "" })}" class="${tab === "build" ? "active" : ""}">Best roster</a><a href="${hashWith({ view: "mine" })}" class="${tab === "mine" ? "active" : ""}">My team &amp; transfers</a><a href="${hashWith({ view: "how" })}" class="${tab === "how" ? "active" : ""}">How it works</a></div>
    </div>
    ${tab === "how" ? fHow(d) : main}
    <h2>Player pool</h2>
    <div class="controls">
      <div class="tabs">${["", "G", "F", "C", "HC"].map(k => `<a href="${hashWith({ pos: k })}" class="${pos === k ? "active" : ""}">${k || "All"}</a>`).join("")}</div>
      <button id="f-set-mine" type="button" title="Lock 4 guards, 4 forwards, 2 centers and a coach first">Set locked as my team</button>
      <button id="f-paste" type="button">Paste real prices</button>
      <button id="f-reset" type="button" title="Forget typed prices, locks and outs">Reset</button>
      <span class="muted">${d.all.filter(p => p.price_real).length} prices from the game (${esc(d.generated)}) · ${Object.keys(st.prices).length} typed · ${st.locks.length} locked · ${st.outs.length} out</span>
    </div>
    <div id="f-paste-box" hidden class="card">
      <p>Paste one player per line: <code>name, credits</code> (for example <code>Sasha Vezenkov, 19.9</code> or the game's own <code>S. Vezenkov OLY 19.9</code>). Names match in any order, accents ignored; add the club code when two players share a name.</p>
      <textarea id="f-paste-text" rows="8" style="width:100%"></textarea>
      <p><button id="f-paste-go" class="btn accent" type="button">Use these prices</button> <span id="f-paste-msg" class="muted"></span></p>
    </div>
    ${table("fantasy-pool", cols, pool, { sortKey: "p1" })}
    <p class="note">Credits come from the game's own player table (Stats → Download, saved as data/fantasy/players_stats.xlsx, then python fantasy.py).
    Any marked “est” are estimates from the game's price rule; type a price in the Credits column to override.
    Projections: ${esc(d.generated)}. Tick <b>Out</b> for players you know are injured.</p>`;
  fWire(st, d);
}

function fHow(d) {
  const m = d.model;
  return `<section class="froster"><h2>How it decides</h2>
  <ol class="fhow">
    <li><b>Scoring.</b> A player scores his PIR, plus 10% when his team wins. Starters and the sixth man count fully, the other four
      count half, the captain double. Coaches score +10/+20/+25 for wins by 1–10/11–20/21+ and −5/−10/−20 for losses.</li>
    <li><b>Production.</b> PIR per minute this season, mixed with last season's (quarter weight) and his position's average (worth 80 minutes)
      (G ${m.position_pir_per_40.G}, F ${m.position_pir_per_40.F}, C ${m.position_pir_per_40.C} PIR/40), so a hot week doesn't fool it.</li>
    <li><b>Minutes.</b> 60% his last five games (most recent weighted most), 40% his season average. When a teammate is reported out,
      75% of the minutes he had been playing go to the others, four times as much to his own position; a player coming back takes some back.
      Someone out for weeks moves nothing: his teammates' recent minutes already show it. The roster cards show the change (e.g. “+4 min”).</li>
    <li><b>Will he play?</b> Injury reports come first: <a href="https://www.rotowire.com/euro/injury-report.php" target="_blank" rel="noopener">RotoWire</a>
      (downloaded with every update) and <a href="https://basketnews.com/news-212393-euroleague-injury-report-updated.html" target="_blank" rel="noopener">BasketNews</a>
      (saved by hand, used while at most 3 days old; it gives expected return rounds and players cleared to play).
      Out = 0% until his expected return (unknown return: out next round, then at most 60%); doubtful 25%; uncertain 50%; game-time decision 60%; expected 85%; cleared 95%.
      Players not listed: 95% if he played his team's last game, 45% after one miss, 20% after two, 10% after three (how often that actually happened in past seasons).
      ${d.injury_sources ? `Reports used: ${Object.entries(d.injury_sources).map(([k, v]) => `${k} ${esc(v)}`).join(", ")}.` : ""}
      Tick <b>Out</b> for anything newer.</li>
    <li><b>Matchup.</b> Faster games and weak defences mean more PIR: factor = game pace ÷ league pace (${m.league_pace}) × points the opponent allows ÷ league average (${m.league_ortg} per 100).
      Home players get +4%, away −4%.</li>
    <li><b>Win bonus and coaches.</b> The win chance comes from schedule-adjusted team ratings (this season blended with last) and home court
      (${m.home_court_points} points), with a ${m.margin_sd}-point spread of results. Coaches are projected from the same margin.</li>
    <li><b>Roster search.</b> Every roster is scored with its best lineup per round: formation (2-2-1, 1-2-2, 2-1-2, 1-3-1, 3-1-1), sixth man and captain.
      The search starts from several greedy rosters (trading off points and price) and keeps swapping one or two players while the projection improves,
      inside the budget, positions and 6-per-club limit.</li>
    <li><b>Prices.</b> The game moves a price after each round by (points − 1.1 × price) ÷ 25 (coaches (points − price) ÷ 40), so prices settle near points ÷ 1.1.
      The <b>Δ cr</b> column applies that to the next round's projection: buy risers early, sell fallers before they drop. Without the game's price file, prices are estimated the same way.</li>
    <li><b>Tested.</b> The settings were tuned by projecting every round of the last three seasons from earlier games only and comparing with what happened
      (about 24,000 player-games). Single games are noisy: even tuned, projections and results correlate about 0.5 for regulars, so treat close calls as coin flips.</li>
  </ol></section>`;
}

function fWire(st, d) {
  const rerender = () => { fsave(st); route(); };
  const $ = id => document.getElementById(id);
  $("f-horizon").onchange = e => { st.horizon = Number(e.target.value); rerender(); };
  $("f-budget").onchange = e => { st.budget = Number(e.target.value) || 100; rerender(); };
  $("f-build").onclick = () => {
    $("f-build").textContent = "Building…";
    setTimeout(() => {
      const r = buildBest(st, d);
      st.built = r ? r.ids : null;
      if (!r) alert("No roster fits: check the budget, locks and prices.");
      fsave(st);
      location.hash = hashWith({ view: "" });
      route();
    }, 20);
  };
  const keep = $("f-keep");
  if (keep) keep.onclick = e => { e.preventDefault(); st.mine = st.built.slice(); fsave(st); location.hash = hashWith({ view: "mine" }); };
  const apply = $("f-apply");
  if (apply) apply.onclick = e => { e.preventDefault(); st.mine = suggestTransfers(st, d).ids; rerender(); };
  const tr = $("f-transfers"); if (tr) tr.onchange = e => { st.transfers = Number(e.target.value); rerender(); };
  const bank = $("f-bank"); if (bank) bank.onchange = e => { st.bank = Number(e.target.value) || 0; rerender(); };
  document.querySelectorAll(".f-lock").forEach(el => (el.onchange = () => {
    st.locks = el.checked ? [...new Set([...st.locks, el.dataset.id])] : st.locks.filter(x => x !== el.dataset.id); rerender();
  }));
  document.querySelectorAll(".f-out").forEach(el => (el.onchange = () => {
    st.outs = el.checked ? [...new Set([...st.outs, el.dataset.id])] : st.outs.filter(x => x !== el.dataset.id); rerender();
  }));
  document.querySelectorAll(".f-price").forEach(el => (el.onchange = () => {
    const v = Number(el.value);
    if (el.value === "" || !isFinite(v)) delete st.prices[el.dataset.id]; else st.prices[el.dataset.id] = v;
    rerender();
  }));
  $("f-set-mine").onclick = () => {
    const ids = st.locks.slice();
    if (!feasible(ids, st, d, 1e9)) { alert("Lock exactly 4 guards, 4 forwards, 2 centers and 1 coach (max 6 per club), then press this again."); return; }
    st.mine = ids; st.locks = []; fsave(st); location.hash = hashWith({ view: "mine" });
  };
  $("f-paste").onclick = () => ($("f-paste-box").hidden = !$("f-paste-box").hidden);
  $("f-paste-go").onclick = () => {
    const r = importPrices($("f-paste-text").value, st, d);
    fsave(st);
    $("f-paste-msg").textContent = `${r.ok} prices set.${r.missed.length ? ` Not found: ${r.missed.slice(0, 8).join(", ")}${r.missed.length > 8 ? "…" : ""}` : ""}`;
    setTimeout(route, r.missed.length ? 2500 : 600);
  };
  $("f-reset").onclick = () => {
    if (!confirm("Forget typed prices, locks and outs?")) return;
    st.prices = {}; st.locks = []; st.outs = []; rerender();
  };
}
