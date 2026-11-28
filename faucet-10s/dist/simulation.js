const activeKey = 'faucet.simulation.active.v2';

function storeCycle(cycle) {
  try {
    if (cycle) {
      sessionStorage.setItem(activeKey, JSON.stringify({ ...cycle, savedAt: Date.now() }));
    } else {
      sessionStorage.removeItem(activeKey);
    }
  } catch {
    // A tab with storage disabled can still run the live simulation.
  }
}

function restoreCycle() {
  try {
    // The previous firmware counted time with an object present.
    sessionStorage.removeItem('faucet.simulation.active.v1');
    const raw = sessionStorage.getItem(activeKey);
    if (raw === null) return null;
    // A new tab can inherit its opener's sessionStorage. Only resume on a
    // reload or history traversal, not on a fresh navigation to the dashboard.
    const navigation = globalThis.performance?.getEntriesByType?.('navigation')[0];
    if (navigation?.type !== 'navigate') {
      const saved = JSON.parse(raw);
      if (saved && typeof saved.id === 'string' && /^[A-Za-z0-9-]{1,100}$/.test(saved.id) &&
          Number.isSafeInteger(saved.openedAt) && saved.openedAt > 0 &&
          Number.isSafeInteger(saved.savedAt) && saved.savedAt >= saved.openedAt && saved.savedAt <= Date.now() &&
          (saved.absentSince === null || (Number.isSafeInteger(saved.absentSince) &&
            saved.absentSince >= saved.openedAt && saved.absentSince <= saved.savedAt)) &&
          Number.isInteger(saved.seconds) && saved.seconds >= 1 && saved.seconds <= 60) {
        return { id: saved.id, openedAt: saved.openedAt, absentSince: saved.absentSince, seconds: saved.seconds };
      }
    }
  } catch {
    // Discard malformed snapshots along with invalid or stale navigation data.
  }
  storeCycle(null);
  return null;
}

// Keep one opening time for the whole use. Each new absence gets its own deadline.
export function createSimulation({ seconds = 10, onChange = () => {}, onCycle = () => {} } = {}) {
  validateSeconds(seconds);
  let cycle = restoreCycle();
  let interval;
  let disposed = false;

  function stateAt(now) {
    const activeSeconds = cycle?.seconds ?? seconds;
    const detected = cycle?.absentSince === null;
    return {
      open: cycle !== null,
      detected,
      seconds,
      activeSeconds,
      remainingMs: cycle?.absentSince != null ? Math.max(0, cycle.absentSince + activeSeconds * 1000 - now) : activeSeconds * 1000,
      elapsedMs: cycle ? Math.max(0, now - cycle.openedAt) : 0,
      openedAt: cycle?.openedAt ?? null
    };
  }

  function start(detected, now) {
    const id = globalThis.crypto?.randomUUID?.() ?? `${now}-${Math.random().toString(36).slice(2)}`;
    cycle = { id, openedAt: now, absentSince: detected ? null : now, seconds };
    storeCycle(cycle);
    interval = setInterval(tick, 125);
    onChange(stateAt(now));
  }

  function finish(reason, endedAt) {
    const completed = cycle;
    cycle = null;
    clearInterval(interval);
    onCycle({
      id: completed.id,
      source: 'simulation',
      reason,
      openedAt: completed.openedAt,
      endedAt,
      durationMs: endedAt - completed.openedAt,
      seconds: completed.seconds
    });
    if (!cycle) storeCycle(null);
    onChange(stateAt(endedAt));
  }

  function settle(now) {
    if (cycle?.absentSince == null) return false;
    const deadline = cycle.absentSince + cycle.seconds * 1000;
    if (now < deadline) return false;
    // A delayed background-tab tick must not inflate the recorded open time.
    finish('automatic', deadline);
    return true;
  }

  function tick() {
    if (!cycle) return;
    const now = Date.now();
    if (!settle(now)) onChange(stateAt(now));
  }

  document.addEventListener('visibilitychange', tick);
  window.addEventListener('pageshow', tick);
  if (cycle) interval = setInterval(tick, 125);

  return {
    snapshot() {
      const now = Date.now();
      settle(now);
      return stateAt(now);
    },
    open() {
      const now = Date.now();
      settle(now);
      if (disposed || cycle) return;
      start(false, now);
    },
    close() {
      const now = Date.now();
      settle(now);
      if (cycle) finish('manual', Math.max(cycle.openedAt, now));
    },
    setDetected(detected) {
      if (typeof detected !== 'boolean') throw new TypeError('감지 상태는 참 또는 거짓이어야 합니다.');
      if (disposed) return;
      const now = Date.now();
      settle(now);
      if (!cycle) {
        if (detected) start(true, now);
        return;
      }
      if (detected === (cycle.absentSince === null)) return;
      cycle.absentSince = detected ? null : Math.max(cycle.openedAt, now);
      storeCycle(cycle);
      onChange(stateAt(now));
    },
    setSeconds(value) {
      validateSeconds(value);
      if (disposed || seconds === value) return;
      const now = Date.now();
      settle(now);
      seconds = value;
      // Each open cycle keeps the setting captured when it started.
      onChange(stateAt(now));
    },
    dispose() {
      disposed = true;
      this.close();
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('pageshow', tick);
    }
  };
}

function validateSeconds(value) {
  if (!Number.isInteger(value) || value < 1 || value > 60) {
    throw new RangeError('자동 잠금 시간은 1초부터 60초까지의 정수여야 합니다.');
  }
}
