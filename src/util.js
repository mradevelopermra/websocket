"use strict";

const crypto = require("crypto");

function str(value, max = 80) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function drawable(value) {
  const v = str(value, 80);
  return /^[A-Za-z0-9_]*$/.test(v) ? v : "";
}

function playerIdOf(value) {
  const v = str(value, 64);
  return /^[A-Za-z0-9_-]{8,64}$/.test(v) ? v : "";
}

function int(value, fallback = 0) {
  const n = Number(value);
  return Number.isInteger(n) ? n : fallback;
}

function newId(bytes = 12) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function jsonSize(obj) {
  try {
    return Buffer.byteLength(JSON.stringify(obj));
  } catch (e) {
    return Infinity;
  }
}

/** Devuelve el objeto solo si es un objeto plano y no excede maxBytes. */
function boundedObject(obj, maxBytes) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  return jsonSize(obj) <= maxBytes ? obj : null;
}

function reply(cb, payload) {
  if (typeof cb === "function") {
    try {
      cb(payload);
    } catch (e) {
      /* el cliente cerró el ack */
    }
  }
}

/** Limitador simple por socket y por canal: máximo `limit` eventos por segundo. */
function allowRate(socket, limit, channel = "default") {
  const now = Date.now();
  const buckets = socket.data.rate || (socket.data.rate = {});
  const bucket = buckets[channel] || (buckets[channel] = { start: now, count: 0 });
  if (now - bucket.start >= 1000) {
    bucket.start = now;
    bucket.count = 0;
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

module.exports = {
  str,
  drawable,
  playerIdOf,
  int,
  newId,
  jsonSize,
  boundedObject,
  reply,
  allowRate
};
