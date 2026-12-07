"use strict";

const { createLegacy } = require("./legacy");
const { createV4 } = require("./v4");

/**
 * Conecta ambos protocolos a una instancia de Socket.IO.
 * Los clientes que se conectan con auth.protocol >= 4 usan el protocolo v4;
 * el resto (apps ya publicadas) usa el protocolo v3 sin cambios.
 */
function attach(io, options = {}) {
  const log = options.log || ((msg) => console.log(new Date().toISOString(), msg));
  const legacy = createLegacy(io, log);
  const v4 = createV4(io, log, options.v4 || {});

  io.on("connection", (socket) => {
    if (v4.acceptsSocket(socket)) {
      v4.onConnection(socket);
    } else {
      legacy.onConnection(socket);
    }
  });

  return {
    stats: () => ({
      sockets: io.sockets.sockets.size,
      v3: legacy.stats(),
      v4: v4.stats()
    }),
    v4,
    legacy
  };
}

module.exports = { attach };
