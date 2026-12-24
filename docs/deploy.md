# Deploy su office.inkarma.it

- **Server**: un server Debian con CloudPanel (il suo indirizzo non è nel repository). Sito Node.js `office.inkarma.it`, porta app **3047**.
- **Accesso**: `ssh office-inkarma`. L'alias sta in `~/.ssh/config` di chi fa il deploy, con indirizzo, utente e chiave (niente di tutto ciò è nel repository). Niente root per il lavoro normale.
- **App**: la cartella del sito, `htdocs/office.inkarma.it` nella home dell'utente del sito. Database: `data/office3d.sqlite`, accanto alla cartella `htdocs`.
- **Segreti**: `.env` nella cartella dell'app (permessi 600). Il deploy non lo tocca mai.
- **Processo**: pm2 dell'utente del sito (`pm2 status`, `pm2 logs office3d`), ripartenza al boot via `@reboot pm2 resurrect` nel crontab.
- **nginx**: vhost di CloudPanel, già con `Upgrade`/`Connection` per i WebSocket e timeout 900 s; il server manda un ping ogni 30 s. Deve passare `X-Real-IP $remote_addr`: i limiti per indirizzo si basano su quello. Con `real_ip`, mettere in `set_real_ip_from` solo gli indirizzi dei proxy fidati, mai `0.0.0.0/0`: altrimenti chi visita può dichiarare un indirizzo qualsiasi.
- **TLS**: Let's Encrypt da CloudPanel, rinnovo automatico.
- **DNS**: Cloudflare, record diretto al server. Il proxy Cloudflare si può accendere: supporta i WebSocket. In quel caso nginx deve leggere l'indirizzo vero da `CF-Connecting-IP`, solo dagli indirizzi di Cloudflare.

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
node scripts/sessions.mjs create "<progetto>" <email> "<descrizione>" [--no-mail] [--meeting]   # --meeting avvia la riunione con il modello (ha un costo)
```

## Copie del database

Il server fa da solo una copia al giorno, in `backups/` accanto al database, e tiene le ultime 14 (`BACKUP_KEEP` in `.env`).
Le copie contengono i dati dei clienti: stanno sullo stesso disco e le legge solo l'utente del sito.
Se si perde il server si perdono anche loro: conviene portarne una fuori ogni giorno, in un posto protetto.

Per tornare a una copia, dalla cartella del database:

```bash
pm2 stop office3d
mkdir prima && mv office3d.sqlite* prima/              # si mette da parte tutto, anche i file -wal e -shm
cp backups/office3d-AAAA-MM-GG.sqlite office3d.sqlite
pm2 start office3d
```

## Email

Finché `SMTP_HOST` è vuoto in `.env`, il link appare solo a schermo nella chat. Per attivare le email: compilare
`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` (e `ADMIN_EMAIL` per ricevere una copia di ogni nuovo cliente),
poi `pm2 reload office3d --update-env`.

## Pagamenti con Stripe

Finché le chiavi di Stripe mancano, il cliente legge che lo ricontattiamo e l'amministratore segna i pagamenti a mano.
Per attivare i pagamenti online:

1. Nella dashboard di Stripe, in **Sviluppatori → Chiavi API**, copiare la chiave segreta (`sk_live_…`, oppure `sk_test_…` per le prove).
2. In **Sviluppatori → Webhook**, aggiungere un endpoint con l'indirizzo `https://office.inkarma.it/api/stripe/webhook`
   e accendere solo questi due eventi: `checkout.session.completed` e `checkout.session.async_payment_succeeded`.
3. Copiare il segreto di firma dell'endpoint (`whsec_…`).
4. In `.env` compilare `STRIPE_SECRET_KEY` e `STRIPE_WEBHOOK_SECRET`, poi `pm2 reload office3d --update-env`.
5. Nella pagina `/admin`, in **Impostazioni**, controllare che Stripe risulti attivo.

Servono tutte e due le chiavi: senza il segreto del webhook il server non saprebbe mai che il cliente ha pagato.
Le chiavi stanno solo in `.env`: mai nel repository, nei test o nei log.
