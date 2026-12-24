import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, expect, startServer } from './office.mjs';

test('the test server takes another port when its own was taken in the meantime', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'office3d-port-')), taken = net.createServer();
  await new Promise(r => taken.listen(0, '127.0.0.1', r));
  const busy = taken.address().port, free = await new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
  const ports = [busy, free], env = { DB_FILE: path.join(root, 'db.sqlite'), SMTP_HOST: '' };
  const server = await startServer(root, env, async () => ports.shift());
  expect(server.url).toBe(`http://127.0.0.1:${free}`);
  expect((await fetch(server.url + '/api/team')).status).toBe(200);
  const exited = new Promise(r => server.child.once('exit', r)); server.child.kill(); await exited;
  // Any other reason to stop is an error at once, with what the server said.
  await expect(startServer(root, { ...env, DB_FILE: root }, async () => free)).rejects.toThrow(/stopped at start/);
  taken.close(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
