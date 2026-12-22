'use strict';
// Einfache Sperre nach zu vielen Fehlversuchen je Adresse.
class RateLimiter {
  constructor(max, windowMs) {
    this.max = max;
    this.windowMs = windowMs;
    this.hits = new Map();
    setInterval(() => this.sweep(), windowMs).unref();
  }

  hit(key) {
    const now = Date.now();
    const entry = this.hits.get(key);
    if (!entry || now - entry.first > this.windowMs) this.hits.set(key, { first: now, count: 1 });
    else entry.count += 1;
  }

  blocked(key) {
    const entry = this.hits.get(key);
    return !!entry && Date.now() - entry.first <= this.windowMs && entry.count >= this.max;
  }

  sweep() {
    const now = Date.now();
    for (const [key, entry] of this.hits) if (now - entry.first > this.windowMs) this.hits.delete(key);
  }
}

module.exports = { RateLimiter };
