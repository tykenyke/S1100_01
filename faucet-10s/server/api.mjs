const faucets = ['boys-1', 'boys-2', 'girls-1', 'girls-2'];
const leaseMs = 15_000;
const sessionMs = 4 * 60 * 60 * 1000;
const sessionCookie = 'faucet_principal';
const encoder = new TextEncoder();

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function requireValue(condition, status, message) {
  if (!condition) throw new RequestError(status, message);
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }
  });
}

function numberInRange(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function validId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function initialState() {
  return { delaySeconds: 10, activeSeconds: 10, openedAt: null, cycleId: null, detected: false, absentSince: null, device: null, recentActions: [] };
}

function closeSimulation(state, endedAt, reason, events) {
  if (state.openedAt === null) return;
  events.push({ id: state.cycleId, openedAt: state.openedAt, endedAt,
    durationMs: Math.max(0, endedAt - state.openedAt), reason, source: 'simulation' });
  Object.assign(state, { openedAt: null, cycleId: null, detected: false, absentSince: null });
}

function expiresAt(state) {
  return state.absentSince === null ? Infinity : state.absentSince + state.activeSeconds * 1000;
}

function settle(state, now, events) {
  if (state.device) {
    if (state.device.seenAt + leaseMs <= now) state.device = null;
  } else if (state.openedAt !== null && expiresAt(state) <= now) {
    closeSimulation(state, expiresAt(state), 'automatic', events);
  }
}

function describe(id, state, now) {
  const room = id.startsWith('boys-') ? '남자 화장실' : '여자 화장실';
  const number = Number(id.slice(-1));
  const unit = { id, name: room + ' ' + number + '번', room, number, delaySeconds: state.delaySeconds };
  if (state.device) {
    const device = state.device;
    const reading = device.reading;
    const countdownPending = reading.countdownPending === true;
    const remainingMs = reading.open && (!reading.detected || countdownPending)
      ? Math.max(0, reading.remainingMs - Math.max(0, now - device.seenAt)) : reading.remainingMs;
    return { ...unit, source: 'device', open: reading.open, detected: reading.detected,
      openedAt: device.openedAt, activeSeconds: reading.activeSeconds, remainingMs, countdownPending,
      deviceDelaySeconds: reading.delaySeconds };
  }
  const open = state.openedAt !== null;
  const activeSeconds = open ? state.activeSeconds : state.delaySeconds;
  const remainingMs = open && !state.detected ? Math.max(0, expiresAt(state) - now) : activeSeconds * 1000;
  return { ...unit, source: 'simulation', open, detected: state.detected, openedAt: state.openedAt,
    activeSeconds, remainingMs, deviceDelaySeconds: null };
}

// A compare-and-swap revision and its history inserts commit in one D1 batch.
// Two viewers observing the same elapsed timer can record only one closure.
async function changeUnit(db, id, apply) {
  for (let attempt = 0; attempt < 12; attempt++) {
    let row = await db.prepare('SELECT revision, data FROM faucet_state WHERE id = ?').bind(id).first();
    if (!row) {
      row = { revision: 0, data: JSON.stringify(initialState()) };
      await db.prepare('INSERT OR IGNORE INTO faucet_state (id, revision, data) VALUES (?, 0, ?)')
        .bind(id, row.data).run();
    }
    const now = Date.now();
    const state = JSON.parse(row.data);
    const events = [];
    settle(state, now, events);
    apply?.(state, now, events);
    const data = JSON.stringify(state);
    if (data === row.data && !events.length) return state;
    const statements = events.map(event => db.prepare(
      'INSERT OR IGNORE INTO faucet_history (faucet_id,id,opened_at,ended_at,duration_ms,reason,source) ' +
      'SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM faucet_state WHERE id = ? AND revision = ?)'
    ).bind(id, event.id, event.openedAt, event.endedAt, event.durationMs, event.reason, event.source, id, row.revision));
    statements.push(db.prepare('UPDATE faucet_state SET data = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
      .bind(data, id, row.revision));
    const result = await db.batch(statements);
    if (result.at(-1).meta.changes === 1) return state;
  }
  throw new RequestError(409, '다른 기기에서 상태를 변경했습니다. 잠시 후 다시 시도하세요.');
}

function presence(input) {
  requireValue(typeof input.detected === 'boolean', 400, '감지 여부를 선택하세요.');
  requireValue(input.requestId === undefined || validId(input.requestId), 400, '올바르지 않은 요청 번호입니다.');
  return (state, now) => {
    requireValue(!state.device, 409, '실제 센서가 연결된 수도꼭지입니다. 센서에 손을 가까이 대세요.');
    if (input.requestId) {
      if (state.recentActions.includes(input.requestId)) return;
      state.recentActions = [...state.recentActions.slice(-31), input.requestId];
    }
    if (state.detected === input.detected) return;
    if (input.detected && state.openedAt === null) {
      state.openedAt = now;
      state.cycleId = crypto.randomUUID();
      state.activeSeconds = state.delaySeconds;
    }
    state.detected = input.detected;
    state.absentSince = input.detected ? null : now;
  };
}

function validReading(state) {
  return state && typeof state.open === 'boolean' && typeof state.detected === 'boolean' &&
    (state.countdownPending === undefined || state.countdownPending === false ||
      (state.countdownPending === true && state.open && state.detected)) &&
    numberInRange(state.delaySeconds, 1, 60) && numberInRange(state.activeSeconds, 1, 60) &&
    numberInRange(state.remainingMs, 0, state.activeSeconds * 1000) && numberInRange(state.openMs, 0, 0xffffffff);
}

function deviceAction(input) {
  requireValue(validId(input.lease), 400, 'USB 연결 번호를 확인하세요.');
  requireValue(['claim','state','cycle','release'].includes(input.action), 400, '지원하지 않는 USB 작업입니다.');
  return (state, now, events) => {
    const { action, lease } = input;
    if (action === 'release' && !state.device) return;
    const ownsLease = state.device?.lease === lease;
    requireValue(ownsLease || (action === 'claim' && !state.device), 409, '이 수도꼭지의 USB 연결 상태를 다시 확인하세요.');
    if (action === 'release') { state.device = null; return; }
    if (action === 'cycle') {
      const event = input.cycle;
      requireValue(event && validId(event.id) && ['automatic','auto','manual'].includes(event.reason) &&
        numberInRange(event.durationMs, 0, 0xffffffff) && numberInRange(event.endedAt, 0, now + 60_000) &&
        event.endedAt >= event.durationMs, 400, '장치가 보낸 사용 기록을 확인하세요.');
      events.push({ id: event.id, openedAt: event.endedAt - event.durationMs, endedAt: event.endedAt,
        durationMs: event.durationMs, reason: event.reason === 'manual' ? 'manual' : 'automatic', source: 'device' });
      return;
    }
    const reading = input.state;
    requireValue(validReading(reading), 400, '장치 상태 값을 확인하세요.');
    if (action === 'claim' && !state.device) closeSimulation(state, now, 'manual', events);
    const {open, detected, delaySeconds, activeSeconds, remainingMs, openMs, countdownPending = false} = reading;
    state.device = { lease, seenAt: now, openedAt: open ? now - openMs : null,
      reading: {open, detected, delaySeconds, activeSeconds, remainingMs, openMs, countdownPending} };
  };
}

async function currentUnits(db) {
  const {results} = await db.prepare('SELECT id, data FROM faucet_state').all();
  const stored = new Map(results.map(row => [row.id, JSON.parse(row.data)]));
  return Promise.all(faucets.map(async id => {
    let state = stored.get(id) ?? initialState();
    const now = Date.now();
    const expires = state.device ? state.device.seenAt + leaseMs : expiresAt(state);
    if (expires <= now) state = await changeUnit(db, id);
    return describe(id, state, Date.now());
  }));
}

async function readHistory(db, filter, limit, offset) {
  const where = filter ? ' WHERE faucet_id = ?' : '';
  const params = filter ? [filter] : [];
  const query = db.prepare('SELECT id, faucet_id AS faucetId, opened_at AS openedAt, ended_at AS endedAt, ' +
    'duration_ms AS durationMs, reason, source FROM faucet_history' + where +
    ' ORDER BY ended_at DESC, faucet_id, id LIMIT ? OFFSET ?').bind(...params, limit, offset);
  const totals = db.prepare("SELECT count(*) AS totalUses, coalesce(sum(duration_ms),0) AS totalOpenMs, " +
    "coalesce(sum(CASE WHEN reason='automatic' THEN 1 ELSE 0 END),0) AS autoLocks FROM faucet_history" + where);
  const [page, counts] = await db.batch([query, filter ? totals.bind(filter) : totals]);
  const stats = counts.results[0];
  return { history: page.results, total: stats.totalUses, stats };
}

function principalKey(env) {
  return typeof env.PRINCIPAL_KEY === 'string' && env.PRINCIPAL_KEY.length >= 16 ? env.PRINCIPAL_KEY : null;
}

async function signedSessionKey(secret) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign','verify']);
}

async function isPrincipal(request, env) {
  const secret = principalKey(env);
  const token = request.headers.get('Cookie')?.match(/(?:^|;\s*)faucet_principal=([^;]+)/)?.[1];
  if (!secret || !token || token.length > 160) return false;
  const matched = /^(\d{13})\.([a-f0-9-]{36})\.([a-f0-9]{64})$/.exec(token);
  if (!matched) return false;
  const expires = Number(matched[1]);
  if (expires <= Date.now() || expires > Date.now() + sessionMs + 1000) return false;
  const signature = Uint8Array.from(matched[3].match(/../g), pair => parseInt(pair, 16));
  return crypto.subtle.verify('HMAC', await signedSessionKey(secret), signature, encoder.encode(matched[1] + '.' + matched[2]));
}

async function sessionToken(secret) {
  const payload = (Date.now() + sessionMs) + '.' + crypto.randomUUID();
  const signature = await crypto.subtle.sign('HMAC', await signedSessionKey(secret), encoder.encode(payload));
  const hex = Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2, '0')).join('');
  return payload + '.' + hex;
}

async function checkLogin(key, env) {
  const secret = principalKey(env);
  requireValue(secret, 503, '교장 모드 접속 코드가 설정되지 않았습니다.');
  requireValue(typeof key === 'string' && key.length > 0 && key.length <= 512, 401, '교장 접속 코드를 확인하세요.');
  const [a, b] = await Promise.all([key, secret].map(input => crypto.subtle.digest('SHA-256', encoder.encode(input))));
  const actual = new Uint8Array(a), expected = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < actual.length; i++) difference |= actual[i] ^ expected[i];
  requireValue(difference === 0, 401, '교장 접속 코드를 확인하세요.');
  return sessionToken(secret);
}

function cookie(url, token) {
  return sessionCookie + '=' + token + '; Path=/api; HttpOnly; SameSite=Strict; Max-Age=' +
    (token ? sessionMs / 1000 : 0) + (url.protocol === 'https:' ? '; Secure' : '');
}

async function body(request, url) {
  const origin = request.headers.get('Origin');
  requireValue((!origin || origin === url.origin) && request.headers.get('Sec-Fetch-Site') !== 'cross-site',
    403, '같은 사이트에서 요청하세요.');
  requireValue(request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/json',
    415, 'JSON 형식으로 요청하세요.');
  requireValue(Number(request.headers.get('Content-Length') || 0) <= 8192, 413, '요청 내용이 너무 큽니다.');
  const text = await request.text();
  requireValue(text.length <= 8192, 413, '요청 내용이 너무 큽니다.');
  let input;
  try { input = JSON.parse(text); } catch { throw new RequestError(400, '요청 내용을 확인하세요.'); }
  requireValue(input && typeof input === 'object' && !Array.isArray(input), 400, '요청 내용을 확인하세요.');
  return input;
}

async function snapshot(db, principal) {
  const units = await currentUnits(db);
  const logs = principal ? await readHistory(db, null, 50, 0) : { history: [], stats: null };
  return { role: principal ? 'principal' : 'student', now: Date.now(), faucets: units, history: logs.history, stats: logs.stats };
}

export async function handleApi(request, env) {
  try {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const principal = await isPrincipal(request, env);
    const adminOnly = () => requireValue(principal, 403, '교장 모드에서만 사용할 수 있습니다.');
    if (path === '/api/state' && method === 'GET') return json(await snapshot(env.DB, principal));
    if (path === '/api/history' && method === 'GET') {
      adminOnly();
      const filter = url.searchParams.get('faucetId') || null;
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      requireValue((!filter || faucets.includes(filter)) && numberInRange(limit, 1, 100) &&
        numberInRange(offset, 0, Number.MAX_SAFE_INTEGER), 400, '기록 범위를 확인하세요.');
      await currentUnits(env.DB);
      return json(await readHistory(env.DB, filter, limit, offset));
    }
    if (path === '/api/login' && method === 'POST') {
      const { key } = await body(request, url);
      const token = await checkLogin(key, env);
      return json(await snapshot(env.DB, true), 200, { 'Set-Cookie': cookie(url, token) });
    }
    if (path === '/api/logout' && method === 'POST') {
      await body(request, url);
      return json(await snapshot(env.DB, false), 200, { 'Set-Cookie': cookie(url, '') });
    }
    const match = /^\/api\/faucets\/(boys-[12]|girls-[12])\/(presence|settings|device)$/.exec(path);
    requireValue(match, 404, '요청한 항목을 찾을 수 없습니다.');
    const [, id, endpoint] = match;
    requireValue(method === (endpoint === 'settings' ? 'PATCH' : 'POST'), 405, '지원하지 않는 요청 방식입니다.');
    if (endpoint !== 'presence') adminOnly();
    const input = await body(request, url);
    if (endpoint === 'settings') {
      requireValue(numberInRange(input.delaySeconds, 1, 60), 400, '잠금 시간은 1~60초 사이의 정수로 입력하세요.');
      await changeUnit(env.DB, id, state => { state.delaySeconds = input.delaySeconds; });
    } else if (endpoint === 'presence') {
      await changeUnit(env.DB, id, presence(input));
    } else {
      await changeUnit(env.DB, id, deviceAction(input));
    }
    return json(await snapshot(env.DB, principal));
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status);
    console.error('Faucet API operation failed', error instanceof Error ? error.name : 'Error');
    return json({ error: '서버에서 상태를 확인할 수 없습니다. 잠시 후 다시 시도하세요.' }, 500);
  }
}
