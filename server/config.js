// Settings come from the environment, or from a .env file next to package.json (never committed).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadEnvFile(file = path.join(ROOT, '.env')) {
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2]; if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

export function config(env = process.env) {
  const num = (k, d) => Number.isFinite(Number(env[k])) && env[k] !== '' && env[k] !== undefined ? Number(env[k]) : d;
  const publicUrl = (env.PUBLIC_URL || `http://127.0.0.1:${num('PORT', 3047)}`).replace(/\/$/, '');
  return {
    port: num('PORT', 3047),
    host: env.HOST || '127.0.0.1',
    publicUrl,
    // Host names the office answers to. Behind nginx this is the public domain; locally, 127.0.0.1/localhost.
    allowedHosts: [new URL(publicUrl).host, ...(env.ALLOWED_HOSTS || '').split(',')].map(h => h.trim().toLowerCase()).filter(Boolean),
    dbFile: env.DB_FILE || path.join(ROOT, 'data', 'office3d.sqlite'),
    adminToken: env.ADMIN_TOKEN || '',
    catalogDemoSeed: env.CATALOG_DEMO_SEED === '1',   // fills an empty catalogue with the demo listing
    trustProxy: env.TRUST_PROXY !== '0',
    openrouter: {
      key: env.OPENROUTER_API_KEY || '',
      model: env.OPENROUTER_MODEL || 'anthropic/claude-sonnet-5.5',
      url: env.OPENROUTER_URL || 'https://openrouter.ai/api/v1/chat/completions',
      maxTokens: num('OPENROUTER_MAX_TOKENS', 700),
    },
    smtp: {
      host: env.SMTP_HOST || '', port: num('SMTP_PORT', 587), secure: env.SMTP_SECURE === '1' || num('SMTP_PORT', 587) === 465,
      user: env.SMTP_USER || '', pass: env.SMTP_PASS || '', from: env.MAIL_FROM || 'Office3D <office@inkarma.it>',
    },
    adminEmail: env.ADMIN_EMAIL || '',
    limits: {
      chatsPerIpPerDay: num('LIMIT_CHATS_PER_IP_DAY', 12),
      turnsPerChat: num('LIMIT_TURNS_PER_CHAT', 30),
      turnsPerDay: num('LIMIT_TURNS_PER_DAY', 1500),
      messageChars: num('LIMIT_MESSAGE_CHARS', 2000),
    },
  };
}
