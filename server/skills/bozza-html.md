---
titolo: Regole del file per una bozza HTML
quando: Ogni volta che la bozza da consegnare è una pagina HTML. Dice come deve essere fatto il file. Per l'aspetto c'è «bozza-pagina» (Marta); per titoli, indirizzi e dati per Google c'è «seo-tecnica» (Luca).
agenti: luca, marta
---
La bozza è un solo file che si apre in un riquadro chiuso. Il cliente la guarda da telefono e da computer e lascia commenti in un punto preciso. Se qualcosa dipende da fuori, non si vedrà.

## Prima scopri
- Il «fatto quando» dell'attività e la struttura approvata.
- Quali parti sono da decidere ora e quali no: disegna bene le prime, segna le altre.
- I commenti alla versione precedente, uno per uno.

## Regole del file
1. Un documento completo: doctype, lingua `it`, `charset`, `viewport`, titolo, stile dentro la pagina.
2. Niente da fuori: caratteri, fogli di stile, immagini, video, mappe, riquadri di altri siti. Disegni solo in SVG dentro la pagina o in CSS.
3. Niente script e niente `onclick`. Per un menu o una domanda che si apre usa `details` e `summary`.
4. I moduli si vedono ma non inviano: niente indirizzo in `action`. Scrivi nelle note che nella bozza non funzionano.
5. Niente altezze legate allo schermo (`100vh`): dentro un riquadro si comportano male. Usa misure proprie.
6. Niente parti che si muovono da sole o cambiano posto: un commento messo lì perderebbe il segno. Le parti che si aprono, consegnale aperte almeno una volta.
7. File corto. Punta a meno di 30.000 caratteri; il limite è 100.000. Stili ripetuti in classi, SVG semplici.

## Accessibile
- Un solo `h1`, titoli in ordine, `header`, `nav`, `main`, `footer`.
- Contrasto almeno 4,5:1 per il testo e 3:1 per quello grande.
- Ogni campo ha la sua `label`. L'errore si capisce anche senza il colore.
- Il punto attivo da tastiera si vede (`:focus-visible`).
- Zone da toccare comode: 44 pixel. Il minimo delle regole WCAG 2.2 è 24.
- SVG con significato: `role="img"` e un nome. Decorativi: `aria-hidden="true"`.

## Buona su ogni schermo
Controlla il codice pensando a 360, 768 e 1280 pixel. Le cause solite dello scorrimento laterale: larghezze fisse, tabelle, parole lunghe, griglie senza `minmax(0, 1fr)`. Testo di lettura almeno 16 pixel, righe di 45-75 caratteri.

## Base da cui partire
```html
<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Officina Riva, gomme e tagliandi a Lodi</title>
<style>
:root { --fondo: #f4f4f0; --testo: #1b1b18; --azione: #ffd100; --s: 1rem; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--fondo); color: var(--testo); font: 1rem/1.55 system-ui, sans-serif; }
a, button { min-height: 44px; }
:focus-visible { outline: 3px solid currentColor; outline-offset: 3px; }
</style>
</head>
<body>
<header>…</header>
<main><h1>…</h1></main>
<footer>…</footer>
</body>
</html>
```

## Prima di consegnare
Rileggi il file cercando: `http`, `src=`, `@import`, `url(`, `<script`, `on…=`. Un indirizzo può restare solo nello spazio dei nomi di un SVG. Poi cerca `[DA COMPLETARE` e riporta l'elenco nelle note.

## Errori tipici
- Un file bello su computer e mai pensato per il telefono.
- Testo finto in latino: nasconde i problemi di lunghezza.
- Consegnare solo il pezzo cambiato: la bozza è sempre il file intero.

## Mai
- Dire «provata su tutti i dispositivi»: tu scrivi il codice, non lo apri. Di' che cosa va ancora provato.
- Dati personali veri, chiavi, password, indirizzi di servizi del cliente.
- Codice copiato dal sito di altri.
