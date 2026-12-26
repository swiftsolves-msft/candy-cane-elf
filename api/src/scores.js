// Shared top 10 for Candy Cane Elf. The browser talks to this function, and only this function talks to the table.
const { app } = require('@azure/functions');
const { TableClient } = require('@azure/data-tables');
const { DefaultAzureCredential } = require('@azure/identity');
const { randomUUID } = require('node:crypto');

const SIZE = 10, MAX_SCORE = 20000;                      // a storm night can give about 10500; the rest is room for new collectibles
// A fresh board starts at each of these hours, Eastern time (summer or winter). Nothing is deleted:
// every board has its own partition in the table, such as 2026-12-25-18, and the game only sees the current one.
const RESETS = [7, 12, 18], ZONE = 'America/New_York';
const eastern = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
function board() {
  const part = Object.fromEntries(eastern.formatToParts(new Date(Date.now())).map(p => [p.type, p.value])), hour = Number(part.hour);
  const begun = RESETS.filter(h => h <= hour), next = RESETS.find(h => h > hour) ?? RESETS[0];
  // before the first reset of the day, last evening's board is still running
  const day = new Date(Date.UTC(Number(part.year), Number(part.month) - 1, Number(part.day) - (begun.length ? 0 : 1))).toISOString().slice(0, 10);
  const start = begun.length ? begun[begun.length - 1] : RESETS[RESETS.length - 1];
  return { key: `${day}-${String(start).padStart(2, '0')}`, resets: `${next % 12 || 12} ${next < 12 ? 'AM' : 'PM'} ET` };
}

// In Azure the function signs in as itself (managed identity), so there is no key to store or leak.
// TABLE_CONNECTION is only for running against the local Azurite emulator.
let client = null;
const table = () => client ??= process.env.TABLE_CONNECTION
  ? TableClient.fromConnectionString(process.env.TABLE_CONNECTION, 'scores', { allowInsecureConnection: true })
  : new TableClient(process.env.TABLE_URL, 'scores', new DefaultAzureCredential());

// Row keys sort highest score first, then earliest first, so the first rows are always the best ones
const rowKey = score => `${String(99999 - score).padStart(5, '0')}-${String(Date.now()).padStart(15, '0')}-${randomUUID().slice(0, 8)}`;

async function readTop(key) {
  const top = [];
  for await (const row of table().listEntities({ queryOptions: { filter: `PartitionKey eq '${key}'` } })) {
    top.push({ id: row.rowKey, name: row.name, score: row.score });
    if (top.length === SIZE) break;
  }
  return top;
}

// A light brake on floods: ten saves a minute from one address, counted per running instance
const recent = new Map();
function tooMany(request) {
  const who = (request.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim().replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, '$1'), now = Date.now();
  const times = (recent.get(who) || []).filter(t => now - t < 60000);
  times.push(now); recent.set(who, times); if (recent.size > 5000) recent.clear();
  return times.length > 10;
}

const reply = (status, jsonBody) => ({ status, jsonBody, headers: { 'Cache-Control': 'no-store' } });

async function getScores(request, context) {
  try { const { key, resets } = board(); return reply(200, { size: SIZE, resets, top: await readTop(key) }); }
  catch (e) { context.error(e); return reply(503, { error: 'Scores are unavailable' }); }
}

async function addScore(request, context) {
  if (tooMany(request)) return reply(429, { error: 'Too many scores, try again in a minute' });
  let body; try { body = JSON.parse((await request.text()).slice(0, 200)); } catch { body = null; }
  const name = body?.name, score = body?.score;
  if (typeof name !== 'string' || !/^[A-Z]{3}$/.test(name) || !Number.isInteger(score) || score < 1 || score > MAX_SCORE) return reply(400, { error: 'Send 3 capital letters and a whole score' });
  try {
    const { key, resets } = board(), top = await readTop(key);
    if (top.length === SIZE && score <= top[SIZE - 1].score) return reply(200, { size: SIZE, resets, id: null, top });   // someone beat it in the meantime
    const id = rowKey(score);
    await table().createEntity({ partitionKey: key, rowKey: id, name, score });
    return reply(200, { size: SIZE, resets, id, top: await readTop(key) });
  } catch (e) { context.error(e); return reply(503, { error: 'Scores are unavailable' }); }
}

app.http('getScores', { methods: ['GET'], route: 'scores', authLevel: 'anonymous', handler: getScores });
app.http('addScore', { methods: ['POST'], route: 'scores', authLevel: 'anonymous', handler: addScore });

module.exports = { getScores, addScore };
