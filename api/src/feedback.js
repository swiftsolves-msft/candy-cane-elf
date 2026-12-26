// Player feedback: anyone can add a comment, but only someone with the private link can read them.
// The link's key is the FEEDBACK_KEY app setting. deploy.sh makes it up once; it is never in the code or the game.
const { app } = require('@azure/functions');
const { TableClient } = require('@azure/data-tables');
const { DefaultAzureCredential } = require('@azure/identity');
const { createHash, randomUUID, timingSafeEqual } = require('node:crypto');

const LONGEST = 500, SHOWN = 500, PARTITION = 'feedback';
let client = null;
const table = () => client ??= process.env.TABLE_CONNECTION
  ? TableClient.fromConnectionString(process.env.TABLE_CONNECTION, 'feedback', { allowInsecureConnection: true })
  : new TableClient(process.env.TABLE_URL, 'feedback', new DefaultAzureCredential());

const recent = new Map();                               // three comments a minute from one address, counted per running instance
function tooMany(request) {
  const who = (request.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim().replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, '$1'), now = Date.now();
  const times = (recent.get(who) || []).filter(t => now - t < 60000);
  times.push(now); recent.set(who, times); if (recent.size > 5000) recent.clear();
  return times.length > 3;
}
const reply = (status, jsonBody) => ({ status, jsonBody, headers: { 'Cache-Control': 'no-store' } });

async function addFeedback(request, context) {
  if (tooMany(request)) return reply(429, { error: 'Too many comments, try again in a minute' });
  let body; try { body = JSON.parse((await request.text()).slice(0, 4000)); } catch { body = null; }
  const text = typeof body?.text === 'string' ? body.text.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, LONGEST) : '';
  if (!text) return reply(400, { error: 'Write something first' });
  const row = {
    partitionKey: PARTITION, rowKey: `${String(9999999999999 - Date.now()).padStart(13, '0')}-${randomUUID().slice(0, 8)}`,   // newest first
    text, at: new Date(Date.now()).toISOString(),
    name: /^[A-Z]{3}$/.test(body.name) ? body.name : '', score: Number.isInteger(body.score) && body.score >= 0 && body.score < 100000 ? body.score : 0,
    star: body.star === true, storm: body.storm === true
  };
  try { await table().createEntity(row); return reply(200, { ok: true }); }
  catch (e) { context.error(e); return reply(503, { error: 'Feedback is unavailable' }); }
}

const digest = s => createHash('sha256').update(String(s)).digest();
const allowed = key => (process.env.FEEDBACK_KEY || '').length >= 20 && timingSafeEqual(digest(key), digest(process.env.FEEDBACK_KEY));
const safe = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const day = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const hour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
const HEADERS = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" };

async function readFeedback(request, context) {
  if (!allowed(request.params.key)) return { status: 404, body: 'Not found', headers: { 'Cache-Control': 'no-store' } };
  try {
    const rows = []; let more = false;
    for await (const row of table().listEntities({ queryOptions: { filter: `PartitionKey eq '${PARTITION}'` } })) { if (rows.length === SHOWN) { more = true; break; } rows.push(row); }
    let last = '', list = '';
    for (const row of rows) {
      const at = new Date(row.at), date = day.format(at); if (date !== last) { list += `<h2>${safe(date)}</h2>`; last = date; }
      list += `<article><p class="who"><b>${safe(row.name || 'Player')}</b> ${safe(hour.format(at))}<span>${Number(row.score).toLocaleString('en-US')} points, ${row.star ? 'got the star' : 'splat'}${row.storm ? ', winter advisory' : ''}</span></p><p>${safe(row.text).replace(/\n+/g, '<br>')}</p></article>`;
    }
    const count = rows.length === 1 ? '1 comment' : `${more ? `Newest ${SHOWN}` : rows.length} comments`;
    return { status: 200, headers: HEADERS, body: `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Elf feedback</title><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="60"><style>
:root{color-scheme:light dark}body{margin:0;background:light-dark(#fff,#1d1012);color:light-dark(#241316,#f6e9ea);font:17px/1.5 system-ui,sans-serif}header{background:#a3152a;color:#fff;padding:20px 16px}main,header div{max-width:680px;margin:auto}main{padding:8px 16px 48px}h1{margin:0;font-size:28px;line-height:1.15}header p{margin:6px 0 0}header a{color:#fff}h2{font-size:18px;margin:28px 0 4px;color:light-dark(#a3152a,#ff9aa8)}article{padding:12px 0;border-bottom:1px solid light-dark(#ead9db,#43282c)}article p{margin:0;overflow-wrap:anywhere}.who{font-size:15px;color:light-dark(#6d565a,#c4a9ad);margin-bottom:2px}.who b{color:light-dark(#241316,#fff)}.who span{float:right}@media(max-width:480px){.who span{float:none;display:block}}
</style></head><body><header><div><h1>Candy Cane Elf feedback</h1><p>${count}, newest first. Eastern time. Updates every minute. <a href="../stats/${encodeURIComponent(request.params.key)}">See stats</a></p></div></header><main>${list || '<p>No comments yet.</p>'}</main></body></html>` };
  } catch (e) { context.error(e); return { status: 503, body: 'Feedback is unavailable right now. Try again in a minute.' }; }
}

app.http('addFeedback', { methods: ['POST'], route: 'feedback', authLevel: 'anonymous', handler: addFeedback });
app.http('readFeedback', { methods: ['GET'], route: 'feedback/{key}', authLevel: 'anonymous', handler: readFeedback });

module.exports = { addFeedback, readFeedback };
