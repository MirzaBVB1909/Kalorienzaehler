/**
 * Öffnet die Datei-/Kamera-Auswahl des Browsers zuverlässig – auch in Safari auf dem iPhone.
 *
 * Wichtig: Safari räumt ein nur im Speicher erzeugtes <input> manchmal weg, während die Kamera
 * oder Fotoauswahl offen ist (besonders bei Web-Apps auf dem Home-Bildschirm). Dann kommt das
 * gewählte Foto nie an. Deshalb hängen wir das Feld unsichtbar in die Seite und halten eine
 * Referenz darauf, bis eine Datei gewählt oder die Auswahl abgebrochen wurde.
 */
let active: HTMLInputElement | null = null;

export function pickFile(options: { accept: string; capture?: boolean }): Promise<File | null> {
  return new Promise((resolve) => {
    active?.remove();
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = options.accept;
    if (options.capture) input.setAttribute('capture', 'environment');
    input.setAttribute('aria-hidden', 'true');
    input.style.cssText = 'position:fixed;left:-1000px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
    document.body.appendChild(input);
    active = input;

    let done = false;
    const finish = (file: File | null) => {
      if (done) return;
      done = true;
      input.remove();
      if (active === input) active = null;
      resolve(file);
    };
    input.addEventListener('change', () => finish(input.files?.[0] ?? null));
    // „cancel“ gibt es in neueren Browsern (Safari ab 16.4) – sonst bleibt das Feld einfach liegen,
    // bis die nächste Auswahl es ersetzt.
    input.addEventListener('cancel', () => finish(null));
    input.click();
  });
}
