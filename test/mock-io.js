"use strict";

/**
 * Socket.IO en memoria para pruebas. Implementa solo lo que usa el servidor:
 * on/emit, acks, rooms, to(), broadcast, volatile, use(), disconnect.
 * Todo se entrega de forma asíncrona (como en la red) y clonado (como JSON).
 */

let nextId = 1;
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

class Broadcast {
  constructor(io, rooms, exceptId, all) {
    this.io = io;
    this.rooms = rooms;
    this.exceptId = exceptId;
    this.all = all;
  }
  to(room) {
    this.rooms.push(room);
    return this;
  }
  get volatile() {
    return this;
  }
  emit(event, payload) {
    const targets = new Set();
    if (this.all) {
      for (const id of this.io.sockets.sockets.keys()) targets.add(id);
    } else {
      for (const r of this.rooms) {
        for (const id of this.io.rooms.get(r) || []) targets.add(id);
      }
    }
    if (this.exceptId) targets.delete(this.exceptId);
    for (const id of targets) {
      const s = this.io.sockets.sockets.get(id);
      if (s) s._deliver(event, payload);
    }
  }
}

class ServerSocket {
  constructor(io, auth) {
    this.io = io;
    this.id = "s" + nextId++;
    this.data = {};
    this.handshake = { auth: auth || {} };
    this.rooms = new Set();
    this.handlers = {};
    this.middlewares = [];
    this.connected = true;
  }
  on(event, fn) {
    this.handlers[event] = fn;
  }
  use(fn) {
    this.middlewares.push(fn);
  }
  emit(event, payload) {
    this._deliver(event, payload);
  }
  join(room) {
    this.rooms.add(room);
    if (!this.io.rooms.has(room)) this.io.rooms.set(room, new Set());
    this.io.rooms.get(room).add(this.id);
  }
  leave(room) {
    this.rooms.delete(room);
    const set = this.io.rooms.get(room);
    if (set) set.delete(this.id);
  }
  to(room) {
    return new Broadcast(this.io, [room], this.id, false);
  }
  get broadcast() {
    return new Broadcast(this.io, [], this.id, true);
  }
  disconnect() {
    if (!this.connected) return;
    this.connected = false;
    for (const r of [...this.rooms]) this.leave(r);
    this.io.sockets.sockets.delete(this.id);
    if (this.client) this.client.connected = false;
    if (this.handlers.disconnect) this.handlers.disconnect("server namespace disconnect");
  }
  _deliver(event, payload) {
    const data = clone(payload);
    setImmediate(() => this.client && this.client._receive(event, data));
  }
  _incoming(event, payload, cb) {
    const data = clone(payload);
    setImmediate(() => {
      if (!this.connected) return;
      const packet = [event, data];
      let i = 0;
      const next = () => {
        if (i < this.middlewares.length) {
          const mw = this.middlewares[i++];
          mw(packet, next);
          return;
        }
        const h = this.handlers[event];
        if (!h) return;
        const ack = typeof cb === "function" ? (r) => setImmediate(() => cb(clone(r))) : undefined;
        h(data, ack);
      };
      next();
    });
  }
}

class Client {
  constructor(serverSocket) {
    this.s = serverSocket;
    this.listeners = {};
    this.log = [];
    this.connected = true;
  }
  get id() {
    return this.s.id;
  }
  on(event, fn) {
    (this.listeners[event] = this.listeners[event] || []).push(fn);
  }
  emit(event, payload, cb) {
    if (!this.connected) return;
    this.s._incoming(event, payload, cb);
  }
  request(event, payload) {
    return new Promise((resolve) => this.emit(event, payload, resolve));
  }
  close() {
    this.s.disconnect();
  }
  count(event) {
    return this.log.filter(([e]) => e === event).length;
  }
  _receive(event, payload) {
    if (!this.connected) return;
    this.log.push([event, payload]);
    for (const fn of this.listeners[event] || []) fn(payload);
  }
}

class MockIO {
  constructor() {
    this.sockets = { sockets: new Map() };
    this.rooms = new Map();
    this.handlers = {};
  }
  on(event, fn) {
    this.handlers[event] = fn;
  }
  to(room) {
    return new Broadcast(this, [room], null, false);
  }
  connect(auth) {
    const s = new ServerSocket(this, auth);
    const c = new Client(s);
    s.client = c;
    this.sockets.sockets.set(s.id, s);
    s.join(s.id);
    this.handlers.connection(s);
    return c;
  }
}

module.exports = { MockIO };
