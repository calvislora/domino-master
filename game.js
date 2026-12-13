'use strict';
// Motor de dominó 2 contra 2 (doble seis). Asientos 0..3: equipos {0,2} y {1,3}. Gana el primer equipo en llegar a 100.
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

class Game {
  constructor() { this.score = [0, 0]; this.starter = null; this.over = false; this.winner = null; this.deal(); }

  deal() {
    const d = [];
    for (let i = 0; i <= 6; i++) for (let j = i; j <= 6; j++) d.push([i, j]);
    shuffle(d);
    this.hands = [0, 1, 2, 3].map(s => d.slice(s * 7, s * 7 + 7));
    this.board = []; this.nl = 0; this.L = null; this.R = null; this.passes = 0;
    this.done = false; this.result = null; this.last = null;
    this.firstHand = this.starter === null;
    if (this.firstHand) this.starter = this.hands.findIndex(h => h.some(t => t[0] === 6 && t[1] === 6));
    this.turn = this.starter;
  }

  fits(t, side) { const v = side === 'L' ? this.L : this.R; return t[0] === v || t[1] === v; }

  playable(s) {
    const h = this.hands[s], idx = h.map((t, i) => i);
    if (!this.board.length) return this.firstHand ? idx.filter(i => h[i][0] === 6 && h[i][1] === 6) : idx;
    return idx.filter(i => this.fits(h[i], 'L') || this.fits(h[i], 'R'));
  }

  // Devuelve null si todo salió bien, o un texto con el error.
  play(s, i, side) {
    if (this.done || this.over || s !== this.turn) return 'No es tu turno';
    if (!this.playable(s).includes(i)) return 'Ficha no válida';
    const t = this.hands[s][i];
    if (!this.board.length) { this.board = [[t[0], t[1], s]]; this.L = t[0]; this.R = t[1]; this.nl = 0; }
    else {
      if (side !== 'L' && side !== 'R') side = this.fits(t, 'R') ? 'R' : 'L';
      if (!this.fits(t, side)) return 'No encaja de ese lado';
      if (side === 'L') { const o = t[1] === this.L ? t[0] : t[1]; this.board.unshift([o, this.L, s]); this.L = o; this.nl++; }
      else { const o = t[0] === this.R ? t[1] : t[0]; this.board.push([this.R, o, s]); this.R = o; }
    }
    this.hands[s].splice(i, 1); this.passes = 0; this.last = { seat: s, tile: t };
    if (!this.hands[s].length) { this.end(s, false); return null; }
    this.turn = (s + 1) % 4; return null;
  }

  pass(s) {
    if (this.done || this.over || s !== this.turn || this.playable(s).length) return 'No puedes pasar';
    this.passes++; this.last = { seat: s, pass: true };
    if (this.passes >= 4) { this.end(s, true); return null; }
    this.turn = (s + 1) % 4; return null;
  }

  pips(s) { return this.hands[s].reduce((a, t) => a + t[0] + t[1], 0); }

  end(s, blocked) {
    const t0 = this.pips(0) + this.pips(2), t1 = this.pips(1) + this.pips(3);
    const w = blocked ? (t0 < t1 ? 0 : t1 < t0 ? 1 : -1) : s % 2;
    this.done = true; this.result = { winner: w, points: w < 0 ? 0 : t0 + t1, blocked };
    if (w >= 0) { this.score[w] += t0 + t1; this.starter = s; }
    if (this.score[0] >= 100 || this.score[1] >= 100) { this.over = true; this.winner = this.score[0] >= this.score[1] ? 0 : 1; }
  }

  botMove(s) {
    const h = this.hands[s];
    const pl = this.playable(s).sort((a, b) => (h[b][0] + h[b][1]) - (h[a][0] + h[a][1]));
    const i = pl[0], t = h[i];
    return { i, side: !this.board.length ? 'R' : this.fits(t, 'R') ? 'R' : 'L' };
  }

  // Lo que ve el jugador sentado en el asiento s (las fichas de los demás solo se ven al terminar la mano).
  view(s) {
    return {
      mySeat: s, hand: this.hands[s], board: this.board, nl: this.nl, L: this.L, R: this.R, turn: this.turn,
      score: this.score, done: this.done, over: this.over, winner: this.winner, result: this.result, last: this.last,
      playable: this.turn === s && !this.done ? this.playable(s) : [],
      counts: this.hands.map(h => h.length),
      hands: this.done ? this.hands : null,
      pips: this.done ? [0, 1, 2, 3].map(x => this.pips(x)) : null
    };
  }
}
module.exports = { Game };
