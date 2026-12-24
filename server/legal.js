// Livia's skills: one for each kind of legal text, with what to weigh and what to write. She first reads the index of
// the colleagues' work and picks the skills and the pieces she needs (`legale_analisi`), then writes one text per skill
// and reads only those pieces (`legale_testi`). server/pipeline.js runs the two steps.
//
// The rules live here because the model must not rely on what it remembers: when a law changes, change it here. In December
// 2026 these were looked up again: online withdrawal (art. 54-bis), AI Act art. 50, accessibility, cookies, the end of ODR. Every text stays a draft until a person approves it, and a missing fact stays visible as [DA COMPLETARE: …].
import { clip, isObject } from './lib.js';

/** The documents of the phases are numbered from 0; the legal texts start here, so the two never meet (a procedure has 10 phases at most). */
export const LEGAL_PHASE = 100;
const MAX_TEXTS = 6, MAX_MATERIALS = 4;

const skill = (id, titolo, quando, valuta, scrivi, mai) => ({ id, titolo, quando, valuta, scrivi, mai });

// The order is part of the data: the position of a skill gives the number of its document. Add new ones at the end.
export const SKILLS = [
  skill('condizioni', 'Condizioni del servizio',
    'Sempre, insieme al preventivo: è il contratto tra inKarma e il cliente.',
    ['Chi è il cliente: un’impresa o un professionista, oppure un privato che compra per sé (consumatore). Se la richiesta non lo dice, scrivi le due strade separate.',
      'Quali servizi sono a progetto e quali al mese: per quelli al mese servono durata, rinnovo e disdetta.',
      'Che cosa deve fornire il cliente (testi, foto, accessi) e che cosa succede ai tempi se tarda.',
      'Che cosa resta fuori: dominio, hosting, spesa per gli annunci, canoni di programmi di altri.',
      'Per le imprese: le clausole che pesano su chi firma (limiti di responsabilità, recesso, sospensione, foro) valgono solo se approvate a parte (artt. 1341 e 1342 del codice civile).',
      'Per i consumatori: niente clausole che creano uno squilibrio a loro danno (artt. 33-36 del Codice del consumo); foro del consumatore; recesso di 14 giorni nei contratti a distanza (art. 52), con richiesta espressa se il lavoro comincia prima e con la quota dovuta per il lavoro già fatto (artt. 51 e 57).'],
    ['Oggetto: il lavoro descritto nel preventivo accettato, senza ripetere voci né importi.',
      'Come si conclude il contratto: accettazione del preventivo e acconto del 50%; saldo alla consegna.',
      'Tempi, materiali del cliente, giri di revisione, modifiche fuori dal preventivo (nuovo preventivo).',
      'Consegna e approvazione; difetti segnalati dopo la consegna e come si correggono.',
      'Diritti: che cosa passa al cliente e quando (dopo il saldo), che cosa resta di altri (caratteri, foto, programmi con licenza).',
      'Uso di agenti AI nel lavoro, con il controllo di una persona. Riservatezza. Dati personali: rinvio alla nomina a responsabile, se inKarma tratta dati per il cliente.',
      'Ritardi di pagamento (tra imprese: D.Lgs. 231/2002), sospensione, recesso, responsabilità, legge italiana e foro.',
      'In fondo, solo per le imprese, l’elenco delle clausole da approvare a parte, con il numero di ognuna.'],
    ['Non cambiare l’acconto del 50%.', 'Non escludere la responsabilità per dolo o colpa grave: sarebbe nullo (art. 1229 del codice civile).', 'Non scrivere importi: stanno nel preventivo.']),

  skill('privacy', 'Informativa privacy',
    'Il sito o il servizio raccoglie dati di persone: modulo di contatto, ordini, account, newsletter, statistiche, chat.',
    ['Quali dati si raccolgono e in quale punto del sito: cercali nei documenti dei colleghi, uno per uno.',
      'Per ogni uso, la base giuridica giusta (art. 6 del GDPR): contratto per un ordine, richiesta della persona per un contatto, obbligo di legge per le fatture, consenso per il marketing.',
      'Chi riceve i dati: hosting, posta, pagamenti, statistiche, corriere. Se un fornitore è fuori dall’Unione europea, con quale garanzia (artt. 44-49).',
      'Per quanto tempo si tengono, uso per uso. Per le fatture sono 10 anni (art. 2220 del codice civile).',
      'Dati particolari (salute, opinioni, minori): se ci sono, segnalali tra le cose da verificare con un professionista.'],
    ['Titolare del trattamento, con i contatti; responsabile della protezione dei dati solo se esiste.',
      'Per ogni uso: dati, scopo, base giuridica, durata, se dare i dati è obbligatorio e che cosa succede se non li dai.',
      'Destinatari e trasferimenti fuori dall’Unione europea.',
      'Diritti della persona (artt. 15-22), come usarli, revoca del consenso, reclamo al Garante.',
      'Se c’è, l’uso di decisioni automatiche. Data dell’ultimo aggiornamento.'],
    ['Non chiedere il consenso per tutto: dove c’è un contratto o un obbligo di legge non serve.', 'Non nominare fornitori che i documenti non dicono.', 'Il titolare è il cliente, non inKarma.']),

  skill('cookie', 'Informativa cookie e testo del banner',
    'C’è un sito o un’app: serve per ogni strumento che salva o legge qualcosa sul dispositivo.',
    ['Quali strumenti ci sono davvero: tecnici, statistiche, video e mappe di altri, pubblicità.',
      'Per ognuno: serve il consenso? I tecnici no; statistiche identificabili, profilazione e contenuti di altri sì, prima di partire (art. 122 del Codice privacy; linee guida del Garante del 10 giugno 2021).',
      'Se ci sono solo cookie tecnici il banner non serve: basta l’informativa. Dillo.'],
    ['Che cosa sono, elenco per categoria con nome, fornitore, scopo e durata. Quello che non sai: [DA COMPLETARE].',
      'Il testo del banner: una frase chiara, «Accetta», «Rifiuta» con lo stesso risalto, «Scegli», e la X che chiude senza consenso.',
      'Come cambiare idea in ogni momento, con un comando sempre raggiungibile.',
      'Le istruzioni per chi sviluppa: niente parte prima del consenso; la scelta si ricorda e non si richiede prima di 6 mesi.'],
    ['Lo scorrimento della pagina non è un consenso.', 'Niente muro che obbliga ad accettare per entrare.', 'Niente caselle già spuntate.']),

  skill('note-legali', 'Dati dell’azienda nel sito',
    'C’è un sito di un’attività: imprese, professionisti, associazioni con partita IVA.',
    ['La forma del cliente: ditta individuale, società di persone, società di capitali, professionista, associazione. Cambia i dati obbligatori.',
      'Se l’attività è regolata (sanità, alimenti, immobili, turismo): può servire il numero di un albo o di un’autorizzazione.'],
    ['Per tutti quelli che hanno partita IVA: il numero nella pagina iniziale (art. 35 del D.P.R. 633/1972).',
      'Per le società: sede, ufficio del registro delle imprese e numero di iscrizione; per quelle di capitali anche il capitale versato e l’eventuale socio unico (art. 2250 del codice civile).',
      'Nome, indirizzo, email e contatti rapidi (art. 7 del D.Lgs. 70/2003).',
      'Una versione breve per il piè di pagina e una completa per la pagina «Note legali».'],
    ['Non inventare numeri: ogni dato che non hai è [DA COMPLETARE].']),

  skill('negozio', 'Condizioni di vendita del negozio online',
    'Il cliente vende online prodotti o servizi, oppure accetta prenotazioni pagate.',
    ['Vende a consumatori, a imprese o a tutti e due.',
      'Che cosa vende: per il recesso ci sono eccezioni (art. 59 del Codice del consumo), per esempio cibi che scadono in fretta, prodotti su misura, prodotti sigillati per igiene, prenotazioni per una data precisa.',
      'Spedizioni: dove, in quanto tempo, quanto costano, chi paga il ritorno.',
      'Pagamenti e momento in cui il contratto è concluso.'],
    ['Venditore, prodotti, prezzi con IVA e spese, come si fa l’ordine e come si corregge (artt. 12 e 13 del D.Lgs. 70/2003; art. 49 del Codice del consumo).',
      'Consegna (di norma entro 30 giorni, art. 61), rischio, prodotti rovinati.',
      'Recesso di 14 giorni: da quando si conta, come si usa, rimborso entro 14 giorni, chi paga il ritorno, modulo tipo, eccezioni che valgono davvero per questi prodotti.',
      'La funzione di recesso online (art. 54-bis del Codice del consumo, per i contratti dal 19 giugno 2026): un comando sempre ben visibile, con le parole «recedere dal contratto qui», poi la conferma e la ricevuta. Si aggiunge agli altri modi, non li sostituisce, e le informazioni prima dell’acquisto dicono dov’è (art. 49). Scrivi le istruzioni per chi sviluppa.',
      'Garanzia legale di 2 anni per i consumatori (artt. 128 e seguenti), assistenza e reclami.',
      'Per chi sviluppa: il bottone finale dice che l’ordine obbliga a pagare, per esempio «Ordina e paga» (art. 51); se c’è uno sconto si mostra anche il prezzo più basso dei 30 giorni prima (art. 17-bis).'],
    ['Non rimandare alla piattaforma europea per le liti online (ODR): è chiusa dal 20 luglio 2025.', 'Non togliere il recesso se nessuna eccezione vale.', 'Non chiamare «garanzia commerciale» quella legale.']),

  skill('marketing', 'Consensi per newsletter e promozioni',
    'Il lavoro prevede newsletter, messaggi promozionali, raccolta di contatti o pubblico per le campagne.',
    ['Da dove arrivano gli indirizzi: iscrizione, clienti già acquisiti, elenchi vecchi. Senza una prova del consenso non si scrive.',
      'Se basta l’eccezione per chi è già cliente: email data per una vendita, prodotti simili, possibilità di dire no ogni volta (art. 130, comma 4, del Codice privacy).',
      'Se i contatti si caricano in una piattaforma pubblicitaria: serve un consenso che lo dica.'],
    ['Il testo accanto alla casella, non spuntata: uno scopo per ogni casella, con il rinvio all’informativa.',
      'Il messaggio di conferma dell’iscrizione e la riga per cancellarsi in ogni invio.',
      'Che cosa conservare come prova: testo mostrato, data, ora, origine.'],
    ['Il consenso non può essere una condizione per avere altro.', 'Non comprare elenchi di indirizzi.']),

  skill('diritti', 'Diritti su testi, immagini e marchio',
    'Si consegnano loghi, grafiche, foto, video, testi, oppure il cliente fornisce materiali suoi o di altri.',
    ['Chi ha fatto ogni cosa: inKarma, il cliente, una banca di immagini, un modello di intelligenza artificiale. Cercalo nei documenti.',
      'Che cosa passa al cliente e che cosa è solo in licenza (caratteri, foto di archivio, musica).',
      'Persone riconoscibili nelle foto e nei video: serve la loro liberatoria (artt. 96 e 97 della legge 633/1941).',
      'Un logo: nessuno ha controllato se esiste già un marchio simile. Va detto.'],
    ['Cessione dei diritti economici dopo il saldo; usi permessi; diritto di inKarma di mostrare il lavoro, che il cliente può rifiutare.',
      'Elenco dei materiali di altri con la loro licenza, oppure [DA COMPLETARE].',
      'Dichiarazione del cliente: ha il diritto di usare i materiali che fornisce.',
      'Un modello di liberatoria, se ci sono persone nelle immagini.',
      'Per le parti fatte con l’intelligenza artificiale: che la tutela del diritto d’autore può mancare.'],
    ['Non promettere che un logo si può registrare.']),

  skill('agenti-ai', 'Trasparenza e regole dell’assistente AI',
    'Il lavoro prevede un assistente, un chatbot o un agente AI, oppure contenuti generati da pubblicare.',
    ['Parla con le persone? Devono sapere che è una macchina, dal primo messaggio (art. 50 del regolamento UE 2024/1689, in vigore dal 2 agosto 2026).',
      'Crea immagini, audio, video o testi che sembrano veri? Vanno segnalati. Per la marcatura tecnica dei sistemi già in uso il termine va verificato: mettilo tra le cose da verificare.',
      'Serve per scegliere persone, dare credito, istruzione, salute? Può essere ad alto rischio: fermati e segnalalo.',
      'Quali dati legge e a chi li manda: collega l’informativa privacy. Se decide da solo su una persona vale l’art. 22 del GDPR.',
      'Chi risponde di quello che dice l’assistente, e che cosa non deve mai promettere.'],
    ['Il messaggio di apertura dell’assistente, con chi è, che cosa fa e come parlare con una persona.',
      'Le regole d’uso per chi lo usa e le istruzioni per il cliente: chi controlla, che cosa si registra, come si ferma.',
      'Il testo per i contenuti generati, se si pubblicano.'],
    ['Non dire che è «conforme» o «certificato».', 'Non nascondere l’uso dell’intelligenza artificiale.']),

  skill('responsabile', 'Nomina a responsabile del trattamento',
    'inKarma tratta dati di persone per conto del cliente: cura del sito, newsletter, campagne, assistente AI, ordini del negozio.',
    ['Quali dati, di chi, per quale servizio e per quanto tempo.',
      'Quali altri fornitori usa inKarma per questo servizio: sono sub-responsabili e il cliente li deve autorizzare.'],
    ['Tutti i punti dell’art. 28 del GDPR: oggetto, durata, natura e scopo, tipi di dati e di persone; solo su istruzioni scritte; riservatezza; misure di sicurezza (art. 32); sub-responsabili; aiuto per i diritti e per le violazioni; restituzione o cancellazione alla fine; controlli.',
      'Entro quanto inKarma avvisa di una violazione: il cliente ha 72 ore per il Garante (art. 33), quindi un termine più breve.',
      'Elenco dei sub-responsabili e delle misure: quello che i documenti non dicono è [DA COMPLETARE].'],
    ['Non fare di inKarma il titolare dei dati dei clienti del cliente.']),

  skill('accessibilita', 'Accessibilità: che cosa serve e dichiarazione',
    'Un sito o un’app che vende a consumatori, oppure un cliente pubblico o molto grande.',
    ['Il servizio rientra nel D.Lgs. 82/2022 (dal 28 giugno 2025 anche il commercio elettronico verso i consumatori)?',
      'Il cliente è una microimpresa che offre servizi, cioè meno di 10 persone e fatturato o bilancio fino a 2 milioni? Allora è esente. Se la richiesta non lo dice, scrivi le due strade.',
      'Pubbliche amministrazioni e grandi aziende seguono la legge 4/2004: segnalalo.',
      'Che cosa hanno già previsto i colleghi: contrasti, tastiera, testi alternativi, moduli.'],
    ['Se l’obbligo vale o no, e perché, in parole semplici.',
      'Il testo delle informazioni sull’accessibilità da pubblicare: che cosa è accessibile, che cosa non ancora, come segnalare un problema.',
      'L’elenco delle prove da fare prima della consegna (norma EN 301 549, WCAG 2.1 livello AA).'],
    ['Non dichiarare conforme un sito che nessuno ha provato.']),
];
const BY_ID = new Map(SKILLS.map(s => [s.id, s]));
export const skillOf = id => BY_ID.get(id);
export const legalPhase = id => LEGAL_PHASE + SKILLS.findIndex(s => s.id === id);

/** The skills she may pick from after the work: the conditions were written with the quote. */
export const skillsIndex = () => SKILLS.filter(s => s.id !== 'condizioni').map(s => `- ${s.id}: ${s.titolo}. Serve quando: ${s.quando}`).join('\n');
const bullets = list => list.map(x => `- ${x}`).join('\n');
/** One skill as she reads it while she writes. */
export const skillText = s => `${s.titolo}\n\nChe cosa valutare:\n${bullets(s.valuta)}\n\nChe cosa scrivere:\n${bullets(s.scrivi)}\n\nChe cosa non fare:\n${bullets(s.mai)}`;

const texts = (v, max) => Array.isArray(v) ? v.filter(x => typeof x === 'string').map(x => clip(x, 300)).filter(Boolean).slice(0, max) : [];
/**
 * Her analysis -> { testi: [{ skill, perche, materiali }], mancano, verificare }. `materials` are the ids she could read about.
 * No text at all is a good answer (a logo needs no cookies), a missing list is not.
 */
export function checkAnalysis(d, materials) {
  if (!Array.isArray(d?.testi)) return null;
  const testi = [];
  for (const x of d.testi.filter(isObject)) {
    const id = typeof x.skill === 'string' ? x.skill.trim().toLowerCase() : '';
    if (!BY_ID.has(id) || id === 'condizioni' || testi.some(t => t.skill === id) || testi.length === MAX_TEXTS) continue;
    const materiali = [...new Set(Array.isArray(x.materiali) ? x.materiali : [])].filter(m => materials.includes(m)).slice(0, MAX_MATERIALS);
    testi.push({ skill: id, perche: clip(typeof x.perche === 'string' ? x.perche : '', 300), materiali });
  }
  if (d.testi.length && !testi.length) return null;
  return { testi, mancano: texts(d.mancano, 10), verificare: texts(d.da_verificare, 8) };
}

const GAP = /\[DA COMPLETARE\b[^\]]*\]?/gi;
/** The facts still missing in a text. While there is one, nobody can approve the document. */
export const gapsIn = text => (text.match(GAP) || []).length;

/** The model never reads who the client is: it writes these words, and the server puts the name in. */
export const fillClient = (text, row) => text
  .replace(/\[NOME CLIENTE\]/gi, () => row.client_name || '[DA COMPLETARE: nome del cliente]')
  .replace(/\[AZIENDA CLIENTE\]/gi, () => row.company || row.client_name || '[DA COMPLETARE: nome del cliente]')
  .replace(/\[EMAIL CLIENTE\]/gi, () => row.email || '[DA COMPLETARE: email del cliente]');
