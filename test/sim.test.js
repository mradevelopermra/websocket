"use strict";

/**
 * Pruebas del servidor con jugadores simulados.
 * Ejecutar con:  npm test   (o node test/sim.test.js)
 */

const assert = require("assert");
const { MockIO } = require("./mock-io");
const { attach } = require("../src/server");
const { decideWinner } = require("../src/rules");

const FAST = {
  eventsPerSecond: 100000,
  snapsPerSecond: 100000,
  searchTimeoutMs: 300,
  startDelayMs: 20,
  formationMs: 150,
  shotMs: 150,
  resultTimeoutMs: 150,
  presentMaxMs: 120,
  graceMs: 200,
  resumeExtraMs: 10,
  endedRetentionMs: 1000
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pid = 0;
const newPlayerId = () => "player_" + String(++pid).padStart(6, "0") + "_test";

function setup(overrides = {}) {
  const io = new MockIO();
  const game = attach(io, { log: () => {}, v4: { ...FAST, ...overrides } });
  return { io, game };
}

/**
 * Bot que juega un partido completo siguiendo el protocolo v4.
 * outcomeFor(turnId, seat) decide qué resultado reporta este bot.
 */
function makeBot(io, name, behavior = {}) {
  const playerId = behavior.playerId || newPlayerId();
  const client = io.connect({ protocol: 4, playerId });
  const bot = {
    name,
    playerId,
    client,
    seat: 0,
    matchId: "",
    resumeToken: "",
    resolved: [],
    end: null,
    snapsReceived: 0,
    endPromise: null
  };
  let resolveEnd;
  bot.endPromise = new Promise((r) => (resolveEnd = r));

  const outcomeFor = behavior.outcomeFor || ((turnId) => (turnId % 3 === 0 ? "SAVE" : "GOAL"));

  function attachHandlers(c) {
    c.on("match:start", (p) => {
      bot.seat = p.seat;
      bot.matchId = p.matchId;
      bot.resumeToken = p.resumeToken;
      bot.rival = p.rival;
    });
    c.on("turn:start", (p) => {
      if (p.defenderSeat === bot.seat && !(behavior.skipFormation && behavior.skipFormation(p.turnId))) {
        c.emit("turn:formation", {
          matchId: bot.matchId,
          turnId: p.turnId,
          formation: { points: [{ x: 0.3, y: 0.4 }, { x: 0.5, y: 0.35 }, { x: 0.7, y: 0.4 }], keeper: 0.5 }
        });
      }
    });
    c.on("turn:formationSet", (p) => {
      if (p.defenderSeat !== bot.seat && !(behavior.skipShot && behavior.skipShot(p.turnId))) {
        c.emit("turn:shot", {
          matchId: bot.matchId,
          turnId: p.turnId,
          shotId: bot.name + "-" + p.turnId,
          shot: { style: 1, power: 0.8, trajectory: [{ x: 0.5, y: 0.8 }, { x: 0.6, y: 0.2 }] }
        });
      }
    });
    c.on("turn:shotPlay", (p) => {
      const isShooter = p.shooterSeat === bot.seat;
      if (isShooter) {
        for (let i = 0; i < 3; i++) {
          c.emit("turn:snap", { matchId: bot.matchId, turnId: p.turnId, snap: { i, nx: 0.5, ny: 0.5 } });
        }
      }
      if (behavior.skipResult && behavior.skipResult(p.turnId, isShooter)) return;
      const delay = isShooter ? behavior.shooterResultDelay || 5 : behavior.defenderResultDelay || 5;
      setTimeout(() => {
        c.emit("turn:result", {
          matchId: bot.matchId,
          turnId: p.turnId,
          shotId: p.shotId,
          outcome: outcomeFor(p.turnId, bot.seat, isShooter)
        });
      }, delay);
    });
    c.on("turn:snap", () => {
      bot.snapsReceived += 1;
    });
    c.on("turn:resolved", (p) => {
      bot.resolved.push(p);
      setTimeout(() => c.emit("turn:ready", { matchId: bot.matchId, turnId: p.turnId }), 5);
    });
    c.on("match:end", (p) => {
      bot.end = p;
      resolveEnd(p);
    });
  }
  attachHandlers(client);
  bot.attachHandlers = attachHandlers;
  return bot;
}

async function pairBots(io, a, b) {
  const ra = await a.client.request("mm:search", { profile: { nombre: a.name, flag: "mexico" } });
  assert.strictEqual(ra.ok, true);
  const rb = await b.client.request("mm:search", { profile: { nombre: b.name, flag: "bermuda" } });
  assert.strictEqual(rb.ok, true);
  assert.strictEqual(rb.matched, true, "el segundo buscador debe emparejarse de inmediato");
  await sleep(10);
  return rb.matchId;
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    sleep(ms).then(() => {
      throw new Error("timeout esperando: " + label);
    })
  ]);
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ------------------------------------------------------------------ reglas

test("reglas: decisión anticipada, final regular y muerte súbita", async () => {
  assert.strictEqual(decideWinner({ 1: 2, 2: 0 }, { 1: 3, 2: 3 }, 5), 0);
  assert.strictEqual(decideWinner({ 1: 3, 2: 0 }, { 1: 3, 2: 3 }, 5), 1);
  assert.strictEqual(decideWinner({ 1: 3, 2: 1 }, { 1: 4, 2: 3 }, 5), 0);
  assert.strictEqual(decideWinner({ 1: 3, 2: 0 }, { 1: 4, 2: 4 }, 5), 1);
  assert.strictEqual(decideWinner({ 1: 2, 2: 3 }, { 1: 4, 2: 3 }, 5), 0);
  assert.strictEqual(decideWinner({ 1: 0, 2: 4 }, { 1: 4, 2: 4 }, 5), 2);
  assert.strictEqual(decideWinner({ 1: 4, 2: 4 }, { 1: 5, 2: 5 }, 5), 0);
  assert.strictEqual(decideWinner({ 1: 4, 2: 3 }, { 1: 5, 2: 5 }, 5), 1);
  assert.strictEqual(decideWinner({ 1: 5, 2: 4 }, { 1: 6, 2: 5 }, 5), 0);
  assert.strictEqual(decideWinner({ 1: 5, 2: 4 }, { 1: 6, 2: 6 }, 5), 1);
  assert.strictEqual(decideWinner({ 1: 5, 2: 6 }, { 1: 6, 2: 6 }, 5), 2);
});

// --------------------------------------------------------------- partidos

test("partido completo: ambos jugadores reciben exactamente los mismos resultados", async () => {
  const { io } = setup();
  const a = makeBot(io, "A");
  const b = makeBot(io, "B");
  await pairBots(io, a, b);
  const [endA, endB] = await withTimeout(Promise.all([a.endPromise, b.endPromise]), 8000, "fin");

  assert.deepStrictEqual(endA, endB);
  assert.strictEqual(endA.reason, "score");
  assert.ok(endA.winnerSeat === 1 || endA.winnerSeat === 2);
  assert.deepStrictEqual(
    a.resolved.map((r) => [r.turnId, r.outcome, r.score]),
    b.resolved.map((r) => [r.turnId, r.outcome, r.score])
  );
  assert.ok(a.resolved.every((r) => r.by === "authority"));
  assert.ok(a.snapsReceived > 0 && b.snapsReceived > 0);
  assert.notStrictEqual(a.seat, b.seat);
});

test("partidos simultáneos: los eventos nunca se mezclan entre partidos", async () => {
  const { io } = setup();
  const bots = [];
  for (let i = 0; i < 4; i++) {
    const x = makeBot(io, "X" + i);
    const y = makeBot(io, "Y" + i);
    await pairBots(io, x, y);
    bots.push([x, y]);
  }
  await withTimeout(Promise.all(bots.flat().map((b) => b.endPromise)), 10000, "fin simultáneos");

  for (const [x, y] of bots) {
    assert.strictEqual(x.matchId, y.matchId);
    for (const [event, payload] of x.client.log) {
      if (payload && payload.matchId) {
        assert.strictEqual(payload.matchId, x.matchId, "evento ajeno recibido: " + event);
      }
    }
    // Cada jugador solo recibe snaps de los turnos en que su rival tiró.
    const rivalShots = x.resolved.filter((r) => r.shooterSeat !== x.seat).length;
    assert.strictEqual(x.snapsReceived, rivalShots * 3);
  }
});

test("validación: eventos de otro rol, turno o partido se rechazan", async () => {
  const { io } = setup({ formationMs: 400 });
  const a = makeBot(io, "A", { skipFormation: () => true });
  const b = makeBot(io, "B", { skipFormation: () => true });
  await pairBots(io, a, b);
  await sleep(40); // turno 1 en fase formation; tirador = asiento 1

  const shooter = a.seat === 1 ? a : b;
  const defender = a.seat === 1 ? b : a;

  let r = await shooter.client.request("turn:formation", { matchId: shooter.matchId, turnId: 1, formation: {} });
  assert.strictEqual(r.error, "NOT_DEFENDER");

  r = await defender.client.request("turn:formation", { matchId: defender.matchId, turnId: 7, formation: {} });
  assert.strictEqual(r.error, "STALE_TURN");

  r = await defender.client.request("turn:shot", { matchId: defender.matchId, turnId: 1, shotId: "x", shot: {} });
  assert.strictEqual(r.error, "WRONG_PHASE");

  const intruder = makeBot(io, "Intruso");
  r = await intruder.client.request("turn:formation", { matchId: a.matchId, turnId: 1, formation: {} });
  assert.strictEqual(r.error, "NOT_IN_MATCH");

  const huge = { points: "x".repeat(10000) };
  r = await defender.client.request("turn:formation", { matchId: defender.matchId, turnId: 1, formation: huge });
  assert.strictEqual(r.error, "INVALID_FORMATION");

  r = await defender.client.request("turn:formation", { matchId: defender.matchId, turnId: 1, formation: { ok: 1 } });
  assert.strictEqual(r.ok, true);
});

test("desincronía: si el defensor ve otro resultado, manda el del tirador", async () => {
  const { io, game } = setup();
  const a = makeBot(io, "A", {
    outcomeFor: (t, seat, isShooter) => (isShooter ? "GOAL" : "SAVE"),
    shooterResultDelay: 30,
    defenderResultDelay: 1
  });
  const b = makeBot(io, "B", {
    outcomeFor: (t, seat, isShooter) => (isShooter ? "GOAL" : "SAVE"),
    shooterResultDelay: 30,
    defenderResultDelay: 1
  });
  await pairBots(io, a, b);
  await withTimeout(Promise.all([a.endPromise, b.endPromise]), 8000, "fin");
  const bad = a.resolved.filter((r) => !(r.outcome === "GOAL" && r.by === "authority"));
  assert.deepStrictEqual(bad.map((r) => [r.turnId, r.outcome, r.by]), []);
  assert.ok(game.v4.stats().desyncs > 0, "debe registrar la desincronía");
});

test("respaldo: si el tirador no reporta, se usa el resultado del defensor", async () => {
  const { io, game } = setup();
  const silent = (turnId, isShooter) => isShooter && turnId === 1;
  const a = makeBot(io, "A", { skipResult: silent, outcomeFor: () => "SAVE" });
  const b = makeBot(io, "B", { skipResult: silent, outcomeFor: () => "SAVE" });
  await pairBots(io, a, b);
  await withTimeout(Promise.all([a.endPromise, b.endPromise]), 8000, "fin");
  const first = a.resolved.find((r) => r.turnId === 1);
  assert.strictEqual(first.by, "fallback");
  assert.strictEqual(first.outcome, "SAVE");
  assert.ok(game.v4.stats().fallbackResults >= 1);
});

test("sin respuesta del defensor: formación automática y el partido sigue", async () => {
  const { io } = setup();
  const skip = (turnId) => turnId === 2;
  const a = makeBot(io, "A", { skipFormation: skip });
  const b = makeBot(io, "B", { skipFormation: skip });
  await pairBots(io, a, b);
  await withTimeout(Promise.all([a.endPromise, b.endPromise]), 8000, "fin");
  const autos = a.client.log.filter(([e, p]) => e === "turn:formationSet" && p.auto);
  assert.strictEqual(autos.length, 1);
  assert.strictEqual(a.end.reason, "score");
});

test("inactividad: 3 turnos sin tirar = derrota por abandono", async () => {
  const { io } = setup();
  const lazyId = newPlayerId();
  const lazy = makeBot(io, "Lazy", { playerId: lazyId, skipShot: () => true });
  const ok = makeBot(io, "Ok");
  await pairBots(io, lazy, ok);
  await withTimeout(Promise.all([lazy.endPromise, ok.endPromise]), 8000, "fin");
  assert.strictEqual(ok.end.reason, "inactivity");
  assert.strictEqual(ok.end.winnerSeat, ok.seat);
});

test("reconexión dentro del periodo de gracia: el partido continúa", async () => {
  const { io } = setup({ graceMs: 400 });
  const a = makeBot(io, "A");
  const b = makeBot(io, "B");
  await pairBots(io, a, b);
  await sleep(60);

  a.client.close();
  await sleep(30);
  assert.ok(b.client.log.some(([e]) => e === "match:paused"));

  const c2 = io.connect({ protocol: 4, playerId: a.playerId });
  a.client = c2;
  a.attachHandlers(c2);
  const r = await c2.request("match:resume", { matchId: a.matchId, resumeToken: a.resumeToken });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.state.seat, a.seat);
  await sleep(10);
  assert.ok(b.client.log.some(([e]) => e === "match:resumed"));

  // Si la fase actual le tocaba al que volvió, la reintenta con el estado recibido.
  const st = r.state;
  if (st.phase === "formation" && st.defenderSeat === a.seat) {
    c2.emit("turn:formation", { matchId: a.matchId, turnId: st.turnId, formation: { p: 1 } });
  } else if (st.phase === "shot" && st.shooterSeat === a.seat) {
    c2.emit("turn:shot", { matchId: a.matchId, turnId: st.turnId, shotId: "re-" + st.turnId, shot: { s: 1 } });
  } else if (st.phase === "present") {
    c2.emit("turn:ready", { matchId: a.matchId, turnId: st.turnId });
  }

  await withTimeout(Promise.all([a.endPromise, b.endPromise]), 8000, "fin tras reconexión");
  assert.strictEqual(b.end.reason, "score");
});

test("token incorrecto no permite tomar el lugar de otro jugador", async () => {
  const { io } = setup({ graceMs: 400 });
  const a = makeBot(io, "A");
  const b = makeBot(io, "B");
  await pairBots(io, a, b);
  a.client.close();
  const thief = io.connect({ protocol: 4, playerId: a.playerId });
  const r = await thief.request("match:resume", { matchId: a.matchId, resumeToken: "falso" });
  assert.strictEqual(r.error, "BAD_TOKEN");
});

test("desconexión sin volver: victoria del rival por abandono", async () => {
  const { io } = setup({ graceMs: 150 });
  const a = makeBot(io, "A");
  const b = makeBot(io, "B");
  await pairBots(io, a, b);
  await sleep(40);
  a.client.close();
  const end = await withTimeout(b.endPromise, 3000, "abandono");
  assert.strictEqual(end.reason, "abandon");
  assert.strictEqual(end.winnerSeat, b.seat);
});

test("abandono voluntario: match:leave da la victoria al rival", async () => {
  const { io } = setup();
  const a = makeBot(io, "A");
  const b = makeBot(io, "B");
  await pairBots(io, a, b);
  await a.client.request("match:leave", { matchId: a.matchId });
  const end = await withTimeout(b.endPromise, 2000, "leave");
  assert.strictEqual(end.reason, "abandon");
  assert.strictEqual(end.winnerSeat, b.seat);
});

// ----------------------------------------------------------- matchmaking

test("emparejamiento: dos invitados aceptan la misma mesa, solo uno entra", async () => {
  const { io } = setup({ searchTimeoutMs: 2000 });
  const host = makeBot(io, "Host");
  const g1 = makeBot(io, "G1");
  const g2 = makeBot(io, "G2");
  const r = await host.client.request("mm:search", { profile: { nombre: "Host" } });
  await sleep(10);
  assert.ok(g1.client.log.some(([e, p]) => e === "mm:open" && p.ticketId === r.ticketId));

  const [r1, r2] = await Promise.all([
    g1.client.request("mm:accept", { ticketId: r.ticketId, profile: { nombre: "G1" } }),
    g2.client.request("mm:accept", { ticketId: r.ticketId, profile: { nombre: "G2" } })
  ]);
  const oks = [r1, r2].filter((x) => x.ok);
  assert.strictEqual(oks.length, 1);
  assert.strictEqual([r1, r2].find((x) => !x.ok).error, "TICKET_GONE");
});

test("emparejamiento: sin rival se avisa mm:timeout para jugar contra la IA", async () => {
  const { io } = setup({ searchTimeoutMs: 80 });
  const a = makeBot(io, "Solo");
  const r = await a.client.request("mm:search", { profile: { nombre: "Solo" } });
  assert.strictEqual(r.matched, false);
  await sleep(150);
  assert.ok(a.client.log.some(([e, p]) => e === "mm:timeout" && p.ticketId === r.ticketId));
});

test("privacidad: el perfil público no expone email ni campos extra", async () => {
  const { io } = setup();
  const a = makeBot(io, "A");
  const b = makeBot(io, "B");
  await a.client.request("mm:search", {
    profile: { nombre: "A", email: "secreto@correo.com", flag: "mexico; DROP", jugadorID: "secreto@correo.com" }
  });
  await b.client.request("mm:search", { profile: { nombre: "B" } });
  await sleep(10);
  const start = b.client.log.find(([e]) => e === "match:start")[1];
  const text = JSON.stringify(start);
  assert.ok(!text.includes("secreto"));
  assert.strictEqual(start.rival.flag, "");
});

test("jugadores en partido no reciben invitaciones de otras mesas", async () => {
  const { io } = setup({ searchTimeoutMs: 2000 });
  const a = makeBot(io, "A");
  const b = makeBot(io, "B");
  await pairBots(io, a, b);
  const beforeA = a.client.count("mm:open");
  const beforeB = b.client.count("mm:open");
  const c = makeBot(io, "C");
  const idle = makeBot(io, "Idle");
  await c.client.request("mm:search", { profile: { nombre: "C" } });
  await sleep(20);
  assert.strictEqual(a.client.count("mm:open"), beforeA);
  assert.strictEqual(b.client.count("mm:open"), beforeB);
  assert.strictEqual(idle.client.count("mm:open"), 1, "un jugador libre sí recibe la invitación");
});

// ------------------------------------------------------------------ v3

test("v3: las jugadas solo llegan al rival de la mesa, no a otros partidos", async () => {
  const { io } = setup();
  const v3 = () => io.connect({});
  const owner1 = v3();
  const guest1 = v3();
  const owner2 = v3();
  const guest2 = v3();
  const profile = (id) => ({
    jugadorID: id,
    nombre: id,
    equipoReal: "Mexico",
    equipoVisualRival: "Bermuda",
    grupo: "A"
  });

  await owner1.request("crearMesa", profile("o1@x.com"));
  guest1.emit("unirseAMesa", { jugadorID: "g1@x.com", duenoMesa: "o1@x.com", nombre: "g1" });
  await owner2.request("crearMesa", profile("o2@x.com"));
  guest2.emit("unirseAMesa", { jugadorID: "g2@x.com", duenoMesa: "o2@x.com", nombre: "g2" });
  await sleep(20);
  assert.strictEqual(owner1.count("juegoListo"), 1);
  assert.strictEqual(guest2.count("juegoListo"), 1);

  owner1.emit("jugada", { tipo: "remote_shot", jugadorID: "o1@x.com" });
  await sleep(20);
  assert.strictEqual(guest1.count("jugada"), 1);
  assert.strictEqual(owner2.count("jugada"), 0);
  assert.strictEqual(guest2.count("jugada"), 0);

  // Segundo invitado a una mesa ya tomada recibe respuesta inmediata.
  const late = v3();
  late.emit("unirseAMesa", { jugadorID: "late@x.com", duenoMesa: "o1@x.com", nombre: "late" });
  await sleep(20);
  assert.strictEqual(late.count("mesaNoDisponible"), 1);

  // Si un jugador se cae a mitad del partido, el rival recibe abandono_partido.
  owner2.close();
  await sleep(20);
  const ev = guest2.log.find(([e, p]) => e === "evento" && p.tipo === "abandono_partido");
  assert.ok(ev, "el rival debe recibir abandono_partido");
});

test("límite de eventos: los snaps excesivos no bloquean los eventos del partido", async () => {
  const { io } = setup({ eventsPerSecond: 40, snapsPerSecond: 40, formationMs: 1000 });
  const a = makeBot(io, "A", { skipFormation: () => true });
  const b = makeBot(io, "B", { skipFormation: () => true });
  await pairBots(io, a, b);
  await sleep(40);
  const defender = a.seat === 2 ? a : b;
  for (let i = 0; i < 500; i++) {
    defender.client.emit("turn:snap", { matchId: defender.matchId, turnId: 1, snap: { i } });
  }
  const r = await defender.client.request("turn:formation", { matchId: defender.matchId, turnId: 1, formation: { ok: 1 } });
  assert.strictEqual(r.ok, true);
});

test("v3 y v4 conviven: los clientes v4 no reciben tráfico v3", async () => {
  const { io } = setup();
  const a = makeBot(io, "A");
  const legacy = io.connect({});
  await legacy.request("crearMesa", {
    jugadorID: "o@x.com",
    nombre: "o",
    equipoReal: "M",
    equipoVisualRival: "B",
    grupo: "A"
  });
  await sleep(20);
  assert.strictEqual(a.client.count("mesaDisponible"), 0);
});

// ----------------------------------------------------------------- runner

(async () => {
  let failed = 0;
  for (const t of tests) {
    const started = Date.now();
    try {
      await t.fn();
      console.log("✅ " + t.name + " (" + (Date.now() - started) + " ms)");
    } catch (e) {
      failed += 1;
      console.log("❌ " + t.name);
      console.log("   " + String(e && e.message ? e.message : e).split("\n").slice(0, 14).join("\n   "));
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} pruebas pasaron`);
  process.exit(failed ? 1 : 0);
})();
