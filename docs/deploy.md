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

## Messaggi ai clienti e WhatsApp

Ogni avviso a un cliente viene prima salvato nel database e poi spedito. Se la posta o WhatsApp non rispondono, il server
riprova da solo per circa due giorni. Se il server si ferma proprio mentre spedisce, non sa se il messaggio è partito: allora
**non lo ripete** e lo conta tra i «Messaggi ai clienti non partiti», in `/admin` → **Impostazioni**. Nei log c'è il numero del messaggio.

Le email partono sempre. WhatsApp parte solo se è configurato, se il cliente ha lasciato il numero con il suo consenso e se non ha
scritto STOP. Finché manca anche uno solo dei quattro valori qui sotto, WhatsApp è spento.

Che cosa deve fare il titolare, di persona:

1. Aprire (o usare) il portfolio Meta Business dell'azienda, con la verifica in due passaggi.
2. Avviare la verifica aziendale: visura, sito e dominio. Senza, si può scrivere a 250 persone diverse al giorno.
3. Scegliere un numero dedicato, che riceva SMS o chiamate e che non sia già usato nell'app WhatsApp.
4. Su developers.facebook.com creare un'app con il caso d'uso WhatsApp e accettare i termini.
5. Aggiungere il numero, scegliere il nome visualizzato, inserire il codice ricevuto e impostare il PIN.
6. Inserire una carta nella fatturazione di Meta, in euro.
7. Creare un utente di sistema e il suo token permanente, con i permessi `whatsapp_business_messaging` e `whatsapp_business_management`.
8. In `.env` compilare i quattro valori, poi `pm2 reload office3d --update-env`:
   - `WHATSAPP_TOKEN`: il token del punto 7;
   - `WHATSAPP_PHONE_NUMBER_ID`: l'ID del numero (non è il numero di telefono);
   - `WHATSAPP_APP_SECRET`: la chiave segreta dell'app;
   - `WHATSAPP_VERIFY_TOKEN`: una parola lunga e casuale, inventata da noi (`openssl rand -hex 24`).

   `WHATSAPP_WABA_ID` e `META_APP_ID` servono solo a chi fa questi passaggi: il server non li legge.
9. Nell'app di Meta, in **WhatsApp → Configurazione**, mettere l'indirizzo `https://office.inkarma.it/api/whatsapp/webhook` e la stessa
   parola di `WHATSAPP_VERIFY_TOKEN`. Iscrivere il campo `messages` e collegare l'app all'account (`POST /<WABA_ID>/subscribed_apps`).
10. Creare i modelli qui sotto, in **italiano (it)**, categoria **Utility**, e aspettare l'approvazione (fino a 24 ore).
11. Aggiornare l'informativa privacy: WhatsApp e Meta, e il fatto che può rispondere un'AI.
12. Decidere chi risponde quando un cliente chiede una persona. Oggi i messaggi ricevuti si leggono in `/admin` → **Richieste**.
13. In `/admin` → **Impostazioni** controllare che WhatsApp risulti configurato.

I modelli. Nomi, ordine dei campi e ordine dei pulsanti devono essere questi:

| Nome | Testo | Pulsanti |
|---|---|---|
| `preventivo_pronto` | Ciao {{1}}, il preventivo che hai richiesto è pronto. Lo trovi nel tuo ufficio. | link |
| `pagamento_ricevuto` | Ciao {{1}}, abbiamo ricevuto il pagamento per il progetto {{2}}. Grazie! | nessuno |
| `bozza_pronta` (intestazione: immagine) | Ciao {{1}}, una bozza del tuo progetto è pronta. Guardala e dicci che cosa ne pensi. | link, «Approva», «Chiedi modifiche» |
| `bozza_pronta_testo` | Come `bozza_pronta`, senza intestazione: serve quando non c'è un'immagine. | link, «Approva», «Chiedi modifiche» |
| `domanda_squadra` | Ciao {{1}}, la squadra ha una domanda sul progetto {{2}}: {{3}} Puoi rispondere qui. | link |
| `lavoro_pronto` | Ciao {{1}}, il lavoro per il progetto {{2}} è pronto. Lo trovi nel tuo ufficio. | link |

Il link è di tipo «Visita il sito web», dinamico, con testo «Apri l'ufficio» e indirizzo `https://office.inkarma.it/s/{{1}}`.
Gli altri due pulsanti sono di tipo «Risposta rapida» e vengono dopo il link.

Il link apre l'ufficio **senza la chiave**: funziona nel browser dove il cliente l'ha già aperto. Altrove il cliente usa il link della prima
email. Del link completo il server conserva solo un'impronta, quindi non può scriverlo di nuovo.
