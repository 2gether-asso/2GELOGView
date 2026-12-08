// Planning : stockage "ligne brute" (mêmes champs et formats que l'ancien Google Sheet) et
// génération des occurrences avec EXACTEMENT le même code que le site
// (src/services/EventGenerator.js + EventRepository.js, partagés via le dépôt).
//
// V3.3 : brouillons (status = draft, publication programmée via publish_at), corbeille
// (deleted_at, purge après 30 jours), responsable (owner_id) et checklist par événement.
// Seules les lignes publiées et hors corbeille sont visibles du public (site, CSV, rappels,
// programme Discord) ; l'éditeur voit tout.
import Papa from 'papaparse';
import { EventGenerator } from '../../../src/services/EventGenerator.js';
import { EventRepository } from '../../../src/repositories/EventRepository.js';
import { MetadataParser } from '../../../src/parsers/MetadataParser.js';
import { CONFIG } from '../../../src/config.js';

export const COLUMNS = {
    name: "Nom de l'event",
    type: "Type d'event",
    start_raw: 'Date de début',
    end_raw: 'Date de fin',
    duration_raw: 'Durée Réelle',
    tags: 'Tags',
    notes: 'Notes'
};
export const COLUMN_ORDER = ['name', 'type', 'start_raw', 'end_raw', 'duration_raw', 'tags', 'notes'];
const KNOWN_HEADERS = new Set(Object.values(COLUMNS));

const DATE_RE = /^\d{2}\/\d{2}\/\d{4}( \d{1,2}:\d{2})?$/;
const DURATION_RE = /^\d{1,3}:\d{2}$/;
const LIMITS = { name: 200, type: 80, tags: 8000, notes: 8000 };
export const STATUS_LINE_RE = /^\s*(annul[ée]e?s?|report[ée]e?s?)\s*\.?\s*$/gim;

/**
 * Google Sheets exporte "09/12/2026 22:00:00" et "2:00:00" (avec secondes, parfois ".000") : on
 * ramène au format de l'éditeur "09/12/2026 22:00" / "2:00". Sans ça, l'éditeur affichait des
 * dates VIDES pour toute ligne importée (et les effaçait à l'enregistrement), et refusait la durée.
 * Les secondes du tableur sont toujours à 0 : rien n'est perdu.
 */
export function normalizeDateRaw(raw) {
    const s = String(raw ?? '').trim();
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/.exec(s);
    if (!m) return s;
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(m[1])}/${pad(m[2])}/${m[3]}${m[4] !== undefined ? ` ${pad(m[4])}:${m[5]}` : ''}`;
}

export function normalizeDurationRaw(raw) {
    const s = String(raw ?? '').trim();
    const m = /^(\d{1,3}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(s);
    return m ? `${m[1].padStart(2, '0')}:${m[2]}` : s;
}

/** En-têtes sans intérêt du tableur : colonnes sans nom (PapaParse les nomme "_1"...), "Column 7". */
const JUNK_HEADER_RE = /^(_\d+|Column \d+)$/i;

/** Ligne de base -> objet au format tableur (celui que PapaParse produisait côté site). */
export function rowToSheet(row) {
    const out = { ...(row.extra || {}) };
    for (const key of COLUMN_ORDER) out[COLUMNS[key]] = row[key] ?? '';
    return out;
}

/** Objet au format tableur -> champs de la table event_rows. */
export function sheetToRow(obj) {
    const row = { extra: {} };
    for (const key of COLUMN_ORDER) row[key] = String(obj[COLUMNS[key]] ?? '').trim();
    row.start_raw = normalizeDateRaw(row.start_raw);
    row.end_raw = normalizeDateRaw(row.end_raw);
    row.duration_raw = normalizeDurationRaw(row.duration_raw);
    for (const [header, value] of Object.entries(obj)) {
        if (!header || KNOWN_HEADERS.has(header) || JUNK_HEADER_RE.test(header)) continue;
        if (value !== undefined && value !== null && String(value).trim() !== '') row.extra[header] = String(value);
    }
    return row;
}

export function rowDto(r) {
    return {
        id: r.id, name: r.name, type: r.type, start_raw: r.start_raw, end_raw: r.end_raw, duration_raw: r.duration_raw,
        tags: r.tags, notes: r.notes, status: r.status || 'published', publishAt: r.publish_at || null,
        ownerId: r.owner_id || null, checklist: r.checklist || [], updatedAt: r.updated_at, updatedBy: r.updated_by,
        deletedAt: r.deleted_at || null, deletedBy: r.deleted_by || null
    };
}

/** Occurrences générées d'une ligne (même code que le site). */
export function rowInstances(row) {
    try {
        return EventGenerator.generate(rowToSheet(row)).map(inst => ({ ...inst, rowId: row.id, ownerId: row.owner_id || null }));
    } catch {
        return [];
    }
}

function sanitizeChecklist(list) {
    if (!Array.isArray(list)) return [];
    return list.slice(0, 20)
        .map(item => ({ label: String(item?.label || '').trim().slice(0, 80), done: Boolean(item?.done) }))
        .filter(item => item.label);
}

/**
 * Valide/normalise un corps de requête de l'éditeur.
 * @returns {{row?: Object, error?: string}} row : champs tableur + status, publish_at, owner_id, checklist
 */
export function validateRowInput(body) {
    if (!body || typeof body !== 'object') return { error: 'Corps de requête invalide.' };
    const row = {};
    for (const key of COLUMN_ORDER) {
        const value = body[key] === undefined || body[key] === null ? '' : String(body[key]);
        row[key] = key === 'tags' || key === 'notes' ? value.replace(/\r\n/g, '\n').trim() : value.trim();
    }
    if (!row.name) return { error: 'Le titre est obligatoire.' };
    row.start_raw = normalizeDateRaw(row.start_raw);
    row.end_raw = normalizeDateRaw(row.end_raw);
    row.duration_raw = normalizeDurationRaw(row.duration_raw);
    for (const [key, max] of Object.entries(LIMITS)) {
        if (row[key].length > max) return { error: `Champ « ${COLUMNS[key]} » trop long (${max} caractères max).` };
    }
    if (row.start_raw && !DATE_RE.test(row.start_raw)) return { error: 'Date de début attendue au format JJ/MM/AAAA ou JJ/MM/AAAA HH:MM.' };
    if (row.end_raw && !DATE_RE.test(row.end_raw)) return { error: 'Date de fin attendue au format JJ/MM/AAAA ou JJ/MM/AAAA HH:MM.' };
    if (row.duration_raw && !DURATION_RE.test(row.duration_raw)) return { error: 'Durée réelle attendue au format HH:MM.' };

    row.status = body.status === 'draft' ? 'draft' : 'published';
    row.publish_at = null;
    if (row.status === 'draft' && body.publishAt) {
        const at = new Date(body.publishAt);
        if (Number.isNaN(at.getTime())) return { error: 'Date de publication programmée invalide.' };
        row.publish_at = at.toISOString();
    }
    row.owner_id = body.ownerId ? String(body.ownerId).replace(/\D/g, '') || null : null;
    row.checklist = sanitizeChecklist(body.checklist);
    return { row };
}

/** "24/12/2026 21:30" décalé de `days` jours (format conservé). */
export function shiftRaw(raw, days) {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})(.*)$/.exec(raw || '');
    if (!m || !days) return raw;
    const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]) + days, 12);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}${m[4]}`;
}

export function stripStatusLines(text) {
    return String(text || '').replace(STATUS_LINE_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}

const SELECT_FIELDS = 'name, type, start_raw, end_raw, duration_raw, tags, notes, status, publish_at, owner_id, checklist';

export function createPlanningService({ db, fetchImpl = fetch, log = console }) {
    let cache = null; // { at, rows, instances } - lignes PUBLIQUES uniquement
    const CACHE_MS = 5 * 60 * 1000;
    const listeners = new Set();

    async function publicRows() {
        const { rows } = await db.query("SELECT * FROM event_rows WHERE deleted_at IS NULL AND status = 'published' ORDER BY position, id");
        return rows;
    }

    async function load() {
        if (cache && Date.now() - cache.at < CACHE_MS) return cache;
        const rows = await publicRows();
        const repo = new EventRepository();
        rows.forEach(r => {
            try {
                rowInstances(r).forEach(inst => repo.add(inst));
            } catch (err) {
                log.warn?.({ err, rowId: r.id }, 'Ligne de planning ignorée (génération impossible)');
            }
        });
        cache = { at: Date.now(), rows, instances: repo.getAll() };
        return cache;
    }

    /** Prévient les abonnés (annonces Discord, mise à jour des posts, temps réel...). */
    function emit(change) {
        cache = null;
        for (const fn of listeners) {
            Promise.resolve().then(() => fn(change)).catch(err => log.warn?.({ err }, 'Abonné aux changements du planning en échec'));
        }
    }

    const service = {
        invalidate() { cache = null; },
        onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        emit,

        /** Lignes visibles de l'éditeur (hors corbeille). */
        async listRows() {
            const { rows } = await db.query('SELECT * FROM event_rows WHERE deleted_at IS NULL ORDER BY position, id');
            return rows;
        },
        async listTrash() {
            const { rows } = await db.query('SELECT * FROM event_rows WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC');
            return rows;
        },
        /** Lignes publiques au format tableur, + `_rowId` (actions de la rédaction depuis le calendrier du site). */
        async sheetRows() { return (await load()).rows.map(r => ({ ...rowToSheet(r), _rowId: r.id })); },
        async instances() { return (await load()).instances; },

        async exportCsv() {
            const rows = (await load()).rows.map(rowToSheet);
            const extraHeaders = [...new Set(rows.flatMap(r => Object.keys(r)).filter(h => !KNOWN_HEADERS.has(h)))];
            return Papa.unparse({ fields: [...COLUMN_ORDER.map(k => COLUMNS[k]), ...extraHeaders], data: rows.map(r => [...COLUMN_ORDER.map(k => r[COLUMNS[k]]), ...extraHeaders.map(h => r[h] ?? '')]) });
        },

        async getRow(id) {
            const { rows } = await db.query('SELECT * FROM event_rows WHERE id = $1', [id]);
            return rows[0] || null;
        },

        async createRow(row, actorId, { announce = true } = {}) {
            const { rows } = await db.query(
                `INSERT INTO event_rows (${SELECT_FIELDS}, position, updated_by)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, (SELECT COALESCE(MAX(position), 0) + 1 FROM event_rows), $12) RETURNING *`,
                [row.name, row.type, row.start_raw, row.end_raw, row.duration_raw, row.tags, row.notes, row.status || 'published', row.publish_at || null, row.owner_id || null, JSON.stringify(row.checklist || []), actorId]
            );
            emit({ kind: 'create', before: null, after: rows[0], actorId, announce });
            return rows[0];
        },

        async updateRow(id, row, actorId, { announce = true } = {}) {
            const before = await service.getRow(id);
            const { rows } = await db.query(
                `UPDATE event_rows SET name = $2, type = $3, start_raw = $4, end_raw = $5, duration_raw = $6, tags = $7, notes = $8,
                        status = $9, publish_at = $10, owner_id = $11, checklist = $12::jsonb, updated_at = now(), updated_by = $13
                 WHERE id = $1 RETURNING *`,
                [id, row.name, row.type, row.start_raw, row.end_raw, row.duration_raw, row.tags, row.notes, row.status || 'published', row.publish_at || null, row.owner_id || null, JSON.stringify(row.checklist || []), actorId]
            );
            if (rows[0]) emit({ kind: 'update', before, after: rows[0], actorId, announce });
            return rows[0] || null;
        },

        /** Checklist seule : ne touche pas à updated_at (pas de conflit d'édition pour une case cochée). */
        async setChecklist(id, checklist, actorId) {
            const { rows } = await db.query('UPDATE event_rows SET checklist = $2::jsonb WHERE id = $1 AND deleted_at IS NULL RETURNING *', [id, JSON.stringify(sanitizeChecklist(checklist))]);
            if (rows[0]) emit({ kind: 'checklist', before: rows[0], after: rows[0], actorId, announce: false });
            return rows[0] || null;
        },

        /** Mise à la corbeille (restaurable 30 jours). */
        async deleteRow(id, actorId, { announce = false } = {}) {
            const { rows } = await db.query('UPDATE event_rows SET deleted_at = now(), deleted_by = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING *', [id, actorId]);
            if (rows[0]) emit({ kind: 'delete', before: { ...rows[0], deleted_at: null }, after: null, actorId, announce });
            return rows[0] || null;
        },
        async undeleteRow(id, actorId) {
            const { rows } = await db.query('UPDATE event_rows SET deleted_at = NULL, deleted_by = NULL, updated_at = now(), updated_by = $2 WHERE id = $1 AND deleted_at IS NOT NULL RETURNING *', [id, actorId]);
            if (rows[0]) emit({ kind: 'restore', before: null, after: rows[0], actorId, announce: false });
            return rows[0] || null;
        },
        async purgeRow(id) {
            const { rows } = await db.query('DELETE FROM event_rows WHERE id = $1 AND deleted_at IS NOT NULL RETURNING *', [id]);
            return rows[0] || null;
        },
        async purgeTrash(days = 30) {
            const { rows } = await db.query(`DELETE FROM event_rows WHERE deleted_at < now() - ($1 || ' days')::interval RETURNING id`, [String(days)]);
            return rows.length;
        },

        /** Publie les brouillons dont l'heure de publication programmée est passée. */
        async publishDue(now = new Date()) {
            const { rows } = await db.query(
                "UPDATE event_rows SET status = 'published', publish_at = NULL, updated_at = now() WHERE status = 'draft' AND publish_at IS NOT NULL AND publish_at <= $1 AND deleted_at IS NULL RETURNING *",
                [now.toISOString()]
            );
            for (const r of rows) emit({ kind: 'publish', before: null, after: r, actorId: 'auto-publish', announce: false });
            return rows.length;
        },

        /**
         * Copie les événements ponctuels (une seule occurrence, non annulés) d'une semaine vers une
         * autre, en brouillon par défaut pour laisser le temps de les ajuster.
         */
        async copyWeek(fromMonday, toMonday, actorId, { asDraft = true } = {}) {
            const from = new Date(`${fromMonday}T12:00:00`);
            const to = new Date(`${toMonday}T12:00:00`);
            const delta = Math.round((to - from) / 86400000);
            if (!Number.isFinite(delta) || delta === 0) return { copied: 0 };
            const dayStr = (d) => d.toISOString().slice(0, 10);
            const end = new Date(from.getTime() + 6 * 86400000);
            let copied = 0;
            for (const r of await service.listRows()) {
                const occ = rowInstances(r);
                if (occ.length !== 1 || occ[0].isCanceled || occ[0].isPlanned) continue;
                const day = occ[0].start.slice(0, 10);
                if (day < dayStr(from) || day > dayStr(end)) continue;
                await service.createRow({
                    ...r,
                    start_raw: shiftRaw(r.start_raw, delta),
                    end_raw: shiftRaw(r.end_raw, delta),
                    duration_raw: '',
                    tags: stripStatusLines(r.tags),
                    status: asDraft ? 'draft' : 'published',
                    publish_at: null,
                    checklist: (r.checklist || []).map(item => ({ ...item, done: false }))
                }, actorId, { announce: false });
                copied++;
            }
            return { copied };
        },

        /** Valeurs déjà utilisées (autocomplétion de l'éditeur). */
        async suggestions() {
            const count = (map, value) => { if (value) map.set(value, (map.get(value) || 0) + 1); };
            const hosts = new Map(); const platforms = new Map(); const locations = new Map(); const tags = new Map();
            for (const r of await service.listRows()) {
                const parsed = MetadataParser.parse([r.tags, r.notes].filter(Boolean).join('\n'));
                count(hosts, parsed.meta.host?.trim());
                count(platforms, (parsed.meta.plateforme || parsed.meta.platform)?.trim());
                count(locations, (parsed.meta.loc || parsed.meta.location)?.trim());
                (parsed.tags || []).forEach(t => count(tags, t));
            }
            const sorted = (map) => [...map.entries()].sort((a, b) => b[1] - a[1]).map(([v]) => v).slice(0, 60);
            return { hosts: sorted(hosts), platforms: sorted(platforms), locations: sorted(locations), tags: sorted(tags) };
        },

        /** Remplace tout le planning par le contenu du Google Sheet publié (CONFIG.CSV_URL). */
        async importFromSheet(url = CONFIG.CSV_URL) {
            const res = await fetchImpl(url);
            if (!res.ok) throw new Error(`Google Sheet injoignable (HTTP ${res.status})`);
            const { data } = Papa.parse(await res.text(), { header: true, skipEmptyLines: true });
            const rows = data.map(sheetToRow).filter(r => r.name);
            if (rows.length === 0) throw new Error('Le tableur importé est vide : import annulé par sécurité.');
            await db.tx(async (t) => {
                await t.query('DELETE FROM event_rows');
                for (const [i, r] of rows.entries()) {
                    await t.query(
                        `INSERT INTO event_rows (name, type, start_raw, end_raw, duration_raw, tags, notes, extra, position, updated_by)
                         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, 'import-sheet')`,
                        [r.name, r.type, r.start_raw, r.end_raw, r.duration_raw, r.tags, r.notes, JSON.stringify(r.extra), i + 1]
                    );
                }
            });
            emit({ kind: 'import', before: null, after: null, actorId: 'import-sheet', announce: false });
            return { imported: rows.length };
        }
    };
    return service;
}
