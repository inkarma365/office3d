# Funzioni

Tutto quello che fa Office3D, in breve. Per installare e avviare, vedi il [README](../README.md). Per il deploy, vedi [deploy.md](deploy.md).

- [Lobby e Nina](#lobby-e-nina)
- [Ufficio del cliente](#ufficio-del-cliente)
- [La squadra](#la-squadra)
- [Cosa fanno i robot](#cosa-fanno-i-robot)
- [Avvisi della squadra](#avvisi-della-squadra)
- [Reazioni e ricordi della scrivania](#reazioni-e-ricordi-della-scrivania)
- [Mentre eri via](#mentre-eri-via)
- [Giorno, notte e città](#giorno-notte-e-città)
- [Terrazza in festa](#terrazza-in-festa)
- [Atelier](#atelier)
- [Demo](#demo)
- [API per l'orchestratore](#api-per-lorchestratore)

## Lobby e Nina

Chi apre **https://office.inkarma.it** entra nella lobby. La squadra lavora nell'ufficio di Milano. Nina, all'accoglienza, parla con il visitatore nel pannello a destra.

- Nina fa poche domande, una alla volta: nome, cosa serve, obiettivi, tempi, budget ed email.
- Prima di salvare, riepiloga la richiesta e chiede conferma dell'email.
- Quando il cliente conferma, Nina salva la richiesta (strumento `salva_brief`). Il server controlla i dati, apre l'ufficio personale del cliente e gli manda il link per email.
- Nina non dà prezzi né tempi di consegna. Il preventivo arriva da Giulio, via email.
- Se il visitatore parla d'altro, Nina riporta la conversazione sul progetto.
- Le risposte di Nina vengono da OpenRouter. Il server limita le richieste per evitare abusi (`server/onboarding.js`).
- Se le email non sono attive (`SMTP_HOST` vuoto), il link appare solo a schermo nella chat.

Nella lobby i robot non fanno suonare avvisi e non mostrano notifiche: contano solo Nina e il visitatore.

## Spazi in affitto

Nella lobby, la scheda **Spazi** del pannello mostra gli spazi da affittare negli edifici di Milano: prima gli edifici, poi i piani, poi le unità. Ogni unità ha tipo (ufficio o negozio), metri quadri, prezzo al mese e stato. Non ci sono pagamenti né prenotazioni.

- Stati: **libero**, **riservato**, **affittato**. Un'unità affittata mostra il nome dell'inquilino e il ritratto del suo robot. Il nome dell'inquilino di un'unità riservata non si vede.
- **Chiedi a Nina** (solo sulle unità libere) scrive una frase pronta nella chat di Nina e mette il cursore lì. Non la invia.
- L'elenco si scarica una volta sola, alla prima apertura della scheda. I ritratti si disegnano solo mentre la scheda è visibile.
- Se la città 3D è attiva, scegliere un edificio lo evidenzia (`cityBuildings.highlight(id)`); chiudere la scheda toglie l'evidenziazione. La città apre la scheda su un edificio con `openCatalogBuilding(id)`.

**API pubblica.** `GET /api/catalog?city=milan` non ha token, come `/api/team`: la lobby è anonima. È di sola lettura, ha un limite di dimensione (massimo 200 edifici e 2000 unità), un limite di 60 richieste al minuto per indirizzo e resta in cache per 60 secondi. Mostra solo i campi pubblici; per le unità affittate solo nome dell'inquilino e avatar.

**API per gli amministratori** (tutte con `Authorization: Bearer <ADMIN_TOKEN>`; gli errori sono in italiano: 400 dati non validi, 401 o 403 token, 404 non trovato, 409 conflitto):

- `POST /api/admin/catalog/buildings`, `PUT` e `DELETE /api/admin/catalog/buildings/<id>`. Il codice edificio è opaco, con la forma `osm:w123456`. Un edificio con unità non si elimina.
- `POST /api/admin/catalog/units`, `PUT` e `DELETE /api/admin/catalog/units/<id>`. Il piano va da 0 a «piani meno uno». L'etichetta è unica nell'edificio. Prezzo (in centesimi) e metri quadri sono interi positivi.
- `POST /api/admin/catalog/units/<id>/status` con `{ "from": "riservato", "to": "affittato", "tenantName": "…", "tenantAvatar": "orbita" }`. Passaggi ammessi: libero→riservato, riservato→libero, riservato→affittato, affittato→libero. `from` è lo stato che l'amministratore ha visto: se l'unità è già cambiata, la risposta è 409 e non cambia nulla.
- Gli avatar sono i modelli di robot dell'ufficio: `round`, `tall`, `compact`, `orbita`, `prisma`, `modulo`.

**Elenco di prova.** Con `CATALOG_DEMO_SEED=1` nel `.env`, un catalogo **vuoto** si riempie con 5 edifici veri di Milano, ben visibili dalla hall. Nomi, indirizzi e unità sono inventati. Se c'è già un edificio, non succede nulla. Un catalogo riempito con i vecchi codici di prova (`demo:milan-1` …) li tiene: per avere i nuovi, svuotalo prima.

## Ufficio del cliente

Ogni cliente ha il suo ufficio, all'indirizzo `/s/<id>#k=<chiave>`. Si apre solo con il link personale.

- La chiave sta dopo il `#`, quindi non viene mandata al server nell'indirizzo. La pagina la usa per collegarsi.
- La prima scheda del pannello si chiama **Progetto**. Mostra la richiesta del cliente e la fase del lavoro.
- La lavagna della sala riunioni mostra la stessa richiesta.
- Le fasi sono: preventivo in preparazione, preventivo inviato, preventivo accettato, pagamento ricevuto, lavori in corso, in revisione, consegnato.
- Il cliente vede la squadra lavorare in tempo reale, mentre l'orchestratore manda gli eventi.
- Un nuovo link sostituisce il vecchio: il vecchio smette di funzionare e le pagine aperte si chiudono.

![L'ufficio di Office3D sul Duomo di Milano, visto dalla terrazza](images/milan-office-duomo.png)

*La terrazza dell'ufficio, con il Duomo e la Galleria. Edifici © contributori [OpenStreetMap](https://www.openstreetmap.org/copyright).*

## La squadra

La squadra è fissa. Sta nel file `server/team.json`.

| Chi | Ruolo |
|---|---|
| Nina | Accoglienza |
| Paolo | Direzione lavori |
| Giulio | Commerciale |
| Sara | Marketing |
| Alessi | Amministrazione |
| Marta | Design e UX |
| Luca | Sviluppo frontend |
| Davide | Sviluppo backend |
| Elena | Test e qualità |

Ogni membro ha un id (`paolo`, `giulio`, `sara`…), un colore e un aspetto. Per cambiare la squadra, modifica `server/team.json`. La pagina la legge da `/api/team`.

I robot sono piccoli, con uno schermo al posto della faccia. La faccia mostra cosa sta facendo il robot:

| Faccia | Significato |
|---|---|
| Occhi in su, "…" | Ragiona |
| Concentrata | Al lavoro |
| "!" grande | Aspetta il cliente |
| Contenta ^ ^ | Ha finito |
| Assonnata zZ | A riposo |
| Broncio | Qualcosa non è andato |

Una luce sul petto ha lo stesso colore dello stato.

## Cosa fanno i robot

I robot si muovono in base agli eventi che l'orchestratore manda all'ufficio. Le regole di posizione sono in `web/js/live.js` (cerca "Placement rules"). Gli eventi sono gestiti in `web/js/events.js`.

- **Arrivo:** il robot sale con l'ascensore e prende una scrivania.
- **Al lavoro:** va alla scrivania. Dopo tre letture di file di fila va in libreria. Per le ricerche sul web va sul divano o in poltrona. In modalità piano va in sala riunioni.
- **Aspetta il cliente:** alza la mano e il suo piano si illumina di ambra.
- **Ha finito:** dopo 45 secondi fa una pausa. Poi passa tra salotto, bar del caffè, giochi e terrazza.
- **Chiacchiere al bar:** i robot in pausa a volte si incontrano al bancone. Chi parla muove le mani, gli altri annuiscono.
- **Richiamato:** se arriva un nuovo compito mentre è in pausa, il robot corre alla scrivania in una nuvola di polvere. Dalla terrazza corre prima all'ascensore.
- **Aiutanti:** un aiutante appare come un collega più piccolo, arrivando dall'ascensore. Quando ha finito resta alla sua scrivania. Il robot principale lo raggiunge, controlla il lavoro e poi lo lascia andare.
- **Delega:** se un membro della squadra passa un compito a un altro (`delegated_by`), il secondo si siede accanto al primo come suo aiutante.
- **Fine turno:** quando la sessione finisce, il robot riprende l'ascensore e lascia l'ufficio.
- **Compattazione:** prima di riordinare la memoria, il robot va al bar del caffè e "riordina gli appunti".

Il testo mostrato per ogni robot (`office_activity`), il titolo e gli ultimi messaggi arrivano nello stesso evento. La scheda del robot li mostra.

## Avvisi della squadra

Il file `web/js/watchdogs.js` controlla tre cose:

- **Stesso file:** due robot hanno modificato lo stesso file negli ultimi 5 minuti. Una barra rossa li unisce e arriva un avviso. Uno potrebbe sovrascrivere il lavoro dell'altro.
- **Gira in tondo:** la stessa chiamata è fallita 3 volte senza riuscire mai. Il robot alza la mano con un segno rosso e un "?" sulla faccia. Dopo 5 fallimenti cammina avanti e indietro dietro la sedia. Un nuovo compito o una chiamata riuscita lo fermano.
- **Memoria:** una tazza sul cartellino di ogni robot si svuota mentre il contesto si riempie. All'80% arriva un avviso.

## Reazioni e ricordi della scrivania

I robot reagiscono a come va un comando, non alla fine della risposta (`web/js/outcomes.js`).

| Reazione | Quando |
|---|---|
| Un ingranaggio gira | Un comando dura più di 6 secondi |
| Un pacco arriva sulla scrivania | Un comando riuscito ha impiegato 20 secondi o più |
| Uno sbuffo di fuliggine | Un comando è fallito |
| Applauso e coriandoli | Un comando fallito ora riesce. Dopo 3 o più fallimenti l'applauso è più grande e la scrivania se lo ricorda. |

Ogni reazione mostra un fumetto in stile manga (**PASSED!**, **FAIL…**, **YES!**, **FINALLY!!**), con il comando e il tempo.

Ogni scrivania ricorda cosa è successo:

- **Pianta:** cresce dopo 1, 3, 7, 14 e 30 giorni di lavoro.
- **Coppe d'oro:** una per ogni lavoro consegnato, fino a quattro.
- **Nodo d'acciaio:** segna quando un robot si è sbloccato da solo.
- **Aiutanti:** segna quando ha lavorato con un aiutante.

I ricordi sono solo conteggi e date. Non contengono mai testi, comandi o nomi di file. Restano nel browser.

## Mentre eri via

Quando torni alla scheda dopo almeno due minuti, o la connessione ritorna, una scheda elenca cosa è successo:

- chi ha finito, consegnato lavoro o ha avuto comandi falliti
- chi ha finito il turno
- chi ha modificato lo stesso file

Clicca una riga per andare al robot, oppure chiudi la scheda. Il riepilogo arriva fino agli ultimi 200 eventi. Ciò che hai già visto è ricordato solo in questo browser (`web/js/recap.js`).

## Giorno, notte e città

La luce segue l'orologio del visitatore. Di giorno c'è il sole, la sera si accendono le luci della città, di notte le finestre brillano.

| Ora | Luce |
|---|---|
| Fino alle 5:00 | Notte |
| 5:00 – 8:00 | Dall'alba al giorno |
| 8:00 – 17:00 | Giorno, con il sole che attraversa il cielo |
| 17:00 – 20:00 | Ora d'oro, poi notte |

Per provare un'altra ora, aggiungi `?time=18:45` all'indirizzo.

La città predefinita è **Milano**. L'ufficio è una torre in centro, vicino al Duomo. Gli edifici vengono da OpenStreetMap. I monumenti sono modellati a mano:

- Duomo di Milano
- Galleria Vittorio Emanuele II
- Torre Velasca
- Grattacielo Pirelli
- Porta Nuova (Torre UniCredit, Bosco Verticale e le altre torri)

**San Francisco** e **Seoul** (Gangnam) restano disponibili da **Personalizza → Città**. Anche la città generica. Le note sui dati e il comando per rigenerarli sono in [web/cities/README.md](../web/cities/README.md).

![Milano di notte dalla terrazza: Duomo illuminato e finestre accese](images/milan-night.png)

*La terrazza di notte. Edifici © contributori [OpenStreetMap](https://www.openstreetmap.org/copyright).*

![La torre dell'ufficio nel centro di Milano, con il Duomo e la Galleria](images/milan-building.png)

*Il palazzo intero, con il Duomo e la Galleria accanto.*

## Terrazza in festa

Dopo il tramonto la terrazza si anima: il DJ suona, il fuoco è acceso e il bar apre. I robot in pausa vanno a ballare. Il DJ suona brani inventati, nuovi ogni pochi minuti. Non usa musica del visitatore.

Altre viste di Milano: [Torre Velasca](images/milan-velasca.png) e [Porta Nuova](images/milan-porta-nuova.png).

## Atelier

Un luogo a parte, con un tavolo e due colleghi, Ada e Leo. Si apre da questo indirizzo: **https://office.inkarma.it/atelier.html**. L’ufficio non ha un link verso l’atelier.

Nell’atelier puoi:

- **Saluta**: Ada ricambia il saluto.
- **Prendi posto**: ti siedi al tavolo con Ada e Leo. Premi **Alzati** per lasciare il posto libero.
- **Gira la vista**: usa i pulsanti ↶ e ↷, oppure trascina sulla scena con il mouse o con il dito.

Serve un browser con WebGL. Senza WebGL la pagina dice cosa manca e disattiva i pulsanti.

## Demo

Aggiungi `?demo` all'indirizzo (per esempio `https://office.inkarma.it/?demo`) per vedere una squadra simulata. Non serve nessun collegamento al server. I robot ricevono compiti inventati, chiedono il permesso, falliscono e riescono.

Altri parametri utili:

- `?time=18:45` mostra l'ufficio a quell'ora.
- `?fast` accorcia i tempi di riposo, utile nei test.

## API per l'orchestratore

Ogni ufficio ha due chiavi separate: una per il visitatore (nel link) e una per l'orchestratore. Il server salva solo il loro hash. L'orchestratore manda gli eventi così:

```
POST /api/s/<id>/hook
X-Office-Token: <token orchestratore>
{ "hook_event_name": "UserPromptSubmit", "session_id": "sara", "prompt": "Analisi dei concorrenti" }
```

- `session_id` uguale all'id di un membro (`giulio`, `sara`…) muove quel robot. Si può anche usare `office_member: "sara"`.
- Eventi: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse` e `PostToolUseFailure`, `SubagentStart` e `SubagentStop`, `Notification` (con `notification_type: "client_input"` il robot aspetta il cliente), `Stop`, `SessionEnd`.
- `CoordinationMail`: `session_id` scrive a `to_session` e dice l'oggetto in `subject` (80 caratteri al massimo). Il robot si gira verso il collega e mostra l'oggetto per un attimo. Il suo stato non cambia.
- `CoordinationConflict`: `session_id` (e `agent_id` per un aiutante) non può usare il `file`, perché lo tiene `holder_session`. Il robot legge «Aspetta: file è occupato da Nome». Non avvisa il cliente e non suona. Il suo prossimo strumento toglie l'attesa.
- `to_session` e `holder_session` valgono solo dentro lo stesso ufficio. Se l'id manca o non è di questo ufficio, l'evento è accettato senza destinatario. Si vede solo il nome del file, mai il percorso.
- Campi in più: `office_activity`, `office_title`, `office_messages`, `office_context`, `t3_thread`, `delegated_by`, e `office_name` / `office_role` per chi è fuori dalla squadra.
- Per provare: `node scripts/simulate.mjs <url dell'hook> <token>`.

Per gli amministratori ci sono le route `/api/admin/…`, protette da `ADMIN_TOKEN`: elenco degli uffici, nuovo ufficio, nuovo token dell'orchestratore, nuovo link del cliente, cambio di fase. Lo stesso lavoro si fa dalla riga di comando con `node scripts/sessions.mjs` (vedi [deploy.md](deploy.md)).
