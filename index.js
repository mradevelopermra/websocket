const express = require("express");
const http = require("http");
const socketIO = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = socketIO(server, {
  cors: {
    origin: "*"
  }
});

app.get("/", (req, res) => {
  res.send("Servidor WebSocket activo");
});

const mesasDisponibles = {};

function safe(value) {
  return typeof value === "string" ? value.trim() : "";
}

function buildAvatarCombination(data) {
  const nested =
    data && typeof data.avatarCombination === "object"
      ? data.avatarCombination
      : {};

  return {
    flag: safe(nested.flag || data.banderaDrawable || data.flagDrawable),
    hair: safe(nested.hair || data.avatarHair),
    eyes: safe(nested.eyes || data.avatarEyes),
    mouth: safe(nested.mouth || data.avatarMouth),
    shoes: safe(nested.shoes || data.avatarShoes)
  };
}

function buildProfile(data) {
  const avatarCombination = buildAvatarCombination(data || {});

  return {
    jugadorID: safe(data && data.jugadorID),
    playerId: safe(data && data.jugadorID),
    nombre: safe(data && data.nombre),
    equipoReal: safe(data && (data.equipoReal || data.equipo)),
    equipoVisualRival: safe(data && data.equipoVisualRival),
    grupo: safe(data && data.grupo),
    banderaDrawable: avatarCombination.flag,
    flagDrawable: avatarCombination.flag,
    avatarHair: avatarCombination.hair,
    avatarEyes: avatarCombination.eyes,
    avatarMouth: avatarCombination.mouth,
    avatarShoes: avatarCombination.shoes,
    avatarCombination
  };
}

function legacyJuegoListo(profile, rivalId) {
  return {
    rival: rivalId,
    nombre: profile.nombre,
    equipo: profile.equipoReal,
    equipoReal: profile.equipoReal,
    equipoVisualRival: profile.equipoVisualRival,
    grupo: profile.grupo,
    banderaDrawable: profile.banderaDrawable,
    flagDrawable: profile.banderaDrawable,
    avatarHair: profile.avatarHair,
    avatarEyes: profile.avatarEyes,
    avatarMouth: profile.avatarMouth,
    avatarShoes: profile.avatarShoes,
    avatarCombination: profile.avatarCombination
  };
}

io.on("connection", (socket) => {
  console.log("Usuario conectado:", socket.id);

  socket.on("crearMesa", (data, ack) => {
    if (!data || typeof data !== "object") {
      if (typeof ack === "function") {
        ack({ ok: false, error: "INVALID_PAYLOAD" });
      }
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
      if (typeof ack === "function") {
        ack({ ok: false, error: "INCOMPLETE_PAYLOAD" });
      }
      return;
    }

    mesasDisponibles[profile.jugadorID] = {
      socketId: socket.id,
      profile
    };

    socket.broadcast.emit("mesaDisponible", {
      duenoMesa: profile.jugadorID
    });

    if (typeof ack === "function") {
      ack({
        ok: true,
        duenoMesa: profile.jugadorID
      });
    }

    console.log("Mesa creada:", profile.jugadorID, profile.avatarCombination);
  });

  socket.on("unirseAMesa", (data) => {
    if (!data || typeof data !== "object") return;

    const jugadorID = safe(data.jugadorID);
    const duenoMesa = safe(data.duenoMesa);
    const mesa = mesasDisponibles[duenoMesa];

    if (!jugadorID || !duenoMesa || !mesa) {
      return;
    }

    const socketDueno = io.sockets.sockets.get(mesa.socketId);
    if (!socketDueno) {
      delete mesasDisponibles[duenoMesa];
      return;
    }

    const guestProfile = buildProfile(data);
    const ownerProfile = mesa.profile;

    socket.emit(
      "juegoListo",
      legacyJuegoListo(ownerProfile, duenoMesa)
    );

    socketDueno.emit(
      "juegoListo",
      legacyJuegoListo(guestProfile, jugadorID)
    );

    delete mesasDisponibles[duenoMesa];

    console.log(
      "Juego listo:",
      duenoMesa,
      "vs",
      jugadorID,
      ownerProfile.avatarCombination,
      guestProfile.avatarCombination
    );
  });

  socket.on("jugada", (data) => {
    socket.broadcast.emit("jugada", data);
  });

  socket.on("ballMove", (data) => {
    socket.broadcast.emit("ballMove", data);
  });

  socket.on("patearBalon", (data) => {
    socket.broadcast.emit("patearBalon", data);
  });

  socket.on("evento", (data) => {
    socket.broadcast.emit("evento", data);
  });

  socket.on("disconnect", () => {
    for (const [jugadorID, mesa] of Object.entries(mesasDisponibles)) {
      if (mesa.socketId === socket.id) {
        delete mesasDisponibles[jugadorID];
      }
    }

    console.log("Usuario desconectado:", socket.id);
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log(`Servidor WebSocket corriendo en puerto ${PORT}`);
});
