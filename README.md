# Office3D

L'ufficio digitale di inKarma, in 3D, in un palazzo nel centro di Milano. Online su **https://office.inkarma.it**.

- **Lobby (`/`)**: la squadra lavora in ufficio mentre Nina, all'accoglienza, parla con il visitatore nel pannello a destra.
  Raccoglie richiesta, obiettivi, tempi, budget ed email, poi apre l'ufficio personale del cliente e gli manda il link.
- **Ufficio del cliente (`/s/<id>#k=<chiave>`)**: lo stesso ufficio, con la squadra al lavoro sul suo progetto.
  Si apre solo con il link personale; la scheda "Progetto" e la lavagna della sala riunioni mostrano la richiesta.
- **Squadra fissa** (`server/team.json`): Paolo (direzione lavori), Giulio (commerciale), Sara (marketing), Alessi
  (amministrazione), Marta (design e UX), Luca (frontend), Davide (backend), Elena (test e qualità), Livia (testi legali), Nina (accoglienza).

Tutte le funzioni, spiegate in breve: [docs/features.md](docs/features.md).

Basato su [agent-office](https://github.com/regisBafutwabo/agent-office) di Regis Bafutwabo (licenza MIT, vedi `LICENSE`):
scena 3D, robot, arredi e pannelli vengono da lì. Città: edifici © contributori OpenStreetMap (ODbL), monumenti modellati a mano.

## Come è fatto

| Parte | Dove | Note |
|---|---|---|
| Scena 3D e pannelli | `web/` | JavaScript senza build, three.js 0.187 (moduli ES da `/vendor/three-<versione>/`), tutto procedurale (nessun file 3D) |
| Milano | `web/js/skyline.js`, `web/cities/milan.json` | edifici OSM (`npm run bake-city milan`), Duomo, Galleria, Velasca, Pirelli, Porta Nuova |
| Lobby, chat, scheda progetto | `web/js/office3d.js` | |
| Server | `server/` | Node 22, `ws`, SQLite integrato (`node:sqlite`), nodemailer |
| Chat di Nina | `server/onboarding.js` | OpenRouter, strumento `salva_brief`, limiti anti-abuso |
| Motore degli agenti | `server/harness/`, `server/pipeline.js` | nostro, senza librerie: strumenti, skill, attese lunghe, ripresa dopo un riavvio; modelli via OpenRouter |
| Messaggi ai clienti | `server/outbox.js`, `server/whatsapp.js` | email e, se configurato, WhatsApp |

### API per l'orchestratore (fase 2, T3 Code)

Ogni ufficio riceve eventi nel formato degli hook di Claude Code:

```
POST /api/s/<id>/hook
X-Office-Token: <token orchestratore>
{ "hook_event_name": "UserPromptSubmit", "session_id": "sara", "prompt": "Analisi dei concorrenti" }
```

- `session_id` uguale all'id di un membro (`giulio`, `sara`…) muove quel robot; oppure `office_member: "sara"`.
- Eventi: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse(Failure)`, `SubagentStart/Stop` (aiutanti),
  `Notification` (`notification_type: "client_input"` = aspetta il cliente), `Stop`, `SessionEnd`.
- Colleghi che si coordinano: `CoordinationMail` (`session_id` scrive a `to_session`, con `subject`) e `CoordinationConflict` (`session_id`, e `agent_id` se è un aiutante, aspetta il `file` tenuto da `holder_session`).
  Chi scrive si gira verso il collega e mostra l'oggetto (80 caratteri al massimo). Chi è bloccato legge «Aspetta: file è occupato da Nome», senza avvisare il cliente.
  Il collega viene cercato solo in questo ufficio: se non c'è, l'evento vale lo stesso. Si mostra solo il nome del file, mai il percorso.
- Extra: `office_activity` (testo mostrato), `office_title`, `office_messages`, `office_context`, `t3_thread`, `delegated_by`,
  `office_name`/`office_role` per qualcuno fuori dalla squadra.
- Prova: `node scripts/simulate.mjs <hook url> <token>`.

## Uso

```bash
npm ci
cp .env.example .env        # chiave OpenRouter, ADMIN_TOKEN, SMTP
npm start                   # http://127.0.0.1:3047
npm test                    # test unitari (server, città, scena)
npm run test:e2e            # test nel browser (prima volta: npx playwright install chromium)
node scripts/sessions.mjs list | new-link <id> | orch-token <id> | stage <id> <fase> | create "<progetto>" <email> "<descrizione>"
```

Deploy: `bash scripts/deploy.sh` (vedi `docs/deploy.md`).
