import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';

import { apiErrorResponse, FALLBACK, getClient, json, MODEL } from '../../server/claude';

/**
 * Empfiehlt für jeden Artikel der Einkaufsliste den günstigsten Markt (aus den gewählten Märkten)
 * und vergleicht Einkaufsvarianten. Echte Preise gibt es nur aus erfassten Flugblatt-Angeboten,
 * alles andere sind Schätzungen – das wird pro Artikel gekennzeichnet.
 */

const Item = z.object({
  index: z.number().describe('Index des Artikels aus der Liste (0-basiert)'),
  store: z.string().describe('Empfohlener Markt (einer der erlaubten Märkte)'),
  price_eur: z.number().describe('Preis in Euro für die benötigte Menge in diesem Markt'),
  source: z.enum(['angebot', 'schaetzung']).describe('"angebot" nur, wenn der Preis aus der Angebotsliste stammt'),
  note: z.string().describe('Sehr kurze Begründung, z. B. "Aktion -25 %" oder "Eigenmarke meist günstiger"'),
});

const Option = z.object({
  label: z.string().describe('Kurzer Name der Variante, z. B. "Alles bei HOFER" oder "HOFER + BILLA-Angebote"'),
  stores: z.array(z.string()),
  total_eur: z.number().describe('Geschätzte Gesamtsumme dieser Variante'),
  note: z.string().describe('Ein kurzer Satz zu Vor-/Nachteilen (z. B. ein Weg weniger)'),
});

const Result = z.object({
  items: z.array(Item),
  options: z.array(Option).describe('2–3 Einkaufsvarianten, günstigste zuerst; eine davon ist die empfohlene Aufteilung aus "items"'),
  tip: z.string().describe('Ein kurzer Spartipp auf Deutsch (max. 2 Sätze)'),
});

type InItem = { name: string; amount: string; price: number | null };
type InOffer = { product: string; price: string; store: string; valid: string };

const SYSTEM = `Du hilfst beim günstigen Lebensmitteleinkauf in Österreich.
- Erlaubt sind nur die angegebenen Märkte.
- Nutze die Angebotsliste (echte Aktionspreise aus Flugblättern) bevorzugt und kennzeichne solche Preise mit source = "angebot".
- Für alle anderen Artikel schätze realistische aktuelle Preise je Markt (Diskonter wie HOFER, Lidl, PENNY sind bei Grundnahrungsmitteln und Eigenmarken meist günstiger als BILLA, SPAR, INTERSPAR, MPREIS, Unimarkt, ADEG, Nah&Frisch) und setze source = "schaetzung".
- Empfiehl eine sinnvolle Aufteilung: höchstens 2 Märkte, es sei denn, die Ersparnis ist deutlich (mehr als ca. 3 €).
- Gib für JEDEN Artikel genau einen Eintrag in items zurück.
- Antworte auf Deutsch.`;

export async function POST(request: Request) {
  const c = getClient();
  if ('error' in c) return c.error;

  let body: { items?: InItem[]; offers?: InOffer[]; stores?: string[] };
  try {
    body = await request.json();
  } catch {
    return json({ error: 'bad_request', message: 'Ungültige Anfrage.' }, 400);
  }
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, 80);
  if (items.length === 0) return json({ error: 'bad_request', message: 'Die Einkaufsliste ist leer.' }, 400);
  const stores = (Array.isArray(body.stores) ? body.stores : []).filter((s) => typeof s === 'string').slice(0, 12);
  const offers = (Array.isArray(body.offers) ? body.offers : []).slice(0, 80);

  const lines = [
    `Erlaubte Märkte: ${stores.length ? stores.join(', ') : 'alle österreichischen Supermärkte'}.`,
    'Einkaufsliste:',
    ...items.map((i, idx) => `${idx}. ${String(i.name).slice(0, 80)}${i.amount ? ` (${String(i.amount).slice(0, 30)})` : ''}${i.price != null ? ` – bisher ${i.price} €` : ''}`),
  ];
  if (offers.length) {
    lines.push('Aktuelle Angebote aus Flugblättern:');
    for (const o of offers) lines.push(`- ${String(o.product).slice(0, 80)} – ${String(o.price).slice(0, 30)} (${String(o.store).slice(0, 30)}${o.valid ? `, ${String(o.valid).slice(0, 30)}` : ''})`);
  }

  try {
    const response = await c.client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      ...FALLBACK,
      output_config: { effort: 'medium', format: betaZodOutputFormat(Result) },
      system: SYSTEM,
      messages: [{ role: 'user', content: lines.join('\n') }],
    });
    if (response.stop_reason === 'refusal') return json({ error: 'refused', message: 'Dazu konnte kein Vergleich erstellt werden.' }, 422);
    if (!response.parsed_output) return json({ error: 'no_result', message: 'Keine verwertbare Antwort. Bitte nochmal versuchen.' }, 502);
    return json(response.parsed_output);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
