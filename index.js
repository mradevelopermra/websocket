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

// ✅ Estado visible desde navegador
app.get("/", (req, res) => {
  res.send("✅ Servidor WebSocket activo");
});

// 🗂️ Almacenar todas las mesas disponibles
const mesasDisponibles = {};

io.on("connection", (socket) => {
  console.log("✅ Usuario conectado:", socket.id);

  // 🔍 Escuchar todos los eventos para depuración
  socket.onAny((event, ...args) => {
    console.log(`📡 Evento recibido: ${event}`, args);
  });

  // 🎮 Jugada enviada
  socket.on("jugada", (data) => {
    console.log("🎮 Jugada recibida:", data);
    socket.broadcast.emit("jugada", data);
  });

  // ⚽ Movimiento continuo del balón
  socket.on("ballMove", (data) => {
    console.log("⚽ Movimiento del balón:", data);
    socket.broadcast.emit("ballMove", data);
  });

  // 💥 Impulso o patada al balón
  socket.on("patearBalon", (data) => {
    console.log("💥 Evento patearBalon recibido:", data);
    socket.broadcast.emit("patearBalon", data);
  });

  // 🧩 Crear mesa
  socket.on("crearMesa", (data) => {
    if (!data || typeof data !== "object") {
      console.log("⚠️ Datos inválidos para crear mesa:", data);
      return;
    }

    const {
      jugadorID,
      nombre,
      avatarURL,
      avatarType,
      avatarValue,
      avatarRemoteUrl,
      banderaDrawable,
      flagDrawable,
      balonDrawable,
      ballDrawable,
      equipoReal,
      equipoVisualRival,
      grupo
    } = data;

    /*
     * Se conservan las mismas validaciones del servidor anterior.
     * avatarURL sigue siendo obligatorio porque la versión Android
     * actual ya lo enviaba así.
     */
    if (
      !jugadorID ||
      !nombre ||
      !avatarURL ||
      !equipoReal ||
      !equipoVisualRival ||
      !grupo
    ) {
      console.log("⚠️ Datos incompletos para crear mesa:", data);
      return;
    }

    mesasDisponibles[jugadorID] = {
      socketId: socket.id,

      jugadorID,
      nombre,

      // Compatibilidad anterior
      avatarURL,

      // Datos nuevos del avatar
      avatarType: avatarType || "",
      avatarValue: avatarValue || avatarURL || "",
      avatarRemoteUrl: avatarRemoteUrl || "",

      // Bandera
      banderaDrawable:
        banderaDrawable || flagDrawable || "",

      // Balón
      balonDrawable:
        balonDrawable || ballDrawable || "",

      equipoReal,
      equipoVisualRival,
      grupo
    };

    console.log("🧩 Mesa creada:");
    console.log("👤 ID:", jugadorID);
    console.log("📛 Nombre:", nombre);
    console.log("🖼️ Avatar URL:", avatarURL);
    console.log("🖼️ Avatar Type:", avatarType || "");
    console.log(
      "🖼️ Avatar Value:",
      avatarValue || avatarURL || ""
    );
    console.log(
      "🖼️ Avatar Remote URL:",
      avatarRemoteUrl || ""
    );
    console.log(
      "🏴 Bandera:",
      banderaDrawable || flagDrawable || ""
    );
    console.log(
      "⚽ Balón:",
      balonDrawable || ballDrawable || ""
    );
    console.log("🇲🇽 Equipo Real:", equipoReal);
    console.log(
      "🏴 Equipo Visual Rival:",
      equipoVisualRival
    );
    console.log("🧵 Grupo:", grupo);

    /*
     * NO SE CAMBIA.
     * Este evento es el que muestra la ventana modal
     * en el otro teléfono.
     */
    socket.broadcast.emit("mesaDisponible", {
      duenoMesa: jugadorID
    });

    console.log(
      "📨 mesaDisponible enviado para:",
      jugadorID
    );
  });

  // 🔗 Unirse a una mesa
  socket.on("unirseAMesa", (data) => {
    if (!data || typeof data !== "object") {
      console.log("⚠️ Datos inválidos para unirse:", data);
      return;
    }

    const {
      jugadorID,
      duenoMesa,

      nombre,
      avatarURL,
      avatarType,
      avatarValue,
      avatarRemoteUrl,

      banderaDrawable,
      flagDrawable,

      balonDrawable,
      ballDrawable,

      equipoReal,
      equipo,
      equipoVisualRival,
      grupo
    } = data;

    if (!jugadorID || !duenoMesa) {
      console.log(
        "⚠️ Faltan jugadorID o duenoMesa:",
        data
      );
      return;
    }

    const mesa = mesasDisponibles[duenoMesa];

    if (!mesa) {
      console.log(
        `❗ Mesa no encontrada para ${duenoMesa}`
      );
      return;
    }

    const socketIdDueno = mesa.socketId;
    const socketDueno =
      io.sockets.sockets.get(socketIdDueno);

    if (!socketDueno) {
      console.log(
        `❗ Socket del dueño no encontrado: ${duenoMesa}`
      );

      delete mesasDisponibles[duenoMesa];
      return;
    }

    console.log(
      `🎮 ${jugadorID} se unió a la mesa de ${duenoMesa}`
    );

    /*
     * =====================================================
     * DATOS DEL INVITADO
     * =====================================================
     *
     * El dueño necesita estos datos para mostrar:
     * - avatar del invitado
     * - nombre
     * - bandera
     * - balón
     * - equipo
     */
    const perfilInvitado = {
      jugadorID,
      nombre: nombre || jugadorID,

      avatarURL: avatarURL || "",
      avatarType: avatarType || "",
      avatarValue:
        avatarValue || avatarURL || "",
      avatarRemoteUrl:
        avatarRemoteUrl || "",

      banderaDrawable:
        banderaDrawable || flagDrawable || "",

      balonDrawable:
        balonDrawable || ballDrawable || "",

      equipoReal:
        equipoReal || equipo || "",

      equipoVisualRival:
        equipoVisualRival || "",

      grupo:
        grupo || mesa.grupo || ""
    };

    /*
     * =====================================================
     * INVITADO RECIBE LOS DATOS DEL DUEÑO
     * =====================================================
     *
     * Se conservan las claves anteriores:
     * rival
     * nombre
     * avatarURL
     * equipo
     * grupo
     *
     * Y se agregan los datos completos del avatar.
     */
    socket.emit("juegoListo", {
      rival: duenoMesa,

      nombre: mesa.nombre,
      avatarURL: mesa.avatarURL,
      equipo: mesa.equipoReal,
      grupo: mesa.grupo,

      avatarType: mesa.avatarType || "",
      avatarValue:
        mesa.avatarValue || mesa.avatarURL || "",
      avatarRemoteUrl:
        mesa.avatarRemoteUrl || "",

      banderaDrawable:
        mesa.banderaDrawable || "",
      flagDrawable:
        mesa.banderaDrawable || "",

      balonDrawable:
        mesa.balonDrawable || "",
      ballDrawable:
        mesa.balonDrawable || "",

      equipoReal: mesa.equipoReal,
      equipoVisualRival:
        mesa.equipoVisualRival || ""
    });

    /*
     * =====================================================
     * DUEÑO RECIBE LOS DATOS COMPLETOS DEL INVITADO
     * =====================================================
     *
     * Este es el cambio principal.
     *
     * Antes el dueño únicamente recibía:
     *
     * {
     *   rival: jugadorID
     * }
     *
     * Ahora recibe el perfil completo del rival.
     */
    socketDueno.emit("juegoListo", {
      rival: perfilInvitado.jugadorID,

      nombre: perfilInvitado.nombre,
      avatarURL: perfilInvitado.avatarURL,
      equipo: perfilInvitado.equipoReal,
      grupo: perfilInvitado.grupo,

      avatarType: perfilInvitado.avatarType,
      avatarValue: perfilInvitado.avatarValue,
      avatarRemoteUrl:
        perfilInvitado.avatarRemoteUrl,

      banderaDrawable:
        perfilInvitado.banderaDrawable,
      flagDrawable:
        perfilInvitado.banderaDrawable,

      balonDrawable:
        perfilInvitado.balonDrawable,
      ballDrawable:
        perfilInvitado.balonDrawable,

      equipoReal:
        perfilInvitado.equipoReal,
      equipoVisualRival:
        perfilInvitado.equipoVisualRival
    });

    console.log(
      "✅ juegoListo enviado a ambos jugadores"
    );

    console.log("👤 Dueño:", {
      jugadorID: duenoMesa,
      nombre: mesa.nombre,
      avatarURL: mesa.avatarURL
    });

    console.log("👤 Invitado:", {
      jugadorID: perfilInvitado.jugadorID,
      nombre: perfilInvitado.nombre,
      avatarURL: perfilInvitado.avatarURL
    });

    // Eliminar la mesa después de vincular a ambos
    delete mesasDisponibles[duenoMesa];
  });

  // 🎯 Evento personalizado genérico
  socket.on("evento", (data) => {
    if (!data || typeof data !== "object") {
      console.log("⚠️ Evento inválido:", data);
      return;
    }

    console.log(
      "🎯 Evento personalizado recibido:",
      data
    );

    socket.broadcast.emit("evento", data);
  });

  // ❌ Desconexión
  socket.on("disconnect", () => {
    console.log("❌ Usuario desconectado:", socket.id);

    for (
      const [jugadorID, mesa]
      of Object.entries(mesasDisponibles)
    ) {
      if (mesa.socketId === socket.id) {
        delete mesasDisponibles[jugadorID];

        console.log(
          `🗑️ Mesa eliminada de ${jugadorID}`
        );

        break;
      }
    }
  });
});

server.listen(3000, () => {
  console.log(
    "🚀 Servidor WebSocket corriendo en puerto 3000"
  );
});
