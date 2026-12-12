import { createHardwareManager } from './hardware-manager.js';
import { readHistory } from './history.js';

const byId = id => document.getElementById(id);
const ids = ['boys-1', 'boys-2', 'girls-1', 'girls-2'];
const cards = new Map();
const pageSize = 5;
const dateFormat = new Intl.DateTimeFormat('ko-KR', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});
let state;
let requestNumber = 0;
let appliedNumber = 0;
let authGeneration = 0;
let polling = false;
let changingRole = false;
let lastUpdateAt = 0;
let noticeTimer;
let historyPage = 0;
let historyToken = 0;
let historySignature = '';
let selectedDevice = null;
let devicePending = false;
let legacyRecords = [];
const working = new Set();

function notify(message) {
  clearTimeout(noticeTimer);
  const notice = byId('notice');
  notice.textContent = message;
  notice.hidden = !message;
  if (message) noticeTimer = setTimeout(() => { notice.hidden = true; }, 5400);
}

function unitName(id) {
  const [room, number] = id.split('-');
  return (room === 'boys' ? '남자 화장실 ' : '여자 화장실 ') + number + '번';
}

function elapsed(ms) {
  if (ms > 0 && ms < 1000) return '1초 미만';
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return Math.floor(minutes / 60) + '시간 ' + minutes % 60 + '분 ' + seconds % 60 + '초';
  return minutes ? minutes + '분 ' + seconds % 60 + '초' : seconds + '초';
}

async function fetchJson(path, options) {
  const response = await fetch(path, {cache:'no-store', credentials:'same-origin', ...options});
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('서버 응답을 읽을 수 없습니다. 잠시 뒤 다시 시도해 주세요.');
  }
  if (!response.ok) {
    const error = new Error(data?.error || '요청을 처리할 수 없습니다.');
    error.status = response.status;
    throw error;
  }
  return data;
}

async function request(path, body, method = 'POST') {
  const number = ++requestNumber;
  const generation = authGeneration;
  const snapshot = await fetchJson(path, {
    method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
  });
  if (generation === authGeneration) consume(snapshot, number);
  return snapshot;
}

const hardware = createHardwareManager({request, notify, changed: renderCards});

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function setSync(success) {
  byId('connection-dot').dataset.live = String(success);
  setText(byId('sync-status'), success ? '실시간 연결' : '재연결 중');
  if (success) byId('shared-error').hidden = true;
}

function consume(snapshot, number) {
  if (!Array.isArray(snapshot?.faucets) || snapshot.faucets.length !== ids.length ||
      !ids.every(id => snapshot.faucets.some(unit => unit.id === id))) {
    throw new Error('네 수도꼭지의 상태를 불러오지 못했습니다.');
  }
  if (state && snapshot.role === state.role && (snapshot.now < state.now ||
      (snapshot.now === state.now && number < appliedNumber))) return;
  if (state && snapshot.role !== state.role && number < appliedNumber) return;
  const newRole = snapshot.role !== state?.role;
  appliedNumber = Math.max(number, appliedNumber);
  state = snapshot;
  lastUpdateAt = performance.now();
  setSync(true);
  if (newRole) showRole();
  renderCards();
  if (state.role === 'principal') {
    const stats = state.stats;
    if (stats) {
      setText(byId('summary-duration'), elapsed(stats.totalOpenMs));
      setText(byId('summary-auto'), stats.autoLocks.toLocaleString('ko-KR') + '회');
      setText(byId('summary-uses'), stats.totalUses.toLocaleString('ko-KR') + '회');
    }
    const signature = JSON.stringify([stats?.totalUses, state.history?.[0]?.id]);
    if (signature !== historySignature) {
      historySignature = signature;
      void loadHistory();
    }
  }
  Promise.resolve(hardware.sync(snapshot)).catch(error => notify(error.message));
}

async function refresh() {
  if (polling || changingRole || document.hidden) return;
  polling = true;
  const generation = authGeneration;
  const number = ++requestNumber;
  try {
    const snapshot = await fetchJson('/api/state');
    if (generation === authGeneration && !changingRole) consume(snapshot, number);
  } catch (error) {
    if (generation === authGeneration && number >= appliedNumber) {
      setSync(false);
      const box = byId('shared-error');
      box.textContent = '상태를 갱신하지 못했습니다. 서버와 다시 연결하고 있습니다.';
      box.hidden = false;
      renderCards();
    }
  } finally {
    polling = false;
  }
}

function showRole() {
  const principal = state.role === 'principal';
  setText(byId('role-label'), principal ? '교장 모드' : '학생 모드');
  byId('role-icon').setAttribute('href', principal ? '#i-key' : '#i-school');
  setText(byId('title'), principal ? '교장실 수도꼭지 대시보드' : '학교 수도꼭지 현황');
  setText(byId('intro-description'), principal
    ? '남녀 화장실의 수도꼭지 4대를 확인하고 각각의 잠금 시간을 조절하세요.'
    : '화장실과 수도꼭지를 골라 손 감지를 체험해 보세요.');
  setText(byId('role-button').querySelector('span'), principal ? '교장실 로그아웃' : '교장실 로그인');
  byId('role-button').querySelector('use').setAttribute('href', principal ? '#i-login' : '#i-key');
  byId('history').hidden = !principal;
  byId('history-nav').hidden = !principal;
  historyToken++;
  historyPage = 0;
  historySignature = '';
  byId('history-filter').value = '';
  byId('history-rows').replaceChildren();
  byId('history-pages').hidden = true;
  byId('history-filter').querySelector('[value="legacy"]')?.remove();
  legacyRecords = principal ? readHistory() : [];
  if (legacyRecords.length) byId('history-filter').add(new Option('기존 모형 (이 브라우저)', 'legacy'));
  if (!principal) {
    if (byId('device-dialog').open) byId('device-dialog').close();
    for (const card of cards.values()) card.dataset.dirty = '';
    if (location.hash === '#history') location.replace('#rooms');
  }
  updateNav();
}

function renderCards() {
  if (!state) return;
  const principal = state.role === 'principal';
  const stale = byId('connection-dot').dataset.live !== 'true';
  for (const unit of state.faucets) {
    const card = cards.get(unit.id);
    const owned = hardware.owns(unit.id);
    const usb = unit.source === 'device';
    const pending = working.has(unit.id) || stale || changingRole;
    const phase = !unit.open ? 'closed' : unit.detected ? 'flowing' : 'counting';
    card.dataset.phase = phase;
    const source = card.querySelector('.source');
    source.dataset.device = String(usb);
    setText(source, usb ? 'USB 모형' : '시뮬레이션');
    setText(card.querySelector('.state-text'), phase === 'closed' ? '잠김' : phase === 'flowing' ? '물 흐름' : '잠금 대기');
    const label = unit.countdownPending ? '자동 잠금까지 · 미감지 확인 중' :
      phase === 'counting' ? '자동 잠금까지' : phase === 'flowing' ? '센서 감지' : '미감지 후 잠금';
    setText(card.querySelector('.reading-label'), label);
    if (phase !== 'counting' && !unit.countdownPending) {
      setText(card.querySelector('.reading-value'), phase === 'flowing' ? '약 15cm 이내' : unit.delaySeconds + '초');
    }
    const btn = card.querySelector('.presence');
    const canManuallyOperate = usb && owned && principal;
    let action = unit.detected ? '손 치우기' : '손 가까이 대기';
    if (usb) action = canManuallyOperate ? (unit.open ? '수동 잠금' : '수동 열기') : '실물 센서로 작동';
    setText(btn.querySelector('span'), action);
    btn.setAttribute('aria-label', unitName(unit.id) + ' ' + action);
    btn.querySelector('use').setAttribute('href', usb ? (canManuallyOperate ? (unit.open ? '#i-lock' : '#i-unlock') : '#i-sensor') : '#i-touch');
    btn.disabled = pending || (usb && !canManuallyOperate);
    btn.dataset.remove = String(!usb && unit.detected);
    btn.dataset.physical = String(usb);
    const tools = card.querySelector('.admin-tools');
    tools.hidden = !principal;
    if (principal) {
      const input = tools.querySelector('input');
      if (!card.dataset.dirty && document.activeElement !== input) input.value = unit.delaySeconds;
      input.disabled = pending;
      tools.querySelector('.apply').disabled = pending;
      const deviceButton = tools.querySelector('.device-link');
      deviceButton.disabled = pending;
      setText(deviceButton.querySelector('span'), owned ? 'USB 연결 관리' : usb ? '연결 정보' : '아두이노 연결');
    }
  }
  renderTimers();
  if (byId('device-dialog').open) renderDeviceDialog();
}

function renderTimers() {
  if (!state || byId('connection-dot').dataset.live !== 'true') return;
  const since = performance.now() - lastUpdateAt;
  for (const unit of state.faucets) {
    if (!unit.open || (unit.detected && !unit.countdownPending)) continue;
    const left = Math.max(0, Math.ceil((unit.remainingMs - since) / 1000));
    setText(cards.get(unit.id).querySelector('.reading-value'), left + '초');
  }
}

function renderDeviceDialog() {
  const unit = state?.faucets.find(item => item.id === selectedDevice);
  if (!unit) return;
  const owned = hardware.owns(unit.id);
  const elsewhere = !owned && unit.source === 'device';
  setText(byId('device-name'), unitName(unit.id) + '에 연결할 모형을 선택하세요.');
  const hint = owned ? '이 브라우저에서 이 수도꼭지의 실제 신호를 전송하고 있습니다.' :
    elsewhere ? '다른 브라우저에서 이 수도꼭지에 USB 모형을 연결했습니다.' :
    '실제 센서와 모터를 사용할 때 보드를 연결하세요.';
  if (!byId('device-message').dataset.error) setText(byId('device-message'), hint);
  byId('device-action').disabled = devicePending || elsewhere || changingRole;
  setText(byId('device-action'), devicePending ? '처리 중…' : owned ? 'USB 연결 해제' : 'USB 포트 선택');
}

for (const id of ids) {
  const card = byId('card-template').content.firstElementChild.cloneNode(true);
  card.dataset.id = id;
  card.setAttribute('aria-label', unitName(id));
  card.querySelector('h4').textContent = '수도꼭지 ' + id.split('-')[1];
  card.querySelector('input').setAttribute('aria-label', unitName(id) + ' 잠금 시간 (초)');
  card.querySelector('.presence').addEventListener('click', () => runFor(id, async () => {
    const unit = state.faucets.find(item => item.id === id);
    if (unit.source === 'device') {
      if (state.role === 'principal' && hardware.owns(id)) await hardware.operate(id);
      return;
    }
    await request('/api/faucets/' + id + '/presence', {
      detected: !unit.detected, requestId: globalThis.crypto?.randomUUID?.()
    });
  }));
  const form = card.querySelector('.delay-form');
  form.elements.seconds.addEventListener('input', () => { card.dataset.dirty = 'true'; });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (state?.role !== 'principal' || !form.reportValidity()) return;
    const seconds = form.elements.seconds.valueAsNumber;
    void runFor(id, async () => {
      await request('/api/faucets/' + id + '/settings', {delaySeconds: seconds}, 'PATCH');
      card.dataset.dirty = '';
      notify(unitName(id) + '의 잠금 시간을 ' + seconds + '초로 저장했습니다. 다음 사용부터 적용됩니다.');
    });
  });
  card.querySelector('.device-link').addEventListener('click', () => {
    if (state?.role !== 'principal') return;
    selectedDevice = id;
    byId('device-message').dataset.error = '';
    renderDeviceDialog();
    byId('device-dialog').showModal();
  });
  byId(id.split('-')[0] + '-units').append(card);
  cards.set(id, card);
}

async function runFor(id, perform) {
  if (working.has(id) || changingRole || !state) return;
  working.add(id);
  renderCards();
  try { await perform(); }
  catch (error) { notify(error.message); void refresh(); }
  finally { working.delete(id); renderCards(); }
}

byId('device-action').addEventListener('click', async () => {
  if (!selectedDevice || devicePending || state?.role !== 'principal') return;
  const id = selectedDevice;
  devicePending = true;
  byId('device-message').dataset.error = '';
  renderDeviceDialog();
  try {
    if (hardware.owns(id)) await hardware.disconnect(id);
    else await hardware.connect(id);
    byId('device-dialog').close();
  } catch (error) {
    byId('device-message').dataset.error = 'true';
    setText(byId('device-message'), error.message);
  } finally {
    devicePending = false;
    renderCards();
  }
});

async function loadHistory() {
  const token = ++historyToken;
  if (state?.role !== 'principal') return;
  const filter = byId('history-filter').value;
  const offset = historyPage * pageSize;
  try {
    let result;
    if (filter === 'legacy') result = {total:legacyRecords.length, history:legacyRecords.slice(offset, offset + pageSize)};
    else {
      const params = new URLSearchParams({offset,limit:pageSize});
      if (filter) params.set('faucetId', filter);
      result = await fetchJson('/api/history?' + params);
    }
    if (token !== historyToken || state.role !== 'principal') return;
    const pages = Math.max(1, Math.ceil(result.total / pageSize));
    if (historyPage >= pages) {
      historyPage = pages - 1;
      void loadHistory();
      return;
    }
    const rows = result.history.map(record => {
      const row = document.createElement('tr');
      const values = [dateFormat.format(record.openedAt), filter === 'legacy' ? '기존 모형' : unitName(record.faucetId),
        elapsed(record.durationMs), record.reason === 'automatic' ? '자동 잠금' : '수동 잠금',
        record.source === 'device' ? '아두이노' : '시뮬레이션'];
      values.forEach(value => { row.insertCell().textContent = value; });
      return row;
    });
    byId('history-rows').replaceChildren(...rows);
    setText(byId('empty-records'), '아직 사용 기록이 없습니다.');
    byId('empty-records').hidden = rows.length > 0;
    byId('history-pages').hidden = pages === 1;
    byId('previous').disabled = !historyPage;
    byId('next').disabled = historyPage + 1 === pages;
    setText(byId('page-number'), (historyPage + 1) + ' / ' + pages);
  } catch (error) {
    if (token !== historyToken || state?.role !== 'principal') return;
    byId('history-rows').replaceChildren();
    byId('empty-records').hidden = false;
    byId('history-pages').hidden = true;
    setText(byId('empty-records'), error.message);
    historySignature = '';
  }
}
byId('history-filter').addEventListener('change', () => { historyPage = 0; void loadHistory(); });
byId('previous').addEventListener('click', () => { historyPage--; void loadHistory(); });
byId('next').addEventListener('click', () => { historyPage++; void loadHistory(); });

byId('role-button').addEventListener('click', async () => {
  if (changingRole) return;
  if (state?.role !== 'principal') {
    setText(byId('login-error'), '');
    byId('login-dialog').showModal();
    byId('principal-key').focus();
    return;
  }
  changingRole = true;
  authGeneration++;
  byId('role-button').disabled = true;
  try {
    await hardware.disconnectAll();
    await request('/api/logout', {});
    notify('학생 모드로 돌아왔습니다.');
  } catch (error) { notify(error.message); }
  finally {
    changingRole = false;
    byId('role-button').disabled = false;
    renderCards();
    void refresh();
  }
});
byId('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (changingRole) return;
  const form = event.currentTarget;
  changingRole = true;
  authGeneration++;
  form.querySelector('button').disabled = true;
  setText(byId('login-error'), '');
  try {
    await request('/api/login', {key:byId('principal-key').value});
    byId('login-dialog').close();
    notify('교장 모드로 전환했습니다.');
  } catch (error) {
    setText(byId('login-error'), error.message);
    byId('principal-key').select();
  } finally {
    changingRole = false;
    form.querySelector('button').disabled = false;
    renderCards();
  }
});
byId('login-dialog').addEventListener('close', () => byId('login-form').reset());
document.querySelectorAll('.close-dialog').forEach(button => {
  button.addEventListener('click', () => button.closest('dialog').close());
});

function updateNav() {
  const links = [...document.querySelectorAll('nav a:not([hidden])')];
  let current = links[0];
  for (const link of links) {
    if (byId(link.hash.slice(1)).getBoundingClientRect().top <= 120) current = link;
  }
  if (window.scrollY > 12 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 3) current = links.at(-1);
  document.querySelectorAll('nav a').forEach(link => {
    if (link === current) link.setAttribute('aria-current','location');
    else link.removeAttribute('aria-current');
  });
}
window.addEventListener('scroll', updateNav, {passive:true});
window.addEventListener('pageshow', refresh);
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
let lastPollAt = performance.now();
setInterval(() => {
  const connectedBoard = state?.faucets.some(unit => unit.source === 'device');
  if (!connectedBoard && performance.now() - lastPollAt < 1600) return;
  lastPollAt = performance.now();
  void refresh();
}, 250);
setInterval(renderTimers, 250);
void refresh();
