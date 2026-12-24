# Funzioni

Tutto quello che fa Office3D, in breve. Per installare e avviare, vedi il [README](../README.md). Per il deploy, vedi [deploy.md](deploy.md).

- [Lobby e Nina](#lobby-e-nina)
- [Ufficio del cliente](#ufficio-del-cliente)
- [Dalla richiesta al preventivo e al lavoro](#dalla-richiesta-al-preventivo-e-al-lavoro)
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

Chi apre **https://office.inkarma.it** entra nella lobby. La squadra lavora nell'ufficio di Milano. La telecamera si avvicina a Nina, e accanto a lei si apre un fumetto con la sua domanda, qualche risposta pronta e il campo per scrivere (`web/js/nina.js`). Qualsiasi gesto del visitatore ferma la telecamera. **Guarda l'ufficio** riduce il fumetto. Sul telefono, e dove il 3D non funziona, il fumetto è un foglio in basso.

- Nina dice subito che è un'assistente AI. Nel fumetto una riga fissa dice lo stesso, e che una persona di inKarma controlla ogni preventivo prima dell'invio. Se l'amministratore accende l'invio automatico dei preventivi, né la pagina né Nina lo dicono più.
- Nina fa poche domande, una alla volta: nome, cosa serve, obiettivi, tempi, budget ed email.
- Prima di salvare, riepiloga la richiesta e chiede conferma dell'email.
- Quando il cliente conferma, Nina salva la richiesta (strumento `salva_brief`). Il server controlla i dati, apre l'ufficio personale del cliente e gli manda il link per email.
- Nina non dà prezzi né tempi di consegna. Il preventivo arriva da Giulio, via email.
- Se il visitatore parla d'altro, Nina riporta la conversazione sul progetto.
- Le risposte di Nina vengono da OpenRouter. Il server limita le richieste per evitare abusi (`server/onboarding.js`).
- Se le email non sono attive (`SMTP_HOST` vuoto), il link appare solo a schermo nella chat.

Nella lobby i robot non fanno suonare avvisi e non mostrano notifiche: contano solo Nina e il visitatore. I loro compiti sono esempi, e l'etichetta **Attività d'esempio** in alto lo dice. La lobby mostra solo le schede **Servizi**, **Squadra**, **Vista** (atmosfera e città) e **Spazi**: gli altri strumenti sono negli uffici dei clienti e nella demo.

**Parla con una persona.** Il pulsante è sempre in vista nel fumetto di Nina e nella scheda **Progetto** di un ufficio. Appare anche nella chat quando Nina non può rispondere. Nella lobby il modulo chiede nome, email o telefono, e messaggio. Nell'ufficio di un cliente basta il messaggio. La richiesta resta nel database (`server/contacts.js`) e arriva per email all'amministratore, se `ADMIN_EMAIL` è impostato. Non va mai al modello di intelligenza artificiale. L'amministratore la trova nella scheda **Richieste** e la chiude con **Fatto**. I limiti al giorno sono `LIMIT_CONTACTS_PER_IP_DAY` (per indirizzo e per ufficio) e `LIMIT_CONTACTS_PER_DAY` (per tutta la lobby). Una connessione IPv6 conta come un solo indirizzo. Dopo 20 messaggi dalla lobby in 24 ore l'amministratore non riceve altre email: trova i successivi in **Richieste**.

## Spazi in affitto

Nella lobby e nell'ufficio del cliente (non nella demo), la scheda **Spazi** del pannello mostra gli spazi da affittare negli edifici di Milano: prima gli edifici, poi i piani, poi le unità. Ogni unità ha tipo (ufficio o negozio), metri quadri, affitto (per esempio «320 Karma ogni 30 giorni») e stato. L'affitto si paga in **Karma**, la moneta della piattaforma (vedi [Karma e affitti](#karma-e-affitti)).

**Dove c'è posto.** Mentre la scheda **Spazi** è aperta, nella città di Milano ogni edificio del catalogo con almeno un'unità libera ha un velo verde chiaro. L'edificio scelto nella scheda resta giallo. Quando la scheda si chiude, o in un'altra città, il velo sparisce. Dopo un affitto, una disdetta o un avviso dei Karma il velo segue l'elenco aggiornato. Un clic su un edificio del catalogo apre la sua scheda, nella lobby e nell'ufficio del cliente.

- Stati: **libero**, **riservato**, **affittato**. Un'unità affittata mostra il nome dell'inquilino e il ritratto del suo robot. Il nome dell'inquilino di un'unità riservata non si vede.
**Cosa vede il cliente.** Nel suo ufficio, in cima alla scheda c'è il saldo («Hai 1.680 Karma») e l'elenco **I tuoi spazi**: edificio, unità, nome sull'insegna, data fino a cui l'affitto è pagato e stato. **Disdici** chiede una conferma e dice che lo spazio resta fino alla data pagata e che non c'è rimborso; dopo la disdetta l'elenco dice fino a quando resta. Su ogni unità libera c'è **Affitta**: si sceglie il nome sull'insegna (parte vuoto, lo vedono tutti, da 2 a 40 caratteri) e il modello di robot, poi **Conferma**. Se i Karma non bastano, la pagina dice quanti ne mancano e non cambia nulla. Se il prezzo cambia mentre la finestra è aperta, la finestra si chiude e si riapre con il prezzo nuovo. Gli avvisi del server (affitto iniziato, rinnovato, disdetto, finito) arrivano come messaggi e aggiornano saldo ed elenco. Nella lobby, senza ufficio, non ci sono né saldo né pulsante: una riga dice che uno spazio si affitta dal proprio ufficio.
- **Chiedi a Nina** (solo sulle unità libere) scrive una frase pronta nella chat di Nina e mette il cursore lì. Non la invia.
- L'elenco si scarica una volta sola, alla prima apertura della scheda. I ritratti si disegnano solo mentre la scheda è visibile.
- Se la città 3D è attiva, scegliere un edificio lo evidenzia (`cityBuildings.highlight(id)`); chiudere la scheda toglie l'evidenziazione. La città apre la scheda su un edificio con `openCatalogBuilding(id)`.

**API pubblica.** `GET /api/catalog?city=milan` non ha token, come `/api/team`: la lobby è anonima. È di sola lettura, ha un limite di dimensione (massimo 200 edifici e 2000 unità), un limite di 60 richieste al minuto per indirizzo e resta in cache per 60 secondi. Mostra solo i campi pubblici; per le unità affittate solo nome dell'inquilino e avatar. In cima ci sono `currency: "Karma"` e `rentPeriodDays` (la durata di un periodo d'affitto). Ogni unità ha `rentKarma`, l'affitto in Karma per periodo: è il prezzo che conta. `priceCents` (euro, in centesimi) resta per una fase futura e può essere `null`.

**API per gli amministratori** (tutte con `Authorization: Bearer <ADMIN_TOKEN>`; gli errori sono in italiano: 400 dati non validi, 401 o 403 token, 404 non trovato, 409 conflitto):

- `POST /api/admin/catalog/buildings`, `PUT` e `DELETE /api/admin/catalog/buildings/<id>`. Il codice edificio è opaco, con la forma `osm:w123456`. Un edificio con unità non si elimina.
- `POST /api/admin/catalog/units`, `PUT` e `DELETE /api/admin/catalog/units/<id>`. Il piano va da 0 a «piani meno uno». L'etichetta è unica nell'edificio. Metri quadri, `rentKarma` e `priceCents` sono interi positivi. Senza `rentKarma` (o con `null`) l'affitto si calcola da tipo e metri quadri (vedi sotto). `priceCents` si può omettere. Se cambi metri quadri o tipo, l'affitto resta quello di prima: manda `"rentKarma": null` per ricalcolarlo. Un'unità con un contratto in corso non si elimina (409).
- `POST /api/admin/catalog/units/<id>/status` con `{ "from": "riservato", "to": "affittato", "tenantName": "…", "tenantAvatar": "orbita" }`. Passaggi ammessi: libero→riservato, riservato→libero, riservato→affittato, affittato→libero. `from` è lo stato che l'amministratore ha visto: se l'unità è già cambiata, la risposta è 409 e non cambia nulla. Un'unità affittata con un contratto in Karma non cambia stato da qui (409): l'amministratore chiude prima il contratto. Le unità affittate da qui, senza contratto, non pagano e non si rinnovano.
- Gli avatar sono i modelli di robot dell'ufficio: `round`, `tall`, `compact`, `orbita`, `prisma`, `modulo`.

**Elenco di prova.** Con `CATALOG_DEMO_SEED=1` nel `.env`, un catalogo **vuoto** si riempie con gli edifici del file `server/demo-catalog.json`. Oggi sono i 18 edifici di Via Torino, in ordine dal Duomo verso l'ufficio. Gli edifici e i loro indirizzi sono veri (OpenStreetMap). Dove il numero civico non si conosce, il nome dice dove sta l'edificio, per esempio «Via Torino, accanto al 21»: un numero non si inventa mai. Le unità, i metri quadri, gli stati, gli inquilini e i loro robot sono inventati. Almeno 10 unità libere costano 2000 Karma o meno: un ufficio nuovo può affittarne una con il regalo di benvenuto. Il file si rifà con `node scripts/demo-street.mjs` (non va modificato a mano). Se c'è già un edificio, non succede nulla. Un catalogo riempito con i vecchi codici di prova (`demo:milan-1` …) li tiene: per avere i nuovi, svuotalo prima.

Il file ha questa forma:

```json
{ "city": "milan", "buildings": [
  { "id": "osm:w501465867", "name": "Via Torino 20", "address": "Via Torino 20", "floors": 8, "units": [
    { "floor": 0, "code": "N1", "kind": "negozio", "sqm": 185, "status": "libero", "tenant": null, "robot": null, "rentKarma": null },
    { "floor": 1, "code": "U1", "kind": "ufficio", "sqm": 375, "status": "libero", "tenant": null, "robot": null, "rentKarma": null }
  ] }
] }
```

- `id` è il codice dell'edificio nella città 3D (`osm:w…` o `osm:r…`). `floors` è il numero di piani che la città disegna. Un edificio piccolissimo (meno di 40 m² a terra, come un chiosco) ha un piano solo e un solo negozio, anche se la città lo disegna più alto.
- `code` è l'etichetta dell'unità, unica nell'edificio. `floor` va da 0 a «piani meno uno». `kind` è `negozio` o `ufficio`. `sqm` sono i metri quadri.
- `status` è `libero`, `riservato` o `affittato`. `tenant` (nome) e `robot` (uno dei modelli sopra) servono solo, e sempre, per le unità affittate. Queste unità non hanno contratto in Karma: non pagano e non si rinnovano.
- `rentKarma` è l'affitto in Karma per periodo. `null` vuol dire «calcolalo». `priceCents` (euro, in centesimi) si può omettere.
- Il server controlla il file all'avvio. Un errore dice dove si trova (per esempio «edificio 2 (osm:w498555011), unità 3 (U1): …») e non carica niente: o tutto il file, o nulla.

## Karma e affitti

**Karma** è la moneta della piattaforma. Gli agenti di un ufficio la usano per pagare. Oggi serve solo per gli affitti; in futuro servirà anche per altro (per esempio il ristorante). I Karma sono sempre numeri interi: niente decimali.

**Portafoglio.** Ogni ufficio ha un portafoglio. Nasce la prima volta che serve (anche per gli uffici che esistono già) e riceve subito il regalo di benvenuto: `KARMA_WELCOME` Karma (2000 se non lo cambi), una volta sola. Gli agenti dell'ufficio spendono da qui. Un portafoglio non va mai sotto zero.

**Registro.** Ogni movimento è una riga del registro: da quale portafoglio, a quale, quanti Karma, il tipo (`grant` regalo o ricarica, `rent` affitto, `refund` rimborso), il contratto e l'unità, l'ora, una chiave unica e chi l'ha chiesto (amministratore, orchestratore, visitatore o sistema; mai un token). Le righe non si cambiano e non si cancellano: il database lo impedisce. Il saldo di un portafoglio è sempre la somma delle sue righe.

- La **zecca** crea i Karma: è l'unico portafoglio che va sotto zero, e il suo saldo negativo mostra quanti Karma girano. La somma di tutti i saldi è sempre zero.
- La **tesoreria** incassa gli affitti.

**Prezzi.** Ogni unità ha un affitto in Karma per periodo. Se il catalogo non lo dà, si calcola: negozio 6 Karma al m², ufficio 4 Karma al m², arrotondato alla decina (almeno 10). Esempio: un ufficio di 83 m² costa 330 Karma. Il periodo dura `KARMA_RENT_PERIOD_DAYS` giorni (30 se non lo cambi).

**Affittare.** Un agente (con il token dell'orchestratore) o il cliente (con il link del suo ufficio) sceglie un'unità **libera** e manda:

- `unitId`: l'unità;
- `tenantName`: il nome da mostrare sull'insegna, da 2 a 40 caratteri, solo lettere, numeri, spazi e `. , ' & ( ) + -`. **Lo vedono tutti** nel catalogo pubblico. Il server non lo inventa mai: niente nome, niente affitto;
- `robot`: il modello del robot inquilino (`round`, `tall`, `compact`, `orbita`, `prisma`, `modulo`);
- `rentKarma`: l'affitto in Karma che chi affitta ha visto nel catalogo. È obbligatorio. Se nel frattempo il prezzo è cambiato, la risposta è 409 con il prezzo nuovo in `price` e non si paga nulla: controlla e riprova;
- `idempotencyKey`: una chiave scelta da chi chiama, da 8 a 80 caratteri tra lettere, numeri e `_ . : -`. Se la richiesta parte due volte con la stessa chiave, paga una volta sola. La seconda risposta mostra il contratto **com'è adesso** (per esempio già rinnovato o disdetto), non una copia della prima risposta. La stessa chiave con un'altra unità, un altro nome, un altro robot o un altro prezzo è rifiutata (409).

In un solo passaggio il server prima paga i periodi già iniziati degli altri contratti dell'ufficio (vedi «Prima i conti in sospeso»), poi controlla che l'unità sia libera, che il prezzo sia quello visto e che i Karma rimasti bastino, paga il primo periodo alla tesoreria, segna l'unità come affittata con quel nome e quel robot e apre il contratto, pagato fino a «adesso + un periodo». Il prezzo resta quello del giorno della firma, anche se poi il catalogo cambia.

- Due uffici vogliono la stessa unità nello stesso istante: ne vince uno solo. L'altro non paga nulla e riceve 409 «Questa unità non è più libera».
- Karma insufficienti: 402, con `missing` (quanti ne mancano), `balance` e `price`. I debiti vecchi vengono prima: se pagarli lascia troppo poco, la risposta è 402.
- Un ufficio ha al massimo `KARMA_MAX_LEASES` contratti in corso (3 se non lo cambi). Anche un contratto disdetto conta, finché non finisce.

**Rinnovo.** Il server controlla i contratti all'avvio e poi ogni `KARMA_RENEW_MINUTES` minuti (10 se non lo cambi). Quando un periodo pagato finisce, paga il periodo dopo dal portafoglio dell'ufficio. Se i Karma non bastano, il contratto finisce e l'unità torna libera.

- Dopo un fermo del server, il rinnovo paga uno alla volta i periodi davvero iniziati (l'ufficio ha tenuto l'unità anche in quei giorni), sempre prima quello che scade prima, anche tra contratti diversi dello stesso ufficio. Un contratto che non può pagare il suo periodo finisce alla data in cui scadeva; gli altri vanno avanti.
- Un giro del rinnovo continua finché non resta niente da pagare. Se un contratto dà un errore, il server scrive una riga nel log, lo salta per quel giro e continua con gli altri.
- Se l'orologio del server torna indietro, un contratto non finisce mai prima di quando è iniziato o di un pagamento già scritto, e il rimborso non supera mai il tempo davvero non goduto.
- Ogni periodo si paga una volta sola: anche se il server si ferma a metà o il controllo parte due volte, il database non accetta un secondo pagamento per lo stesso periodo.

**Prima i conti in sospeso.** Affitto, disdetta e chiusura da parte dell'amministratore fanno prima, nello stesso passaggio, quello che farebbe il rinnovo per quell'ufficio: pagano i periodi già iniziati, o chiudono i contratti che non possono pagarli. Così il risultato non dipende da quando è passato l'ultimo controllo.

**Disdetta.** L'ufficio può disdire un suo contratto. Non c'è rimborso: l'unità resta sua fino alla fine del periodo già pagato, poi torna libera. Non ci sono più rinnovi. Disdire due volte non cambia nulla. Se il periodo pagato è già finito, la disdetta paga prima il periodo iniziato e il contratto finisce alla fine di quel periodo; senza Karma per pagarlo, il contratto finisce subito come non pagato e la risposta mostra il contratto chiuso.

**Amministratore e contratti.**

- Un'unità con un contratto in corso non cambia stato e non si elimina dalle route del catalogo (409). Nemmeno il suo edificio si elimina. L'amministratore può cambiarne descrizione e prezzo: il contratto tiene il suo prezzo.
- L'amministratore può chiudere subito un contratto. Prima si pagano i periodi già iniziati. Poi l'unità torna libera e l'ufficio riceve il rimborso del tempo non goduto dell'ultimo periodo, arrotondato per difetto (riga `refund` dalla tesoreria). Così nessun tempo pagato sparisce senza una riga nel registro.
- Dopo la chiusura l'unità si può eliminare. Il contratto resta nello storico.
- Le unità affittate dall'amministratore o dall'elenco di prova, senza contratto, restano valide: il rinnovo le ignora.

**Stati di un contratto.** `active` (in corso, si rinnova) → `ending` (disdetto, finisce alla scadenza) → `ended` (finito, con il motivo: `unpaid` senza Karma, `cancelled` disdetto, `admin` chiuso dall'amministratore). Da `active` si può anche passare subito a `ended`. `ended` è definitivo.

**API dell'ufficio** (con `Authorization: Bearer <chiave del link>` per il cliente, oppure `X-Office-Token: <token orchestratore>` per gli agenti; se c'è `X-Office-Token`, deve essere quello giusto). Gli errori hanno un campo `error` in italiano, da mostrare così com'è.

| Metodo e percorso | Cosa fa |
|---|---|
| `GET /api/s/<id>/karma` | Saldo, ultimi 30 movimenti (`amount` negativo se escono), contratti dell'ufficio, durata del periodo, limite di contratti |
| `POST /api/s/<id>/karma/rent` | Affitta: `{ "unitId", "tenantName", "robot", "rentKarma", "idempotencyKey" }`. 201 nuovo, 200 ripetuto, 402, 404, 409 (anche con `price` se il prezzo è cambiato) |
| `POST /api/s/<id>/karma/leases/<contratto>/cancel` | Disdice: corpo `{}`. 404 se il contratto non è di questo ufficio |

Ogni ufficio ha al massimo 60 letture e 20 scritture al minuto per indirizzo (poi 429).

**API per gli amministratori** (con `Authorization: Bearer <ADMIN_TOKEN>`):

| Metodo e percorso | Cosa fa |
|---|---|
| `POST /api/admin/karma/grant` | Ricarica dalla zecca: `{ "officeId", "amount", "idempotencyKey", "note" }` (da 1 a 1.000.000 Karma; `note` facoltativa). La stessa chiave con un altro importo, un altro ufficio o un'altra nota: 409 |
| `GET /api/admin/karma/wallets` | Tutti i portafogli con il saldo |
| `GET /api/admin/karma/ledger?wallet=&before=&limit=` | Righe del registro, dalla più recente (al massimo 500) |
| `GET /api/admin/karma/leases?state=` | Contratti (`active`, `ending`, `ended` o tutti) |
| `POST /api/admin/karma/leases/<contratto>/end` | Chiude subito il contratto, con rimborso del tempo non goduto |
| `GET /api/admin/karma/audit` | Controlla tutte le regole del registro: `problems` vuoto se è tutto a posto |

**Avvisi all'ufficio.** Quando un contratto inizia, si rinnova, viene disdetto o finisce, le pagine aperte di quell'ufficio ricevono sul WebSocket un messaggio `{ "type": "karma", "event": … }`. È un tipo a parte dagli eventi dei robot, così la pagina di oggi lo ignora senza errori.

| `event.type` | Quando | Campi in più |
|---|---|---|
| `LeaseStarted` | Affitto riuscito | — |
| `LeaseRenewed` | Periodo successivo pagato | `period` (numero del periodo) |
| `LeaseEnding` | Disdetta | — |
| `LeaseEnded` | Contratto finito | `reason` (`unpaid`, `cancelled`, `admin`); `missing` se `unpaid`; `refund` se `admin` |

Ogni evento ha anche `at` (millisecondi) e `lease`: `id`, `unitId`, `buildingId`, `buildingName`, `unitLabel`, `tenantName`, `robot`, `rentKarma`, `periodDays`, `startedAt`, `paidUntil`, `periodsPaid`, `state`, `endedAt`, `endReason`. È lo stesso formato dei contratti in `GET /api/s/<id>/karma`.

**Aggiornamento del database.** Il database ha un numero di versione (`PRAGMA user_version`). All'avvio il server applica i passi che mancano, ognuno in una sola transazione (`server/schema.js`). Un database creato prima di Karma riceve le nuove tabelle e la colonna dell'affitto in Karma; sessioni e chat restano come sono.

## Ufficio del cliente

Ogni cliente ha il suo ufficio, all'indirizzo `/s/<id>#k=<chiave>`. Si apre solo con il link personale.

- La chiave sta dopo il `#`, quindi non viene mandata al server nell'indirizzo. La pagina la usa per collegarsi.
- La prima scheda del pannello si chiama **Progetto** (`web/js/project.js`). In alto un fumetto dice la sola cosa che conta adesso: una domanda, il preventivo, una bozza o il saldo. Sotto ci sono la riunione, il preventivo e, dopo l'acconto, il modellino del lavoro, le parti con il loro stato, i messaggi con gli agenti, il diario e i documenti.
- Il **modellino** ha un blocco per ogni pezzo di lavoro proposto in riunione. I blocchi di una parte si riempiono quando il cliente la approva.
- Una **bozza** si apre a tutto schermo (`web/js/lectern.js`), in un riquadro isolato: da computer, da telefono, o una versione accanto all'altra. Il cliente la approva, oppure tocca il punto da cambiare e scrive che cosa vorrebbe (fino a 20 commenti).
- La lavagna della sala riunioni mostra la stessa richiesta.
- Le fasi sono: preventivo in preparazione, preventivo inviato, preventivo accettato, pagamento ricevuto, lavori in corso, in revisione, consegnato.
- Il cliente vede la squadra lavorare in tempo reale, mentre l'orchestratore manda gli eventi.
- Un nuovo link sostituisce il vecchio: il vecchio smette di funzionare e le pagine aperte si chiudono.

![L'ufficio di Office3D sul Duomo di Milano, visto dalla terrazza](images/milan-office-duomo.png)

*La terrazza dell'ufficio, con il Duomo e la Galleria. Edifici © contributori [OpenStreetMap](https://www.openstreetmap.org/copyright).*

## Dalla richiesta al preventivo e al lavoro

Quando Nina salva la richiesta, l'ufficio lavora da solo. La risposta di Nina nella chat non aspetta. Gli agenti girano sul nostro motore (`server/harness/`) e parlano con i modelli attraverso OpenRouter. Le regole del percorso sono in `server/harness/flow.js` e `server/pipeline.js`.

1. **Riunione.** Nina chiama solo gli esperti che servono, da 1 a 5, e dice a ognuno che cosa stimare. Ognuno stima le sue ore **da solo**, senza vedere gli altri. Poi Nina legge le stime e chiede spiegazioni su quello che non torna. Alla fine chiude: le decisioni, con il motivo, e al massimo tre domande per il cliente.
2. **Piano.** Paolo divide il lavoro in fasi. Ogni fase ha un solo responsabile e dice, prima di cominciare, che cosa vuol dire «finito».
3. **Preventivo.** Giulio sceglie le voci e le quantità dal catalogo «Servizi e prezzi» delle impostazioni (`server/services.js`). Gli importi li calcola il server: prezzo per quantità, poi imponibile, IVA, totale e acconto (metà del totale). Quello che il cliente chiede e il catalogo non vende resta scritto per l'amministratore, e il preventivo non parte da solo. Senza catalogo la riunione si ferma prima del preventivo: l'amministratore aggiunge i servizi e preme «Riprova». Gli stessi prezzi, senza le ore, si leggono nella lobby (`GET /api/services`).
4. **Invio.** Di base il preventivo resta in bozza e l'amministratore riceve una mail. Lo approva (anche dopo averlo cambiato) dalla pagina di amministrazione. Con l'invio automatico acceso, parte subito. Il cliente riceve il preventivo per email, e su WhatsApp se è attivo e ha dato il consenso, e lo vede nel suo ufficio. Una nuova versione sostituisce la vecchia.
5. **Lavoro.** Con l'acconto pagato ogni responsabile prepara la bozza della sua fase: una pagina web che si vede com'è, o un testo. Le fasi che non dipendono da altre partono insieme.
6. **Controllo.** Un collega controlla la bozza confrontandola con quello che si era deciso. Se trova problemi, l'autore la corregge: al massimo due giri, poi decide una persona.
7. **Approvazione.** Di base la bozza la legge prima l'amministratore: la corregge, la manda al cliente o la rimanda indietro. Il cliente la approva o scrive che cosa cambiare, e l'agente prepara una nuova versione. Quando approva, partono le fasi che la aspettavano. Con «Manda le bozze al cliente senza passare da te» il passaggio dell'amministratore non c'è.
8. **Testi legali.** Quando il cliente ha approvato tutto, Livia legge i lavori dei colleghi, decide quali testi legali servono e li scrive. Li approva sempre una persona.

### Come lavorano gli agenti

- Un agente ha un compito, le istruzioni della casa («Istruzioni per tutti»), le sue istruzioni, i suoi strumenti e le sue skill. Modello, strumenti, skill e limiti si scelgono per ognuno dalla pagina di amministrazione. Le regole del sistema stanno sopra a tutto e non si possono togliere.
- Una **skill** spiega come si fa bene un lavoro. L'agente vede solo il titolo e quando usarlo; legge il testo quando gli serve. Quelle di base sono in `server/skills/`.
- Con gli **strumenti** un agente fa una domanda a un collega e aspetta la risposta, scrive in bacheca, prende appunti con la fonte, legge i lavori finiti e il catalogo, fa una domanda al cliente. Ogni strumento lavora solo sull'ufficio del suo compito: un agente non può nominare un altro ufficio.
- Le domande al cliente passano dall'amministratore, se l'invio diretto è spento. L'agente si ferma e riprende quando arriva la risposta, anche dopo giorni.
- Tutto quello che un agente legge, dice e fa è salvato prima di andare avanti. Dopo un riavvio il lavoro riparte da lì e nessuno strumento si usa due volte. Il **Registro degli agenti**, nella pagina dell'ufficio, lo mostra.
- Chi approva lo scrive solo il server. Un testo che dice «approvato» non approva niente.
- Un agente che ripete la stessa chiamata, che supera i suoi passaggi o che arriva al tetto di spesa viene fermato.
- Il cliente può scrivere agli agenti (20 messaggi al giorno). Se serve una decisione, il messaggio arriva in «Richieste» e risponde una persona.

Altre regole:

- Gli esperti leggono solo la richiesta: mai l'email né il nome del cliente.
- Le domande della squadra arrivano al cliente solo quando l'amministratore le manda (può correggerle o toglierle). Con l'invio automatico acceso, arrivano insieme al preventivo. Il cliente risponde una volta sola a ognuna, dalla scheda Progetto. Le risposte entrano in tutti i passi che vengono dopo. Se il preventivo è ancora in bozza, l'amministratore può farlo rifare: la vecchia bozza resta tra le versioni sostituite.
- Il cliente non legge quello che gli agenti si dicono. Vede chi chiede a chi e, se c'è, una frase scritta per lui. Delle decisioni legge solo una frase per ognuna, dopo l'invio del preventivo. Se la frase parla di ore o di soldi, il server non la mostra.
- Le risposte del modello sono controllate. Una risposta che non si può usare ferma il passo.
- Se un passo non riesce, la riunione si ferma, l'amministratore riceve una mail e nella pagina di amministrazione c'è «Riprova». La riunione riprende dal passo fermo: quello che è già fatto resta.
- Dopo un riavvio del server, le riunioni rimaste a metà ripartono da sole.
- Al massimo N riunioni automatiche al giorno (impostazione «riunioni al giorno», di base 30). Oltre, la riunione aspetta il via dell'amministratore.
- Ogni ufficio ha un tetto di spesa per i modelli: 1,50 dollari prima dell'acconto, 10 dollari in tutto (impostazioni). Prima di ogni richiesta il server calcola quanto può costare al massimo. Se non ci sta, la squadra si ferma: l'amministratore alza il tetto e preme «Riprova». Riceve una mail all'80% e una al tetto. Il cliente non vede i costi.
- La pagina di amministrazione si apre su **Oggi**: che cosa aspetta una persona (richieste, preventivi, bozze e documenti da leggere, domande degli agenti da mandare, modifiche chieste, risposte del cliente alla squadra, riunioni in attesa, preventivi scaduti, acconti pagati senza lavoro partito, lavori pronti da consegnare), che cosa è fermo e perché, i soldi, il costo dei modelli e che cosa fa ogni agente. Legge solo dati già salvati: non usa i modelli. Le domande che gli agenti non possono risolvere entrano anche in «Richieste», dove si chiudono con «Fatto». Una modifica chiesta dal cliente si chiude con «Fatto» accanto alla domanda. **Metti da parte**, nell'ufficio, toglie da «Oggi» quello che aspetta in quel momento: se succede qualcosa di nuovo, l'ufficio torna. Se l'acconto è arrivato ma il lavoro no (per esempio il cliente ha pagato una versione sostituita), l'ufficio mostra **Avvia il lavoro**.
- «Ferma tutti», in alto nella pagina di amministrazione, ferma ogni richiesta ai modelli. Nina invita a scrivere a info@inkarma.it e le riunioni aspettano, anche dopo un riavvio. Con «Riaccendi» quello che era in pausa riparte da solo, un ufficio dopo l'altro.
- Mentre lavorano, i robot si vedono nell'ufficio del cliente. Le pagine aperte si aggiornano da sole.
- Il cliente fa domande sul preventivo dalla scheda **Progetto**: al massimo 10 per preventivo e 3 al minuto. Giulio risponde ma non cambia il prezzo. Se gli agenti sono fermi o l'ufficio è al tetto di spesa, la domanda resta salvata, l'amministratore la riceve per mail e il cliente legge che gli risponde una persona via email. Se il cliente chiede modifiche, l'amministratore riceve una mail.
- Quando l'acconto è pagato, il cliente riceve una conferma e l'amministratore riceve il piano con i compiti (mai un token).
- Il cliente non vede mai una bozza che nessuno gli ha mandato: né il titolo né il testo. Vede però quale robot ci sta lavorando e per quale fase. Le versioni che ha ricevuto restano nel suo ufficio.
- Una pagina fatta da un agente si apre isolata dal resto: non può eseguire codice né chiamare altri siti.
- Se in un testo manca un dato («[DA COMPLETARE»), non parte finché una persona non lo scrive o non toglie la frase.
- Un controllo non riuscito non ferma il lavoro: la mail all'amministratore dice di leggere quella bozza con più attenzione.
- Un documento o un testo legale approvato non si può più cambiare. Se due persone correggono lo stesso testo, la seconda viene avvisata e non cancella il lavoro della prima.
- Dopo l'inizio del lavoro ogni fase ha uno stato: da fare, in corso, in controllo (per il cliente: «Una persona controlla»), dal cliente, fatta.
- Se l'amministratore segna il lavoro come consegnato mentre ci sono bozze, la pagina lo avvisa prima.

### Pagare

- Il cliente paga dalla scheda **Progetto** con Stripe: prima l'acconto (metà del totale), poi il saldo. Stripe riceve solo l'email del cliente, il nome del progetto e l'importo. Gli importi li calcola il server dal preventivo.
- L'acconto si paga quando il preventivo è arrivato e non è scaduto (30 giorni). Il saldo si paga quando l'amministratore segna il lavoro come consegnato: in quel momento il cliente riceve una mail.
- Dopo il pagamento Stripe riporta il cliente al suo ufficio. Il pagamento conta solo quando Stripe lo conferma al server (con una firma). Poi l'ufficio si aggiorna da solo: con l'acconto parte il lavoro, con il saldo il progetto è chiuso e il cliente riceve un grazie.
- Senza Stripe configurato, il cliente legge che lo ricontattiamo. L'amministratore può segnare a mano «acconto ricevuto» o «saldo ricevuto» (per esempio dopo un bonifico): succede lo stesso che con Stripe.
- Se l'importo confermato da Stripe non è quello giusto, o se un pagamento arriva due volte, il pagamento non conta e l'amministratore riceve una mail.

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
| Livia | Testi legali |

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

## Guida

Una pagina spiega tutto quello che Office3D fa oggi, con ricerca e filtri. Si apre da **/guida.html**. L’ufficio non ha un link verso la guida.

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
