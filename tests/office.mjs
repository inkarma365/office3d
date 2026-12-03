import { test as base, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../server/main.js', import.meta.url));
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

// A fake OpenRouter: each chat call gets the next queued model message ({ content } or { tool_calls }).
async function fakeModel() {
  const queue = [], calls = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      // The admin page lists the models with a GET and no body: answer it, and do not count it as a chat call.
      if (req.method !== 'POST' || !body.trim()) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ data: [{ id: 'openai/gpt-test', name: 'GPT Test' }] }));
      }
      calls.push(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: queue.shift() || { content: 'Certo! Dimmi di più.' } }] }));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}/chat`, queue, calls, close: () => srv.close() };
}

// An Office3D server of its own per test: its own database, a fake model, no SMTP.
export const test = base.extend({
  office: async ({}, use) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'office3d-e2e-')), port = await freePort(), model = await fakeModel();
    const url = `http://127.0.0.1:${port}`, admin = 'e2e-admin';
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVER], { cwd: root, env: { ...process.env, PORT: String(port), PUBLIC_URL: url,
      DB_FILE: path.join(root, 'db.sqlite'), OPENROUTER_API_KEY: 'test', OPENROUTER_URL: model.url, ADMIN_TOKEN: admin, SMTP_HOST: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = ''; child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
    await expect.poll(() => log, { timeout: 15_000 }).toContain('in ascolto');
    const api = async (method, p, body, headers = {}) => {
      const r = await fetch(url + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    // A client office opened by hand, with its link and the orchestrator's token.
    const newOffice = async (progetto = 'Sito Bianchi') => (await api('POST', '/api/admin/sessions',
      { mail: false, brief: { nome: 'Marco', email: 'marco@example.com', progetto, descrizione: 'Un e-commerce per vendere panettoni online' } }, { Authorization: 'Bearer ' + admin })).body;
    const hook = async (office, event) => { const r = await api('POST', `/api/s/${office.id}/hook`, event, { 'X-Office-Token': office.orchestratorToken }); expect(r.status).toBe(200); };
    await use({ url, model, api, newOffice, hook, log: () => log });
    const exited = new Promise(r => child.once('exit', r)); child.kill(); await exited; model.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });   // Windows holds the database a moment longer
  },
  // Fail the test on any uncaught page error.
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await use(page);
    expect(errors, 'uncaught page errors').toEqual([]);
  },
});
export { expect };

/** Names of the robots in the office right now. */
export const robotNames = page => page.evaluate(() => (window.agentOffice?.agents || []).filter(a => a.kind === 'main' && !a.gone).map(a => a.name).sort());
