# Deploy su office.inkarma.it

- **Server**: cloud.inkarma.it (CloudPanel 2.5, Debian 12). Sito Node.js `office.inkarma.it`, utente `office`, porta app **3047**.
- **Accesso**: `ssh office-inkarma` (chiave `~/.ssh/office_inkarma`, alias in `~/.ssh/config`). Niente root per il lavoro normale.
- **App**: `/home/office/htdocs/office.inkarma.it`. Database: `/home/office/data/office3d.sqlite`.
- **Segreti**: `/home/office/htdocs/office.inkarma.it/.env` (permessi 600). Il deploy non lo tocca mai.
- **Processo**: pm2 dell'utente `office` (`pm2 status`, `pm2 logs office3d`), ripartenza al boot via `@reboot pm2 resurrect` nel crontab.
- **nginx**: vhost di CloudPanel, già con `Upgrade`/`Connection` per i WebSocket e timeout 900 s; il server manda un ping ogni 30 s.
- **TLS**: Let's Encrypt da CloudPanel (`clpctl lets-encrypt:install:certificate --domainName=office.inkarma.it`, da root), rinnovo automatico.
- **DNS**: Cloudflare, record diretto al server. Il proxy Cloudflare si può accendere: supporta i WebSocket.

## Aggiornare

```bash
bash scripts/deploy.sh      # copia, npm ci --omit=dev, pm2 reload, controllo /healthz
```

## Gestire gli uffici dal server

```bash
ssh office-inkarma
cd htdocs/office.inkarma.it && source ~/.nvm/nvm.sh
node scripts/sessions.mjs list
node scripts/sessions.mjs orch-token <id>     # token per T3 Code
node scripts/sessions.mjs new-link <id>       # nuovo link per il cliente (il vecchio smette di funzionare)
```

## Email

Finché `SMTP_HOST` è vuoto in `.env`, il link appare solo a schermo nella chat. Per attivare le email: compilare
`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` (e `ADMIN_EMAIL` per ricevere una copia di ogni nuovo cliente),
poi `pm2 reload office3d --update-env`.
