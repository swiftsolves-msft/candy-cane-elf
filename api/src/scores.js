// Shared top 10 for Candy Cane Elf. The browser talks to this function, and only this function talks to the table.
const { app } = require('@azure/functions');
const { TableClient } = require('@azure/data-tables');
const { DefaultAzureCredential } = require('@azure/identity');
const { randomUUID } = require('node:crypto');

const SIZE = 10, MAX_SCORE = 60000;                      // a storm night can give about 10500, and level 2 adds to it for as long as he survives
// Two boards. Today's starts afresh at 7 AM Eastern (summer or winter); the all-time one never resets.
// Nothing is deleted: each day has its own partition in the table, such as day-2026-12-26, and all-time has 'top'.
const ALL_TIME = 'top', RESET_HOUR = 7, RESETS = '7 AM ET';
const eastern = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
function today() {
  const part = Object.fromEntries(eastern.formatToParts(new Date(Date.now())).map(p => [p.type, Number(p.value)]));
  const day = new Date(Date.UTC(part.year, part.month - 1, part.day - (part.hour < RESET_HOUR ? 1 : 0)));   // before 7 AM it is still yesterday's board
  return `day-${day.toISOString().slice(0, 10)}`;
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

const both = async day => { const [top, all] = await Promise.all([readTop(day), readTop(ALL_TIME)]); return { size: SIZE, resets: RESETS, feedback: true, stats: true, top, all }; };   // top = today's
const makes = (list, score) => list.length < SIZE || score > list[SIZE - 1].score;

async function getScores(request, context) {
  try { return reply(200, await both(today())); }
  catch (e) { context.error(e); return reply(503, { error: 'Scores are unavailable' }); }
}

async function addScore(request, context) {
  if (tooMany(request)) return reply(429, { error: 'Too many scores, try again in a minute' });
  let body; try { body = JSON.parse((await request.text()).slice(0, 200)); } catch { body = null; }
  const name = body?.name, score = body?.score;
  if (typeof name !== 'string' || !/^[A-Z]{3}$/.test(name) || !Number.isInteger(score) || score < 1 || score > MAX_SCORE) return reply(400, { error: 'Send 3 capital letters and a whole score' });
  try {
    const day = today(), now = await both(day), daily = makes(now.top, score), ever = makes(now.all, score);
    if (!daily && !ever) return reply(200, { ...now, id: null, ever: false });   // someone beat it in the meantime
    const id = rowKey(score), row = { rowKey: id, name, score };
    await Promise.all([daily && table().createEntity({ partitionKey: day, ...row }), ever && table().createEntity({ partitionKey: ALL_TIME, ...row })]);
    return reply(200, { ...await both(day), id, ever });
  } catch (e) { context.error(e); return reply(503, { error: 'Scores are unavailable' }); }
}

app.http('getScores', { methods: ['GET'], route: 'scores', authLevel: 'anonymous', handler: getScores });
app.http('addScore', { methods: ['POST'], route: 'scores', authLevel: 'anonymous', handler: addScore });

module.exports = { getScores, addScore };
