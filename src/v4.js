"use strict";

/**
 * Protocolo v4: el servidor es el árbitro del partido.
 *
 * - Emparejamiento por cola (sin carreras) y salas por partido.
 * - IDs anónimos: el email nunca viaja por el socket.
 * - El servidor lleva turno, fase, reloj, marcador y tiros.
 * - Cada tiro tiene un resultado OFICIAL (turn:resolved) que ambos teléfonos
 *   aplican igual. El teléfono del tirador es la autoridad del resultado;
 *   si no responde, se usa el del defensor; si nadie responde, cuenta como fallo.
 * - Pausa y reconexión con resumeToken; abandono tras el periodo de gracia.
 *
 * Fases de cada turno:
 *   formation -> shot -> flight -> present -> (siguiente turno | fin)
 */

const { str, drawable, playerIdOf, int, newId, boundedObject, reply, allowRate } = require("./util");
const { shooterSeatForTurn, decideWinner, isSuddenDeath, OUTCOMES, GOAL_OUTCOMES } = require("./rules");

const LOBBY = "v4:lobby";

const DEFAULTS = {
  penalties: 5,
  maxTurns: 60,
  searchTimeoutMs: 12000,
  startDelayMs: 2500,
  formationMs: 15000,
  shotMs: 15000,
  resultTimeoutMs: 9000,
  presentMaxMs: 7000,
  graceMs: 15000,
  resumeExtraMs: 2000,
  maxInactivity: 3,
  endedRetentionMs: 60000,
  eventsPerSecond: 40,
  snapsPerSecond: 40,
  formationMaxBytes: 4096,
  shotMaxBytes: 12288,
  snapMaxBytes: 2048,
  detailMaxBytes: 1024
};

function publicProfile(raw) {
  const p = raw && typeof raw === "object" ? raw : {};
  const avatar = p.avatar && typeof p.avatar === "object" ? p.avatar : {};
  return {
    nombre: str(p.nombre, 30) || "Jugador",
    equipo: str(p.equipo, 40),
    equipoVisualRival: str(p.equipoVisualRival, 40),
    grupo: str(p.grupo, 20),
    flag: drawable(p.flag),
    avatar: {
      hair: drawable(avatar.hair),
      eyes: drawable(avatar.eyes),
      mouth: drawable(avatar.mouth),
      shoes: drawable(avatar.shoes)
    },
    uniform: drawable(p.uniform) || "uniforme_blanco",
    ball: drawable(p.ball),
    goalEffect: drawable(p.goalEffect),
    platform: str(p.platform, 12),
    appVersion: str(p.appVersion, 20)
  };
}

function createV4(io, log, overrides = {}) {
  const opts = { ...DEFAULTS, ...overrides };

  const players = new Map(); // playerId -> { socketId, matchId, ticketId }
  const tickets = new Map(); // ticketId -> ticket
  const matches = new Map(); // matchId -> match
  const ended = new Map(); // matchId -> payload de match:end (para reconexiones tardías)
  const stats = {
    matchesStarted: 0,
    matchesEnded: 0,
    abandons: 0,
    desyncs: 0,
    rejected: 0,
    fallbackResults: 0,
    timeouts: 0,
    searchTimeouts: 0
  };

  // ---------------------------------------------------------------- helpers

  function getPlayer(playerId) {
    let p = players.get(playerId);
    if (!p) {
      p = { socketId: "", matchId: "", ticketId: "" };
      players.set(playerId, p);
    }
    return p;
  }

  function emitTo(socketId, event, payload) {
    if (socketId) io.to(socketId).emit(event, payload);
  }

  function emitMatch(m, event, payload) {
    io.to(m.room).emit(event, payload);
  }

  function socketById(id) {
    return id ? io.sockets.sockets.get(id) : null;
  }

  function reject(cb, error, extra) {
    stats.rejected += 1;
    reply(cb, { ok: false, error, ...(extra || {}) });
  }

  function publicState(m) {
    return {
      matchId: m.id,
      turnId: m.turnId,
      shooterSeat: m.shooterSeat,
      defenderSeat: m.defenderSeat,
      phase: m.phase,
      deadlineAt: m.paused ? 0 : m.deadlineAt,
      paused: m.paused,
      serverNow: Date.now(),
      score: { 1: m.score[1], 2: m.score[2] },
      shots: { 1: m.shots[1], 2: m.shots[2] },
      suddenDeath: isSuddenDeath(m.shots, opts.penalties)
    };
  }

  // ---------------------------------------------------------- matchmaking

  function removeTicket(ticketId, announce) {
    const t = tickets.get(ticketId);
    if (!t) return null;
    clearTimeout(t.timer);
    tickets.delete(ticketId);
    const p = players.get(t.playerId);
    if (p && p.ticketId === ticketId) p.ticketId = "";
    if (announce) io.to(LOBBY).emit("mm:closed", { ticketId });
    return t;
  }

  function findWaitingTicket(exceptPlayerId) {
    for (const t of tickets.values()) {
      if (t.playerId === exceptPlayerId) continue;
      const s = socketById(t.socketId);
      if (!s) {
        removeTicket(t.id, true);
        continue;
      }
      return t;
    }
    return null;
  }

  function createMatch(ticket, guestSocket, guestProfile) {
    removeTicket(ticket.id, true);

    const ownerSocket = socketById(ticket.socketId);
    if (!ownerSocket) return null;

    const id = newId(9);
    const m = {
      id,
      room: "m:" + id,
      seed: Math.floor(Math.random() * 2147483647),
      seats: {
        1: {
          playerId: ticket.playerId,
          socketId: ticket.socketId,
          profile: ticket.profile,
          connected: true,
          resumeToken: newId(16),
          missed: { formation: 0, shot: 0 },
          lastFormation: null,
          graceTimer: null
        },
        2: {
          playerId: guestSocket.data.playerId,
          socketId: guestSocket.id,
          profile: guestProfile,
          connected: true,
          resumeToken: newId(16),
          missed: { formation: 0, shot: 0 },
          lastFormation: null,
          graceTimer: null
        }
      },
      turnId: 0,
      shooterSeat: 1,
      defenderSeat: 2,
      phase: "starting",
      deadlineAt: 0,
      timer: null,
      paused: false,
      remainingMs: 0,
      score: { 1: 0, 2: 0 },
      shots: { 1: 0, 2: 0 },
      formation: null,
      shot: null,
      results: {},
      ready: new Set(),
      winnerPending: 0,
      ended: false,
      lastResolved: null
    };
    matches.set(id, m);
    stats.matchesStarted += 1;

    for (const seat of [1, 2]) {
      const s = socketById(m.seats[seat].socketId);
      const p = getPlayer(m.seats[seat].playerId);
      p.matchId = id;
      p.ticketId = "";
      if (s) {
        s.leave(LOBBY);
        s.join(m.room);
      }
    }

    const rules = {
      penalties: opts.penalties,
      formationMs: opts.formationMs,
      shotMs: opts.shotMs,
      graceMs: opts.graceMs
    };

    for (const seat of [1, 2]) {
      const me = m.seats[seat];
      const rival = m.seats[3 - seat];
      emitTo(me.socketId, "match:start", {
        matchId: id,
        seat,
        resumeToken: me.resumeToken,
        seed: m.seed,
        rules,
        me: me.profile,
        rival: rival.profile,
        firstShooterSeat: 1,
        startsAt: Date.now() + opts.startDelayMs,
        serverNow: Date.now()
      });
    }

    setPhase(m, "starting", opts.startDelayMs);
    log("v4 partido " + id + " iniciado");
    return m;
  }

  // ----------------------------------------------------------- turn engine

  function clearPhaseTimer(m) {
    if (m.timer) {
      clearTimeout(m.timer);
      m.timer = null;
    }
  }

  function setPhase(m, phase, durationMs) {
    clearPhaseTimer(m);
    m.phase = phase;
    if (m.paused) {
      m.remainingMs = durationMs;
      m.deadlineAt = 0;
      return;
    }
    m.deadlineAt = Date.now() + durationMs;
    m.timer = setTimeout(() => onDeadline(m), durationMs);
  }

  function startTurn(m) {
    if (m.ended) return;
    if (m.turnId >= opts.maxTurns) {
      endMatch(m, 0, "turn_limit");
      return;
    }
    m.turnId += 1;
    m.shooterSeat = shooterSeatForTurn(m.turnId);
    m.defenderSeat = 3 - m.shooterSeat;
    m.formation = null;
    m.shot = null;
    m.results = {};
    m.ready = new Set();
    setPhase(m, "formation", opts.formationMs);
    emitMatch(m, "turn:start", publicState(m));
  }

  /** Cuenta turnos seguidos sin actuar (por tipo de acción). */
  function registerInactivity(m, seat, kind) {
    const s = m.seats[seat];
    s.missed[kind] += 1;
    stats.timeouts += 1;
    if (s.missed[kind] >= opts.maxInactivity) {
      endMatch(m, 3 - seat, "inactivity");
      return true;
    }
    return false;
  }

  function applyFormation(m, formation, auto) {
    m.formation = formation;
    setPhase(m, "shot", opts.shotMs);
    emitMatch(m, "turn:formationSet", {
      matchId: m.id,
      turnId: m.turnId,
      defenderSeat: m.defenderSeat,
      formation,
      auto,
      phase: m.phase,
      deadlineAt: m.deadlineAt,
      serverNow: Date.now()
    });
  }

  function resolveTurn(m, outcome, detail, by) {
    if (m.ended || (m.phase !== "flight" && m.phase !== "shot")) return;

    const goal = GOAL_OUTCOMES.has(outcome);
    m.shots[m.shooterSeat] += 1;
    if (goal) m.score[m.shooterSeat] += 1;

    if (by === "fallback") stats.fallbackResults += 1;

    const winnerSeat = decideWinner(m.score, m.shots, opts.penalties);
    m.winnerPending = winnerSeat;
    m.lastResolved = {
      matchId: m.id,
      turnId: m.turnId,
      shotId: m.shot ? m.shot.shotId : "",
      shooterSeat: m.shooterSeat,
      outcome,
      goal,
      detail: detail || null,
      by,
      score: { 1: m.score[1], 2: m.score[2] },
      shots: { 1: m.shots[1], 2: m.shots[2] },
      suddenDeath: isSuddenDeath(m.shots, opts.penalties),
      winnerSeat,
      serverNow: Date.now()
    };

    m.ready = new Set();
    setPhase(m, "present", opts.presentMaxMs);
    emitMatch(m, "turn:resolved", m.lastResolved);
  }

  function advanceAfterPresent(m) {
    if (m.ended) return;
    if (m.winnerPending) {
      endMatch(m, m.winnerPending, "score");
    } else {
      startTurn(m);
    }
  }

  function onDeadline(m) {
    m.timer = null;
    if (m.ended || m.paused) return;

    switch (m.phase) {
      case "starting":
        startTurn(m);
        break;

      case "formation": {
        if (registerInactivity(m, m.defenderSeat, "formation")) return;
        const last = m.seats[m.defenderSeat].lastFormation;
        applyFormation(m, last, true);
        break;
      }

      case "shot":
        if (registerInactivity(m, m.shooterSeat, "shot")) return;
        resolveTurn(m, "TIMEOUT", null, "timeout");
        break;

      case "flight": {
        const fallback = m.results[m.defenderSeat];
        if (fallback) {
          resolveTurn(m, fallback.outcome, fallback.detail, "fallback");
        } else {
          resolveTurn(m, "MISS", null, "timeout");
        }
        break;
      }

      case "present":
        advanceAfterPresent(m);
        break;

      default:
        break;
    }
  }

  function endMatch(m, winnerSeat, reason) {
    if (m.ended) return;
    m.ended = true;
    clearPhaseTimer(m);
    for (const seat of [1, 2]) {
      clearTimeout(m.seats[seat].graceTimer);
      m.seats[seat].graceTimer = null;
    }

    stats.matchesEnded += 1;
    if (reason === "abandon" || reason === "inactivity") stats.abandons += 1;

    const payload = {
      matchId: m.id,
      winnerSeat,
      reason,
      score: { 1: m.score[1], 2: m.score[2] },
      shots: { 1: m.shots[1], 2: m.shots[2] },
      serverNow: Date.now()
    };
    emitMatch(m, "match:end", payload);

    for (const seat of [1, 2]) {
      const p = players.get(m.seats[seat].playerId);
      if (p && p.matchId === m.id) p.matchId = "";
      const s = socketById(m.seats[seat].socketId);
      if (s) {
        s.leave(m.room);
        s.join(LOBBY);
      }
    }

    matches.delete(m.id);
    ended.set(m.id, payload);
    setTimeout(() => ended.delete(m.id), opts.endedRetentionMs);
    log("v4 partido " + m.id + " terminado: " + reason);
  }

  // ----------------------------------------------------- pause / resume

  function pauseForSeat(m, seat) {
    const s = m.seats[seat];
    s.connected = false;

    if (!m.paused) {
      m.paused = true;
      m.remainingMs = m.deadlineAt ? Math.max(0, m.deadlineAt - Date.now()) : 0;
      m.deadlineAt = 0;
      clearPhaseTimer(m);
    }

    const resumeBy = Date.now() + opts.graceMs;
    emitMatch(m, "match:paused", { matchId: m.id, seat, resumeBy, serverNow: Date.now() });

    clearTimeout(s.graceTimer);
    s.graceTimer = setTimeout(() => {
      s.graceTimer = null;
      if (m.ended || s.connected) return;
      const other = m.seats[3 - seat];
      endMatch(m, other.connected ? 3 - seat : 0, "abandon");
    }, opts.graceMs);

    // Si el tirador se cae en pleno vuelo y el defensor ya reportó, se resuelve ya.
    if (m.phase === "flight" && seat === m.shooterSeat && m.results[m.defenderSeat]) {
      const r = m.results[m.defenderSeat];
      resolveTurn(m, r.outcome, r.detail, "fallback");
    }
  }

  function tryUnpause(m) {
    if (!m.paused) return;
    if (!m.seats[1].connected || !m.seats[2].connected) return;
    m.paused = false;
    const remaining = (m.remainingMs || 0) + opts.resumeExtraMs;
    const phase = m.phase;
    setPhase(m, phase, remaining);
  }

  // ------------------------------------------------------------- guards

  function guard(socket, payload, cb, phases) {
    if (!payload || typeof payload !== "object") {
      reject(cb, "INVALID_PAYLOAD");
      return null;
    }
    const m = matches.get(str(payload.matchId, 40));
    if (!m || m.ended) {
      reject(cb, "NO_MATCH");
      return null;
    }
    let seat = 0;
    if (m.seats[1].socketId === socket.id) seat = 1;
    else if (m.seats[2].socketId === socket.id) seat = 2;
    if (!seat) {
      reject(cb, "NOT_IN_MATCH");
      return null;
    }
    if (int(payload.turnId, -1) !== m.turnId) {
      reject(cb, "STALE_TURN", { turnId: m.turnId, phase: m.phase });
      return null;
    }
    if (phases && !phases.includes(m.phase)) {
      reject(cb, "WRONG_PHASE", { turnId: m.turnId, phase: m.phase });
      return null;
    }
    return { m, seat };
  }

  // --------------------------------------------------------- connection

  function onConnection(socket) {
    const playerId = socket.data.playerId;
    const player = getPlayer(playerId);

    // Si el mismo jugador abre otra conexión, la nueva reemplaza a la vieja.
    const previous = socketById(player.socketId);
    if (previous && previous.id !== socket.id) {
      previous.data.replaced = true;
      previous.disconnect(true);
    }
    player.socketId = socket.id;
    if (!player.matchId) socket.join(LOBBY);

    // Los snapshots del balón tienen su propio límite para que nunca
    // desplacen a los eventos que deciden el partido.
    socket.use((packet, next) => {
      const isSnap = packet && packet[0] === "turn:snap";
      const ok = isSnap
        ? allowRate(socket, opts.snapsPerSecond, "snap")
        : allowRate(socket, opts.eventsPerSecond, "game");
      if (ok) next();
    });

    socket.on("time:sync", (_p, cb) => reply(cb, { serverNow: Date.now() }));

    // ---- matchmaking

    socket.on("mm:search", (payload, cb) => {
      if (player.matchId && matches.has(player.matchId)) {
        return reject(cb, "IN_MATCH", { matchId: player.matchId });
      }
      if (player.ticketId) removeTicket(player.ticketId, true);

      const profile = publicProfile(payload && payload.profile);
      const waiting = findWaitingTicket(playerId);
      if (waiting) {
        const m = createMatch(waiting, socket, profile);
        if (m) return reply(cb, { ok: true, matched: true, matchId: m.id });
      }

      const ticket = {
        id: newId(9),
        playerId,
        socketId: socket.id,
        profile,
        createdAt: Date.now(),
        timer: null
      };
      ticket.timer = setTimeout(() => {
        if (!tickets.has(ticket.id)) return;
        removeTicket(ticket.id, true);
        stats.searchTimeouts += 1;
        emitTo(ticket.socketId, "mm:timeout", { ticketId: ticket.id });
      }, opts.searchTimeoutMs);
      tickets.set(ticket.id, ticket);
      player.ticketId = ticket.id;

      socket.to(LOBBY).emit("mm:open", {
        ticketId: ticket.id,
        nombre: profile.nombre,
        flag: profile.flag,
        equipo: profile.equipo
      });

      reply(cb, { ok: true, matched: false, ticketId: ticket.id, timeoutMs: opts.searchTimeoutMs });
    });

    socket.on("mm:accept", (payload, cb) => {
      if (player.matchId && matches.has(player.matchId)) {
        return reject(cb, "IN_MATCH", { matchId: player.matchId });
      }
      const ticketId = str(payload && payload.ticketId, 40);
      const ticket = tickets.get(ticketId);
      if (!ticket || !socketById(ticket.socketId)) {
        if (ticket) removeTicket(ticketId, true);
        return reject(cb, "TICKET_GONE");
      }
      if (ticket.playerId === playerId) return reject(cb, "OWN_TICKET");
      if (player.ticketId) removeTicket(player.ticketId, true);

      const m = createMatch(ticket, socket, publicProfile(payload && payload.profile));
      if (!m) return reject(cb, "TICKET_GONE");
      reply(cb, { ok: true, matchId: m.id });
    });

    socket.on("mm:cancel", (_payload, cb) => {
      if (player.ticketId) removeTicket(player.ticketId, true);
      reply(cb, { ok: true });
    });

    // ---- turno

    socket.on("turn:formation", (payload, cb) => {
      const ctx = guard(socket, payload, cb, ["formation"]);
      if (!ctx) return;
      const { m, seat } = ctx;
      if (m.paused) return reject(cb, "PAUSED");
      if (seat !== m.defenderSeat) return reject(cb, "NOT_DEFENDER");

      const formation = boundedObject(payload.formation, opts.formationMaxBytes);
      if (!formation) return reject(cb, "INVALID_FORMATION");

      m.seats[seat].missed.formation = 0;
      m.seats[seat].lastFormation = formation;
      applyFormation(m, formation, false);
      reply(cb, { ok: true, deadlineAt: m.deadlineAt, serverNow: Date.now() });
    });

    socket.on("turn:shot", (payload, cb) => {
      const ctx = guard(socket, payload, cb, ["shot"]);
      if (!ctx) return;
      const { m, seat } = ctx;
      if (m.paused) return reject(cb, "PAUSED");
      if (seat !== m.shooterSeat) return reject(cb, "NOT_SHOOTER");

      const shotId = str(payload.shotId, 60);
      const shot = boundedObject(payload.shot, opts.shotMaxBytes);
      if (!shotId || !shot) return reject(cb, "INVALID_SHOT");

      m.seats[seat].missed.shot = 0;
      m.shot = { shotId, shot };
      setPhase(m, "flight", opts.resultTimeoutMs);
      emitMatch(m, "turn:shotPlay", {
        matchId: m.id,
        turnId: m.turnId,
        shooterSeat: m.shooterSeat,
        shotId,
        shot,
        seed: m.seed + m.turnId,
        serverNow: Date.now()
      });
      reply(cb, { ok: true });
    });

    socket.on("turn:snap", (payload) => {
      if (!payload || typeof payload !== "object") return;
      const m = matches.get(str(payload.matchId, 40));
      if (!m || m.ended || m.phase !== "flight") return;
      if (m.seats[m.shooterSeat].socketId !== socket.id) return;
      if (int(payload.turnId, -1) !== m.turnId) return;
      const snap = boundedObject(payload.snap, opts.snapMaxBytes);
      if (!snap) return;
      socket.to(m.room).volatile.emit("turn:snap", {
        matchId: m.id,
        turnId: m.turnId,
        snap
      });
    });

    socket.on("turn:result", (payload, cb) => {
      if (!payload || typeof payload !== "object") return reject(cb, "INVALID_PAYLOAD");
      const m = matches.get(str(payload.matchId, 40));

      // Resultado tardío de un turno ya resuelto: solo sirve para detectar desincronía.
      if (m && !m.ended && m.lastResolved && int(payload.turnId, -1) === m.lastResolved.turnId
          && m.lastResolved.turnId === m.turnId && m.phase === "present") {
        const outcome = str(payload.outcome, 20);
        if (outcome && outcome !== m.lastResolved.outcome) {
          stats.desyncs += 1;
          log("v4 desync partido " + m.id + " turno " + m.turnId);
        }
        return reply(cb, { ok: true, official: m.lastResolved.outcome });
      }

      const ctx = guard(socket, payload, cb, ["flight"]);
      if (!ctx) return;
      const { seat } = ctx;
      const mm = ctx.m;

      const outcome = str(payload.outcome, 20);
      if (!OUTCOMES.has(outcome)) return reject(cb, "INVALID_OUTCOME");
      if (!mm.shot || str(payload.shotId, 60) !== mm.shot.shotId) return reject(cb, "WRONG_SHOT");

      const detail = payload.detail ? boundedObject(payload.detail, opts.detailMaxBytes) : null;
      mm.results[seat] = { outcome, detail };

      const authority = mm.shooterSeat;
      const other = mm.results[3 - seat];
      if (other && other.outcome !== outcome) {
        stats.desyncs += 1;
        log("v4 desync partido " + mm.id + " turno " + mm.turnId);
      }

      if (seat === authority) {
        resolveTurn(mm, outcome, detail, "authority");
      } else if (!mm.seats[authority].connected) {
        resolveTurn(mm, outcome, detail, "fallback");
      }
      reply(cb, { ok: true });
    });

    socket.on("turn:ready", (payload, cb) => {
      const ctx = guard(socket, payload, cb, ["present"]);
      if (!ctx) return;
      const { m, seat } = ctx;
      m.ready.add(seat);
      const otherReady = m.ready.has(3 - seat) || !m.seats[3 - seat].connected;
      if (otherReady && !m.paused) {
        clearPhaseTimer(m);
        advanceAfterPresent(m);
      }
      reply(cb, { ok: true });
    });

    // ---- partido

    socket.on("match:resume", (payload, cb) => {
      const matchId = str(payload && payload.matchId, 40);
      const token = str(payload && payload.resumeToken, 60);

      const endedPayload = ended.get(matchId);
      if (endedPayload) {
        reply(cb, { ok: false, error: "MATCH_ENDED" });
        socket.emit("match:end", endedPayload);
        return;
      }

      const m = matches.get(matchId);
      if (!m) return reject(cb, "NO_MATCH");

      let seat = 0;
      for (const s of [1, 2]) {
        if (m.seats[s].playerId === playerId && m.seats[s].resumeToken === token) seat = s;
      }
      if (!seat) return reject(cb, "BAD_TOKEN");

      const s = m.seats[seat];
      const old = socketById(s.socketId);
      if (old && old.id !== socket.id) {
        old.data.replaced = true;
        old.disconnect(true);
      }
      s.socketId = socket.id;
      s.connected = true;
      clearTimeout(s.graceTimer);
      s.graceTimer = null;

      player.matchId = m.id;
      socket.leave(LOBBY);
      socket.join(m.room);

      tryUnpause(m);

      const state = {
        ...publicState(m),
        seat,
        formation: m.formation,
        shot: m.shot,
        lastResolved: m.lastResolved,
        me: s.profile,
        rival: m.seats[3 - seat].profile
      };
      reply(cb, { ok: true, state });
      socket.to(m.room).emit("match:resumed", { matchId: m.id, seat, state: publicState(m) });
    });

    socket.on("match:leave", (payload, cb) => {
      const m = matches.get(str(payload && payload.matchId, 40));
      if (!m || m.ended) return reply(cb, { ok: true });
      let seat = 0;
      if (m.seats[1].socketId === socket.id) seat = 1;
      else if (m.seats[2].socketId === socket.id) seat = 2;
      if (!seat) return reject(cb, "NOT_IN_MATCH");
      endMatch(m, 3 - seat, "abandon");
      reply(cb, { ok: true });
    });

    socket.on("disconnect", () => {
      if (player.socketId === socket.id) player.socketId = "";
      if (player.ticketId) {
        const t = tickets.get(player.ticketId);
        if (t && t.socketId === socket.id) removeTicket(player.ticketId, true);
      }
      const m = player.matchId ? matches.get(player.matchId) : null;
      if (!m || m.ended) {
        if (!player.socketId && !player.ticketId) players.delete(playerId);
        return;
      }
      for (const seat of [1, 2]) {
        if (m.seats[seat].socketId === socket.id && m.seats[seat].connected) {
          pauseForSeat(m, seat);
        }
      }
    });
  }

  function acceptsSocket(socket) {
    const auth = (socket.handshake && socket.handshake.auth) || {};
    if (int(auth.protocol, 0) < 4) return false;
    const playerId = playerIdOf(auth.playerId);
    if (!playerId) return false;
    socket.data.playerId = playerId;
    socket.data.protocol = int(auth.protocol, 4);
    return true;
  }

  return {
    acceptsSocket,
    onConnection,
    stats: () => ({
      ...stats,
      activeMatches: matches.size,
      waitingTickets: tickets.size,
      players: players.size
    }),
    _debug: { matches, tickets, players, opts }
  };
}

module.exports = { createV4, publicProfile };
