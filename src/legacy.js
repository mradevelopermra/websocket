"use strict";

/**
 * Protocolo v3 (versión publicada de Android e iOS).
 *
 * Mantiene los mismos eventos y payloads que el servidor anterior para que
 * las apps ya instaladas sigan funcionando, con tres correcciones que no
 * requieren cambios en los clientes:
 *
 *  1. Las jugadas (jugada, ballMove, patearBalon, evento) se envían solo al
 *     rival de la sala, no a todos los conectados.
 *  2. unirseAMesa es atómico: si la mesa ya fue tomada, el segundo jugador
 *     recibe "mesaNoDisponible" en lugar de quedarse esperando sin respuesta.
 *  3. Si un jugador se desconecta a mitad del partido, el rival recibe
 *     "abandono_partido" (que la app ya sabe manejar) en lugar de esperar
 *     sus propios timeouts.
 */

const { str } = require("./util");

const LEGACY_LOBBY = "proto3";

function safe(value) {
  return typeof value === "string" ? value.trim() : "";
}

function buildAvatarCombination(data) {
  const source = data && typeof data === "object" ? data : {};
  const nested =
    source.avatarCombination && typeof source.avatarCombination === "object"
      ? source.avatarCombination
      : {};

  return {
    flag: safe(nested.flag || source.banderaDrawable || source.flagDrawable),
    hair: safe(nested.hair || source.avatarHair),
    eyes: safe(nested.eyes || source.avatarEyes),
    mouth: safe(nested.mouth || source.avatarMouth),
    shoes: safe(nested.shoes || source.avatarShoes)
  };
}

function buildProfile(data) {
  const source = data && typeof data === "object" ? data : {};
  const avatarCombination = buildAvatarCombination(source);

  return {
    jugadorID: safe(source.jugadorID),
    playerId: safe(source.jugadorID),
    nombre: safe(source.nombre),
    equipoReal: safe(source.equipoReal || source.equipo),
    equipoVisualRival: safe(source.equipoVisualRival),
    grupo: safe(source.grupo),
    banderaDrawable: avatarCombination.flag,
    flagDrawable: avatarCombination.flag,
    avatarHair: avatarCombination.hair,
    avatarEyes: avatarCombination.eyes,
    avatarMouth: avatarCombination.mouth,
    avatarShoes: avatarCombination.shoes,
    avatarCombination,
    uniformDrawable: safe(source.uniformDrawable || source.shirtDrawable || "uniforme_blanco")
  };
}

function buildJuegoListo(profile, rivalId) {
  return {
    rival: rivalId,
    playerId: rivalId,
    nombre: profile.nombre,
    equipo: profile.equipoReal,
    equipoReal: profile.equipoReal,
    equipoVisualRival: profile.equipoVisualRival,
    grupo: profile.grupo,
    banderaDrawable: profile.banderaDrawable,
    flagDrawable: profile.flagDrawable,
    avatarHair: profile.avatarHair,
    avatarEyes: profile.avatarEyes,
    avatarMouth: profile.avatarMouth,
    avatarShoes: profile.avatarShoes,
    avatarCombination: profile.avatarCombination,
    uniformDrawable: profile.uniformDrawable
  };
}

function createLegacy(io, log) {
  const mesasDisponibles = {};
  const stats = { matchesStarted: 0, joinRejected: 0 };

  function relay(socket, eventName, data) {
    const room = socket.data.legacyRoom;
    if (room) {
      socket.to(room).emit(eventName, data);
    } else {
      // Sin sala (mesa todavía sin rival): se conserva el comportamiento
      // anterior, pero solo hacia clientes v3.
      socket.to(LEGACY_LOBBY).emit(eventName, data);
    }
  }

  function onConnection(socket) {
    socket.join(LEGACY_LOBBY);

    socket.on("crearMesa", (data, ack) => {
      if (!data || typeof data !== "object") {
        if (typeof ack === "function") ack({ ok: false, error: "INVALID_PAYLOAD" });
        return;
      }

      const profile = buildProfile(data);
      if (
        !profile.jugadorID ||
        !profile.nombre ||
        !profile.equipoReal ||
        !profile.equipoVisualRival ||
        !profile.grupo
      ) {
        log("v3 crearMesa incompleto");
        if (typeof ack === "function") ack({ ok: false, error: "INCOMPLETE_PAYLOAD" });
        return;
      }

      mesasDisponibles[profile.jugadorID] = { socketId: socket.id, profile };
      socket.data.legacyId = profile.jugadorID;

      socket.to(LEGACY_LOBBY).emit("mesaDisponible", { duenoMesa: profile.jugadorID });

      if (typeof ack === "function") ack({ ok: true, duenoMesa: profile.jugadorID });
      log("v3 mesa creada");
    });

    socket.on("unirseAMesa", (data) => {
      if (!data || typeof data !== "object") return;

      const jugadorID = safe(data.jugadorID);
      const duenoMesa = safe(data.duenoMesa);
      const mesa = mesasDisponibles[duenoMesa];
      const socketDueno = mesa ? io.sockets.sockets.get(mesa.socketId) : null;

      if (!jugadorID || !duenoMesa || !mesa || !socketDueno || mesa.socketId === socket.id) {
        if (mesa && !socketDueno) delete mesasDisponibles[duenoMesa];
        stats.joinRejected += 1;
        socket.emit("mesaNoDisponible", { duenoMesa });
        return;
      }

      // Se borra ANTES de emitir: el segundo invitado que llegue verá la mesa tomada.
      delete mesasDisponibles[duenoMesa];

      const guestProfile = buildProfile(data);
      const ownerProfile = mesa.profile;
      const room = "legacy:" + duenoMesa + ":" + Date.now();

      socket.join(room);
      socketDueno.join(room);
      socket.data.legacyRoom = room;
      socket.data.legacyId = jugadorID;
      socket.data.legacyOwner = duenoMesa;
      socketDueno.data.legacyRoom = room;
      socketDueno.data.legacyOwner = duenoMesa;

      socket.emit("juegoListo", buildJuegoListo(ownerProfile, duenoMesa));
      socketDueno.emit("juegoListo", buildJuegoListo(guestProfile, jugadorID));

      stats.matchesStarted += 1;
      log("v3 juego listo");
    });

    socket.on("jugada", (data) => relay(socket, "jugada", data));
    socket.on("ballMove", (data) => relay(socket, "ballMove", data));
    socket.on("patearBalon", (data) => relay(socket, "patearBalon", data));

    socket.on("evento", (data) => {
      const tipo = data && typeof data === "object" ? str(data.tipo, 40) : "";
      if (tipo === "cerrarMesa") {
        const owner = safe(data.duenoMesa);
        const mesa = mesasDisponibles[owner];
        if (mesa && mesa.socketId === socket.id) delete mesasDisponibles[owner];
      }
      if (tipo === "finPartido" || tipo === "match_finished" || tipo === "abandono_partido") {
        socket.data.legacyFinished = true;
      }
      relay(socket, "evento", data);
    });

    socket.on("disconnect", () => {
      for (const [jugadorID, mesa] of Object.entries(mesasDisponibles)) {
        if (mesa.socketId === socket.id) delete mesasDisponibles[jugadorID];
      }

      const room = socket.data.legacyRoom;
      if (room && !socket.data.legacyFinished) {
        socket.to(room).emit("evento", {
          tipo: "abandono_partido",
          jugadorID: socket.data.legacyId || "",
          duenoMesa: socket.data.legacyOwner || "",
          abandonedBy: socket.data.legacyId || "",
          reason: "disconnect",
          timestamp: Date.now()
        });
      }
    });
  }

  return {
    onConnection,
    stats: () => ({
      openTables: Object.keys(mesasDisponibles).length,
      ...stats
    })
  };
}

module.exports = { createLegacy };
