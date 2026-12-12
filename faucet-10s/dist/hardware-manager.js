import { createDevice, serialSupported } from './device.js';

// Each USB port is assigned to one fixture by the principal who connected it.
// Only that browser sends the board's telemetry or writes its settings.
export function createHardwareManager({ request, notify, changed }) {
  const connections = new Map();
  const settings = new Map();

  const report = (unit, action, fields = {}) => request(
    '/api/faucets/' + unit.id + '/device',
    { action, lease: unit.lease, ...fields }
  );

  async function flushCycles(unit) {
    while (unit.cycles.length) {
      await report(unit, 'cycle', { cycle: unit.cycles[0] });
      unit.cycles.shift();
    }
  }

  async function publish(unit) {
    if (unit.phase !== 'ready' || unit.operation) return;
    unit.operation = (async () => {
      await flushCycles(unit);
      const desired = settings.get(unit.id);
      if (desired != null && desired !== unit.state.delaySeconds && unit.phase === 'ready') {
        unit.state = await unit.board.setDelay(desired);
      }
      if (unit.phase !== 'ready' || (!unit.dirty && Date.now() - unit.lastReport < 3200)) return;
      unit.dirty = false;
      await report(unit, 'state', { state: unit.state });
      unit.lastReport = Date.now();
      unit.lastError = '';
    })();
    try {
      await unit.operation;
    } catch (error) {
      unit.dirty = true;
      if (unit.phase === 'ready' && unit.lastError !== error.message) notify(error.message);
      unit.lastError = error.message;
      if (error.status === 403 || error.status === 409 || error.status === 401) {
        // Stop reporting when this login or the fixture assignment has expired.
        queueMicrotask(() => disconnect(unit.id).catch(() => {}));
      }
    } finally {
      unit.operation = null;
    }
  }

  function connect(id) {
    if (!serialSupported()) return Promise.reject(new Error('USB 연결은 컴퓨터의 Chrome 또는 Edge에서 이용할 수 있습니다.'));
    if (connections.has(id)) return Promise.reject(new Error('이 수도꼭지의 USB 연결을 처리하고 있습니다.'));
    const unit = {
      id, lease: crypto.randomUUID(), phase: 'connecting', claimed: false,
      state: null, lastReport: 0, lastError: '', dirty: true, cycles: [], operation: null
    };
    connections.set(id, unit);
    unit.board = createDevice({
      onState(state) {
        const previous = unit.state;
        unit.state = state;
        if (!previous || previous.open !== state.open || previous.detected !== state.detected ||
            previous.countdownPending !== state.countdownPending || previous.delaySeconds !== state.delaySeconds) {
          unit.dirty = true;
          void publish(unit);
        }
      },
      onCycle(cycle) { unit.cycles.push(cycle); },
      onDisconnect(message) {
        notify(message);
        void disconnect(id).catch(error => notify(error.message));
      }
    });
    // Call requestPort inside the original click gesture.
    const opening = unit.board.connect();
    return (async () => {
      try {
        unit.state = await opening;
        if (unit.phase !== 'connecting') throw new Error('USB 연결을 취소했습니다.');
        const result = await report(unit, 'claim', { state: unit.state });
        unit.claimed = true;
        if (unit.phase !== 'connecting') {
          await report(unit, 'release');
          throw new Error('USB 연결을 취소했습니다.');
        }
        settings.set(id, result.faucets.find(faucet => faucet.id === id).delaySeconds);
        unit.phase = 'ready';
        unit.timer = setInterval(() => { void publish(unit); }, 400);
        changed();
      } catch (error) {
        await unit.board.disconnect();
        if (connections.get(id) === unit) connections.delete(id);
        changed();
        throw error;
      }
    })();
  }

  function disconnect(id) {
    const unit = connections.get(id);
    if (!unit) return Promise.resolve();
    if (unit.closing) return unit.closing;
    unit.phase = 'closing';
    clearInterval(unit.timer);
    unit.closing = (async () => {
      try {
        await unit.operation?.catch(() => {});
        await unit.board.disconnect();
        if (unit.claimed) {
          try { await flushCycles(unit); }
          finally { await report(unit, 'release'); }
        }
      } finally {
        if (connections.get(id) === unit) connections.delete(id);
        changed();
      }
    })();
    return unit.closing;
  }

  async function operate(id) {
    const unit = connections.get(id);
    if (unit?.phase !== 'ready') throw new Error('이 브라우저에 연결된 모형을 선택하세요.');
    if (unit.operation) await unit.operation;
    if (unit.phase !== 'ready') return;
    unit.operation = unit.state.open ? unit.board.close() : unit.board.open();
    try { await unit.operation; }
    finally { unit.operation = null; }
    unit.dirty = true;
    await publish(unit);
  }

  async function disconnectAll() {
    await Promise.allSettled([...connections.keys()].map(disconnect));
  }

  return {
    connect, disconnect, disconnectAll, operate,
    owns: id => connections.get(id)?.phase === 'ready',
    sync(snapshot) {
      if (snapshot.role !== 'principal') {
        if (connections.size) void disconnectAll();
        return;
      }
      for (const unit of snapshot.faucets) settings.set(unit.id, unit.delaySeconds);
    }
  };
}
