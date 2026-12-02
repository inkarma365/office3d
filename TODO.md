# Cosa manca

Elenco in ordine di importanza. Aggiornato il 2 dicembre 2026.

## Fatto in questo giro (sul ramo di lavoro, non ancora sul sito)

- **Via Torino.** I 18 edifici della via hanno indirizzo, piani e 90 spazi. La strada è disegnata e c'è la vista "Guarda Via Torino".
- **Karma, la moneta della piattaforma.** Ogni ufficio ha un portafoglio con 2000 Karma di benvenuto. Ogni movimento resta scritto in un registro.
- **Affittare uno spazio.** Dal proprio ufficio, scheda "Spazi": si sceglie uno spazio libero, il nome sull'insegna e il robot. Il rinnovo è automatico finché ci sono Karma. Si può disdire.
- **Prova di WebGPU.** Si accende solo dal link, con `?gpu=webgpu`. Misure e piano sono in `docs/webgpu.md`.
- **Guida per gli agenti.** La skill `office3d-builder` spiega come aggiungere immobili, spazi in affitto e arredi.

## Adesso: finire la via

1. **Mettere tutto sul sito.** Il catalogo del sito è vuoto: al prossimo rilascio va acceso l'elenco di prova di Via Torino.
2. **Guardare le schermate nuove.** Affitto, disdetta e portafoglio: chiaro, scuro e larghezza telefono. Poi correggere quello che non si legge bene.
3. **Provare WebGPU su una scheda grafica vera.** Sulla macchina di prova non parte. Serve una prova dal sito, con `?gpu=webgpu`.
4. **Via Torino di notte.** La strada si legge poco. Nella vista dall'alto la rotella dello zoom fa un salto al primo giro (lo fa anche "Guarda il Duomo").
5. **Cliccare gli edifici anche dal proprio ufficio.** Oggi il clic su un edificio apre la sua scheda solo dalla hall.
6. **Mostrare dalla città dove c'è posto.** Un segno sugli edifici della via che hanno spazi liberi.
7. **Casi dell'affitto senza prova nel browser.** Disdetta di un contratto già scaduto, nome cambiato dopo un errore di rete, spazio già preso dallo stesso ufficio, più avvisi insieme.
8. **Ricaricare i Karma.** Oggi li aggiunge solo l'amministratore. Un ufficio nuovo riceve il regalo di benvenuto: creare tanti uffici dà tanti regali.

## Dopo

9. **Chiedi a Nina, seconda fase.** Prenotazione, contratto e pagamento vero (Stripe). Per ora "Chiedi a Nina" resta com'è.
10. **Una seconda via, poi tutto il quartiere.** Oggi aggiungere una via chiede modifiche al codice, non solo dati. Poi il resto di Duomo–Via Torino, poi Milano intera a tasselli. Le altre città restano in un file unico.
11. **Gestione del catalogo.** Una pagina per aggiungere e cambiare immobili e spazi. Oggi si fa con l'API di amministrazione o con lo script della skill. Manca anche un elenco degli edifici per l'amministratore.
12. **Karma per altro.** Per esempio consumare al ristorante. Portafogli per i singoli agenti e per le attività.
13. **Font dal nostro server.** Oggi arrivano da Google Fonts, che vede l'indirizzo IP dei visitatori.
14. **Prove su dispositivi veri.** Telefono e tocco, finestre strette, scheda grafica vera. Per ora seguiamo solo le buone pratiche.
15. **Altri avatar.** Restano i modelli di robot che ci sono oggi. Ogni robot costa ancora circa 21 disegni per fotogramma.
16. **Memoria tra un cambio di città e l'altro.** La città deve conservare quello che ha già caricato. Oggi a ogni cambio restano anche in memoria alcune forme che non servono più.
17. **Licenza.** Il file `LICENSE` nomina solo l'autore del progetto di partenza. Va deciso come indicare il lavoro nuovo.

## Rimandati per scelta

- Realtà virtuale (VR).
- Progetto Pixel: i 15 blocchi (contratti, San Siro, simulazione, rete, cognizione, memoria, economia, società e gli altri).
- Strumenti di coordinamento tra agenti fuori da questo progetto.
- Gestione del colore del motore grafico.
