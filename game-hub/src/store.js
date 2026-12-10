// Tiny crash-safe snapshot in the Altare data folder: rooms in play + unsent reports.
const fs = require('fs');
const path = require('path');
class Store {
  constructor(dir) { this.dir = dir; this.file = path.join(dir, 'hub-state.json'); fs.mkdirSync(dir, { recursive: true }); }
  load() { try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return null; } }
  save(obj) {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj));
    fs.renameSync(tmp, this.file);
  }
}
module.exports = { Store };
