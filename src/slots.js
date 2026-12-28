'use strict';
// Combien de réponses avancent en même temps. Les suivantes attendent leur tour, dans l'ordre.
const { ProviderError } = require('./providers');

class Slots {
  constructor(max = 3) {
    this.free = Array.from({ length: max }, (_, n) => n);
    this.waiting = [];
  }
  get full() { return !this.free.length; }
  // Rend le numéro de la place obtenue ; « Arrêter » fait quitter l'attente.
  take(signal) {
    if (this.free.length) return Promise.resolve(this.free.shift());
    return new Promise((resolve, reject) => {
      const next = { resolve: (n) => { signal.removeEventListener('abort', leave); resolve(n); } };
      const leave = () => {
        this.waiting = this.waiting.filter((w) => w !== next);
        reject(new ProviderError('cancel', 'Arrêté'));
      };
      this.waiting.push(next);
      signal.addEventListener('abort', leave, { once: true });
    });
  }
  give(n) {
    const next = this.waiting.shift();
    if (next) next.resolve(n);
    else this.free = [...this.free, n].sort((a, b) => a - b);
  }
}

module.exports = { Slots };
