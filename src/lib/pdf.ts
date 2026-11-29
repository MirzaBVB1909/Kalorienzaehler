// Browser-Variante ausdrücklich (die Node-Variante lässt sich für das Server-Rendering nicht bündeln).
// @ts-expect-error – Unterpfad ohne eigene Typen; Typen kommen aus 'jspdf'.
import { jsPDF as JsPDF } from 'jspdf/dist/jspdf.es.min.js';
import type { jsPDF } from 'jspdf';

import type { RecipeSuggestion } from './ai';
import { shareOrDownload, ShareResult } from './backup';
import type { Household, ShoppingItem } from './store';

/**
 * PDF-Export für Wochenplan/Rezepte und Einkaufsliste (läuft komplett im Browser).
 * Die Standardschrift im PDF kennt Umlaute und €, aber keine Emojis – die werden entfernt.
 */

const WIN_ANSI_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';

function clean(text: string): string {
  return text
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/[→⇒]/g, '->')
    .replace(/[•●]/g, '•')
    .split('')
    .filter((ch) => ch.charCodeAt(0) <= 0xff || WIN_ANSI_EXTRA.includes(ch))
    .join('')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function euro(n: number): string {
  return `${n.toFixed(2).replace('.', ',')} €`;
}

const PAGE_H = 297;
const MARGIN = 16;
const WIDTH = 210 - 2 * MARGIN;

class Writer {
  doc: jsPDF = new (JsPDF as typeof import('jspdf').jsPDF)({ unit: 'mm', format: 'a4' });
  y = MARGIN;

  ensure(space: number) {
    if (this.y + space > PAGE_H - MARGIN) {
      this.doc.addPage();
      this.y = MARGIN;
    }
  }

  text(raw: string, opts: { size?: number; bold?: boolean; color?: [number, number, number]; indent?: number; gap?: number } = {}) {
    const { size = 11, bold = false, color = [26, 29, 33], indent = 0, gap = 1.5 } = opts;
    this.doc.setFont('helvetica', bold ? 'bold' : 'normal');
    this.doc.setFontSize(size);
    this.doc.setTextColor(...color);
    const lineH = size * 0.42;
    const lines = this.doc.splitTextToSize(clean(raw), WIDTH - indent) as string[];
    for (const line of lines) {
      this.ensure(lineH);
      this.doc.text(line, MARGIN + indent, this.y + lineH * 0.8);
      this.y += lineH;
    }
    this.y += gap;
  }

  row(left: string, right: string, opts: { bold?: boolean; size?: number } = {}) {
    const { bold = false, size = 11 } = opts;
    this.doc.setFont('helvetica', bold ? 'bold' : 'normal');
    this.doc.setFontSize(size);
    this.doc.setTextColor(26, 29, 33);
    const lineH = size * 0.42;
    const rightW = 30;
    const lines = this.doc.splitTextToSize(clean(left), WIDTH - rightW - 4) as string[];
    this.ensure(lineH * lines.length);
    lines.forEach((line, i) => {
      this.doc.text(line, MARGIN, this.y + lineH * 0.8 + i * lineH);
    });
    if (right) this.doc.text(clean(right), MARGIN + WIDTH, this.y + lineH * 0.8, { align: 'right' });
    this.y += lineH * lines.length + 1.2;
  }

  line() {
    this.ensure(4);
    this.doc.setDrawColor(220, 224, 228);
    this.doc.line(MARGIN, this.y + 1, MARGIN + WIDTH, this.y + 1);
    this.y += 4;
  }

  footer() {
    const pages = this.doc.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
      this.doc.setPage(i);
      this.doc.setFont('helvetica', 'normal');
      this.doc.setFontSize(8);
      this.doc.setTextColor(140, 140, 140);
      this.doc.text(`Kalorienzähler · Seite ${i}/${pages}`, MARGIN + WIDTH, PAGE_H - 8, { align: 'right' });
    }
  }
}

function today(): string {
  return new Date().toLocaleDateString('de-AT', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function householdText(h: Household): string {
  return `${h.adults} ${h.adults === 1 ? 'Erwachsener' : 'Erwachsene'}${h.kids ? ` + ${h.kids} ${h.kids === 1 ? 'Kind' : 'Kinder'}` : ''}`;
}

function writeShopping(
  w: Writer,
  items: { name: string; amount: string; store: string; price: number | null; estimated?: boolean }[],
  budget: number | null,
  withTitle = true,
) {
  if (withTitle) w.text('Einkaufsliste', { size: 15, bold: true, gap: 2 });
  const byStore = new Map<string, typeof items>();
  for (const it of items) {
    const k = it.store || 'Allgemein';
    byStore.set(k, [...(byStore.get(k) ?? []), it]);
  }
  for (const [store, list] of byStore) {
    w.text(store, { size: 11, bold: true, color: [22, 163, 74], gap: 1 });
    for (const it of list) {
      w.row(`[  ]  ${it.amount ? `${it.amount} ` : ''}${it.name}`, it.price != null ? `${it.estimated ? 'ca. ' : ''}${euro(it.price)}` : '');
    }
    w.y += 1.5;
  }
  const total = items.reduce((s, i) => s + (i.price ?? 0), 0);
  if (total > 0) {
    w.line();
    w.row('Summe (geschätzt)', euro(total), { bold: true, size: 12 });
    if (budget) w.row(`Budget ${euro(budget)}`, total > budget ? `${euro(total - budget)} drüber` : `${euro(budget - total)} übrig`);
    if (items.some((i) => i.estimated)) w.text('„ca.“ = von der KI geschätzter Preis.', { size: 8, color: [120, 120, 120] });
  }
}

/** Wochenplan bzw. Rezeptvorschläge mit Zutaten, Zubereitung und Einkaufsliste als PDF. */
export function exportPlanPdf(input: {
  mode: 'recipes' | 'weekplan';
  recipes: RecipeSuggestion[];
  shopping: { name: string; amount: string; store: string; price_eur: number }[];
  household: Household;
  diet: string[];
  budget: number | null;
}): Promise<ShareResult> {
  const w = new Writer();
  const title = input.mode === 'weekplan' ? `Wochenplan (${input.recipes.length} Tage)` : 'Rezeptvorschläge';
  w.text(title, { size: 20, bold: true, gap: 1 });
  w.text(`Erstellt am ${today()} · für ${householdText(input.household)}${input.diet.length ? ` · ${input.diet.join(', ')}` : ''}`, {
    size: 9,
    color: [110, 110, 110],
    gap: 4,
  });

  if (input.mode === 'weekplan') {
    w.text('Übersicht', { size: 13, bold: true, gap: 1.5 });
    input.recipes.forEach((r, i) => w.row(`${r.day || `Tag ${i + 1}`}: ${r.name}`, `${Math.round(r.kcal_per_serving)} kcal`));
    w.y += 3;
  }

  if (input.shopping.length) {
    writeShopping(
      w,
      input.shopping.map((s) => ({ name: s.name, amount: s.amount, store: s.store, price: s.price_eur > 0 ? s.price_eur : null, estimated: !s.store })),
      input.budget,
    );
    w.y += 4;
  }

  input.recipes.forEach((r, i) => {
    w.ensure(40);
    w.line();
    if (r.day) w.text(r.day.toUpperCase(), { size: 9, bold: true, color: [22, 163, 74], gap: 0.5 });
    w.text(r.name, { size: 14, bold: true, gap: 1 });
    const meta = [
      `${Math.round(r.kcal_per_serving)} kcal/Portion`,
      `${Math.round(r.minutes)} Min`,
      `E ${Math.round(r.protein_per_serving)} g · K ${Math.round(r.carbs_per_serving)} g · F ${Math.round(r.fat_per_serving)} g`,
      r.cost_per_serving_eur > 0 ? `ca. ${euro(r.cost_per_serving_eur)}/Portion` : '',
    ].filter(Boolean);
    w.text(meta.join('  ·  '), { size: 9, color: [110, 110, 110], gap: 2 });
    w.text(`Zutaten (${r.servings} ${r.servings === 1 ? 'Portion' : 'Portionen'})`, { size: 11, bold: true, gap: 1 });
    r.ingredients.forEach((ing) => w.text(`•  ${ing.amount} ${ing.name}`, { size: 10, indent: 2, gap: 0.6 }));
    w.y += 1.5;
    w.text('Zubereitung', { size: 11, bold: true, gap: 1 });
    r.steps.forEach((s, j) => w.text(`${j + 1}. ${s}`, { size: 10, indent: 2, gap: 1 }));
    if (i < input.recipes.length - 1) w.y += 3;
  });

  w.footer();
  const name = input.mode === 'weekplan' ? 'wochenplan' : 'rezepte';
  return shareOrDownload(`${name}-${new Date().toISOString().slice(0, 10)}.pdf`, w.doc.output('blob'), 'application/pdf');
}

/** Nur die (offene) Einkaufsliste als PDF – z. B. für die Person, die einkaufen geht. */
export function exportShoppingPdf(items: ShoppingItem[], budget: number | null): Promise<ShareResult> {
  const w = new Writer();
  w.text('Einkaufsliste', { size: 20, bold: true, gap: 1 });
  w.text(`Stand ${today()} · ${items.length} Artikel`, { size: 9, color: [110, 110, 110], gap: 5 });
  writeShopping(
    w,
    items.map((i) => ({ name: i.name, amount: i.amount, store: i.store, price: i.price ?? null, estimated: i.estimated })),
    budget,
    false,
  );
  w.footer();
  return shareOrDownload(`einkaufsliste-${new Date().toISOString().slice(0, 10)}.pdf`, w.doc.output('blob'), 'application/pdf');
}
