"use strict";

const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const { attach } = require("./src/server");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: "*", methods: ["GET", "POST"] },
  allowEIO3: true,
  // Los payloads del juego son pequeños; esto evita abusos con mensajes enormes.
  maxHttpBufferSize: 64 * 1024,
  pingInterval: 10000,
  pingTimeout: 8000
});

function envInt(name) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

const v4Options = {};
for (const [key, env] of [
  ["searchTimeoutMs", "SEARCH_TIMEOUT_MS"],
  ["formationMs", "FORMATION_MS"],
  ["shotMs", "SHOT_MS"],
  ["resultTimeoutMs", "RESULT_TIMEOUT_MS"],
  ["presentMaxMs", "PRESENT_MAX_MS"],
  ["graceMs", "GRACE_MS"],
  ["startDelayMs", "START_DELAY_MS"]
]) {
  const value = envInt(env);
  if (value !== undefined) v4Options[key] = value;
}

const game = attach(io, { v4: v4Options });

app.get("/", (req, res) => {
  res.status(200).send("Servidor WebSocket activo");
});

app.get("/health", (req, res) => {
  res.status(200).json({ ok: true, uptimeSec: Math.round(process.uptime()), ...game.stats() });
});

// Railway Public Networking está dirigido al puerto 3000.
// WS_PORT permite cambiarlo sin tocar el código (por ejemplo, en staging).
const PORT = Number(process.env.WS_PORT) || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`🚀 Servidor WebSocket corriendo en puerto ${PORT}`);
});
