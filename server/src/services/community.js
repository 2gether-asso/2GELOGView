// Ciné-choix (historique hebdo des votes) et Boîte à idées (V3.4), importables depuis les
// onglets du Google Sheet puis gérés depuis le site (voir migrations/004_community.sql).
import Papa from 'papaparse';
import { CONFIG } from '../../../src/config.js';
import { parseCineRows, parseIdeaRows, withCineWinners } from '../../../src/parsers/CommunitySheets.js';

export const IDEA_CATEGORIES = ['film', 'jeu', 'serie'];
export const IDEA_STATUSES = ['pending', 'open', 'done', 'rejected'];
const MAX_TITLE = 200;

const isoDate = (d) => (d instanceof Date
    ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    : String(d).slice(0, 10));

function httpError(statusCode, message) {
    return Object.assign(new Error(message), { statusCode });
}

/** Valide une semaine saisie depuis le site. */
export function validateCineWeek(body) {
    const date = String(body?.date ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(`${date}T12:00:00`).getTime())) return { error: 'Date invalide (AAAA-MM-JJ).' };
    const items = (Array.isArray(body?.items) ? body.items : [])
        .map(s => String(s ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 12);
    if (items.length === 0) return { error: 'Au moins un film (ou une note).' };
    if (items.some(s => s.length > MAX_TITLE)) return { error: 'Titre trop long.' };
    let kind = String(body?.kind ?? '');
    if (!['vote', 'film', 'note'].includes(kind)) kind = items.length >= 2 ? 'vote' : 'film';
    if (kind !== 'vote' && items.length > 1) return { error: 'Un seul film (ou une seule note) hors semaine de vote.' };
    return { week: { date, kind, items } };
}

export function validateIdea(body, { partial = false } = {}) {
    const out = {};
    if (!partial || body?.title !== undefined) {
        const title = String(body?.title ?? '').replace(/\s+/g, ' ').trim();
        if (!title) return { error: 'Titre obligatoire.' };
        if (title.length > MAX_TITLE) return { error: 'Titre trop long.' };
        out.title = title;
    }
    if (!partial || body?.category !== undefined) {
        if (!IDEA_CATEGORIES.includes(body?.category)) return { error: 'Catégorie : film, jeu ou serie.' };
        out.category = body.category;
    }
    for (const k of ['details', 'duration']) {
        if (body?.[k] !== undefined) out[k] = String(body[k] ?? '').trim().slice(0, 300);
    }
    if (body?.status !== undefined) {
        if (!IDEA_STATUSES.includes(body.status)) return { error: 'Statut inconnu.' };
        out.status = body.status;
    }
    return { idea: out };
}

export function createCommunityService({ db, fetchImpl = fetch }) {
    async function fetchTab(gid) {
        const res = await fetchImpl(CONFIG.sheetTabUrl(gid)).catch(() => null);
        if (!res?.ok) throw httpError(502, `Onglet du Google Sheet injoignable (gid ${gid}).`);
        return Papa.parse(await res.text(), { header: false, skipEmptyLines: false }).data;
    }

    return {
        async cineWeeks() {
            const { rows } = await db.query('SELECT week_date, kind, items FROM cine_weeks ORDER BY week_date');
            return withCineWinners(rows.map(r => ({ date: isoDate(r.week_date), kind: r.kind, items: r.items })));
        },

        async saveCineWeek(week, actorId) {
            await db.query(
                `INSERT INTO cine_weeks (week_date, kind, items, updated_by) VALUES ($1, $2, $3::jsonb, $4)
                 ON CONFLICT (week_date) DO UPDATE SET kind = EXCLUDED.kind, items = EXCLUDED.items,
                     updated_by = EXCLUDED.updated_by, updated_at = now()`,
                [week.date, week.kind, JSON.stringify(week.items), actorId]
            );
        },

        async deleteCineWeek(date) {
            const { rows } = await db.query('DELETE FROM cine_weeks WHERE week_date = $1 RETURNING week_date', [date]);
            return rows.length > 0;
        },

        /** Import des onglets « S.Ciné Choix » : semaines remplacées date par date (idempotent). */
        async importCine(gids = Object.values(CONFIG.CINE_CHOICE_GIDS)) {
            const weeks = [];
            for (const gid of gids) weeks.push(...parseCineRows(await fetchTab(gid)));
            if (weeks.length === 0) throw httpError(502, 'Aucune semaine lue dans les onglets Ciné-choix : import annulé.');
            await db.tx(async (t) => {
                for (const w of weeks) {
                    await t.query(
                        `INSERT INTO cine_weeks (week_date, kind, items, updated_by) VALUES ($1, $2, $3::jsonb, 'import-sheet')
                         ON CONFLICT (week_date) DO UPDATE SET kind = EXCLUDED.kind, items = EXCLUDED.items,
                             updated_by = 'import-sheet', updated_at = now()`,
                        [w.date, w.kind, JSON.stringify(w.items)]
                    );
                }
            });
            return { imported: weeks.length };
        },

        async ideas({ user = null, all = false } = {}) {
            const { rows } = await db.query(
                `SELECT i.id, i.category, i.title, i.details, i.duration, i.status, i.proposed_by, i.created_at,
                        COUNT(v.discord_id)::int AS votes,
                        BOOL_OR(v.discord_id = $1) AS my_vote
                 FROM ideas i LEFT JOIN idea_votes v ON v.idea_id = i.id
                 ${all ? '' : "WHERE i.status IN ('open', 'done') OR (i.status = 'pending' AND i.proposed_by = $1)"}
                 GROUP BY i.id ORDER BY i.category, COUNT(v.discord_id) DESC, i.id`,
                [user?.discord_id ?? null]
            );
            return rows.map(r => ({
                id: r.id, category: r.category, title: r.title, details: r.details, duration: r.duration,
                status: r.status, votes: r.votes, myVote: Boolean(r.my_vote),
                mine: Boolean(user && r.proposed_by === user.discord_id),
                ...(all ? { proposedBy: r.proposed_by, createdAt: r.created_at } : {})
            }));
        },

        /** Proposition d'un membre (en attente de validation) ou d'un rédacteur/admin (directe). */
        async proposeIdea(idea, user) {
            const status = ['editor', 'admin'].includes(user.role) ? 'open' : 'pending';
            const { rows: [dup] } = await db.query('SELECT id, status FROM ideas WHERE category = $1 AND lower(title) = lower($2)', [idea.category, idea.title]);
            if (dup) throw httpError(409, dup.status === 'rejected' ? 'Cette idée a déjà été écartée.' : 'Cette idée est déjà dans la boîte.');
            const { rows: [row] } = await db.query(
                `INSERT INTO ideas (category, title, details, duration, status, proposed_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
                [idea.category, idea.title, idea.details || '', idea.duration || '', status, user.discord_id]
            );
            return { id: row.id, status };
        },

        async voteIdea(id, discordId) {
            const { rows: [idea] } = await db.query("SELECT id FROM ideas WHERE id = $1 AND status = 'open'", [id]);
            if (!idea) throw httpError(404, 'Idée introuvable ou close aux votes.');
            const { rows } = await db.query('DELETE FROM idea_votes WHERE idea_id = $1 AND discord_id = $2 RETURNING idea_id', [id, discordId]);
            if (rows.length === 0) await db.query('INSERT INTO idea_votes (idea_id, discord_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, discordId]);
            return { voted: rows.length === 0 };
        },

        async updateIdea(id, patch) {
            const keys = Object.keys(patch);
            if (keys.length === 0) throw httpError(400, 'Rien à modifier.');
            const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
            try {
                const { rows } = await db.query(`UPDATE ideas SET ${sets}, updated_at = now() WHERE id = $1 RETURNING id`, [id, ...keys.map(k => patch[k])]);
                if (rows.length === 0) throw httpError(404, 'Idée introuvable.');
            } catch (err) {
                if (err.code === '23505') throw httpError(409, 'Une idée du même titre existe déjà dans cette catégorie.');
                throw err;
            }
        },

        async deleteIdea(id) {
            const { rows } = await db.query('DELETE FROM ideas WHERE id = $1 RETURNING id', [id]);
            return rows.length > 0;
        },

        /** Import de l'onglet « Boîte à idées » : ajoute les idées absentes, ne touche pas aux autres. */
        async importIdeas(gid = CONFIG.IDEAS_GID) {
            const ideas = parseIdeaRows(await fetchTab(gid));
            if (ideas.length === 0) throw httpError(502, 'Aucune idée lue dans l’onglet Boîte à idées : import annulé.');
            let added = 0;
            await db.tx(async (t) => {
                for (const i of ideas) {
                    const { rows } = await t.query(
                        `INSERT INTO ideas (category, title, details, duration, status, proposed_by) VALUES ($1, $2, $3, $4, 'open', 'import-sheet')
                         ON CONFLICT (category, lower(title)) DO NOTHING RETURNING id`,
                        [i.category, i.title, i.details, i.duration]
                    );
                    added += rows.length;
                }
            });
            return { read: ideas.length, added };
        }
    };
}
