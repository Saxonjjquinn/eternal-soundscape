// Folders: a maker groups their soundscapes ("Grandparents") and sends one link
// that plays them like an album. Kept in folders.json on the app's own disk.
// Each recording gets its own random key inside a folder, so the album page never
// reveals a recording's own share link, and taking it out really stops access.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_FOLDERS = 50, MAX_ITEMS = 200, MAX_NAME = 60;

module.exports = function folders(DATA) {
  const FILE = path.join(DATA, 'folders.json');
  let db = {};
  if (fs.existsSync(FILE)) db = JSON.parse(fs.readFileSync(FILE, 'utf8')); // a damaged file should stop startup, not be overwritten
  const persist = () => { const tmp = `${FILE}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(db, null, 1)); fs.renameSync(tmp, FILE); };
  const rand = (n) => crypto.randomBytes(n).toString('base64url');
  const fail = (msg) => { throw Object.assign(new Error(msg), { friendly: true }); };
  const cleanName = (n) => String(n || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) || fail('Give the folder a name, like "Grandparents".');

  const get = (id) => (Object.hasOwn(db, String(id)) ? db[id] : null);
  const ownedBy = (userId) => Object.values(db).filter((f) => f.owner === userId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  function create(userId, name) {
    if (ownedBy(userId).length >= MAX_FOLDERS) fail(`You can have up to ${MAX_FOLDERS} folders.`);
    const f = { id: rand(15), owner: userId, name: cleanName(name), items: [], createdAt: new Date().toISOString() };
    db[f.id] = f;
    persist();
    return f;
  }
  function rename(f, name) { f.name = cleanName(name); persist(); }
  function add(f, soundscapeId) {
    if (f.items.some((i) => i.id === soundscapeId)) return;
    if (f.items.length >= MAX_ITEMS) fail(`A folder can hold up to ${MAX_ITEMS} recordings.`);
    f.items.push({ id: soundscapeId, key: rand(9) });
    persist();
  }
  function take(f, soundscapeId) { f.items = f.items.filter((i) => i.id !== soundscapeId); persist(); }
  // swap with the nearest earlier recording that still exists
  function moveUp(f, soundscapeId, exists) {
    const at = f.items.findIndex((i) => i.id === soundscapeId);
    let to = at - 1;
    while (to >= 0 && !exists(f.items[to].id)) to--;
    if (at < 0 || to < 0) return;
    [f.items[at], f.items[to]] = [f.items[to], f.items[at]];
    persist();
  }
  function remove(f) { delete db[f.id]; persist(); }
  function removeAllOf(userId) { ownedBy(userId).forEach((f) => delete db[f.id]); persist(); }

  return { get, ownedBy, create, rename, add, take, moveUp, remove, removeAllOf };
};
