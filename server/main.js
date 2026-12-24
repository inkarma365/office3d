#!/usr/bin/env node
// Starts Office3D: `npm start`. Settings: see .env.example.
import { loadEnvFile, config } from './config.js';
import { openDb } from './db.js';
import { loadTeam } from './tenants.js';
import { createMailer } from './mailer.js';
import { createApp } from './server.js';
import { seedDemo } from './catalog.js';
import { createBackup } from './backup.js';

loadEnvFile();
const cfg = config();
const db = openDb(cfg.dbFile);
if (seedDemo(db.raw, cfg.catalogDemoSeed)) console.log('[office] catalogo demo creato (CATALOG_DEMO_SEED=1).');
const backup = createBackup(db.raw, { dbFile: cfg.dbFile, keep: cfg.backupKeep });
const app = createApp({ cfg, db, team: loadTeam(), mailer: createMailer(cfg.smtp) });

app.server.on('error', err => { console.error(err.code === 'EADDRINUSE' ? `La porta ${cfg.port} è già in uso.` : err); process.exit(1); });
app.server.listen(cfg.port, cfg.host, () => {
  console.log(`Office3D in ascolto su http://${cfg.host}:${cfg.port} (pubblico: ${cfg.publicUrl})`);
  if (!cfg.openrouter.key) console.warn('[office] OPENROUTER_API_KEY mancante: la chat di Nina non risponde.');
  if (!cfg.smtp.host) console.warn('[office] SMTP non configurato: i link non partono via email (restano a schermo).');
  backup.run(); setInterval(backup.run, 3_600_000).unref();         // hourly look, one copy a day
  app.pipeline.resume();                                           // meetings and work a restart cut short go on
});
const stop = () => { app.close().finally(() => { db.close(); process.exit(0); }); setTimeout(() => process.exit(0), 3000).unref(); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
