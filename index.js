const express = require("express");
const http = require("http");
const socketIO = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);

const io = socketIO(server, {
  cors: { origin: "*" },
  transports: ["websocket", "polling"],
  pingTimeout: 20000,
  pingInterval: 25000
});

const PORT = Number(process.env.PORT || 3000);
const PROTOCOL_VERSION = 2;
const mesasDisponibles = new Map();

app.get("/", (_req, res) => {
  res.status(200).send("✅ Servidor WebSocket activo - protocolo 2");
});

function text(value, max = 500) {
  if (value === null || value === undefined) return "";
  return String(value).trim().slice(0, max);
}

function drawable(value) {
  const out = text(value, 120)
    .replace(/\.(png|webp|jpg|jpeg)$/i, "")
    .replace(/-/g, "_");
  return /^[A-Za-z0-9_]+$/.test(out) ? out : "";
}

function remoteUrl(value) {
  const out = text(value, 2000);
  return /^https?:\/\//i.test(out) ? out : "";
}

function avatarType(value) {
  const out = text(value, 30).toLowerCase();
  return ["asset", "remote_url", "local_uri"].includes(out) ? out : "";
}

function buildPlayerProfile(data = {}) {
  const nested = data.player && typeof data.player === "object" ? data.player : {};
  const nestedAvatar = nested.avatar && typeof nested.avatar === "object" ? nested.avatar : {};

  const playerId = text(nested.playerId || nested.jugadorID || data.jugadorID || data.playerId, 250);
  if (!playerId) return null;

  let type = avatarType(nestedAvatar.type || nested.avatarType || data.avatarType);
  let value = text(nestedAvatar.value || nested.avatarValue || data.avatarValue || data.avatarURL, 2000);
  let url = remoteUrl(nestedAvatar.remoteUrl || nested.avatarRemoteUrl || data.avatarRemoteUrl || data.avatarURL);

  if (!type && url) type = "remote_url";
  if (!type && drawable(value)) type = "asset";
  if (type === "remote_url") {
    url = url || remoteUrl(value);
    value = url;
  } else if (type === "asset") {
    value = drawable(value);
    url = "";
  } else if (type === "local_uri") {
    // Una content:// local no sirve en el dispositivo rival.
    // Solo se conserva una URL remota si el cliente ya subió la composición.
    if (url) {
      type = "remote_url";
      value = url;
    } else {
      type = "";
      value = "";
    }
  }

  return {
    playerId,
    nombre: text(nested.nombre || data.nombre || playerId, 120),
    team: text(nested.team || nested.equipoReal || data.equipoReal || data.equipo, 120),
    flagDrawable: drawable(nested.flagDrawable || nested.bandera || data.flagDrawable || data.bandera || data.equipoBandera),
    ballDrawable: drawable(nested.ballDrawable || data.ballDrawable || data.balon),
    group: text(nested.group || nested.grupo || data.grupo, 80),
    visualRivalTeam: text(nested.visualRivalTeam || data.equipoVisualRival, 120),
    avatar: {
      type,
      value,
      remoteUrl: url,
      version: 1
    },
    platform: text(nested.platform || data.platform || "unknown", 30),
    compatVersion: Number(nested.compatVersion || data.compatVersion || 1)
  };
}

function publicMatchPayload(mesa) {
  return {
    roomId: mesa.roomId,
    matchId: mesa.matchId,
    duenoMesa: mesa.owner.playerId,
    owner: mesa.owner,
    guest: mesa.guest,
    protocolVersion: PROTOCOL_VERSION,
    serverTimestamp: Date.now()
  };
}

function removeSocketTables(socketId) {
  for (const [ownerId, mesa] of mesasDisponibles.entries()) {
    if (mesa.ownerSocketId === socketId) {
      mesasDisponibles.delete(ownerId);
      io.emit("mesaCerrada", { duenoMesa: ownerId });
    }
  }
}

function forwardToRoom(socket, eventName, rawData) {
  if (!rawData || typeof rawData !== "object") return;

  const roomId = text(socket.data.roomId, 200);
  const matchId = text(socket.data.matchId, 200);
  const playerId = text(socket.data.playerId, 250);

  if (!roomId || !matchId || !playerId) {
    console.warn(`⛔ ${eventName} rechazado: socket sin partido`, socket.id);
    return;
  }

  const incomingMatchId = text(rawData.matchId || rawData.roomId, 200);
  if (incomingMatchId && incomingMatchId !== matchId) {
    console.warn(`⛔ ${eventName} rechazado por matchId`, { incomingMatchId, matchId });
    return;
  }

  const payload = {
    ...rawData,
    jugadorID: playerId,
    duenoMesa: text(socket.data.ownerId, 250),
    roomId,
    matchId,
    platform: text(rawData.platform || socket.data.platform || "unknown", 30),
    compatVersion: Number(rawData.compatVersion || 1),
    serverTimestamp: Date.now()
  };

  socket.to(roomId).emit(eventName, payload);
}

io.on("connection", (socket) => {
  console.log("✅ Usuario conectado:", socket.id);

  socket.onAny((event, ...args) => {
    console.log(`📡 ${socket.id} -> ${event}`, args);
  });

  socket.on("crearMesa", (data = {}, ack) => {
    const owner = buildPlayerProfile(data);
    if (!owner) {
      ack?.({ ok: false, error: "INVALID_PLAYER_PROFILE" });
      return;
    }

    const previous = mesasDisponibles.get(owner.playerId);
    if (previous) {
      io.sockets.sockets.get(previous.ownerSocketId)?.leave(previous.roomId);
      mesasDisponibles.delete(owner.playerId);
    }

    const matchId = crypto.randomUUID();
    const roomId = `match:${matchId}`;

    const mesa = {
      matchId,
      roomId,
      ownerSocketId: socket.id,
      owner,
      guest: null,
      status: "waiting",
      createdAt: Date.now()
    };

    mesasDisponibles.set(owner.playerId, mesa);
    socket.join(roomId);
    socket.data.playerId = owner.playerId;
    socket.data.ownerId = owner.playerId;
    socket.data.roomId = roomId;
    socket.data.matchId = matchId;
    socket.data.platform = owner.platform;

    socket.broadcast.emit("mesaDisponible", {
      duenoMesa: owner.playerId,
      roomId,
      protocolVersion: PROTOCOL_VERSION
    });

    ack?.({ ok: true, roomId, matchId });
  });

  socket.on("unirseAMesa", (data = {}, ack) => {
    const ownerId = text(data.duenoMesa, 250);
    const guest = buildPlayerProfile(data);
    const mesa = mesasDisponibles.get(ownerId);

    if (!mesa || mesa.status !== "waiting") {
      socket.emit("errorMesa", { tipo: "MESA_NO_DISPONIBLE", duenoMesa: ownerId });
      ack?.({ ok: false, error: "MESA_NOT_AVAILABLE" });
      return;
    }
    if (!guest) {
      ack?.({ ok: false, error: "INVALID_PLAYER_PROFILE" });
      return;
    }
    if (guest.playerId === ownerId) {
      ack?.({ ok: false, error: "CANNOT_JOIN_OWN_TABLE" });
      return;
    }

    mesa.guest = guest;
    mesa.status = "matched";

    socket.join(mesa.roomId);
    socket.data.playerId = guest.playerId;
    socket.data.ownerId = ownerId;
    socket.data.roomId = mesa.roomId;
    socket.data.matchId = mesa.matchId;
    socket.data.platform = guest.platform;

    const ownerSocket = io.sockets.sockets.get(mesa.ownerSocketId);
    if (!ownerSocket) {
      mesasDisponibles.delete(ownerId);
      socket.leave(mesa.roomId);
      ack?.({ ok: false, error: "OWNER_DISCONNECTED" });
      return;
    }

    ownerSocket.data.ownerId = ownerId;
    ownerSocket.data.roomId = mesa.roomId;
    ownerSocket.data.matchId = mesa.matchId;

    io.to(mesa.roomId).emit("juegoListo", publicMatchPayload(mesa));
    mesasDisponibles.delete(ownerId);
    ack?.({ ok: true, roomId: mesa.roomId, matchId: mesa.matchId });
  });

  socket.on("jugada", data => forwardToRoom(socket, "jugada", data));
  socket.on("ballMove", data => forwardToRoom(socket, "ballMove", data));
  socket.on("patearBalon", data => forwardToRoom(socket, "patearBalon", data));
  socket.on("evento", data => forwardToRoom(socket, "evento", data));

  socket.on("disconnect", reason => {
    console.log("❌ Usuario desconectado:", socket.id, reason);
    removeSocketTables(socket.id);

    const roomId = text(socket.data.roomId, 200);
    if (roomId) {
      socket.to(roomId).emit("rivalDesconectado", {
        jugadorID: text(socket.data.playerId, 250),
        matchId: text(socket.data.matchId, 200),
        reason: text(reason, 120),
        serverTimestamp: Date.now()
      });
    }
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`🚀 Servidor WebSocket corriendo en puerto ${PORT}`);
});
