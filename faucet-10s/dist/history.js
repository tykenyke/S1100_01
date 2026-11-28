const secondsKey = 'faucet.lock-seconds.v1';
const recordPrefix = 'faucet.usage.v1/';
const unsavedRecords = new Map();
let unsavedSeconds;

function validSeconds(seconds) {
  return Number.isInteger(seconds) && seconds >= 1 && seconds <= 60;
}

export function loadLockSeconds() {
  if (unsavedSeconds !== undefined) return unsavedSeconds;
  try {
    const stored = Number(localStorage.getItem(secondsKey));
    return validSeconds(stored) ? stored : 10;
  } catch {
    return 10;
  }
}

export function saveLockSeconds(seconds) {
  if (!validSeconds(seconds)) throw new RangeError('자동 잠금 시간은 1초부터 60초까지의 정수여야 합니다.');
  try {
    localStorage.setItem(secondsKey, String(seconds));
    unsavedSeconds = undefined;
    return true;
  } catch {
    unsavedSeconds = seconds;
    return false;
  }
}

function isRecord(record) {
  return record && typeof record.id === 'string' && record.id.length > 0 &&
    (record.source === 'simulation' || record.source === 'device') &&
    (record.reason === 'automatic' || record.reason === 'manual') &&
    Number.isFinite(record.openedAt) && Number.isFinite(record.endedAt) &&
    record.endedAt >= record.openedAt && Number.isFinite(record.durationMs) && record.durationMs >= 0;
}

export function addRecord(record) {
  if (!isRecord(record)) throw new TypeError('수도꼭지 사용 기록의 형식을 확인해 주세요.');
  const key = recordPrefix + record.source + '/' + record.id;
  if (unsavedRecords.has(key)) return false;
  // Each cycle has its own storage key so simultaneous tabs never overwrite
  // each other's lists. A repeated device report resolves to the same key.
  try {
    if (localStorage.getItem(key) !== null) return false;
    localStorage.setItem(key, JSON.stringify(record));
  } catch {
    unsavedRecords.set(key, { ...record });
  }
  return true;
}

export function readHistory(source) {
  const records = new Map(unsavedRecords);
  const prefix = source ? recordPrefix + source + '/' : recordPrefix;
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      let record;
      try {
        record = JSON.parse(localStorage.getItem(key));
      } catch {
        continue;
      }
      if (isRecord(record)) records.set(key, record);
    }
  } catch {
    // Sites opened with storage disabled still keep history for this tab.
  }
  return [...records.values()].filter(record => !source || record.source === source)
    .sort((a, b) => b.endedAt - a.endedAt || b.openedAt - a.openedAt);
}

export function summarize(records) {
  let totalOpenMs = 0;
  let autoLocks = 0;
  for (const record of records) {
    totalOpenMs += record.durationMs;
    if (record.reason === 'automatic') autoLocks++;
  }
  return { totalUses: records.length, totalOpenMs, autoLocks };
}
