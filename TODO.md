# Cosa manca

Elenco in ordine di importanza. Aggiornato il 2 dicembre 2026.

## Fatto in questo giro

- **Via Torino.** I 18 edifici della via hanno indirizzo, piani e 90 spazi. La strada è disegnata e c'è la vista "Guarda Via Torino".
- **Karma, la moneta della piattaforma.** Ogni ufficio ha un portafoglio con 2000 Karma di benvenuto. Ogni movimento resta scritto in un registro.
- **Affittare uno spazio.** Dal proprio ufficio, scheda "Spazi": si sceglie uno spazio libero, il nome sull'insegna e il robot. Il rinnovo è automatico finché ci sono Karma. Si può disdire.
- **Prova di WebGPU.** Si accende solo dal link, con `?gpu=webgpu`. Misure e piano sono in `docs/webgpu.md`.
- **Guida per gli agenti.** La skill `office3d-builder` spiega come aggiungere immobili, spazi in affitto e arredi.
- **Dove c'è posto.** Con la scheda "Spazi" aperta, gli edifici con spazi liberi hanno un segno verde nella città. Un clic su un edificio apre la sua scheda anche dal proprio ufficio.

## Adesso: finire la via

1. **Provare sul sito.** Affittare, disdire e rinnovare dal proprio ufficio, con l'elenco di prova di Via Torino acceso.
2. **Provare WebGPU su una scheda grafica vera.** Sulla macchina di prova non parte. Serve una prova dal sito, con `?gpu=webgpu`.
3. **Via Torino di notte.** La strada si legge poco. Nella vista dall'alto la rotella dello zoom fa un salto al primo giro (lo fa anche "Guarda il Duomo"). Di giorno il segno verde è tenue sui tetti arancioni.
4. **Telefono.** La scena 3D prende metà schermo: nella scheda "Spazi" si vede circa un edificio alla volta.
5. **Ricaricare i Karma.** Oggi li aggiunge solo l'amministratore. Un ufficio nuovo riceve il regalo di benvenuto: creare tanti uffici dà tanti regali.
6. **Prove che mancano nel browser.** Un avviso dal vivo che cambia i segni verdi, il cambio di città con la scheda aperta, il clic su un edificio dall'ufficio di un cliente.

## Dopo

7. **Chiedi a Nina, seconda fase.** Prenotazione, contratto e pagamento vero (Stripe). Per ora "Chiedi a Nina" resta com'è.
8. **Una seconda via, poi tutto il quartiere.** Oggi aggiungere una via chiede modifiche al codice, non solo dati. Poi il resto di Duomo–Via Torino, poi Milano intera a tasselli. Le altre città restano in un file unico.
9. **Gestione del catalogo.** Una pagina per aggiungere e cambiare immobili e spazi. Oggi si fa con l'API di amministrazione o con lo script della skill. Manca anche un elenco degli edifici per l'amministratore.
10. **Karma per altro.** Per esempio consumare al ristorante. Portafogli per i singoli agenti e per le attività.
11. **Font dal nostro server.** Oggi arrivano da Google Fonts, che vede l'indirizzo IP dei visitatori.
12. **Prove su dispositivi veri.** Telefono e tocco, finestre strette, scheda grafica vera. Per ora seguiamo solo le buone pratiche.
13. **Altri avatar.** Restano i modelli di robot che ci sono oggi. Ogni robot costa ancora circa 21 disegni per fotogramma.
14. **Memoria tra un cambio di città e l'altro.** La città deve conservare quello che ha già caricato. Oggi a ogni cambio restano anche in memoria alcune forme che non servono più.
15. **Licenza.** Il file `LICENSE` nomina solo l'autore del progetto di partenza. Va deciso come indicare il lavoro nuovo.

## Rimandati per scelta

- Realtà virtuale (VR).
- Progetto Pixel: i 15 blocchi (contratti, San Siro, simulazione, rete, cognizione, memoria, economia, società e gli altri).
- Strumenti di coordinamento tra agenti fuori da questo progetto.
- Gestione del colore del motore grafico.
