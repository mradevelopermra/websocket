"use strict";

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

  /*
   * No obligamos al cliente a usar un transporte concreto.
   * Socket.IO negociará polling/WebSocket según corresponda.
   */
  pingTimeout: 20000,
  pingInterval: 25000
});

/*
 * Railway entrega su propio puerto mediante process.env.PORT.
 * En local continuará usando 3000.
 */
const PORT = Number(process.env.PORT || 3000);

/*
 * Se mantiene el mismo concepto del servidor anterior:
 *
 * {
 *   "correo-del-dueño": {
 *      socketId: "...",
 *      jugadorID: "...",
 *      nombre: "...",
 *      avatarURL: "...",
 *      ...
 *   }
 * }
 */
const mesasDisponibles = Object.create(null);

/* =========================================================
 * UTILIDADES
 * ========================================================= */

function texto(valor, maximo = 500) {
  if (valor === null || valor === undefined) {
    return "";
  }

  return String(valor)
    .trim()
    .slice(0, maximo);
}

function esObjeto(valor) {
  return valor !== null
    && typeof valor === "object"
    && !Array.isArray(valor);
}

function urlRemota(valor) {
  const url = texto(valor, 2000);

  if (/^https?:\/\//i.test(url)) {
    return url;
  }

  return "";
}

/*
 * Aceptamos únicamente los tipos usados actualmente en Android.
 */
function tipoAvatarSeguro(valor) {
  const tipo = texto(valor, 40).toLowerCase();

  switch (tipo) {
    case "asset":
    case "remote_url":
    case "local_uri":
      return tipo;

    default:
      return "";
  }
}

/*
 * Construye el perfil usando claves antiguas y nuevas.
 *
 * Esto permite seguir usando:
 *
 * avatarURL
 *
 * pero también enviar:
 *
 * avatarType
 * avatarValue
 * avatarRemoteUrl
 */
function construirPerfil(datos = {}) {
  if (!esObjeto(datos)) {
    return null;
  }

  const jugadorID = texto(
    datos.jugadorID || datos.playerId,
    250
  );

  if (!jugadorID) {
    return null;
  }

  const nombre = texto(
    datos.nombre || jugadorID,
    150
  );

  const equipoReal = texto(
    datos.equipoReal || datos.equipo,
    150
  );

  const equipoVisualRival = texto(
    datos.equipoVisualRival,
    150
  );

  const grupo = texto(
    datos.grupo,
    100
  );

  const banderaDrawable = texto(
    datos.banderaDrawable
      || datos.flagDrawable
      || datos.bandera
      || datos.equipoBandera,
    150
  );

  const balonDrawable = texto(
    datos.balonDrawable
      || datos.ballDrawable
      || datos.balon,
    150
  );

  let avatarType = tipoAvatarSeguro(
    datos.avatarType
  );

  let avatarValue = texto(
    datos.avatarValue || datos.avatarURL,
    2000
  );

  let avatarRemoteUrl = urlRemota(
    datos.avatarRemoteUrl || datos.avatarURL
  );

  /*
   * Compatibilidad con el protocolo anterior.
   *
   * Si solo llega avatarURL:
   * - Una URL HTTP se considera remote_url.
   * - Un nombre de drawable se considera asset.
   */
  if (!avatarType) {
    if (avatarRemoteUrl) {
      avatarType = "remote_url";
      avatarValue = avatarRemoteUrl;
    } else if (avatarValue) {
      avatarType = "asset";
    }
  }

  /*
   * Una URI content:// pertenece únicamente al dispositivo local.
   * Nunca se manda al rival como una imagen utilizable.
   *
   * Si Android ya subió el avatar y mandó avatarRemoteUrl,
   * convertimos el perfil en remote_url.
   */
  if (avatarType === "local_uri") {
    if (avatarRemoteUrl) {
      avatarType = "remote_url";
      avatarValue = avatarRemoteUrl;
    } else {
      /*
       * Conservamos el tipo para diagnóstico, pero no enviamos
       * el content:// como avatarURL del rival.
       */
      avatarValue = "";
    }
  }

  if (avatarType === "remote_url") {
    const urlFinal =
      avatarRemoteUrl || urlRemota(avatarValue);

    avatarRemoteUrl = urlFinal;
    avatarValue = urlFinal;
  }

  /*
   * avatarURL permanece porque las clases actuales lo esperan.
   *
   * Para remote_url contiene la URL.
   * Para asset contiene el nombre del drawable.
   */
  const avatarURL =
    avatarRemoteUrl || avatarValue || "";

  return {
    jugadorID,
    playerId: jugadorID,

    nombre,

    equipoReal,
    equipo: equipoReal,
    equipoVisualRival,
    grupo,

    banderaDrawable,
    flagDrawable: banderaDrawable,

    balonDrawable,
    ballDrawable: balonDrawable,

    avatarURL,
    avatarType,
    avatarValue,
    avatarRemoteUrl,

    platform: texto(datos.platform || "android", 30),
    compatVersion: Number(datos.compatVersion || 1)
  };
}

/*
 * Perfil que se envía dentro de juegoListo.
 *
 * Incluye claves antiguas y nuevas para que GameActivity pueda
 * migrar sin que el matchmaking deje de funcionar.
 */
function perfilParaJuego(perfil) {
  if (!perfil) {
    return {};
  }

  return {
    jugadorID: perfil.jugadorID,
    playerId: perfil.jugadorID,

    nombre: perfil.nombre,

    equipoReal: perfil.equipoReal,
    equipo: perfil.equipoReal,
    equipoVisualRival: perfil.equipoVisualRival,
    grupo: perfil.grupo,

    banderaDrawable: perfil.banderaDrawable,
    flagDrawable: perfil.banderaDrawable,

    balonDrawable: perfil.balonDrawable,
    ballDrawable: perfil.balonDrawable,

    avatarURL: perfil.avatarURL,
    avatarType: perfil.avatarType,
    avatarValue: perfil.avatarValue,
    avatarRemoteUrl: perfil.avatarRemoteUrl,

    platform: perfil.platform,
    compatVersion: perfil.compatVersion
  };
}

function eliminarMesasDelSocket(socketId) {
  for (const jugadorID of Object.keys(mesasDisponibles)) {
    const mesa = mesasDisponibles[jugadorID];

    if (mesa && mesa.socketId === socketId) {
      delete mesasDisponibles[jugadorID];

      console.log(
        `🗑️ Mesa eliminada por desconexión: ${jugadorID}`
      );
    }
  }
}

/* =========================================================
 * RUTAS HTTP
 * ========================================================= */

app.get("/", (_req, res) => {
  res
    .status(200)
    .send("✅ Servidor WebSocket activo");
});

app.get("/health", (_req, res) => {
  res.status(200).json({
    ok: true,
    mesasEsperando: Object.keys(mesasDisponibles).length,
    timestamp: Date.now()
  });
});

/* =========================================================
 * SOCKET.IO
 * ========================================================= */

io.on("connection", socket => {
  console.log("✅ Usuario conectado:", socket.id);

  /*
   * Se conserva para depuración.
   */
  socket.onAny((event, ...args) => {
    console.log(
      `📡 Evento recibido desde ${socket.id}: ${event}`,
      args
    );
  });

  /* ---------------------------------------------------------
   * JUGADAS
   * --------------------------------------------------------- */

  socket.on("jugada", data => {
    if (!esObjeto(data)) {
      console.log("⚠️ Jugada inválida:", data);
      return;
    }

    console.log("🎮 Jugada recibida:", data);

    /*
     * Se conserva broadcast porque cambiarlo por rooms podría
     * romper el funcionamiento anterior.
     */
    socket.broadcast.emit("jugada", data);
  });

  socket.on("ballMove", data => {
    if (!esObjeto(data)) {
      return;
    }

    socket.broadcast.emit("ballMove", data);
  });

  socket.on("patearBalon", data => {
    if (!esObjeto(data)) {
      return;
    }

    socket.broadcast.emit("patearBalon", data);
  });

  /* ---------------------------------------------------------
   * CREAR MESA
   * --------------------------------------------------------- */

  socket.on("crearMesa", data => {
    const perfilDueno = construirPerfil(data);

    if (!perfilDueno) {
      console.log(
        "⚠️ crearMesa rechazado: jugadorID faltante",
        data
      );
      return;
    }

    /*
     * Conservamos las validaciones necesarias del protocolo
     * anterior, pero avatarURL ya no es obligatorio.
     *
     * Un jugador puede no tener avatar personalizado y usar
     * únicamente su bandera.
     */
    if (
      !perfilDueno.nombre
      || !perfilDueno.equipoReal
      || !perfilDueno.equipoVisualRival
      || !perfilDueno.grupo
    ) {
      console.log(
        "⚠️ Datos incompletos para crear mesa:",
        perfilDueno
      );
      return;
    }

    /*
     * Si el mismo jugador crea otra mesa, sustituimos solamente
     * su mesa anterior.
     */
    mesasDisponibles[perfilDueno.jugadorID] = {
      socketId: socket.id,
      perfil: perfilDueno,
      createdAt: Date.now()
    };

    console.log("🧩 Mesa creada");
    console.log("👤 ID:", perfilDueno.jugadorID);
    console.log("📛 Nombre:", perfilDueno.nombre);
    console.log("🖼️ Avatar:", {
      type: perfilDueno.avatarType,
      value: perfilDueno.avatarValue,
      remoteUrl: perfilDueno.avatarRemoteUrl,
      legacyUrl: perfilDueno.avatarURL
    });
    console.log("⚽ Equipo:", perfilDueno.equipoReal);
    console.log("🏴 Bandera:", perfilDueno.banderaDrawable);
    console.log("🧵 Grupo:", perfilDueno.grupo);

    /*
     * MUY IMPORTANTE:
     *
     * Se conserva exactamente el evento y la estructura que
     * disparaban la ventana modal anteriormente.
     *
     * No agregamos rooms ni sustituimos el listener.
     */
    socket.broadcast.emit("mesaDisponible", {
      duenoMesa: perfilDueno.jugadorID
    });

    console.log(
      "📨 mesaDisponible emitido:",
      perfilDueno.jugadorID
    );
  });

  /* ---------------------------------------------------------
   * UNIRSE A MESA
   * --------------------------------------------------------- */

  socket.on("unirseAMesa", data => {
    if (!esObjeto(data)) {
      console.log("⚠️ unirseAMesa recibió datos inválidos");
      return;
    }

    const duenoMesa = texto(
      data.duenoMesa,
      250
    );

    const perfilInvitado = construirPerfil(data);
    const mesa = mesasDisponibles[duenoMesa];

    if (!duenoMesa) {
      console.log(
        "⚠️ unirseAMesa sin duenoMesa:",
        data
      );
      return;
    }

    if (!perfilInvitado) {
      console.log(
        "⚠️ unirseAMesa sin perfil del invitado:",
        data
      );
      return;
    }

    if (!mesa || !mesa.perfil) {
      console.log(
        `❗ Mesa no encontrada para ${duenoMesa}`
      );

      socket.emit("errorMesa", {
        tipo: "MESA_NO_ENCONTRADA",
        duenoMesa
      });

      return;
    }

    if (
      perfilInvitado.jugadorID
        .toLowerCase() === duenoMesa.toLowerCase()
    ) {
      console.log(
        "⚠️ Un jugador intentó unirse a su propia mesa"
      );
      return;
    }

    const socketDueno =
      io.sockets.sockets.get(mesa.socketId);

    if (!socketDueno) {
      console.log(
        `❗ El dueño ${duenoMesa} ya no está conectado`
      );

      delete mesasDisponibles[duenoMesa];

      socket.emit("errorMesa", {
        tipo: "DUENO_DESCONECTADO",
        duenoMesa
      });

      return;
    }

    const perfilDueno = mesa.perfil;

    console.log(
      `🎮 ${perfilInvitado.jugadorID}`
        + ` se unió a la mesa de ${duenoMesa}`
    );

    /*
     * INVITADO:
     * recibe el perfil completo del dueño.
     *
     * Se mantienen rival, nombre, avatarURL, equipo y grupo,
     * que ya usaba tu aplicación.
     *
     * También recibe rivalProfile y las claves nuevas.
     */
    socket.emit("juegoListo", {
      rival: perfilDueno.jugadorID,

      nombre: perfilDueno.nombre,
      avatarURL: perfilDueno.avatarURL,
      equipo: perfilDueno.equipoReal,
      grupo: perfilDueno.grupo,

      avatarType: perfilDueno.avatarType,
      avatarValue: perfilDueno.avatarValue,
      avatarRemoteUrl: perfilDueno.avatarRemoteUrl,

      banderaDrawable: perfilDueno.banderaDrawable,
      flagDrawable: perfilDueno.banderaDrawable,

      balonDrawable: perfilDueno.balonDrawable,
      ballDrawable: perfilDueno.balonDrawable,

      rivalProfile: perfilParaJuego(perfilDueno),
      localProfile: perfilParaJuego(perfilInvitado),

      soyJugador1: false,
      duenoMesa
    });

    /*
     * DUEÑO:
     * antes solo recibía:
     *
     * { rival: jugadorID }
     *
     * Ese era el problema principal. Ahora recibe exactamente
     * los mismos datos completos del invitado.
     */
    socketDueno.emit("juegoListo", {
      rival: perfilInvitado.jugadorID,

      nombre: perfilInvitado.nombre,
      avatarURL: perfilInvitado.avatarURL,
      equipo: perfilInvitado.equipoReal,
      grupo: perfilInvitado.grupo,

      avatarType: perfilInvitado.avatarType,
      avatarValue: perfilInvitado.avatarValue,
      avatarRemoteUrl: perfilInvitado.avatarRemoteUrl,

      banderaDrawable: perfilInvitado.banderaDrawable,
      flagDrawable: perfilInvitado.banderaDrawable,

      balonDrawable: perfilInvitado.balonDrawable,
      ballDrawable: perfilInvitado.balonDrawable,

      rivalProfile: perfilParaJuego(perfilInvitado),
      localProfile: perfilParaJuego(perfilDueno),

      soyJugador1: true,
      duenoMesa
    });

    /*
     * La mesa se elimina únicamente después de enviar
     * juegoListo a ambos.
     */
    delete mesasDisponibles[duenoMesa];

    console.log(
      "✅ juegoListo enviado a ambos jugadores",
      {
        dueno: perfilDueno.jugadorID,
        invitado: perfilInvitado.jugadorID,
        avatarDueno: perfilDueno.avatarURL,
        avatarInvitado: perfilInvitado.avatarURL
      }
    );
  });

  /* ---------------------------------------------------------
   * EVENTO GENÉRICO
   * --------------------------------------------------------- */

  socket.on("evento", data => {
    if (!esObjeto(data)) {
      console.log("⚠️ Evento inválido:", data);
      return;
    }

    socket.broadcast.emit("evento", data);
  });

  /* ---------------------------------------------------------
   * DESCONEXIÓN
   * --------------------------------------------------------- */

  socket.on("disconnect", reason => {
    console.log(
      "❌ Usuario desconectado:",
      socket.id,
      reason
    );

    eliminarMesasDelSocket(socket.id);
  });
});

/* =========================================================
 * INICIO
 * ========================================================= */

server.listen(PORT, "0.0.0.0", () => {
  console.log(
    `🚀 Servidor WebSocket corriendo en puerto ${PORT}`
  );
});
