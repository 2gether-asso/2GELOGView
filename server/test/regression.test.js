// Anti-régression : le comportement du site sur les 868 VRAIES lignes du Google Sheet
// (fixtures/sheet-planning.csv) est comparé à une référence produite par le code d'AVANT les
// évolutions V3.4 (fixtures/sheet-golden.json, commit c1c0210, date figée au 07/12/2026 12:00).
//
// Toute différence échoue, SAUF celles listées ci-dessous, chacune vérifiée précisément :
//   1. statut « En Cours » -> « Terminé » pour une séance sans fin connue, commencée il y a > 6 h ;
//   2. numéro d'épisode : celui écrit dans le texte de la date fait foi (« S6 Ep 3 à 5 ») ;
//   3. durée/fin par épisode d'une ligne dont les textes mentionnent une saison (« S1 Ep 4 et 5 »
//      comptait 3 épisodes) : la durée TOTALE de la ligne est conservée (à l'arrondi près) ;
//   4. métadonnée « @platforme » (faute de frappe) lue comme « @plateforme » ;
//   5. lignes « Ft. … », « … € récoltés », « au profit de … » sorties des notes, et retrouvées
//      à l'identique dans les nouveaux champs participants / raised / beneficiary ;
//   6. statistiques : ±1 min d'arrondi, plateforme Twitch désormais reconnue ;
//   7. recherche : jamais moins de résultats qu'avant (participants désormais indexés).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildSnapshot, loadSheetRows, withFrozenDate, FROZEN_NOW } from './support/snapshot.js';
import { sheetToRow, rowToSheet } from '../src/services/planning.js';
import { parseFtLine, parseRaisedLine, parseBeneficiaryLine } from '../../src/parsers/SheetConventions.js';
import { EventGenerator } from '../../src/services/EventGenerator.js';
import { StatsService } from '../../src/services/StatsService.js';

const ROOT = new URL('../../', import.meta.url).href;
const golden = JSON.parse(await readFile(new URL('./fixtures/sheet-golden.json', import.meta.url), 'utf8'));
const rows = await loadSheetRows();
const current = await buildSnapshot(ROOT, rows);

const GRACE_MS = 6 * 3600000;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Numéros écrits dans un texte d'épisode, sans la saison : vérification indépendante du code. */
function writtenEpisodeLabel(sub) {
    if (!sub) return null;
    const body = sub.replace(/\b(?:S|Saison\s*)\d+\b/gi, ' ');
    if (!/[ée]p(?:isodes?|\.)?\s*\d/i.test(body)) return null;
    const r = body.match(/(\d+)\s*(?:à|-)\s*(\d+)/);
    let from; let to;
    if (r && Number(r[2]) >= Number(r[1])) { from = Number(r[1]); to = Number(r[2]); } else {
        const n = (body.match(/\d+/g) || []).map(Number);
        if (!n.length) return null;
        from = Math.min(...n); to = Math.max(...n);
    }
    return from === to ? `Épisode ${from}` : `Épisodes ${from}-${to}`;
}

function rawNotesOf(row) { return [row.Tags, row.Notes].filter(Boolean).join('\n'); }

test('référence : même nombre de lignes, d’occurrences et mêmes identifiants', () => {
    assert.equal(current.perRow.length, golden.perRow.length);
    assert.equal(current.repoCount, golden.repoCount);
    current.perRow.forEach((r, i) => {
        const g = golden.perRow[i];
        assert.equal(r.name, g.name);
        assert.deepEqual(r.instances.map(x => x.id), g.instances.map(x => x.id), `occurrences de « ${r.name} »`);
    });
});

test('occurrences : aucun écart hors des évolutions voulues', () => {
    const unexplained = [];
    const seasonRows = new Set();
    current.perRow.forEach((r, i) => {
        const g = golden.perRow[i];
        const raw = rawNotesOf(rows[i]);
        const instNow = withFrozenDateSync(() => EventGenerator.generate(rows[i]));
        r.instances.forEach((cur, j) => {
            const old = g.instances[j];
            for (const field of Object.keys(old)) {
                if (same(cur[field], old[field])) continue;
                const where = `« ${r.name} » ${old.start} [${field}] ${JSON.stringify(old[field])} -> ${JSON.stringify(cur[field])}`;
                if (field === 'progressStatus') {
                    const stale = old.progressStatus === 'En Cours' && cur.progressStatus === 'Terminé'
                        && (!old.end || old.endIsEstimate) && FROZEN_NOW - new Date(old.start) > GRACE_MS;
                    if (!stale) unexplained.push(where);
                } else if (field === 'episode') {
                    if (cur.episode !== writtenEpisodeLabel(old.sub)) unexplained.push(where);
                } else if (field === 'dur' || field === 'end') {
                    if (/\bS\d+\b/i.test(raw)) seasonRows.add(i); else unexplained.push(where);
                } else if (field === 'meta') {
                    const fixed = { ...old.meta };
                    if ('platforme' in fixed) { fixed.plateforme = fixed.platforme; delete fixed.platforme; }
                    if (!same(Object.entries(fixed).sort(), Object.entries(cur.meta).sort())) unexplained.push(where);
                } else if (field === 'notes') {
                    const oldLines = old.notes ? old.notes.split('\n') : [];
                    const newLines = cur.notes ? cur.notes.split('\n') : [];
                    const kept = oldLines.filter(l => newLines.includes(l));
                    const removed = oldLines.filter(l => !newLines.includes(l)).map(l => l.trim()).filter(Boolean);
                    const inst = instNow[j];
                    const ok = same(kept, newLines.filter(l => oldLines.includes(l)))
                        && newLines.every(l => oldLines.includes(l))
                        && removed.every(l => {
                            const ft = parseFtLine(l);
                            if (ft && !ft.prefix && !ft.extra) return ft.names.every(n => inst.participants.some(p => p.toLowerCase() === n.toLowerCase()));
                            if (parseRaisedLine(l) !== null) return inst.raised >= parseRaisedLine(l);
                            const b = parseBeneficiaryLine(l);
                            return Boolean(b) && inst.beneficiary.includes(b);
                        });
                    if (!ok) unexplained.push(where);
                } else {
                    unexplained.push(where);
                }
            }
        });
    });
    // Évolution 3 : la durée totale de chaque ligne concernée est conservée.
    for (const i of seasonRows) {
        const total = (insts) => insts.reduce((s, x) => s + (x.dur || 0), 0);
        const a = total(golden.perRow[i].instances);
        const b = total(current.perRow[i].instances);
        if (Math.abs(a - b) > current.perRow[i].instances.length) unexplained.push(`« ${current.perRow[i].name} » durée totale ${a} -> ${b}`);
    }
    assert.deepEqual(unexplained, [], `Écarts non expliqués :\n${unexplained.join('\n')}`);
});

function withFrozenDateSync(fn) {
    const RealDate = globalThis.Date;
    const t = FROZEN_NOW.getTime();
    globalThis.Date = class extends RealDate {
        constructor(...a) { if (a.length === 0) super(t); else super(...a); }
        static now() { return t; }
    };
    try { return fn(); } finally { globalThis.Date = RealDate; }
}

test('statistiques : identiques à l’arrondi près, plateforme Twitch reconnue', () => {
    const problems = [];
    const walk = (a, b, p) => {
        if (same(a, b)) return;
        if (typeof a === 'number' && typeof b === 'number') { if (Math.abs(a - b) > 1) problems.push(`${p}: ${a} -> ${b}`); return; }
        if (a && b && typeof a === 'object' && typeof b === 'object') {
            for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[k], b[k], `${p}.${k}`);
            return;
        }
        problems.push(`${p}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
    };
    const platformTotal = (s) => Object.values(s.byPlatform || {}).reduce((x, y) => x + y, 0);
    // byParticipant / charity : clés AJOUTÉES en V3.4 (absentes de la référence), vérifiées par
    // le test « nouveautés V3.4 » plus bas ; tout le reste doit être identique.
    const V34_KEYS = ['byParticipant', 'charity'];
    const check = (g, c, label) => {
        assert.ok(Math.abs(platformTotal(g) - platformTotal(c)) <= 2, `${label} : total des plateformes`);
        for (const k of V34_KEYS) assert.ok(c[k] && !(k in g), `${label} : ${k}`);
        const strip = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !V34_KEYS.includes(k)));
        walk({ ...strip(g), byPlatform: null }, { ...strip(c), byPlatform: null }, label);
    };
    check(golden.stats, current.stats, 'stats');
    for (const year of Object.keys(golden.statsByYear)) check(golden.statsByYear[year], current.statsByYear[year], `année ${year}`);
    assert.deepEqual(Object.keys(current.statsByYear), Object.keys(golden.statsByYear));
    assert.deepEqual(problems, []);
});

test('anomalies, programme Discord, export .ics : identiques', () => {
    assert.deepEqual(current.anomalies, golden.anomalies);
    assert.deepEqual(current.weeks, golden.weeks);
    assert.equal(current.icsEvents, golden.icsEvents);
    assert.deepEqual(current.icsSummaries, golden.icsSummaries);
});

test('recherche : jamais moins de résultats qu’avant', () => {
    for (const [q, n] of Object.entries(golden.search)) assert.ok(current.search[q] >= n, `« ${q} » : ${n} -> ${current.search[q]}`);
});

test('import dans l’API : lignes normalisées = mêmes occurrences que le tableur brut', async () => {
    const viaApi = await buildSnapshot(ROOT, rows, (raw) => rowToSheet(sheetToRow(raw)));
    viaApi.perRow.forEach((r, i) => assert.deepEqual(r.instances, current.perRow[i].instances, r.name));
    assert.deepEqual(viaApi.stats, current.stats);
});

test('les nouveautés V3.4 sont bien extraites du vrai tableur', async () => {
    const all = await withFrozenDate(() => rows.flatMap(r => EventGenerator.generate(r)));
    const withFt = all.filter(e => e.participants.length > 0);
    assert.ok(withFt.length >= 30, `participants trouvés : ${withFt.length}`);
    // Une ligne « Ft. » ne reste dans les notes que si elle porte aussi du texte libre.
    const leftover = withFt.flatMap(e => e.notes.split('\n')).filter(l => /^ft[.:]?\s/i.test(l.trim()));
    assert.ok(leftover.every(l => parseFtLine(l).extra), `lignes « Ft. » restées sans raison : ${leftover.join(' | ')}`);
    assert.ok(leftover.some(l => /bark bork/.test(l)), 'le texte libre après les noms n’est pas perdu');
    const charity = all.filter(e => e.raised);
    assert.ok(charity.length >= 5);
    assert.ok(charity.some(e => e.raised === 100685));
    const contre = all.filter(e => e.title === 'Contre Soirée');
    assert.ok(contre.length > 0 && contre.every(e => e.originalTitle && e.originalTitle !== 'Contre Soirée'));
    assert.ok(contre.some(e => e.replacedBy === 'PEAK'));

    // Statistiques V3.4 : participants comptés par séance, caritatif compté une fois par ligne.
    const stats = await withFrozenDate(() => StatsService.compute(all));
    assert.ok(Object.keys(stats.byParticipant).length >= 5);
    assert.ok(Object.values(stats.byParticipant).every(n => Number.isInteger(n) && n > 0));
    assert.ok(Object.keys(stats.byParticipant).every(k => k === k.toLowerCase() && k.trim() === k));
    const uniqueRaised = new Map(charity.map(e => [`${e.originalTitle || e.title}|${e.beneficiary || ''}|${e.raised}`, e.raised]));
    assert.equal(stats.charity.total, [...uniqueRaised.values()].reduce((a, b) => a + b, 0));
    assert.equal(stats.charity.events.length, uniqueRaised.size);
    assert.ok(stats.charity.total >= 100685);
    // Annulées / prévues hors stats, comme les autres compteurs.
    const fake = (o) => ({ title: 'X', start: '2026-01-01T20:00:00', dur: 60, tags: [], meta: {}, participants: ['Sky'], raised: 10, ...o });
    const s2 = StatsService.compute([fake({}), fake({ isCanceled: true }), fake({ isPlanned: true }), fake({ start: '2026-01-02T20:00:00' })]);
    assert.deepEqual(s2.byParticipant, { sky: 2 });
    assert.equal(s2.charity.total, 10, 'même ligne sur 2 jours : comptée une fois');
});
