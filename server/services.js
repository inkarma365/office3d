// The services inKarma sells, with their prices. Giulio only picks the items and how many: every amount in a quote is
// price x quantity, worked out here, so no price ever comes from the model. The admin changes the list in the settings
// (the setting `services`); the lobby shows it to everybody, without the hours.
//
// Prices are in euro cents, without VAT. `ore` are the hours one piece takes us: the team plans with them.
import { clip, isObject } from './lib.js';

/** How an item is counted: [one, many]. A `progetto` is sold once per quote, so its quantity is always 1. */
export const UNITS = { progetto: ['', ''], pagina: ['pagina', 'pagine'], pezzo: ['pezzo', 'pezzi'], mese: ['mese', 'mesi'] };
const MAX_SERVICES = 12, MAX_ITEMS = 15, MAX_QUANTITY = 100, MAX_PRICE = 100_000_00;
const CODE = /^[a-z0-9][a-z0-9-]{1,39}$/;

const item = (codice, nome, euro, unita, ore, compreso) => ({ codice, nome, prezzo_cents: euro * 100, unita, ore, compreso });
export const DEFAULT_SERVICES = [
  { id: 'siti-web', nome: 'Siti web', sommario: 'Un sito chiaro e veloce, che aggiorni da solo.', voci: [
    item('sito-pagina', 'Sito di una pagina', 690, 'progetto', 12, 'Progetto grafico, testi rivisti, modulo di contatto, versione per telefono, messa online.'),
    item('sito-vetrina', 'Sito vetrina fino a 5 pagine', 1490, 'progetto', 26, 'Progetto grafico, testi rivisti, modulo di contatto, versione per telefono, pagine modificabili dal cliente, messa online.'),
    item('sito-completo', 'Sito fino a 15 pagine con blog', 2890, 'progetto', 50, 'Come il sito vetrina, con il blog e la struttura per più sezioni.'),
    item('sito-negozio', 'Negozio online fino a 50 prodotti', 4490, 'progetto', 78, 'Catalogo, carrello, pagamenti con carta, spedizioni, email degli ordini, un’ora di formazione.'),
    item('sito-pagina-extra', 'Pagina in più', 95, 'pagina', 2, 'Una pagina nello stile del sito, con i contenuti forniti dal cliente.'),
    item('sito-lingua', 'Lingua in più', 390, 'pezzo', 7, 'Il sito in un’altra lingua, con le traduzioni fornite dal cliente.'),
    item('sito-cura', 'Cura del sito', 69, 'mese', 1, 'Aggiornamenti, copie di sicurezza e fino a un’ora di piccole modifiche al mese.')] },
  { id: 'seo', nome: 'SEO', sommario: 'Farsi trovare su Google da chi cerca quello che fai.', voci: [
    item('seo-analisi', 'Analisi SEO con piano di lavoro', 450, 'progetto', 8, 'Controllo del sito, parole cercate dai clienti, confronto con tre concorrenti, elenco delle cose da fare.'),
    item('seo-locale', 'SEO locale', 590, 'progetto', 10, 'Scheda dell’attività su Google, pagine della zona, dati dell’attività uguali ovunque.'),
    item('seo-mensile', 'SEO continua', 350, 'mese', 6, 'Miglioramenti alle pagine, controllo delle posizioni, un resoconto al mese.'),
    item('seo-articolo', 'Articolo per il blog', 110, 'pezzo', 2, 'Un articolo di circa 800 parole, pensato per una ricerca precisa.')] },
  { id: 'marketing', nome: 'Marketing', sommario: 'Un piano e campagne misurabili per trovare clienti.', voci: [
    item('marketing-piano', 'Piano marketing', 690, 'progetto', 12, 'Pubblico, concorrenti, messaggi, canali, calendario di tre mesi e obiettivi da misurare.'),
    item('marketing-campagna', 'Avvio di una campagna su un canale', 490, 'pezzo', 8, 'Impostazione, pubblico, testi, tre annunci e misura dei risultati. La spesa per gli annunci è a parte.'),
    item('marketing-gestione', 'Gestione delle campagne', 320, 'mese', 6, 'Controllo ogni settimana, prove sugli annunci, un resoconto al mese. La spesa per gli annunci è a parte.'),
    item('marketing-newsletter', 'Newsletter', 150, 'pezzo', 3, 'Testo, grafica e invio agli iscritti del cliente.')] },
  { id: 'social', nome: 'Social', sommario: 'Profili curati, con un calendario e contenuti pronti.', voci: [
    item('social-avvio', 'Avvio dei profili, fino a 2 canali', 340, 'progetto', 6, 'Impostazione dei profili, tono di voce, modelli grafici, calendario del primo mese.'),
    item('social-base', 'Gestione social, 8 contenuti al mese', 390, 'mese', 7, 'Testi e grafiche per 8 contenuti, pubblicazione dopo l’approvazione del cliente, un resoconto al mese.'),
    item('social-pieno', 'Gestione social, 16 contenuti al mese', 690, 'mese', 12, 'Come la gestione da 8, con 16 contenuti.'),
    item('social-video', 'Video breve', 140, 'pezzo', 3, 'Montaggio di un video fino a 60 secondi, con le riprese fornite dal cliente.')] },
  { id: 'grafiche', nome: 'Grafiche', sommario: 'Logo, immagine coordinata e materiali pronti da usare.', voci: [
    item('grafica-logo', 'Logo', 490, 'progetto', 9, 'Tre proposte, due giri di modifiche, file per stampa e per il web.'),
    item('grafica-identita', 'Identità visiva completa', 1190, 'progetto', 20, 'Logo, colori, caratteri, biglietto da visita, carta intestata e una guida per usarli.'),
    item('grafica-stampa', 'Volantino o brochure fino a 4 facciate', 180, 'pezzo', 3, 'Progetto e file pronto per la stampa. La stampa è a parte.'),
    item('grafica-social', 'Pacchetto di 10 grafiche per i social', 240, 'pezzo', 4, 'Dieci grafiche nello stile del cliente, in un formato.')] },
  { id: 'agenti-ai', nome: 'Creazione di agenti AI', sommario: 'Assistenti che rispondono ai clienti e tolgono lavoro ripetitivo.', voci: [
    item('agente-assistente', 'Assistente AI per il sito', 1690, 'progetto', 28, 'Risponde con i documenti del cliente, dice di essere un’AI, passa la parola a una persona. Prove su 30 domande vere.'),
    item('agente-misura', 'Agente AI su misura', 3490, 'progetto', 58, 'Un compito dell’azienda svolto dall’agente, con un collegamento a un programma, limiti chiari e l’approvazione di una persona.'),
    item('agente-collegamento', 'Collegamento a un altro programma', 590, 'pezzo', 10, 'Per esempio agenda, gestionale, posta o WhatsApp. I canoni dei programmi sono a parte.'),
    item('agente-cura', 'Cura dell’agente', 149, 'mese', 2, 'Controllo delle risposte, correzioni e aggiornamento dei documenti. Il consumo dei modelli AI è a parte.')] },
];

const text = (v, min, max) => typeof v === 'string' && v.trim().length >= min && v.length <= max;
const whole = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;

/** What is wrong with a list of services, as an Italian sentence for the admin; '' when nothing is. */
export function servicesError(list) {
  if (!Array.isArray(list) || list.length > MAX_SERVICES) return `Il catalogo è un elenco di al massimo ${MAX_SERVICES} servizi.`;
  const ids = new Set(), codes = new Set();
  for (const s of list) {
    if (!isObject(s) || Object.keys(s).some(k => !['id', 'nome', 'sommario', 'voci'].includes(k))) return 'Un servizio del catalogo non è valido.';
    if (!text(s.nome, 1, 60)) return 'Ogni servizio ha un nome, di al massimo 60 caratteri.';
    if (typeof s.id !== 'string' || !CODE.test(s.id) || ids.has(s.id)) return `Il servizio «${s.nome}» non ha un codice valido e diverso dagli altri.`;
    if (!text(s.sommario, 0, 200)) return `La frase di presentazione di «${s.nome}» ha al massimo 200 caratteri.`;
    if (!Array.isArray(s.voci) || s.voci.length > MAX_ITEMS) return `«${s.nome}» può avere al massimo ${MAX_ITEMS} voci.`;
    ids.add(s.id);
    for (const v of s.voci) {
      if (!isObject(v) || Object.keys(v).some(k => !['codice', 'nome', 'prezzo_cents', 'unita', 'ore', 'compreso'].includes(k))) return `Una voce di «${s.nome}» non è valida.`;
      if (!text(v.nome, 1, 120)) return `Ogni voce di «${s.nome}» ha un nome, di al massimo 120 caratteri.`;
      if (typeof v.codice !== 'string' || !CODE.test(v.codice) || codes.has(v.codice)) return `La voce «${v.nome}» non ha un codice valido e diverso dagli altri.`;
      if (!whole(v.prezzo_cents, 1, MAX_PRICE)) return `Il prezzo di «${v.nome}» deve essere maggiore di zero.`;
      if (typeof v.unita !== 'string' || !Object.hasOwn(UNITS, v.unita)) return `Scegli come si conta «${v.nome}»: a progetto, a pagina, a pezzo o al mese.`;
      if (!whole(v.ore, 0, 2000)) return `Le ore di «${v.nome}» sono un numero intero tra 0 e 2000.`;
      if (!text(v.compreso, 0, 300)) return `«Che cosa è compreso» in «${v.nome}» ha al massimo 300 caratteri.`;
      codes.add(v.codice);
    }
  }
  return '';
}

export const hasItems = list => list.some(s => s.voci.length);
const per = v => v.unita === 'progetto' ? 'a progetto, quantità sempre 1' : `per ${UNITS[v.unita][0]}`;

/** The catalogue as the team reads it. Only Giulio's text has the codes and prices: nobody else needs them. */
export const servicesText = (list, { prices = false } = {}) => list.filter(s => s.voci.length).map(s => `${s.nome}:\n${s.voci.map(v =>
  `- ${prices ? `[${v.codice}] ` : ''}${v.nome} (${per(v)}; ${v.ore} ore${prices ? `; ${v.prezzo_cents / 100} euro` : ''}): ${v.compreso}`).join('\n')}`).join('\n');

/** What everybody may read in the lobby: no hours, they are ours. A service without items is not on sale. */
export const publicServices = list => list.filter(s => s.voci.length).map(s => ({ id: s.id, nome: s.nome, sommario: s.sommario,
  voci: s.voci.map(v => ({ nome: v.nome, compreso: v.compreso, unita: v.unita, prezzo_cents: v.prezzo_cents })) }));

/**
 * Giulio's choice -> the items of the quote, priced here, and what the client asked for that is not in the catalogue.
 * Unknown codes and impossible quantities are returned as `scartate`: a quote must not lose a piece in silence.
 */
export function priceChoice(d, list) {
  const byCode = new Map(list.flatMap(s => s.voci).map(v => [v.codice, v])), picked = new Map(), scartate = [];
  for (const x of (Array.isArray(d?.voci) ? d.voci : []).filter(isObject)) {
    const code = typeof x.codice === 'string' ? x.codice.trim().toLowerCase() : '', v = byCode.get(code);
    const n = v?.unita === 'progetto' ? 1 : x.quantita === undefined ? 1 : Number(x.quantita);
    if (!v || !whole(n, 1, MAX_QUANTITY)) { scartate.push(clip(v ? `${v.nome}: quantità non valida` : code || 'voce senza codice', 160)); continue; }
    const before = picked.get(code)?.n || 0;
    picked.set(code, { v, n: v.unita === 'progetto' ? 1 : Math.min(MAX_QUANTITY, before + n) });
  }
  const voci = [...picked.values()].map(({ v, n }) => ({
    descrizione: v.unita === 'progetto' ? v.nome : `${v.nome} (${n} ${UNITS[v.unita][n === 1 ? 0 : 1]})`,
    ore: v.ore * n, importo_cents: v.prezzo_cents * n }));
  const fuori = [...new Set((Array.isArray(d?.fuori_catalogo) ? d.fuori_catalogo : []).filter(x => typeof x === 'string').map(x => clip(x, 200)).filter(Boolean))].slice(0, 8);
  return { voci, fuori: [...fuori, ...scartate].slice(0, 10) };
}
