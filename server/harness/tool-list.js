// The tools the admin can give to an agent or take away, in the words of the admin page. server/harness/tools.js has the
// code of each one. The tools that end a piece of work (hand in the hours, the plan, the draft…) are not here: they belong
// to the work, not to the agent, and nobody can take them away.
export const TOOL_LIST = [
  { name: 'chiedi_a_collega', label: 'Chiedere a un collega', what: 'Fa una domanda precisa a un collega e aspetta la risposta.' },
  { name: 'scrivi_al_team', label: 'Scrivere in bacheca', what: 'Lascia un messaggio che tutta la squadra del progetto può leggere.' },
  { name: 'leggi_bacheca', label: 'Leggere la bacheca', what: 'Legge i messaggi che i colleghi si sono scambiati sul progetto.' },
  { name: 'annota', label: 'Prendere appunti', what: 'Scrive un appunto del progetto, con la fonte, e dice se è certo o supposto.' },
  { name: 'leggi_appunti', label: 'Leggere gli appunti', what: 'Legge gli appunti del progetto.' },
  { name: 'leggi_lavori', label: 'Leggere i lavori dei colleghi', what: 'Vede l’elenco dei lavori del progetto e ne apre uno.' },
  { name: 'leggi_catalogo', label: 'Leggere il catalogo', what: 'Legge i servizi dell’agenzia e le regole scritte nelle impostazioni.' },
  { name: 'chiedi_al_cliente', label: 'Fare una domanda al cliente', what: 'Manda una domanda al cliente e si ferma finché non risponde.' },
];
export const TOOL_NAMES = new Set(TOOL_LIST.map(t => t.name));
