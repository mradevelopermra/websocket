"use strict";

/**
 * Reglas de la tanda de penales. El asiento 1 tira en turnos impares
 * y el asiento 2 en turnos pares (igual que la app actual).
 *
 * decideWinner devuelve 1 o 2 si el partido ya está decidido, o 0 si sigue.
 */
function shooterSeatForTurn(turnId) {
  return turnId % 2 === 1 ? 1 : 2;
}

function decideWinner(score, shots, penalties) {
  const s1 = score[1];
  const s2 = score[2];
  const t1 = shots[1];
  const t2 = shots[2];

  // Tanda regular (incluye el momento en que ambos completan sus tiros).
  if (t1 <= penalties && t2 <= penalties) {
    const left1 = penalties - t1;
    const left2 = penalties - t2;
    if (s1 > s2 + left2) return 1;
    if (s2 > s1 + left1) return 2;
    if (t1 === penalties && t2 === penalties && s1 !== s2) return s1 > s2 ? 1 : 2;
    return 0;
  }

  // Muerte súbita: se decide solo cuando ambos tiraron la misma cantidad.
  if (t1 === t2 && s1 !== s2) return s1 > s2 ? 1 : 2;
  return 0;
}

function isSuddenDeath(shots, penalties) {
  return shots[1] >= penalties && shots[2] >= penalties;
}

const OUTCOMES = new Set([
  "GOAL",
  "POST_GOAL",
  "CROSSBAR_GOAL",
  "SAVE",
  "BLOCK",
  "MISS",
  "POST_OUT",
  "TIMEOUT"
]);

const GOAL_OUTCOMES = new Set(["GOAL", "POST_GOAL", "CROSSBAR_GOAL"]);

module.exports = {
  shooterSeatForTurn,
  decideWinner,
  isSuddenDeath,
  OUTCOMES,
  GOAL_OUTCOMES
};
