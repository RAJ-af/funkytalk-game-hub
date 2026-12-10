// Single place for randomness so tests can inject fixed dice.
const crypto = require('crypto');
module.exports = { int: (lo, hi) => crypto.randomInt(lo, hi) }; // hi is exclusive
