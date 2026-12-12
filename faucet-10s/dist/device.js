// USB serial bridge for the matching tabletop faucet sketch.
const PREFIX = "F10/2";
const encoder = new TextEncoder();

export function serialSupported() {
  return globalThis.isSecureContext === true && typeof globalThis.navigator?.serial?.requestPort === "function";
}

function decodeState(fields) {
  if (![9, 10].includes(fields.length) || !fields.slice(2).every(value => /^\d{1,10}$/.test(value))) return null;
  const [request, open, detected, delaySeconds, activeSeconds, remainingMs, openMs, countdownPending = 0] = fields.slice(2).map(Number);
  if (open > 1 || detected > 1 || delaySeconds < 1 || delaySeconds > 60 ||
      countdownPending > 1 || (countdownPending && (!open || !detected)) ||
      activeSeconds < 1 || activeSeconds > 60 || remainingMs > activeSeconds * 1000) return null;
  return { request, state: { open: !!open, detected: !!detected, delaySeconds, activeSeconds, remainingMs, openMs,
    countdownPending: !!countdownPending } };
}

export function createDevice({ onState, onCycle, onDisconnect } = {}) {
  let current = null;
  let sequence = 0;

  function handleLine(session, line) {
    if (session.closing || session !== current) return;
    const fields = line.trim().split(/ +/);
    if (!session.ready && fields[0] === "F10/1" && fields[1] === "S") {
      void shutDown(session, "이전 버전의 수도꼭지 스케치가 설치되어 있습니다. 이 창에서 초음파 감지용 스케치를 내려받아 보드에 업로드하세요.");
      return;
    }
    if (fields[0] !== PREFIX) return;

    if (fields[1] === "S") {
      const packet = decodeState(fields);
      if (!packet) return;
      const pending = session.pending;
      const isReply = pending && pending.id === packet.request;
      // Unsolicited broadcasts alone do not complete the protocol handshake.
      if (!session.ready && !isReply) return;
      session.ready = true;
      session.lastSeen = Date.now();
      if (isReply) pending.resolve(packet.state);
      onState?.(packet.state);
      return;
    }

    if (!session.ready || fields[1] !== "C" || fields.length !== 6) return;
    const [, , serial, elapsed, limit, reason] = fields;
    if (!/^\d{1,10}$/.test(serial) || !/^\d{1,10}$/.test(elapsed) ||
        !/^\d{1,2}$/.test(limit) || Number(limit) < 1 || Number(limit) > 60 ||
        !["auto", "manual"].includes(reason)) return;
    const endedAt = Date.now();
    const durationMs = Number(elapsed);
    onCycle?.({
      id: `device-${session.id}-${serial}`,
      source: "device",
      openedAt: endedAt - durationMs,
      endedAt,
      durationMs,
      seconds: Number(limit),
      reason
    });
  }

  async function listen(session) {
    const decoder = new TextDecoder();
    let buffered = "";
    try {
      while (!session.closing) {
        const { value, done } = await session.reader.read();
        if (done) break;
        buffered += decoder.decode(value, { stream: true });
        let newline;
        while ((newline = buffered.indexOf("\n")) >= 0) {
          const line = buffered.slice(0, newline);
          buffered = buffered.slice(newline + 1);
          if (line.length <= 128) handleLine(session, line);
        }
        if (buffered.length > 1024) buffered = "";
      }
    } catch {
      // Broken USB streams follow the same cleanup path as an unplugged cable.
    } finally {
      session.reader.releaseLock();
      if (!session.closing) void shutDown(session, "아두이노 연결이 끊어졌습니다. USB 케이블을 확인하세요.");
    }
  }

  function shutDown(session, message = "") {
    if (session.closing) return session.finished;
    session.closing = true;
    clearInterval(session.watchdog);
    session.pending?.reject(new Error(message || "아두이노 연결을 해제했습니다."));
    if (session.ready && message) onDisconnect?.(message);
    session.finished = (async () => {
      try {
        await session.opening?.catch(() => {});
        if (session.reader) {
          await session.reader.cancel().catch(() => {});
          await session.readLoop;
        }
        session.writer?.releaseLock();
        await session.port?.close().catch(() => {});
      } finally {
        if (current === session) current = null;
      }
    })();
    return session.finished;
  }

  function request(session, command, handshake = false) {
    if (session.pending || session.closing) {
      return Promise.reject(new Error("현재 요청이 끝난 뒤 다시 시도하세요."));
    }
    // The Uno can reset when its serial port opens. Retry only HELLO, which never moves the motor.
    const id = sequence = (sequence % 60000) + 1;
    const frame = encoder.encode(`${PREFIX} ${id} ${command}\n`);
    return new Promise((resolve, reject) => {
      const transmit = () => {
        session.writer.write(frame).catch(() => {
          void shutDown(session, "아두이노에 전송할 수 없습니다. USB 연결을 확인하세요.");
        });
      };
      const retry = handshake ? setInterval(transmit, 600) : null;
      const timeout = setTimeout(() => {
        const message = handshake
          ? "수도꼭지 스케치가 응답하지 않습니다. 스케치를 업로드하고 올바른 포트를 선택하세요."
          : "장치 응답을 확인할 수 없습니다. 연결 후 상태를 다시 확인하세요.";
        void shutDown(session, message);
      }, handshake ? 7000 : 3500);
      function finish() {
        clearInterval(retry);
        clearTimeout(timeout);
        session.pending = null;
      }
      session.pending = {
        id,
        resolve(state) { finish(); resolve(state); },
        reject(error) { finish(); reject(error); }
      };
      transmit();
    });
  }

  async function connect() {
    if (!serialSupported()) throw new Error("컴퓨터의 Chrome 또는 Edge에서 HTTPS나 localhost 주소로 접속하세요.");
    if (current) throw new Error("아두이노가 연결되어 있거나 연결을 준비 중입니다.");
    const session = { id: crypto.randomUUID(), ready: false, closing: false, pending: null };
    current = session;
    try {
      // Call directly from the user's connect-button gesture.
      session.port = await navigator.serial.requestPort();
      if (session.closing) throw new Error("연결이 취소되었습니다.");
      session.opening = session.port.open({ baudRate: 115200 });
      await session.opening;
      if (session.closing) throw new Error("연결이 취소되었습니다.");
      session.writer = session.port.writable.getWriter();
      session.reader = session.port.readable.getReader();
      session.readLoop = listen(session);
      const state = await request(session, "HELLO", true);
      if (session.closing) throw new Error("아두이노 연결이 종료되었습니다.");
      session.watchdog = setInterval(() => {
        if (Date.now() - session.lastSeen > 7000) {
          void shutDown(session, "아두이노의 상태 전송이 멈췄습니다. 연결을 확인하세요.");
        }
      }, 1500);
      return state;
    } catch (error) {
      await shutDown(session);
      if (error.name === "NotFoundError") throw new Error("포트 선택을 취소했습니다.");
      if (error.name === "SecurityError") throw new Error("USB 접근 권한이 필요합니다. 사이트를 새 탭에서 열고 다시 연결하세요.");
      if (error instanceof DOMException) throw new Error("포트를 열 수 없습니다. 시리얼 모니터를 닫고 USB 연결을 확인하세요.");
      throw error;
    }
  }

  function send(command) {
    if (!current?.ready || current.closing) return Promise.reject(new Error("먼저 아두이노를 연결하세요."));
    return request(current, command);
  }

  return {
    connect,
    async disconnect() { if (current) await shutDown(current); },
    async setDelay(seconds) {
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60) throw new Error("잠금 시간을 1~60초 사이의 정수로 입력하세요.");
      const state = await send(`SET ${seconds}`);
      if (state.delaySeconds !== seconds) throw new Error("장치의 잠금 시간 설정을 다시 확인하세요.");
      return state;
    },
    open: () => send("OPEN"),
    close: () => send("CLOSE")
  };
}
