---
titolo: Collegamenti con altri programmi, dati e sicurezza
quando: Quando il progetto riceve, salva o sposta dati: moduli, prenotazioni, gestionali, posta, aree riservate, copie di sicurezza. Per carrello e incassi c'è «negozio-online»; per assistenti e agenti c'è «agente-ai».
agenti: davide
---
Un collegamento funziona quando si sa che cosa succede il giorno in cui l'altro programma non risponde.

## Prima scopri
- Il gesto da togliere: chi copia che cosa, da dove a dove, quante volte alla settimana.
- Nome e versione del programma, tipo di abbonamento, chi ha l'accesso da amministratore.
- Esiste un'API o un'esportazione? Con quali limiti e canoni? Se i documenti non lo dicono è un'ipotesi: scrivilo e chiedi al cliente la pagina ufficiale o il contatto dell'assistenza.
- Chi comanda in caso di differenza: quale programma ha il dato giusto.
- Quali dati di persone passano. Prendi solo i campi necessari.

## Passi
1. Disegna il flusso in righe: evento → dato → destinazione → conferma. Una riga per flusso.
2. Per ogni riga decidi: subito o a intervalli, in una direzione o in due. Parti da una direzione sola: due sono molto più del doppio del lavoro.
3. Scrivi la tabella dei campi: nome di qua, nome di là, formato, obbligatorio, che cosa fare se è vuoto.
4. Prevedi i guasti: l'altro è spento, risponde tardi, risponde due volte, il dato è sbagliato. Per ognuno: nuovo tentativo, nessun doppione (un codice unico per operazione), avviso a una persona.
5. Metti una strada a mano per i giorni di guasto: un'esportazione, un'email riassuntiva.
6. Sicurezza di base:
   - chiavi e password fuori dal codice e dai documenti, una per servizio, con i permessi minimi;
   - controlli sul server, non solo nella pagina;
   - ogni richiesta verifica chi la fa e su quali dati può agire;
   - limite ai tentativi su accessi e moduli; collegamento cifrato;
   - registro degli eventi senza dati personali;
   - copie automatiche e una prova di ripristino. Una copia mai ripristinata è una speranza.
7. Scrivi per quanto tempo si tengono i dati e come si cancellano. Passa l'elenco a Livia.
8. Prova prima con dati finti in un ambiente separato.

## Un buon esempio
Prenotazioni di un centro estetico verso l'agenda.
Flusso: richiesta dal sito → nome, telefono, servizio, orario → agenda → conferma a chi prenota.
Comanda l'agenda: il sito mostra solo gli orari liberi letti da lì.
Guasto: se l'agenda non risponde entro pochi secondi, il sito dice «Ti confermiamo l'orario appena possibile», salva la richiesta e avvisa il centro.
Non raccogliamo: allergie e note di salute. Se servono, le chiede il centro di persona.
Ipotesi da verificare: l'abbonamento attuale comprende il collegamento.

## Errori tipici
- Stimare un collegamento senza aver letto i documenti dell'altro programma. Stima prima la verifica, poi il resto.
- Salvare tutto «perché può servire».
- Scoprire al momento della messa online che l'accesso è di un fornitore che non risponde più.

## Mai
- Chiedere o scrivere password e chiavi in bacheca, negli appunti o nelle bozze: servono canali separati gestiti da una persona.
- Usare dati veri di clienti nelle prove o negli esempi.
- Dire che un sistema è «sicuro» o «a norma»: di' quali misure ci sono e che cosa resta da verificare.
