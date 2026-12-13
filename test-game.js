'use strict';
// Simula 300 partidas completas con jugadores automáticos para comprobar que el motor nunca se atasca.
const { Game } = require('./game');
let hands = 0, errors = 0;
for (let n = 0; n < 300; n++) {
  const g = new Game(); let guard = 0;
  while (!g.over && guard++ < 5000) {
    if (g.done) { g.deal(); continue; }
    const s = g.turn;
    if (!g.playable(s).length) { if (g.pass(s)) errors++; }
    else { const m = g.botMove(s); if (g.play(s, m.i, m.side)) errors++; }
    if (g.done) hands++;
  }
  if (!g.over || Math.max(...g.score) < 100) errors++;
}
console.log({ partidas: 300, manos: hands, errores: errors });
process.exit(errors ? 1 : 0);
