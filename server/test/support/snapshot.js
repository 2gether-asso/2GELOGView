// Instantané du comportement du planning sur les VRAIES données du Google Sheet (fixtures/), à une
// date figée : occurrences générées, statistiques, anomalies, export .ics, messages du programme,
// recherche. Sert de filet anti-régression : la référence (fixtures/sheet-golden.json) a été
// produite par le code d'AVANT les évolutions V3.4 (commit c1c0210), et le test compare le code
// actuel à cette référence (voir regression.test.js, qui liste les seules différences voulues).
//
// `root` = URL (file://...) de la racine d'un dépôt 2GELOGView : permet de produire l'instantané
// avec n'importe quelle version du code (régénération : voir scripts dans regression.test.js).
import { readFile } from 'node:fs/promises';
import Papa from 'papaparse';

export const FROZEN_NOW = new Date(2026, 11, 7, 12, 0, 0); // lundi 7 décembre 2026, 12:00 (Paris)

/** Remplace Date le temps de `fn` : `new Date()` et `Date.now()` renvoient FROZEN_NOW. */
export async function withFrozenDate(fn, now = FROZEN_NOW) {
    const RealDate = globalThis.Date;
    const t = now.getTime();
    class FrozenDate extends RealDate {
        constructor(...args) { if (args.length === 0) super(t); else super(...args); }
        static now() { return t; }
    }
    globalThis.Date = FrozenDate;
    try { return await fn(); } finally { globalThis.Date = RealDate; }
}

export async function loadSheetRows(url = new URL('../fixtures/sheet-planning.csv', import.meta.url)) {
    const { data } = Papa.parse(await readFile(url, 'utf8'), { header: true, skipEmptyLines: true });
    return data;
}

// Champs comparés : tout ce qu'affichent le calendrier, la modale, les stats et Discord.
export const INSTANCE_FIELDS = ['id', 'title', 'type', 'category', 'col', 'img', 'start', 'end', 'heure', 'allDay', 'isMultiDay',
    'isCanceled', 'isPlanned', 'progressStatus', 'endIsEstimate', 'sub', 'episode', 'dur', 'location', 'image', 'hasCustomImage',
    'url', 'tags', 'notes', 'meta', 'clips', 'shorts', 'screens', 'originalStart', 'exception'];

export function projectInstance(inst) {
    const out = {};
    for (const k of INSTANCE_FIELDS) out[k] = inst[k] === undefined ? null : inst[k];
    return JSON.parse(JSON.stringify(out));
}

/**
 * @param {string} root - URL file:// de la racine du dépôt dont on veut l'instantané
 * @param {Array<Object>} [rows] - lignes au format tableur (défaut : fixtures/sheet-planning.csv)
 * @param {(row: Object) => Object} [prepare] - transformation d'une ligne avant génération
 */
export async function buildSnapshot(root, rows, prepare = (r) => r) {
    rows = rows || await loadSheetRows();
    const mod = (p) => import(new URL(p, root.endsWith('/') ? root : `${root}/`).href);
    const { EventGenerator } = await mod('src/services/EventGenerator.js');
    const { EventRepository } = await mod('src/repositories/EventRepository.js');
    const { StatsService } = await mod('src/services/StatsService.js');
    const { validateRows } = await mod('src/services/DataValidator.js');
    const { IcsExporter } = await mod('src/services/IcsExporter.js');
    const { SearchEngine } = await mod('src/services/SearchEngine.js');
    const prog = await mod('src/services/ProgRenderer.js');

    return withFrozenDate(() => {
        const perRow = [];
        const repo = new EventRepository();
        for (const raw of rows) {
            const row = prepare(raw);
            const instances = EventGenerator.generate(row);
            perRow.push({ name: row["Nom de l'event"] || '', instances: instances.map(projectInstance) });
            instances.forEach(i => repo.add(i));
        }
        const all = repo.getAll();
        const weeks = {};
        for (const monday of ['2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14']) {
            const start = new Date(`${monday}T12:00:00`);
            const eventsByDay = prog.bucketRangeEvents(all, start, 7, { showCanceled: true });
            const range = prog.resolveRange({ kind: 'custom', start: monday, end: prog.localDayStr(new Date(start.getTime() + 6 * 86400000)) });
            weeks[monday] = {
                sessions: eventsByDay.map(day => day.map(e => `${e.start}|${e.title}|${e.isCanceled ? 'X' : ''}`)),
                message: prog.buildProgMessage({ template: '{titre} {nb_sessions}\n{liste}', range, eventsByDay, siteUrl: 'https://planning.example', appendLinks: true })
            };
        }
        const search = {};
        for (const q of ['marvel', 'minecraft', 'annulé', 'sky', 'alien', 'série', 'gazette']) search[q] = SearchEngine.search(all, { query: q }).length;
        const ics = IcsExporter.generate(all.filter(e => e.start >= '2026-11-01'));
        return JSON.parse(JSON.stringify({
            perRow,
            repoCount: all.length,
            stats: StatsService.compute(all),
            statsByYear: StatsService.computeByYear(all),
            anomalies: validateRows(rows.map(prepare)),
            weeks,
            search,
            icsEvents: (ics.match(/BEGIN:VEVENT/g) || []).length,
            icsSummaries: [...ics.matchAll(/^SUMMARY:(.*)$/gm)].map(m => m[1].trim())
        }));
    });
}
