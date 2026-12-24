// One copy of the database a day, in `backups/` next to it. The copies are on the same disk: they help against a wrong
// change or a broken file, not against a lost server (docs/deploy.md tells how to keep one elsewhere).
import fs from 'node:fs';
import path from 'node:path';

const NAME = /^office3d-\d{4}-\d{2}-\d{2}\.sqlite$/;

export function createBackup(raw, { dbFile, keep = 14, now = () => Date.now(), log = console }) {
  const dir = path.join(path.dirname(dbFile), 'backups');
  // Makes today's copy if it is missing. Returns its path, or null when there is nothing to do or it did not work.
  function run() {
    if (dbFile === ':memory:' || keep < 1) return null;
    const file = path.join(dir, `office3d-${new Date(now()).toISOString().slice(0, 10)}.sqlite`), part = file + '.part';
    try {
      if (fs.existsSync(file)) return null;
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.rmSync(part, { force: true });                              // left by a copy that a restart cut short
      fs.closeSync(fs.openSync(part, 'wx', 0o600));                  // it holds the clients' data: only our user may read it
      raw.prepare('VACUUM INTO ?').run(part);                        // a whole copy, also while the office works (WAL included)
      fs.renameSync(part, file);                                     // the final name appears only when the copy is complete
      for (const old of fs.readdirSync(dir).filter(f => NAME.test(f)).sort().slice(0, -keep)) fs.rmSync(path.join(dir, old));
      log.log('[backup] copia del database fatta.');
      return file;
    } catch (err) { log.error('[backup] copia non riuscita:', err.message); return null; }   // the office goes on; the next hour tries again
  }
  return { run, dir };
}
