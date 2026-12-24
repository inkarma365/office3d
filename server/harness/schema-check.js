// A small JSON Schema check for the arguments of a tool: only the words our tools use. The message goes back to the
// model, so it says which field is wrong and what is expected.
const typeOf = v => v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v;
const NAMES = { object: 'un oggetto', array: 'un elenco', string: 'un testo', integer: 'un numero intero', number: 'un numero', boolean: 'true o false' };

/** null when `v` fits `s`, otherwise the first problem, in Italian. */
export function schemaError(s, v, at = 'argomenti') {
  const t = typeOf(v);
  if (s.type && t !== s.type && !(s.type === 'number' && t === 'integer')) return `${at}: serve ${NAMES[s.type]}`;
  if (s.enum && !s.enum.includes(v)) return `${at}: valori ammessi: ${s.enum.join(', ')}`;
  if (t === 'string') {
    if (s.minLength && v.trim().length < s.minLength) return s.minLength === 1 ? `${at}: non può essere vuoto` : `${at}: almeno ${s.minLength} caratteri`;
    if (s.maxLength && v.length > s.maxLength) return `${at}: al massimo ${s.maxLength} caratteri (ora ${v.length})`;
  }
  if (t === 'integer' || t === 'number') {
    if (s.minimum !== undefined && v < s.minimum) return `${at}: almeno ${s.minimum}`;
    if (s.maximum !== undefined && v > s.maximum) return `${at}: al massimo ${s.maximum}`;
  }
  if (t === 'array') {
    if (s.minItems && v.length < s.minItems) return `${at}: almeno ${s.minItems} elementi`;
    if (s.maxItems && v.length > s.maxItems) return `${at}: al massimo ${s.maxItems} elementi`;
    if (s.items) for (const [i, x] of v.entries()) { const e = schemaError(s.items, x, `${at}[${i}]`); if (e) return e; }
  }
  if (t === 'object' && s.properties) {
    for (const k of s.required || []) if (!Object.hasOwn(v, k)) return `${at}: manca «${k}»`;
    for (const [k, x] of Object.entries(v)) {
      if (!Object.hasOwn(s.properties, k)) return `${at}: campo non previsto «${k.slice(0, 40)}»`;
      const e = schemaError(s.properties[k], x, `${at}.${k}`); if (e) return e;
    }
  }
  return null;
}
