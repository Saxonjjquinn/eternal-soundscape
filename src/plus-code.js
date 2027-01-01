// Tester unlock for Little HumBub’s Plus (no payments yet). Plus stays locked
// unless someone enters the code Saxon hands out. Only a salted scrypt hash of
// the code is kept here; set PLUS_CODE on the server to use a different code.
const crypto = require('crypto');

const SALT = '324c004590e4d73fda014aba5155480a';
const HASH = '4d01ad4f7f36167c3e071fc3f2358bd0b3dc3eb15b9ec38a25e6472ee1d0fdb5';

// accept "echo n3n7 cn7y", "ECHON3N7CN7Y" and so on
const normalise = (code) => {
  const s = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s.length === 12 ? `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}` : s;
};
const ok = new Set(); // codes already checked, so scrypt runs once per code
function plusCodeOk(code) {
  const c = normalise(code);
  if (!c || c.length > 40) return false;
  if (ok.has(c)) return true;
  const good = process.env.PLUS_CODE
    ? normalise(process.env.PLUS_CODE) === c
    : crypto.timingSafeEqual(crypto.scryptSync(c, SALT, 32), Buffer.from(HASH, 'hex'));
  if (good) ok.add(c);
  return good;
}
module.exports = { plusCodeOk, normalise };
