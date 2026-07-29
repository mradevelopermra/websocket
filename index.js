const express = require("express");
const http = require("http");
const socketIO = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = socketIO(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  },

  // Compatibilidad con clientes Android que usan Engine.IO 3.
  allowEIO3: true
});

app.get("/", (req, res) => {
  res.status(200).send("Servidor WebSocket activo");
});

const mesasDisponibles = {};

function safe(value) {
  return typeof value === "string"
    ? value.trim()
    : "";
}

function buildAvatarCombination(data) {
  const source =
    data && typeof data === "object"
      ? data
      : {};

  const nested =
    source.avatarCombination &&
    typeof source.avatarCombination === "object"
      ? source.avatarCombination
      : {};

  return {
    flag: safe(
      nested.flag ||
      source.banderaDrawable ||
      source.flagDrawable
    ),

    hair: safe(
      nested.hair ||
      source.avatarHair
    ),

    eyes: safe(
      nested.eyes ||
      source.avatarEyes
    ),

    mouth: safe(
      nested.mouth ||
      source.avatarMouth
    ),

    shoes: safe(
      nested.shoes ||
      source.avatarShoes
    )
  };
}

function buildProfile(data) {
  const source =
    data && typeof data === "object"
      ? data
      : {};

  const avatarCombination =
    buildAvatarCombination(source);

  return {
    jugadorID: safe(source.jugadorID),

    playerId: safe(source.jugadorID),

    nombre: safe(source.nombre),

    equipoReal: safe(
      source.equipoReal ||
      source.equipo
    ),

    equipoVisualRival: safe(
      source.equipoVisualRival
    ),

    grupo: safe(source.grupo),

    banderaDrawable:
      avatarCombination.flag,

    flagDrawable:
      avatarCombination.flag,

    avatarHair:
      avatarCombination.hair,

    avatarEyes:
      avatarCombination.eyes,

    avatarMouth:
      avatarCombination.mouth,

    avatarShoes:
      avatarCombination.shoes,

    avatarCombination
  };
}

function buildJuegoListo(profile, rivalId) {
  return {
    rival: rivalId,

    nombre: profile.nombre,

    equipo: profile.equipoReal,

    equipoReal: profile.equipoReal,

    equipoVisualRival:
      profile.equipoVisualRival,

    grupo: profile.grupo,

    banderaDrawable:
      profile.banderaDrawable,

    flagDrawable:
      profile.flagDrawable,

    avatarHair:
      profile.avatarHair,

    avatarEyes:
      profile.avatarEyes,

    avatarMouth:
      profile.avatarMouth,

    avatarShoes:
      profile.avatarShoes,

    avatarCombination:
      profile.avatarCombination
  };
}

io.on("connection", (socket) => {
  console.log(
    "✅ Usuario conectado:",
    socket.id
  );

  socket.on("crearMesa", (data, ack) => {
    console.log(
      "📥 crearMesa recibido:",
      data
    );

    if (!data || typeof data !== "object") {
      console.log(
        "❌ crearMesa rechazado: payload inválido"
      );

      if (typeof ack === "function") {
        ack({
          ok: false,
          error: "INVALID_PAYLOAD"
        });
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
      console.log(
        "❌ crearMesa rechazado: datos incompletos",
        profile
      );

      if (typeof ack === "function") {
        ack({
          ok: false,
          error: "INCOMPLETE_PAYLOAD"
        });
      }

      return;
    }

    mesasDisponibles[profile.jugadorID] = {
      socketId: socket.id,
      profile
    };

    socket.broadcast.emit(
      "mesaDisponible",
      {
        duenoMesa: profile.jugadorID
      }
    );

    if (typeof ack === "function") {
      ack({
        ok: true,
        duenoMesa: profile.jugadorID
      });
    }

    console.log(
      "✅ Mesa creada:",
      profile.jugadorID
    );

    console.log(
      "🧩 Avatar del dueño:",
      profile.avatarCombination
    );
  });

  socket.on("unirseAMesa", (data) => {
    console.log(
      "📥 unirseAMesa recibido:",
      data
    );

    if (!data || typeof data !== "object") {
      console.log(
        "❌ unirseAMesa rechazado: payload inválido"
      );
      return;
    }

    const jugadorID = safe(
      data.jugadorID
    );

    const duenoMesa = safe(
      data.duenoMesa
    );

    if (!jugadorID || !duenoMesa) {
      console.log(
        "❌ unirseAMesa rechazado: faltan identificadores",
        {
          jugadorID,
          duenoMesa
        }
      );
      return;
    }

    const mesa =
      mesasDisponibles[duenoMesa];

    if (!mesa) {
      console.log(
        "❌ Mesa no encontrada:",
        duenoMesa
      );
      return;
    }

    const socketDueno =
      io.sockets.sockets.get(
        mesa.socketId
      );

    if (!socketDueno) {
      console.log(
        "❌ Socket del dueño no encontrado:",
        duenoMesa
      );

      delete mesasDisponibles[
        duenoMesa
      ];

      return;
    }

    const guestProfile =
      buildProfile(data);

    const ownerProfile =
      mesa.profile;

    socket.emit(
      "juegoListo",
      buildJuegoListo(
        ownerProfile,
        duenoMesa
      )
    );

    socketDueno.emit(
      "juegoListo",
      buildJuegoListo(
        guestProfile,
        jugadorID
      )
    );

    delete mesasDisponibles[
      duenoMesa
    ];

    console.log(
      "✅ Juego listo:",
      duenoMesa,
      "vs",
      jugadorID
    );

    console.log(
      "🧩 Avatar dueño:",
      ownerProfile.avatarCombination
    );

    console.log(
      "🧩 Avatar invitado:",
      guestProfile.avatarCombination
    );
  });

  socket.on("jugada", (data) => {
    socket.broadcast.emit(
      "jugada",
      data
    );
  });

  socket.on("ballMove", (data) => {
    socket.broadcast.emit(
      "ballMove",
      data
    );
  });

  socket.on(
    "patearBalon",
    (data) => {
      socket.broadcast.emit(
        "patearBalon",
        data
      );
    }
  );

  socket.on("evento", (data) => {
    socket.broadcast.emit(
      "evento",
      data
    );
  });

  socket.on(
    "disconnect",
    (reason) => {
      for (
        const [jugadorID, mesa]
        of Object.entries(
          mesasDisponibles
        )
      ) {
        if (
          mesa.socketId ===
          socket.id
        ) {
          delete mesasDisponibles[
            jugadorID
          ];

          console.log(
            "🗑️ Mesa eliminada:",
            jugadorID
          );
        }
      }

      console.log(
        "❌ Usuario desconectado:",
        socket.id,
        "razón:",
        reason
      );
    }
  );
});

/*
 * IMPORTANTE:
 *
 * En Railway, tu dominio público está configurado para:
 *
 * Port 3000
 *
 * Por eso el servidor debe escuchar directamente en 3000.
 * No uses process.env.PORT en esta configuración.
 */
const PORT = 3000;

server.listen(
  PORT,
  "0.0.0.0",
  () => {
    console.log(
      `🚀 Servidor WebSocket corriendo en puerto ${PORT}`
    );
  }
);
