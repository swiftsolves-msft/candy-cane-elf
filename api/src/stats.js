// Play statistics: the game sends one line per visit and one per game, and only someone with the private link can read the totals.
// IP addresses are never stored. Each is turned into a scrambled code with the secret key, which is enough to tell visitors apart.
// The country is looked up first, in a list that deploy.sh puts beside this code, so no address is sent to anyone else.
const { app } = require('@azure/functions');
const { TableClient } = require('@azure/data-tables');
const { DefaultAzureCredential } = require('@azure/identity');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Reader } = require('mmdb-lib');
const { createHash, createHmac, timingSafeEqual } = require('node:crypto');

const MOST_ROWS = 50000, SPANS = [7, 30, 90];
let client = null;
const table = () => client ??= process.env.TABLE_CONNECTION
  ? TableClient.fromConnectionString(process.env.TABLE_CONNECTION, 'plays', { allowInsecureConnection: true })
  : new TableClient(process.env.TABLE_URL, 'plays', new DefaultAzureCredential());

const eastern = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
function now() { const p = Object.fromEntries(eastern.formatToParts(new Date(Date.now())).map(x => [x.type, x.value])); return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) }; }
const before = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

// One home or phone keeps changing the last half of an IPv6 address, so only the first half counts
function address(request) {
  let ip = (request.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim().toLowerCase();
  const v4 = ip.match(/^(?:\[?::ffff:)?(\d+\.\d+\.\d+\.\d+)\]?(?::\d+)?$/); if (v4) return v4[1];
  ip = ip.replace(/^\[([^\]]+)\](?::\d+)?$/, '$1'); if (!ip.includes(':')) return ip;
  const [head, tail] = ip.split('::').map(s => s ? s.split(':') : []), all = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return all.slice(0, 4).map(s => s.replace(/^0+(?=.)/, '')).join(':');
}
let countries;                                          // undefined until first needed, null when the list is missing
function country(ip) {
  try {
    if (countries === undefined) { const file = process.env.COUNTRY_FILE || join(__dirname, '..', 'country.mmdb'); countries = existsSync(file) ? new Reader(readFileSync(file)) : null; }
    const code = countries?.get(ip.includes(':') ? `${ip}::` : ip)?.country_code; return /^[A-Z]{2}$/.test(code) ? code : '';
  } catch { return ''; }
}
const scramble = ip => createHmac('sha256', `visitors:${process.env.FEEDBACK_KEY}`).update(ip).digest('hex').slice(0, 20);

const recent = new Map();                               // forty lines a minute from one address, counted per running instance
function tooMany(who) { const t = Date.now(), times = (recent.get(who) || []).filter(x => t - x < 60000); times.push(t); recent.set(who, times); if (recent.size > 5000) recent.clear(); return times.length > 40; }
const reply = (status, jsonBody) => ({ status, jsonBody, headers: { 'Cache-Control': 'no-store' } });
const whole = (v, most) => Number.isFinite(v) ? Math.max(0, Math.min(most, Math.round(v))) : 0;

async function record(request, context) {
  if ((process.env.FEEDBACK_KEY || '').length < 20) return reply(503, { error: 'Stats are off' });
  const ip = address(request), who = scramble(ip); if (tooMany(who)) return reply(429, {});
  let b; try { b = JSON.parse((await request.text()).slice(0, 3000)); } catch { b = null; }
  if (!b || typeof b !== 'object') return reply(400, {});
  const { day, hour } = now(), phone = b.phone === true, from = country(ip);
  try {
    // a visit: one row per visitor per day
    await table().upsertEntity({ partitionKey: day, rowKey: `v-${who}`, phone, country: from }, 'Merge');
    if (b.kind === 'game') {
      if (typeof b.id !== 'string' || !/^[a-z0-9-]{8,40}$/.test(b.id)) return reply(400, {});
      const got = {}; for (const [k, v] of Object.entries(b.got && typeof b.got === 'object' ? b.got : {}).slice(0, 40)) if (/^[a-z0-9 -]{2,30}$/i.test(k)) got[k] = whole(v, 99);
      // the same game may report more than once, as it goes along; the latest report wins
      await table().upsertEntity({
        partitionKey: day, rowKey: `g-${who}-${b.id}`, hour, phone, country: from,
        result: ['star', 'splat', 'time', 'quit'].includes(b.result) ? b.result : 'quit', seconds: whole(b.seconds, 120), score: whole(b.score, 99999),
        screens: whole(b.screens, 12), reached: whole(b.reached, 12), storm: b.storm === true, workouts: whole(b.workouts, 2), got: JSON.stringify(got)
      }, 'Replace');
    }
    return reply(200, { ok: true });
  } catch (e) { context.error(e); return reply(503, {}); }
}

const digest = s => createHash('sha256').update(String(s)).digest();
const allowed = key => (process.env.FEEDBACK_KEY || '').length >= 20 && timingSafeEqual(digest(key), digest(process.env.FEEDBACK_KEY));
const safe = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = v => Math.round(v).toLocaleString('en-US'), share = (a, b) => b ? Math.round(a / b * 100) + '%' : '0%', avg = (a, b) => b ? a / b : 0;
const time = s => { s = Math.round(s); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m`; };
const regions = new Intl.DisplayNames(['en'], { type: 'region' });
const HEADERS = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" };

function bars(rows, show) {                             // label, value; one colour, value written on every bar
  const top = Math.max(1, ...rows.map(r => r[1]));
  return `<ul class="bars">${rows.map(([name, v]) => `<li title="${safe(name)}: ${safe(show(v))}"><span>${safe(name)}</span><i><b style="width:${(v / top * 100).toFixed(1)}%"></b></i><em>${safe(show(v))}</em></li>`).join('')}</ul>`;
}
const tiles = list => `<dl>${list.map(([name, v]) => `<div><dt>${safe(name)}</dt><dd>${safe(v)}</dd></div>`).join('')}</dl>`;
function sum(games, visits) {
  const seconds = games.reduce((s, g) => s + g.seconds, 0), players = new Set(games.map(g => g.who)), visitors = new Set(visits.map(v => v.who));
  return { games: games.length, seconds, players: players.size, visitors: visitors.size, stars: games.filter(g => g.result === 'star').length };
}

async function readStats(request, context) {
  if (!allowed(request.params.key)) return { status: 404, body: 'Not found', headers: { 'Cache-Control': 'no-store' } };
  const asked = Number(request.query?.get('days')), span = SPANS.includes(asked) ? asked : 30, today = now().day, from = before(today, span - 1);
  try {
    const games = [], visits = []; let cut = false;
    for await (const r of table().listEntities({ queryOptions: { filter: `PartitionKey ge '${from}'` } })) {
      if (games.length + visits.length >= MOST_ROWS) { cut = true; break; }
      const who = r.rowKey.slice(2, 22), day = r.partitionKey;
      if (r.rowKey[0] === 'v') visits.push({ who, day, phone: r.phone, country: r.country || '' }); else { let got = {}; try { got = JSON.parse(r.got); } catch {} games.push({ ...r, who, day, got }); }
    }
    const all = sum(games, visits), t = sum(games.filter(g => g.day === today), visits.filter(v => v.day === today)), n = games.length;
    const daysSeen = {}; for (const v of visits) (daysSeen[v.who] ??= new Set()).add(v.day);
    const back = Object.values(daysSeen).filter(s => s.size > 1).length, storms = games.filter(g => g.storm).length, onPhone = new Set(visits.filter(v => v.phone).map(v => v.who)).size;
    const count = f => games.filter(f).length, best = Math.max(0, ...games.map(g => g.score));
    const items = {}; for (const g of games) for (const [k, v] of Object.entries(g.got)) if (v) items[k] = (items[k] || 0) + 1;
    const lost = games.filter(g => g.result !== 'star'), days = Array.from({ length: span }, (_, i) => before(today, i)).filter(d => d === today || visits.some(v => v.day === d) || games.some(g => g.day === d));
    const home = new Map(); for (const v of visits) if (!home.get(v.who)) home.set(v.who, v.country);   // one country per visitor
    const places = {}; for (const c of home.values()) places[c] = (places[c] || 0) + 1;
    const named = code => { try { return code ? regions.of(code) : 'Unknown'; } catch { return code; } }, ranked = Object.entries(places).sort((a, b) => b[1] - a[1]), rest = ranked.slice(15).reduce((s, x) => s + x[1], 0);
    const label = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }), clock = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
    const hours = Array.from({ length: 8 }, (_, i) => [`${clock(i * 3)} to ${clock((i * 3 + 3) % 24)}`, count(g => Math.floor(g.hour / 3) === i)]);
    const body = `<h2>Today</h2>${tiles([['Unique visitors', num(t.visitors)], ['Games played', num(t.games)], ['Average play time per player', time(avg(t.seconds, t.players))], ['Stars reached', num(t.stars)]])}
<h2>Last ${span} days</h2>${tiles([['Unique visitors', num(all.visitors)], ['Came back another day', share(back, all.visitors)], ['Visitors who played', share(all.players, all.visitors)], ['Games played', num(n)], ['Average play time per player', time(avg(all.seconds, all.players))], ['Games per player', avg(n, all.players).toFixed(1)], ['Average game', time(avg(all.seconds, n))], ['Average score', num(avg(games.reduce((s, g) => s + g.score, 0), n))], ['Best score', num(best)], ['Storm mode games', share(storms, n)], ['Games with a workout', share(count(g => g.workouts > 0), n)], ['Visitors on a phone or tablet', share(onPhone, all.visitors)]])}
<h2>Day by day</h2><div class="wide"><table><thead><tr><th>Day<th>Visitors<th>Games<th>Time per player<th>Stars</thead><tbody>${days.map(d => { const x = sum(games.filter(g => g.day === d), visits.filter(v => v.day === d)); return `<tr><td>${safe(label(d))}<td>${num(x.visitors)}<td>${num(x.games)}<td>${time(avg(x.seconds, x.players))}<td>${share(x.stars, x.games)}`; }).join('')}</tbody></table></div>
<div class="two"><section><h2>Unique visitors by country</h2>${ranked.length ? bars([...ranked.slice(0, 15).map(([c, v]) => [named(c) + (c ? ` (${c})` : ''), v]), ...(rest ? [['Everywhere else', rest]] : [])], num) : '<p>Nothing yet.</p>'}</section>
<section><h2>How games end</h2>${bars([['Reached the star', count(g => g.result === 'star')], ['Splat from a fall', count(g => g.result === 'splat')], ['Ran out of time', count(g => g.result === 'time')], ['Quit or left', count(g => g.result === 'quit')]], num)}</section>
<section><h2>Highest screen in games without the star</h2>${bars(Array.from({ length: 12 }, (_, i) => [`Screen ${i + 1}`, lost.filter(g => g.reached === i + 1).length]), num)}</section>
<section><h2>Share of games where he got each item</h2>${Object.keys(items).length ? bars(Object.entries(items).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k[0].toUpperCase() + k.slice(1), v / n]), v => Math.round(v * 100) + '%') : '<p>Nothing yet.</p>'}</section>
<section><h2>When people play</h2>${bars(hours, num)}</section></div>
<p class="note">Visitors are counted by internet address, so people sharing one connection count as one, and one person on Wi-Fi and mobile data counts as two. Countries are a good guess, and a VPN can change them. Play time is time on the game clock. Days run midnight to midnight, Eastern.${cut ? ` Only the first ${num(MOST_ROWS)} records of this period are included.` : ''}</p>`;
    return { status: 200, headers: HEADERS, body: `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Elf stats</title><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="300"><style>
:root{color-scheme:light dark;--ink:light-dark(#241316,#f6e9ea);--soft:light-dark(#6d565a,#c4a9ad);--line:light-dark(#ead9db,#43282c);--bar:light-dark(#c4203a,#e8566c)}
*{box-sizing:border-box}body{margin:0;background:light-dark(#fff,#1d1012);color:var(--ink);font:16px/1.5 system-ui,sans-serif}header{background:#a3152a;color:#fff;padding:20px 16px}header div,main{max-width:1040px;margin:auto}main{padding:4px 16px 48px}h1{margin:0;font-size:28px;line-height:1.15}h2{font-size:19px;line-height:1.25;margin:32px 0 12px}
nav{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}nav a{color:#fff;padding:8px 14px;border-radius:8px;background:#7d0f20;text-decoration:none}nav a[aria-current]{background:#fff;color:#a3152a;font-weight:600}nav a:last-child{margin-left:auto;background:none;text-decoration:underline}
dl{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:18px 20px;margin:0}dt{font-size:14px;line-height:1.3;color:var(--soft)}dl div{display:flex;flex-direction:column;justify-content:flex-end}dd{margin:2px 0 0;font-size:28px;line-height:1.15;font-weight:650}
.wide{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th{font-size:14px;font-weight:500;color:var(--soft);line-height:1.25;vertical-align:bottom}th,td{text-align:right;padding:8px 0 8px 12px;border-bottom:1px solid var(--line)}th:first-child,td:first-child{text-align:left;padding-left:0;white-space:nowrap}
.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:0 48px}.bars{list-style:none;margin:0;padding:0}.bars li{display:grid;grid-template-columns:140px 1fr 52px;gap:10px;align-items:center;padding:4px 0}.bars span{font-size:15px;line-height:1.2}.bars i{height:14px;display:block;border-left:1px solid var(--line)}.bars b{display:block;height:100%;background:var(--bar);border-radius:0 4px 4px 0}.bars em{font-style:normal;text-align:right;font-variant-numeric:tabular-nums}.note{margin-top:36px;font-size:14px;color:var(--soft);max-width:70ch}
</style></head><body><header><div><h1>Candy Cane Elf stats</h1><nav>${SPANS.map(d => `<a href="?days=${d}"${d === span ? ' aria-current="page"' : ''}>${d} days</a>`).join('')}<a href="../feedback/${encodeURIComponent(request.params.key)}">Read feedback</a></nav></div></header><main>${body}</main></body></html>` };
  } catch (e) { context.error(e); return { status: 503, body: 'Stats are unavailable right now. Try again in a minute.' }; }
}

app.http('record', { methods: ['POST'], route: 'play', authLevel: 'anonymous', handler: record });
app.http('readStats', { methods: ['GET'], route: 'stats/{key}', authLevel: 'anonymous', handler: readStats });

module.exports = { record, readStats, address, country };
