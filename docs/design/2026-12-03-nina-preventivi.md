# Da Nina al lavoro pagato: progetto

Data: 3 dicembre 2026. Ramo: `feat/nina-preventivi`.

## Scopo

Un cliente parla con Nina. Nina raccoglie la richiesta. Poi l'ufficio fa da solo:
riunione degli esperti, procedura, preventivo, pagamento dell'acconto, lavoro.
L'amministratore sceglie da una pagina con password il modello LLM di ogni agente e i suoi prompt.

## Il percorso

| Fase (`stage`) | Che cosa succede | Chi |
|---|---|---|
| `brief` | Nina salva la richiesta e apre l'ufficio del cliente (c'è già) | Nina |
| `meeting` | Nina convoca gli esperti adatti. Ognuno dice la sua. Paolo scrive la procedura | Nina, esperti, Paolo |
| `quote_draft` | Giulio scrive il preventivo. Resta in bozza finché l'amministratore lo approva | Giulio |
| `quote` | Il preventivo arriva al cliente per mail e nel suo ufficio. Il cliente può fare domande | Giulio |
| `paid` | Il cliente ha pagato l'acconto del 50% con Stripe | Stripe |
| `working` | Ogni esperto scrive il suo documento. Il codice lo fanno gli agenti esterni | esperti |
| `review` | In revisione (lo decide l'amministratore) | admin |
| `done` | Consegnato. Il cliente riceve il link per il saldo | admin |
| `settled` | Saldo pagato | Stripe |

`accepted` resta valido (serve se l'amministratore cambia fase a mano).

## Scelte dell'utente

1. **Approvazione del preventivo: interruttore nell'admin.** Di base il preventivo aspetta l'approvazione. L'invio automatico si accende dall'admin.
2. **Lavoro dopo l'acconto: documenti subito, codice fuori.** Ogni esperto produce il suo documento con OpenRouter. Il cliente lo vede nel suo ufficio. Il codice lo fanno gli agenti esterni con l'API dell'orchestratore che c'è già. L'amministratore riceve una mail con i compiti.
3. **Saldo: secondo link Stripe alla consegna.**

## Scelte mie (da correggere se sbagliate)

- **Niente pacchetti nuovi.** Stripe si usa con `fetch` e `node:crypto`. Niente SDK.
- **Password dell'admin in `.env`** (`ADMIN_PASSWORD`). Il login dà un cookie di sessione. `ADMIN_TOKEN` resta per gli script.
- **I prezzi non li inventa il modello.** L'admin ha un campo "Listino e regole di prezzo". Giulio lo riceve nel prompt. Il server ricalcola somme, IVA e acconto.
- **IVA.** Il preventivo mostra imponibile, IVA (22%, si cambia dall'admin) e totale. L'acconto è il 50% del totale.
- **Riservatezza.** Agli esperti non arriva l'email del cliente: solo la richiesta.
- **Senza chiavi Stripe** il cliente legge che lo ricontattiamo. L'amministratore può segnare a mano "acconto ricevuto" (bonifico): il lavoro parte lo stesso.
- **Limite di spesa.** Al massimo N riunioni automatiche al giorno (di base 30). Oltre, la riunione aspetta il via dall'admin.
- **Errori del modello.** Due nuovi tentativi, poi la fase si ferma, l'amministratore riceve una mail e nell'admin c'è "Riprova".
- **Domande del cliente.** Giulio risponde ma non cambia il prezzo. Se il cliente chiede modifiche, l'amministratore riceve una mail e può mandare una nuova versione del preventivo.
- **Stripe riceve** email del cliente, nome del progetto e importo. È una destinazione nuova: va scritta nella regola 6 di `AGENTS.md`.

## Non in questo giro

Codice del prodotto scritto dentro Office3D. Fatture. Rimborsi. Più valute. Riunione animata in 3D con movimenti nuovi dei robot (si usano gli eventi che la pagina conosce già).

## Dati (passo 3 dello schema, `server/schema.js`)

Mai toccare i passi 1 e 2. Soldi in centesimi interi, valuta EUR.

```
agents(id PK, model, system_prompt, temperature, max_tokens, updated_at)        -- solo le righe cambiate dall'admin
prompts(agent_id, step, text, updated_at, PK(agent_id, step))                   -- idem
settings(key PK, value, updated_at)                                              -- JSON
meetings(session_id PK, status, attendees, contributions, procedure, error, updated_at)
quotes(id PK, session_id, version, status, items, net_cents, vat_percent, vat_cents, total_cents,
       deposit_cents, tempi, note, valid_until, created_at, sent_at, UNIQUE(session_id, version))
quote_questions(id PK, session_id, quote_id, question, answer, wants_change, created_at)
payments(id PK, session_id, quote_id, kind, amount_cents, method, status, stripe_session_id UNIQUE,
         stripe_event_id, created_at, paid_at)
documents(id PK, session_id, member_id, title, body, created_at)
```

- `meetings.status`: `pending | running | done | error | waiting` (`waiting` = oltre il limite del giorno).
- `quotes.status`: `draft | sent | superseded | accepted`. Una sola `sent` o `accepted` per ufficio.
- `payments.kind`: `deposit | balance`. `method`: `stripe | manual`. `status`: `pending | paid`.
- `settings`: `quote_auto_send` (bool, false), `price_list` (testo), `vat_percent` (22), `meetings_per_day` (30), `cap_before_deposit_cents` (50) e `cap_total_cents` (300), in centesimi di dollaro, `agents_paused` (bool, false).

## Moduli del server

### `server/llm.js` (pacchetto A)

```js
createLlm({ cfg, settings, fetchImpl })
  .chat({ agentId, step, vars, messages?, tools?, json? }) -> { content, tool_calls? }
```

- Prende modello, prompt di sistema, temperatura e `max_tokens` dell'agente da `settings.agent(agentId)`.
- Il messaggio utente è il modello di testo del passo (`settings.prompt(agentId, step)`) con i segnaposto `{{nome}}` sostituiti da `vars`. Un segnaposto sconosciuto resta vuoto.
- `messages` (solo Nina) è la conversazione già fatta: in quel caso il modello di testo avvolge l'ultimo messaggio del cliente (`{{messaggio}}`).
- `json: true` chiede un oggetto JSON e lo legge; se non è JSON valido, errore.
- Due nuovi tentativi su errore di rete, 429 e 5xx. Tempo massimo 60 secondi.

### `server/settings.js` (pacchetto A)

```js
createSettings(db.raw, { team, defaults })
  .agents() -> [{ id, name, role, model, system_prompt, temperature, max_tokens, steps: [{ step, label, text, placeholders, custom }] , custom }]
  .agent(id), .prompt(agentId, step)
  .saveAgent(id, { model?, system_prompt?, temperature?, max_tokens?, prompts?: { [step]: text } })   // controlla tutto, errori in italiano
  .resetAgent(id)                                                                                    // torna ai valori di base
  .get(key), .set(key, value), .all()
```

- I valori di base stanno in `server/prompts.js` (testi in italiano). Il modello di base è `cfg.openrouter.model`.
- Agenti: `nina` e gli 8 di `server/team.json`.
- Passi: `nina`: `accoglienza`, `convocazione`. Ogni esperto: `riunione`, `lavoro`. `paolo` anche `procedura`. `giulio` anche `preventivo`, `risposta`.
- Limiti: modello `^[\w.:/-]{3,100}$`, prompt fino a 12000 caratteri, temperatura 0–2, `max_tokens` 100–8000.
- Il prompt di sistema di Nina di base è quello di oggi, con una modifica: dice che la squadra si riunisce e poi arriva il preventivo.

### Accesso admin (pacchetto A)

- `POST /api/admin/login { password }`: 5 tentativi al minuto per indirizzo. Confronto a tempo costante. Risposta: cookie `o3d_admin` (`HttpOnly`, `SameSite=Strict`, `Secure` se il sito è https, `Path=/api/admin`, 12 ore). Le sessioni stanno in memoria (solo l'hash).
- `POST /api/admin/logout`, `GET /api/admin/me`.
- Una funzione sola `adminOk(req)` per tutte le route admin: vale il `Bearer ADMIN_TOKEN` oppure il cookie. Con il cookie, le richieste che scrivono devono avere `Origin` uguale al sito.
- Senza `ADMIN_PASSWORD` il login risponde 403 con un testo chiaro.
- `GET /admin` serve `web/admin.html`.

### API admin di A

```
GET  /api/admin/agents                 -> { agents }
PUT  /api/admin/agents/<id>            -> { agent }       corpo come saveAgent
POST /api/admin/agents/<id>/reset      -> { agent }
GET  /api/admin/models                 -> { models: [{ id, name }] }   elenco di OpenRouter, in memoria per 1 ora; se non risponde: []
GET  /api/admin/settings               -> { settings, status: { openrouter, smtp, stripe, stripeWebhook } }   solo sì/no, mai i segreti
PUT  /api/admin/settings               -> { settings }
POST /api/admin/test-mail { to }       -> { sent }
```

### `server/pipeline.js` (pacchetto B)

```js
createPipeline({ db, llm, settings, team, tenants, mailer, cfg, log, now })
  .start(sessionId)                      // dopo openSession: non blocca la risposta della chat
  .retry(sessionId)                      // dall'admin, riparte dal passo fallito
  .approveQuote(sessionId, edits?)       // bozza -> inviato: mail al cliente
  .reviseQuote(sessionId, edits)         // nuova versione, la vecchia diventa superseded
  .ask(sessionId, question)              // domanda del cliente -> risposta di Giulio
  .depositPaid(sessionId, payment)       // paid -> working: mail, poi i documenti
  .resume()                              // all'avvio: riprende le riunioni rimaste a metà
  .view(sessionId)                       // per l'admin: tutto
  .publicView(sessionId)                 // per la pagina del cliente: niente email, niente errori interni
```

Passi di `start`:

1. **Convocazione.** Nina (`json`) sceglie da 2 a 5 esperti e scrive l'ordine del giorno. Paolo e Giulio ci sono sempre. Se il modello sbaglia, si usa una tabella fissa servizio → esperti.
2. **Riunione.** Un intervento per esperto, in fila. Ognuno legge la richiesta e gli interventi di prima. Risposta `json`: `{ attivita: [{ titolo, ore }], rischi, domande }`.
3. **Procedura.** Paolo (`json`): `{ fasi: [{ titolo, responsabile, attivita, consegna, ore }], tempi }`. `responsabile` è l'id di un membro della squadra.
4. **Preventivo.** Giulio (`json`): `{ voci: [{ descrizione, ore, importo_cents }], tempi, note }`. Il server controlla: da 1 a 30 voci, importi interi positivi, totale tra 100 € e 200 000 €. Il server calcola imponibile, IVA, totale e acconto (metà, arrotondata al centesimo).
5. Se `quote_auto_send` è spento: fase `quote_draft` e mail all'amministratore. Se è acceso: `approveQuote`.

A ogni passo il server salva lo stato, manda gli eventi dell'ufficio (`store.ingest`: il robot dell'esperto lavora, con `office_activity` in italiano; `CoordinationMail` tra chi parla) e avvisa le pagine aperte (`{ type: 'office', office }`).

`depositPaid`: mail al cliente (conferma) e all'amministratore (compiti per gli agenti esterni; il token dell'orchestratore non va nella mail). Poi, per ogni fase della procedura, il responsabile scrive il suo documento (testo, fino a 20 000 caratteri). Il documento va in `documents`.

### API di B

```
GET  /api/admin/sessions/<id>                    -> pipeline.view
POST /api/admin/sessions/<id>/retry
POST /api/admin/sessions/<id>/quote/approve      corpo facoltativo: { voci, tempi, note }
POST /api/admin/sessions/<id>/quote/revise       corpo: { voci, tempi, note }, e manda la nuova versione
GET  /api/s/<id>/project                         (chiave del cliente) -> pipeline.publicView
GET  /api/s/<id>/documents/<n>                   (chiave del cliente) -> { title, body, member }
POST /api/s/<id>/quote/questions { text }        (chiave del cliente) 10 domande per preventivo, 1000 caratteri, 3 al minuto
```

`publicView`: `{ stage, meeting: { status, attendees, procedure }, quote: { version, voci, net, vat, total, deposit, tempi, note, validUntil } | null, questions: [{ question, answer }], documents: [{ n, title, member }], payments: { deposit, balance } , canPay }`.
Il preventivo in bozza non si vede dalla pagina del cliente.

### Stripe (pacchetto C)

`server/stripe.js`:

```js
createStripe({ secretKey, webhookSecret, fetchImpl, now })
  .configured
  .checkout({ amountCents, description, email, successUrl, cancelUrl, metadata, idempotencyKey }) -> { id, url }
  .verify(rawBody, signatureHeader) -> event | null     // HMAC-SHA256, tolleranza 5 minuti, confronto a tempo costante
```

```
POST /api/s/<id>/pay { kind: 'deposit' | 'balance' }   (chiave del cliente) -> { url }
POST /api/stripe/webhook                               firma di Stripe sul corpo così com'è; nessun altro accesso
POST /api/admin/sessions/<id>/payments { kind }        segna pagato a mano (method 'manual')
```

- `deposit` si paga solo con un preventivo `sent` e fase `quote`. `balance` solo in fase `done`. Importo del saldo: totale meno acconto.
- Il webhook accetta `checkout.session.completed` e `checkout.session.async_payment_succeeded` con `payment_status: 'paid'`. Controlla che `stripe_session_id` e importo siano quelli salvati. Lo stesso evento due volte non fa niente.
- Acconto pagato: preventivo `accepted`, fase `paid`, poi `pipeline.depositPaid`. Saldo pagato: fase `settled`.
- Quando l'admin porta la fase a `done`: mail al cliente con l'invito a pagare il saldo dal suo ufficio.
- Variabili nuove in `.env.example`: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `ADMIN_PASSWORD`.

## Pagine

### `/admin` (pacchetto D): `web/admin.html`, `web/admin.css`, `web/js/admin.js`

Una pagina sola, in italiano semplice, con i token di `web/office.css`. Niente 3D.

- **Accesso**: password.
- **Uffici**: elenco con fase. Un ufficio aperto mostra richiesta, riunione, procedura, preventivo (si modifica voce per voce; "Approva e invia" o "Manda nuova versione"), domande del cliente, pagamenti ("Segna acconto ricevuto"), documenti, "Riprova", cambio di fase, nuovo link del cliente, nuovo token dell'orchestratore.
- **Agenti**: per ogni agente il modello (elenco di OpenRouter con ricerca, più testo libero), il prompt di sistema, i prompt utente dei suoi passi con l'elenco dei segnaposto, "Salva" e "Ripristina".
- **Impostazioni**: invio automatico del preventivo, listino, IVA, riunioni al giorno, tetti di spesa, stato di OpenRouter, posta e Stripe, "Manda una mail di prova".

### Ufficio del cliente (pacchetto E): `web/js/office3d.js`, `web/office.css`

Nella scheda **Progetto**:

- la fase, con i nomi nuovi;
- **Riunione**: chi ha partecipato e le fasi della procedura;
- **Preventivo**: voci, imponibile, IVA, totale, acconto, il pulsante "Accetta e paga l'acconto", le domande con le risposte e il campo per una domanda nuova;
- **Documenti**: l'elenco; un clic apre il testo (mai come HTML del modello: testo con escape);
- in fase `done`: "Paga il saldo".

La pagina si aggiorna con il messaggio `{ type: 'office' }` che c'è già.

## Sicurezza

- Ogni route nuova controlla la sua chiave: cliente, orchestratore, admin (token o cookie) o firma di Stripe.
- Nessun segreto in codice, test, log o risposte. `GET /api/admin/settings` dice solo se una chiave c'è.
- Il testo del modello è testo non fidato: si mostra sempre con escape. Gli importi li calcola il server.
- Limiti di frequenza su login, domande e pagamento.

## Pacchetti di lavoro e ordine

1. **A** – impostazioni, `llm.js`, accesso admin, Nina con modello e prompt dall'admin.
2. **B** – riunione, procedura, preventivo, domande, documenti.
3. In parallelo: **C** Stripe, **D** pagina admin, **E** ufficio del cliente.

Ogni pacchetto ha i suoi test (`server/*.test.js`; per le pagine `tests/*.spec.mjs`). `npm test` deve passare.

## Contratti precisi (B, C, D ed E leggono qui)

Soldi sempre in centesimi interi (`*_cents`). Date in millisecondi (`at`, `created_at`…). Ogni errore è `{ "error": "testo in italiano" }`.

### `GET /api/s/<id>/project` (chiave del cliente, `Authorization: Bearer`)

```
{
  stage,
  meeting: null | { status: 'pending' | 'running' | 'done', attendees: [{ id, name, role }], agenda: [string],
                    procedure: null | { fasi: [{ titolo, responsabile: { id, name }, attivita, consegna }], tempi } },
  quote: null | { version, status: 'sent' | 'accepted', voci: [{ descrizione, importo_cents }], net_cents, vat_percent,
                  vat_cents, total_cents, deposit_cents, balance_cents, tempi, note, valid_until },
  questions: [{ question, answer, at }],
  questionsLeft: number,
  documents: [{ n, title, member: { id, name }, at }],
  payments: { deposit: 'none' | 'paid', balance: 'none' | 'paid' },
  canPay: { deposit: boolean, balance: boolean, online: boolean }
}
```

- Per il cliente `error` e `waiting` della riunione diventano `pending`. Le ore non si vedono. La bozza non si vede.
- `online` dice se Stripe è configurato. `canPay.deposit` è vero con un preventivo `sent`, fase `quote` e acconto non pagato. `canPay.balance` è vero in fase `done` con saldo non pagato.
- Quando cambia qualcosa (fase, riunione, preventivo, risposta, documento, pagamento) il server manda alle pagine aperte il messaggio che c'è già, `{ type: 'office', office: { id, brief } }`. La pagina allora rilegge `/project`.
- `POST /api/s/<id>/quote/questions { text }` → `201 { question, answer, at, questionsLeft }`.
- `GET /api/s/<id>/documents/<n>` → `{ n, title, body, member: { id, name }, at }`.
- `POST /api/s/<id>/pay { kind }` → `200 { url }`. La pagina va a quell'indirizzo. Senza Stripe: `503` con un testo per il cliente. Stripe riporta il cliente a `/s/<id>?pagato=1` oppure `/s/<id>?pagato=0` (la chiave resta nel browser).

### `GET /api/admin/sessions/<id>`

```
{
  session: { id, created_at, client_name, company, email, project, stage, brief },
  meeting: null | { status, error, attendees: [{ id, name, role }], agenda: [string],
                    contributions: [{ member: { id, name }, attivita: [{ titolo, ore }], rischi: [string], domande: [string] }],
                    procedure: null | { fasi: [{ titolo, responsabile: { id, name }, attivita, consegna, ore }], tempi } },
  quotes: [{ id, version, status, voci: [{ descrizione, ore, importo_cents }], net_cents, vat_percent, vat_cents,
             total_cents, deposit_cents, tempi, note, valid_until, created_at, sent_at }],        // la più nuova per prima
  questions: [{ id, quote_version, question, answer, wants_change, at }],
  payments: [{ id, kind, amount_cents, method, status, created_at, paid_at }],
  documents: [{ n, title, member: { id, name }, at }],
  work: { status: 'idle' | 'running' | 'done' | 'error', error }
}
```

- `GET /api/admin/sessions/<id>/documents/<n>` → come per il cliente.
- `POST /api/admin/sessions/<id>/retry` → `{ ok: true }`: riparte la riunione ferma (`error`, `waiting`) o il lavoro fermo.
- `POST .../quote/approve` e `.../quote/revise` → la vista intera, come il `GET`. Corpo: `{ voci: [{ descrizione, ore, importo_cents }], tempi, note }`.
- `POST .../payments { kind }` → la vista intera.
- Le route che c'erano già restano: `GET /api/admin/sessions`, `POST .../stage { stage }`, `.../viewer-link`, `.../orchestrator-token`.
