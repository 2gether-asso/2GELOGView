// Routes de l'API. Rôles : public (sans connexion) < member < editor ("rédacteur de la prog") < admin.
import Papa from 'papaparse';
import QRCode from 'qrcode';
import { CONFIG } from '../../src/config.js';
import { requireRole, publicUser, ROLES } from './auth.js';
import { createSettings } from './settings.js';
import { validateRowInput, rowDto, shiftRaw, stripStatusLines, rowInstances } from './services/planning.js';
import { parseLive, setLive, removeLive, minutesToDuration } from '../../src/services/LiveSession.js';
import { validateCineWeek, validateIdea } from './services/community.js';
import { createBotCommands, registerInteractionRoute } from './services/botCommands.js';

const pad2 = (n) => String(n).padStart(2, '0');
const frDateTime = (d) => `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

const MONTHS_FR = {
    janvier: 1, février: 2, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7,
    août: 8, aout: 8, septembre: 9, octobre: 10, novembre: 11, décembre: 12, decembre: 12
};
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const DEFAULT_CHECKLIST = ['Visuel prêt', 'Annonce faite', 'Salon vocal prêt'];
const IMAGE_MAGIC = [
    { mime: 'image/png', test: (b) => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' },
    { mime: 'image/jpeg', test: (b) => b.subarray(0, 3).toString('hex') === 'ffd8ff' },
    { mime: 'image/webp', test: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' }
];

function validBirthday(day, month) {
    const d = parseInt(day, 10);
    const m = parseInt(month, 10);
    return Number.isInteger(d) && Number.isInteger(m) && m >= 1 && m <= 12 && d >= 1 && d <= DAYS_IN_MONTH[m - 1] ? { day: d, month: m } : null;
}

function httpError(statusCode, message) {
    return Object.assign(new Error(message), { statusCode });
}

/** Le rédacteur a-t-il le droit de toucher à cette ligne (permissions fines, voir migration 002) ? */
export function rowAllowed(user, row) {
    if (!user) return false;
    if (user.role === 'admin') return true;
    const p = user.permissions || {};
    if (Array.isArray(p.types) && p.types.length > 0 && !p.types.includes(row.type || '')) return false;
    if (p.ownOnly && row.owner_id !== user.discord_id) return false;
    return true;
}

export async function registerRoutes(app, { db, env, planning, tmdb, reminders, prog, announcements, discordEvents, live, community, discord, audit, fetchImpl }) {
    const editor = { preHandler: requireRole('editor') };
    const admin = { preHandler: requireRole('admin') };
    const member = { preHandler: requireRole('member') };
    const settings = createSettings(db);

    // Erreurs "métier" (httpError) renvoyées telles quelles au site.
    app.setErrorHandler((err, request, reply) => {
        if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
        if (err.statusCode) return reply.code(err.statusCode).send({ error: err.message });
        request.log.error({ err }, 'Erreur serveur');
        return reply.code(500).send({ error: 'Erreur interne du serveur.' });
    });

    const editorSettings = async () => ({
        requireReview: (await settings.get('editor.requireReview', false)) === true,
        checklistDefault: await settings.get('editor.checklistDefault', DEFAULT_CHECKLIST)
    });
    const needsReview = async (user) => user.role === 'editor' && (await editorSettings()).requireReview;

    // ------------------------------------------------------------------ santé
    app.get('/healthz', async () => {
        await db.query('SELECT 1');
        return { ok: true };
    });

    // ------------------------------------------------------------------ planning (public)
    // Même forme que les lignes PapaParse de l'ancien Google Sheet : le site les passe telles
    // quelles à son pipeline existant (validateRows + EventGenerator). Brouillons et corbeille exclus.
    app.get('/api/v1/rows', async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        return planning.sheetRows();
    });
    app.get('/api/v1/export.csv', async (request, reply) => {
        reply.header('Content-Type', 'text/csv; charset=utf-8').header('Cache-Control', 'public, max-age=60');
        return planning.exportCsv();
    });
    app.get('/api/v1/events', async () => planning.instances());

    // ------------------------------------------------------------------ session
    app.get('/api/v1/me', async (request) => ({ user: publicUser(request.user) }));

    // ------------------------------------------------------------------ images (assets, proxy TMDB, QR)
    app.get('/api/v1/assets', async (request) => {
        const kind = ['background', 'logo', 'image'].includes(request.query.kind) ? request.query.kind : null;
        const { rows } = await db.query(`SELECT id, kind, name, created_at FROM assets ${kind ? 'WHERE kind = $1' : ''} ORDER BY id DESC LIMIT 200`, kind ? [kind] : []);
        return rows.map(a => ({ id: a.id, kind: a.kind, name: a.name, url: `${env.publicUrl}/api/v1/assets/${a.id}`, createdAt: a.created_at }));
    });
    app.get('/api/v1/assets/:id', async (request, reply) => {
        const { rows } = await db.query('SELECT mime, data FROM assets WHERE id = $1', [parseInt(request.params.id, 10) || 0]);
        if (!rows[0]) return reply.code(404).send({ error: 'Image introuvable.' });
        reply.header('Content-Type', rows[0].mime).header('Cache-Control', 'public, max-age=31536000, immutable').header('Cross-Origin-Resource-Policy', 'cross-origin');
        return reply.send(rows[0].data);
    });

    const imgCache = new Map();
    app.get('/api/v1/img', async (request, reply) => {
        const u = String(request.query.u || '');
        if (!/^https:\/\/image\.tmdb\.org\/t\/p\/\w+\/[\w-]+\.(jpe?g|png|webp)$/i.test(u)) return reply.code(400).send({ error: 'Image non autorisée.' });
        let hit = imgCache.get(u);
        if (!hit) {
            const res = await fetchImpl(u).catch(() => null);
            if (!res?.ok) return reply.code(502).send({ error: 'Image indisponible.' });
            hit = { type: res.headers.get('content-type') || 'image/jpeg', buf: Buffer.from(await res.arrayBuffer()) };
            imgCache.set(u, hit);
            if (imgCache.size > 150) imgCache.delete(imgCache.keys().next().value);
        }
        reply.header('Content-Type', hit.type).header('Cache-Control', 'public, max-age=604800').header('Cross-Origin-Resource-Policy', 'cross-origin');
        return reply.send(hit.buf);
    });

    app.get('/api/v1/qr', async (request, reply) => {
        const text = String(request.query.text || '').slice(0, 300);
        if (!text) return reply.code(400).send({ error: 'Texte requis.' });
        const q = QRCode.create(text, { errorCorrectionLevel: 'M' });
        reply.header('Cache-Control', 'public, max-age=86400');
        return { size: q.modules.size, data: Array.from(q.modules.data, v => (v ? '1' : '0')).join('') };
    });

    // ------------------------------------------------------------------ anniversaires
    app.get('/api/v1/birthdays', async () => {
        const { rows } = await db.query('SELECT name, day, month FROM birthdays WHERE visible ORDER BY month, day, name');
        // month 0-based, comme le format historique côté site (BirthdayService).
        return rows.map(r => ({ name: r.name, day: r.day, month: r.month - 1 }));
    });
    app.get('/api/v1/me/birthday', member, async (request) => {
        const { rows } = await db.query('SELECT name, day, month, visible FROM birthdays WHERE discord_id = $1', [request.user.discord_id]);
        return { birthday: rows[0] || null };
    });
    app.put('/api/v1/me/birthday', member, async (request, reply) => {
        const date = validBirthday(request.body?.day, request.body?.month);
        if (!date) return reply.code(400).send({ error: 'Date invalide.' });
        const name = String(request.body?.name || request.user.global_name || request.user.username).trim().slice(0, 80);
        const visible = request.body?.visible !== false;
        const { rows } = await db.query(
            `INSERT INTO birthdays (name, day, month, visible, discord_id) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (discord_id) DO UPDATE SET name = EXCLUDED.name, day = EXCLUDED.day, month = EXCLUDED.month, visible = EXCLUDED.visible, updated_at = now()
             RETURNING name, day, month, visible`,
            [name, date.day, date.month, visible, request.user.discord_id]
        );
        await audit(request.user.discord_id, 'birthday.self', null, rows[0]);
        return { birthday: rows[0] };
    });
    app.delete('/api/v1/me/birthday', member, async (request) => {
        await db.query('DELETE FROM birthdays WHERE discord_id = $1', [request.user.discord_id]);
        return { ok: true };
    });

    // ------------------------------------------------------------------ sondages
    async function pollView(pollId, user) {
        const { rows: [poll] } = await db.query('SELECT id, question, status FROM polls WHERE id = $1', [pollId]);
        if (!poll) return null;
        const { rows: options } = await db.query(
            `SELECT o.id, o.label, COUNT(v.discord_id)::int AS count FROM poll_options o
             LEFT JOIN poll_votes v ON v.option_id = o.id WHERE o.poll_id = $1
             GROUP BY o.id, o.label, o.position ORDER BY o.position, o.id`,
            [pollId]
        );
        let myVote = null;
        if (user) {
            const { rows } = await db.query('SELECT o.label FROM poll_votes v JOIN poll_options o ON o.id = v.option_id WHERE v.poll_id = $1 AND v.discord_id = $2', [pollId, user.discord_id]);
            myVote = rows[0]?.label || null;
        }
        return {
            id: String(poll.id),
            question: poll.question,
            status: poll.status,
            options: options.map(o => ({ label: o.label, count: o.count })),
            total: options.reduce((n, o) => n + o.count, 0),
            myVote,
            requiresLogin: true
        };
    }

    app.get('/api/v1/polls/current', async (request, reply) => {
        const { rows } = await db.query("SELECT id FROM polls WHERE status = 'open' ORDER BY id DESC LIMIT 1");
        if (!rows[0]) return reply.code(404).send({ error: 'Aucun sondage en cours.' });
        return pollView(rows[0].id, request.user);
    });

    app.post('/api/v1/polls/:id/vote', { ...member, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => {
        const pollId = parseInt(request.params.id, 10);
        const { rows: [poll] } = await db.query("SELECT id FROM polls WHERE id = $1 AND status = 'open'", [pollId]);
        if (!poll) return reply.code(404).send({ error: 'Sondage introuvable ou clos.' });
        const { rows: [option] } = await db.query('SELECT id FROM poll_options WHERE poll_id = $1 AND label = $2', [pollId, String(request.body?.option ?? '')]);
        if (!option) return reply.code(400).send({ error: 'Option inconnue.' });
        await db.query(
            `INSERT INTO poll_votes (poll_id, discord_id, option_id) VALUES ($1, $2, $3)
             ON CONFLICT (poll_id, discord_id) DO UPDATE SET option_id = EXCLUDED.option_id, voted_at = now()`,
            [pollId, request.user.discord_id, option.id]
        );
        return pollView(pollId, request.user);
    });

    // ------------------------------------------------------------------ ciné-choix & boîte à idées (V3.4)
    app.get('/api/v1/cine', async () => community.cineWeeks());
    app.get('/api/v1/ideas', async (request) => community.ideas({ user: request.user }));

    app.post('/api/v1/ideas', { ...member, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
        const { idea, error } = validateIdea({ ...request.body, status: undefined });
        if (error) return reply.code(400).send({ error });
        const result = await community.proposeIdea(idea, request.user);
        await audit(request.user.discord_id, 'idea.propose', String(result.id), { ...idea, status: result.status });
        return reply.code(201).send(result);
    });

    app.post('/api/v1/ideas/:id/vote', { ...member, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request) => (
        community.voteIdea(parseInt(request.params.id, 10), request.user.discord_id)
    ));

    // ------------------------------------------------------------------ TMDB
    app.post('/api/v1/tmdb', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (request, reply) => {
        if (!tmdb.configured) return reply.code(503).send({ error: 'TMDB non configuré.' });
        // Forcer un rafraîchissement contourne le cache partagé : réservé aux rédacteurs/admins.
        const force = Boolean(request.body?.force) && Boolean(request.user) && ['editor', 'admin'].includes(request.user.role);
        try {
            const result = await tmdb.lookup(request.body || {}, { force });
            if (!result) return reply.code(400).send({ error: 'Action inconnue.' });
            return result;
        } catch (err) {
            request.log.warn({ err }, 'TMDB indisponible');
            return reply.code(502).send({ error: 'TMDB indisponible.' });
        }
    });

    // ------------------------------------------------------------------ rappels (pings Discord)
    app.get('/api/v1/me/reminders', member, async (request) => ({ ...(await reminders.get(request.user.discord_id)), pingsEnabled: Boolean(env.reminderWebhookUrl) }));
    app.put('/api/v1/me/reminders', member, async (request) => ({ ...(await reminders.replace(request.user.discord_id, request.body || {})), pingsEnabled: Boolean(env.reminderWebhookUrl) }));

    // ================================================================== ÉDITEUR (rédacteurs)
    app.get('/api/v1/editor/rows', editor, async () => (await planning.listRows()).map(rowDto));

    /** Applique une création/modification/suppression (directement, ou après validation). */
    async function applyChange(action, { rowId = null, row = null, actorId, announce = true }) {
        if (action === 'create') {
            const created = await planning.createRow(row, actorId);
            await audit(actorId, 'row.create', String(created.id), { before: null, after: rowDto(created) });
            return created;
        }
        if (action === 'update') {
            const before = await planning.getRow(rowId);
            const updated = await planning.updateRow(rowId, row, actorId, { announce });
            await audit(actorId, 'row.update', String(rowId), { before: before && rowDto(before), after: rowDto(updated) });
            return updated;
        }
        const deleted = await planning.deleteRow(rowId, actorId);
        if (deleted) await audit(actorId, 'row.delete', String(rowId), { before: rowDto({ ...deleted, deleted_at: null }), after: null });
        return deleted;
    }

    /** Met une modification en attente de validation par un admin ; renvoie son id. */
    async function queuePending(user, action, rowId, row, announce) {
        const { rows } = await db.query(
            'INSERT INTO pending_changes (row_id, action, payload, announce, created_by) VALUES ($1, $2, $3::jsonb, $4, $5) RETURNING id',
            [rowId, action, JSON.stringify(row), announce, user.discord_id]
        );
        await audit(user.discord_id, 'review.submit', String(rowId || ''), { pendingId: rows[0].id, action });
        live.broadcast({ type: 'reviews' });
        return rows[0].id;
    }

    async function submitPending(request, reply, action, rowId, row, announce) {
        const pendingId = await queuePending(request.user, action, rowId, row, announce);
        return reply.code(202).send({ pending: true, pendingId });
    }

    app.post('/api/v1/editor/rows', editor, async (request, reply) => {
        const { row, error } = validateRowInput(request.body);
        if (error) return reply.code(400).send({ error });
        if (request.user.permissions?.ownOnly && request.user.role !== 'admin') row.owner_id = request.user.discord_id;
        if (!rowAllowed(request.user, row)) return reply.code(403).send({ error: 'Vous ne pouvez pas créer d’événement de ce type.' });
        if (await needsReview(request.user)) return submitPending(request, reply, 'create', null, row, false);
        return reply.code(201).send(rowDto(await applyChange('create', { row, actorId: request.user.discord_id })));
    });

    app.put('/api/v1/editor/rows/:id', editor, async (request, reply) => {
        const { row, error } = validateRowInput(request.body);
        if (error) return reply.code(400).send({ error });
        const id = parseInt(request.params.id, 10);
        const before = await planning.getRow(id);
        if (!before || before.deleted_at) return reply.code(404).send({ error: 'Événement introuvable.' });
        // Protection contre l'écrasement d'une modification concurrente (deux rédacteurs).
        if (request.body.expectedUpdatedAt && new Date(request.body.expectedUpdatedAt).getTime() !== new Date(before.updated_at).getTime()) {
            return reply.code(409).send({ error: "Cet événement a été modifié entre-temps par quelqu'un d'autre : rechargez-le avant d'enregistrer." });
        }
        if (request.user.permissions?.ownOnly && request.user.role !== 'admin') row.owner_id = request.user.discord_id;
        if (!rowAllowed(request.user, before) || !rowAllowed(request.user, row)) return reply.code(403).send({ error: 'Cet événement est hors de vos permissions.' });
        const announce = request.body.announce !== false;
        if (await needsReview(request.user)) return submitPending(request, reply, 'update', id, row, announce);
        return rowDto(await applyChange('update', { rowId: id, row, actorId: request.user.discord_id, announce }));
    });

    app.delete('/api/v1/editor/rows/:id', editor, async (request, reply) => {
        const id = parseInt(request.params.id, 10);
        const before = await planning.getRow(id);
        if (!before || before.deleted_at) return reply.code(404).send({ error: 'Événement introuvable.' });
        if (!rowAllowed(request.user, before)) return reply.code(403).send({ error: 'Cet événement est hors de vos permissions.' });
        if (await needsReview(request.user)) return submitPending(request, reply, 'delete', id, null, false);
        await applyChange('delete', { rowId: id, actorId: request.user.discord_id });
        return { ok: true };
    });

    app.patch('/api/v1/editor/rows/:id/checklist', editor, async (request, reply) => {
        const id = parseInt(request.params.id, 10);
        const before = await planning.getRow(id);
        if (!before || before.deleted_at) return reply.code(404).send({ error: 'Événement introuvable.' });
        if (!rowAllowed(request.user, before)) return reply.code(403).send({ error: 'Cet événement est hors de vos permissions.' });
        return rowDto(await planning.setChecklist(id, request.body?.checklist, request.user.discord_id));
    });

    // Séance en direct : « Démarrer » (annonce Discord + événement Discord « en cours »), « Terminer »
    // (inscrit la vraie durée dans Durée Réelle), « Annuler le démarrage ». Opérationnel : pas de
    // passage par la validation des modifications.
    /**
     * Démarrer / Terminer / Annuler le démarrage d'une séance (site et commande Discord /live).
     * @returns {Promise<{status: number, body: Object}>}
     */
    async function liveAction(id, user, b = {}) {
        const fail = (status, error) => ({ status, body: { error } });
        const before = await planning.getRow(id);
        if (!before || before.deleted_at) return fail(404, 'Événement introuvable.');
        if (!rowAllowed(user, before)) return fail(403, 'Cet événement est hors de vos permissions.');
        const actor = user.discord_id;
        const now = new Date();
        const save = (changes) => planning.updateRow(id, { ...before, ...changes }, actor, { announce: false });

        if (b.action === 'start') {
            const tags = setLive(before.tags, now);
            const inst = rowInstances({ ...before, tags }).find(i => i.isLive);
            if (!inst) return fail(400, 'Aucune séance de cet événement prévue à ±12 h de maintenant.');
            if (parseLive(before.tags) && rowInstances(before).some(i => i.isLive)) return fail(409, 'Cette séance est déjà démarrée.');
            const updated = await save({ tags });
            await audit(actor, 'row.live-start', String(id), { start: inst.start });
            const announced = b.announce === false ? null : await announcements.announceLive(inst, { message: b.message, pingRole: Boolean(b.pingRole) });
            const discordEvent = await discordEvents.setLiveStatus(inst, 'active');
            return { status: 200, body: { row: rowDto(updated), announced, discordEvent } };
        }

        const liveIso = parseLive(before.tags);
        if (!liveIso) return fail(400, 'Cette séance n’a pas été démarrée.');
        if (b.action === 'cancel') {
            const updated = await save({ tags: removeLive(before.tags) });
            await audit(actor, 'row.live-cancel', String(id), null);
            return { status: 200, body: { row: rowDto(updated) } };
        }
        if (b.action !== 'end') return fail(400, 'Action inconnue (start, end, cancel).');

        const inst = rowInstances(before).find(i => i.liveStartedAt);
        const minutes = Math.max(1, Math.floor((now - new Date(liveIso)) / 60000));
        const occurrences = rowInstances({ ...before, tags: removeLive(before.tags) }).filter(i => !i.isCanceled && !i.isPlanned);
        const changes = { tags: removeLive(before.tags) };
        if (occurrences.length <= 1) {
            // Séance unique : la durée réelle EST cette séance. Une "Date de fin" sur un autre jour
            // primerait sur la durée : on la cale aussi sur la fin réelle.
            changes.duration_raw = minutesToDuration(minutes);
            const startDay = (before.start_raw || '').slice(0, 10);
            if (before.end_raw && before.end_raw.slice(0, 10) !== startDay) changes.end_raw = frDateTime(now);
        } else {
            // Série : "Durée Réelle" est cumulée sur toute la ligne (convention du tableur).
            const [h, m] = (before.duration_raw || '0:0').split(':').map(n => parseInt(n, 10) || 0);
            changes.duration_raw = minutesToDuration(h * 60 + m + minutes);
        }
        const updated = await save(changes);
        await audit(actor, 'row.live-end', String(id), { minutes });
        const discordEvent = inst ? await discordEvents.setLiveStatus(inst, 'completed') : null;
        return { status: 200, body: { row: rowDto(updated), minutes, discordEvent } };
    }

    // Séance en direct : « Démarrer » (annonce Discord + événement Discord « en cours »), « Terminer »
    // (inscrit la vraie durée dans Durée Réelle), « Annuler le démarrage ». Opérationnel : pas de
    // passage par la validation des modifications.
    app.post('/api/v1/editor/rows/:id/live', editor, async (request, reply) => {
        const r = await liveAction(parseInt(request.params.id, 10), request.user, request.body || {});
        return reply.code(r.status).send(r.body);
    });

    // Commandes slash Discord (/planning, /fiche, /live, /event, /prog) : mêmes règles que le site.
    const bot = createBotCommands({
        db, env, planning, tmdb, prog, discord, announcements, log: app.log,
        ops: { liveAction, applyChange, needsReview, queuePending, rowAllowed, audit }
    });
    await registerInteractionRoute(app, bot);

    // Historique d'un événement + restauration d'une version.
    app.get('/api/v1/editor/rows/:id/history', editor, async (request) => {
        const { rows } = await db.query(
            `SELECT a.id::text AS id, a.action, a.at, a.payload, a.discord_id, COALESCE(u.global_name, u.username) AS who
             FROM audit_log a LEFT JOIN users u ON u.discord_id = a.discord_id
             WHERE a.target = $1 AND a.action LIKE 'row.%' ORDER BY a.id DESC LIMIT 50`,
            [String(parseInt(request.params.id, 10))]
        );
        return rows.map(r => ({ id: r.id, action: r.action, at: r.at, who: r.who || r.discord_id, snapshot: r.payload?.after || r.payload?.before || (r.payload?.name ? r.payload : null) }));
    });
    app.post('/api/v1/editor/rows/:id/restore-version', editor, async (request, reply) => {
        const id = parseInt(request.params.id, 10);
        const { rows } = await db.query("SELECT payload FROM audit_log WHERE id = $1 AND target = $2 AND action LIKE 'row.%'", [String(parseInt(request.body?.auditId, 10) || 0), String(id)]);
        const snap = rows[0]?.payload?.after || rows[0]?.payload?.before;
        if (!snap) return reply.code(404).send({ error: 'Version introuvable.' });
        const current = await planning.getRow(id);
        if (!current) return reply.code(404).send({ error: 'Événement introuvable (supprimé définitivement).' });
        const { row, error } = validateRowInput(snap);
        if (error) return reply.code(400).send({ error });
        if (!rowAllowed(request.user, current) || !rowAllowed(request.user, row)) return reply.code(403).send({ error: 'Cet événement est hors de vos permissions.' });
        if (current.deleted_at) await planning.undeleteRow(id, request.user.discord_id);
        const restored = await applyChange('update', { rowId: id, row, actorId: request.user.discord_id, announce: request.body?.announce !== false });
        await audit(request.user.discord_id, 'row.restore-version', String(id), { fromAudit: request.body.auditId });
        return rowDto(restored);
    });

    // Corbeille
    app.get('/api/v1/editor/trash', editor, async () => (await planning.listTrash()).map(rowDto));
    app.post('/api/v1/editor/trash/:id/restore', editor, async (request, reply) => {
        const id = parseInt(request.params.id, 10);
        const row = await planning.getRow(id);
        if (!row || !row.deleted_at) return reply.code(404).send({ error: 'Rien à restaurer.' });
        if (!rowAllowed(request.user, row)) return reply.code(403).send({ error: 'Cet événement est hors de vos permissions.' });
        const restored = await planning.undeleteRow(id, request.user.discord_id);
        await audit(request.user.discord_id, 'row.undelete', String(id), { before: null, after: rowDto(restored) });
        return rowDto(restored);
    });
    app.delete('/api/v1/editor/trash/:id', admin, async (request, reply) => {
        const purged = await planning.purgeRow(parseInt(request.params.id, 10));
        if (!purged) return reply.code(404).send({ error: 'Rien à supprimer.' });
        await audit(request.user.discord_id, 'row.purge', String(purged.id), { before: rowDto(purged), after: null });
        return { ok: true };
    });

    // Actions groupées
    app.post('/api/v1/editor/rows/bulk', editor, async (request, reply) => {
        if (await needsReview(request.user)) return reply.code(403).send({ error: 'Validation des modifications active : les actions groupées sont réservées aux admins.' });
        const ids = [...new Set((request.body?.ids || []).map(n => parseInt(n, 10)).filter(Number.isInteger))].slice(0, 200);
        const action = request.body?.action;
        const value = request.body?.value;
        const announce = request.body?.announce !== false;
        const actions = ['cancel', 'restore', 'type', 'addTag', 'shift', 'publish', 'draft', 'delete'];
        if (!ids.length || !actions.includes(action)) return reply.code(400).send({ error: 'Sélection ou action invalide.' });
        const days = parseInt(value, 10);
        if (action === 'shift' && (!Number.isInteger(days) || days === 0 || Math.abs(days) > 366)) return reply.code(400).send({ error: 'Décalage invalide (en jours).' });
        if (action === 'type' && String(value || '').length > 80) return reply.code(400).send({ error: 'Type invalide.' });
        const tagLine = String(value || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
        if (action === 'addTag' && !tagLine) return reply.code(400).send({ error: 'Tag requis.' });

        let done = 0;
        const skipped = [];
        for (const id of ids) {
            const before = await planning.getRow(id);
            if (!before || before.deleted_at || !rowAllowed(request.user, before)) { skipped.push(id); continue; }
            if (action === 'delete') { await applyChange('delete', { rowId: id, actorId: request.user.discord_id }); done++; continue; }
            const next = { ...before, checklist: before.checklist || [] };
            if (action === 'cancel') next.tags = `${stripStatusLines(before.tags)}\nannulé`.trim();
            if (action === 'restore') {
                next.tags = stripStatusLines(before.tags);
                next.notes = stripStatusLines(before.notes);
                if (next.type === 'Annulé / Reporté') next.type = '';
            }
            if (action === 'type') next.type = String(value || '');
            if (action === 'addTag') next.tags = `${before.tags || ''}\n${tagLine}`.trim();
            if (action === 'shift') { next.start_raw = shiftRaw(before.start_raw, days); next.end_raw = shiftRaw(before.end_raw, days); }
            if (action === 'publish') { next.status = 'published'; next.publish_at = null; }
            if (action === 'draft') next.status = 'draft';
            if (!rowAllowed(request.user, next)) { skipped.push(id); continue; }
            await applyChange('update', { rowId: id, row: next, actorId: request.user.discord_id, announce });
            done++;
        }
        await audit(request.user.discord_id, 'row.bulk', null, { action, value, ids, done });
        return { done, skipped };
    });

    app.post('/api/v1/editor/rows/copy-week', editor, async (request, reply) => {
        if (await needsReview(request.user)) return reply.code(403).send({ error: 'Validation des modifications active : copie de semaine réservée aux admins.' });
        const day = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
        if (!day(request.body?.from) || !day(request.body?.to)) return reply.code(400).send({ error: 'Semaines invalides.' });
        const result = await planning.copyWeek(request.body.from, request.body.to, request.user.discord_id, { asDraft: request.body.asDraft !== false });
        await audit(request.user.discord_id, 'row.copy-week', null, { ...request.body, ...result });
        return result;
    });

    app.get('/api/v1/editor/suggestions', editor, async () => planning.suggestions());
    app.get('/api/v1/editor/people', editor, async () => {
        const { rows } = await db.query("SELECT discord_id, username, global_name, avatar, role FROM users WHERE role IN ('editor', 'admin') ORDER BY lower(COALESCE(global_name, username))");
        return rows.map(u => ({ id: u.discord_id, name: u.global_name || u.username, avatar: u.avatar, role: u.role }));
    });
    app.get('/api/v1/editor/tmdb/search', editor, async (request, reply) => {
        if (!tmdb.configured) return reply.code(503).send({ error: 'TMDB non configuré.' });
        return tmdb.list(request.query.q);
    });
    // Durée TMDB d'une ligne (brouillon de l'éditeur, pas forcément enregistré) : somme des films /
    // épisodes de ses séances, pour pré-remplir « Durée réelle » quand rien n'a été chronométré.
    app.post('/api/v1/editor/tmdb/runtime', { ...editor, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
        if (!tmdb.configured) return reply.code(503).send({ error: 'TMDB non configuré.' });
        const { row, error } = validateRowInput({ ...(request.body || {}), duration_raw: '' });
        if (error) return reply.code(400).send({ error });
        try {
            return await tmdb.runtimeForInstances(rowInstances(row));
        } catch (err) {
            request.log.warn({ err }, 'Durée TMDB indisponible');
            return reply.code(502).send({ error: 'TMDB injoignable pour le moment.' });
        }
    });

    // Modèles d'événements
    app.get('/api/v1/editor/templates', editor, async () => settings.get('editor.templates', []));
    app.post('/api/v1/editor/templates', editor, async (request, reply) => {
        const b = request.body || {};
        const name = String(b.name || '').trim().slice(0, 60);
        if (!name) return reply.code(400).send({ error: 'Nom du modèle requis.' });
        const tpl = {
            id: Date.now().toString(36),
            name,
            type: String(b.type || '').slice(0, 80),
            time: /^\d{2}:\d{2}$/.test(b.time || '') ? b.time : '',
            duration_raw: /^\d{1,3}:\d{2}$/.test(b.duration_raw || '') ? b.duration_raw : '',
            tags: String(b.tags || '').slice(0, 4000),
            notes: String(b.notes || '').slice(0, 4000)
        };
        const list = (await settings.get('editor.templates', [])).filter(t => t.name !== name);
        list.push(tpl);
        await settings.set('editor.templates', list.slice(-40));
        await audit(request.user.discord_id, 'template.save', tpl.id, { name });
        return tpl;
    });
    app.delete('/api/v1/editor/templates/:id', editor, async (request) => {
        await settings.set('editor.templates', (await settings.get('editor.templates', [])).filter(t => t.id !== request.params.id));
        return { ok: true };
    });

    // Réglages, activité, validations
    app.get('/api/v1/editor/settings', editor, async () => ({
        ...(await editorSettings()),
        announceConfigured: announcements.configured,
        discordEvents: await discordEvents.status()
    }));
    app.get('/api/v1/editor/activity', editor, async () => {
        const { rows } = await db.query(
            `SELECT a.id::text AS id, a.action, a.target, a.at, a.discord_id, COALESCE(u.global_name, u.username) AS who,
                    COALESCE(a.payload->'after'->>'name', a.payload->'before'->>'name') AS name
             FROM audit_log a LEFT JOIN users u ON u.discord_id = a.discord_id
             WHERE a.action LIKE 'row.%' OR a.action LIKE 'prog.%' OR a.action LIKE 'review.%'
             ORDER BY a.id DESC LIMIT 30`
        );
        return rows;
    });

    async function listReviews(user) {
        const { rows } = await db.query(
            `SELECT p.*, COALESCE(u.global_name, u.username) AS who, r.name AS current_name
             FROM pending_changes p LEFT JOIN users u ON u.discord_id = p.created_by LEFT JOIN event_rows r ON r.id = p.row_id
             WHERE p.status = 'pending' ${user.role === 'admin' ? '' : 'AND p.created_by = $1'} ORDER BY p.id`,
            user.role === 'admin' ? [] : [user.discord_id]
        );
        return rows.map(p => ({ id: p.id, rowId: p.row_id, action: p.action, payload: p.payload, who: p.who || p.created_by, createdAt: p.created_at, currentName: p.current_name }));
    }
    app.get('/api/v1/editor/reviews', editor, async (request) => listReviews(request.user));
    app.post('/api/v1/admin/reviews/:id/:decision', admin, async (request, reply) => {
        const decision = request.params.decision;
        if (!['approve', 'reject'].includes(decision)) return reply.code(404).send({ error: 'Action inconnue.' });
        const { rows: [p] } = await db.query("SELECT * FROM pending_changes WHERE id = $1 AND status = 'pending'", [parseInt(request.params.id, 10)]);
        if (!p) return reply.code(404).send({ error: 'Demande introuvable ou déjà traitée.' });
        if (decision === 'approve') {
            if (p.action !== 'create') {
                const current = await planning.getRow(p.row_id);
                if (!current || current.deleted_at) return reply.code(409).send({ error: 'L’événement concerné n’existe plus.' });
            }
            await applyChange(p.action, { rowId: p.row_id, row: p.payload, actorId: p.created_by, announce: p.announce });
        }
        await db.query('UPDATE pending_changes SET status = $2, reviewed_by = $3, reviewed_at = now(), note = $4 WHERE id = $1', [p.id, decision === 'approve' ? 'approved' : 'rejected', request.user.discord_id, String(request.body?.note || '').slice(0, 300) || null]);
        await audit(request.user.discord_id, `review.${decision}`, String(p.row_id || ''), { pendingId: p.id, by: p.created_by });
        live.broadcast({ type: 'reviews' });
        return { ok: true };
    });

    // Temps réel (SSE) + présence
    app.get('/api/v1/editor/stream', editor, (request, reply) => {
        const origin = request.headers.origin;
        const headers = { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' };
        if (origin && env.allowedOrigins.includes(origin)) {
            headers['Access-Control-Allow-Origin'] = origin;
            headers['Access-Control-Allow-Credentials'] = 'true';
            headers.Vary = 'Origin';
        }
        reply.hijack();
        reply.raw.writeHead(200, headers);
        reply.raw.write('retry: 5000\n\n');
        const remove = live.add({
            userId: request.user.discord_id,
            send: (obj) => reply.raw.write(`data: ${JSON.stringify(obj)}\n\n`),
            ping: () => reply.raw.write(': ping\n\n')
        });
        request.raw.on('close', remove);
    });
    app.post('/api/v1/editor/presence', editor, async (request) => {
        const rowId = request.body?.rowId ? parseInt(request.body.rowId, 10) : null;
        return { editors: live.setPresence(request.user.discord_id, request.user.global_name || request.user.username, rowId) };
    });

    // Images envoyées (fonds, logos, visuels d'événements)
    app.post('/api/v1/editor/assets', editor, async (request, reply) => {
        let file = null;
        let kind = 'image';
        let name = '';
        for await (const part of request.parts()) {
            if (part.type === 'file' && part.fieldname === 'file') { file = await part.toBuffer(); if (!name) name = part.filename; }
            else if (part.fieldname === 'kind') kind = String(part.value);
            else if (part.fieldname === 'name') name = String(part.value);
        }
        if (!['background', 'logo', 'image'].includes(kind)) return reply.code(400).send({ error: 'Type d’image invalide.' });
        if (!file || file.length > 5 * 1024 * 1024) return reply.code(400).send({ error: 'Image manquante ou trop lourde (5 Mo max).' });
        const type = IMAGE_MAGIC.find(m => m.test(file));
        if (!type) return reply.code(400).send({ error: 'Format accepté : PNG, JPEG ou WebP.' });
        const { rows } = await db.query('INSERT INTO assets (kind, name, mime, data, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id, kind, name', [kind, String(name || 'image').slice(0, 80), type.mime, file, request.user.discord_id]);
        await audit(request.user.discord_id, 'asset.upload', String(rows[0].id), { kind, name: rows[0].name });
        return reply.code(201).send({ ...rows[0], url: `${env.publicUrl}/api/v1/assets/${rows[0].id}` });
    });
    app.delete('/api/v1/editor/assets/:id', editor, async (request) => {
        await db.query('DELETE FROM assets WHERE id = $1', [parseInt(request.params.id, 10) || 0]);
        await audit(request.user.discord_id, 'asset.delete', request.params.id);
        return { ok: true };
    });

    // ------------------------------------------------------------------ Prog Builder (rédacteurs)
    app.get('/api/v1/editor/status', editor, async () => ({
        sheetSyncMinutes: env.sheetSyncMinutes,
        progWebhook: prog.hasTarget('prog'),
        reminderWebhook: Boolean(env.reminderWebhookUrl),
        tmdb: tmdb.configured,
        weeklyEnabled: env.progWeeklyEnabled,
        weeklyCron: env.progWeeklyCron,
        lastWeekly: await prog.lastWeekly(),
        targets: prog.targets(),
        apiUrl: env.publicUrl
    }));

    app.get('/api/v1/editor/prog/presets', editor, async () => prog.getPresets());
    app.put('/api/v1/editor/prog/presets/:name', editor, async (request) => {
        const saved = await prog.savePreset(decodeURIComponent(request.params.name), request.body || {});
        await audit(request.user.discord_id, 'prog.preset', request.params.name, saved);
        return saved;
    });
    app.delete('/api/v1/editor/prog/presets/:name', editor, async (request) => {
        try {
            await prog.deletePreset(decodeURIComponent(request.params.name));
        } catch (err) {
            throw httpError(400, err.message);
        }
        await audit(request.user.discord_id, 'prog.preset.delete', request.params.name);
        return { ok: true };
    });
    app.put('/api/v1/editor/prog/presets-config', editor, async (request) => {
        const result = await prog.configurePresets(request.body || {});
        await audit(request.user.discord_id, 'prog.preset.config', null, request.body);
        return result;
    });
    // Compatibilité V3.2 : le préréglage par défaut.
    app.get('/api/v1/editor/prog/preset', editor, async () => prog.getPreset());
    app.put('/api/v1/editor/prog/preset', editor, async (request) => {
        const preset = await prog.setPreset(request.body || {});
        await audit(request.user.discord_id, 'prog.preset', null, preset);
        return preset;
    });

    app.post('/api/v1/editor/prog/render', editor, async (request, reply) => {
        const r = await prog.renderSpec(prog.sanitizeSpec(request.body?.spec || {}));
        reply.header('Content-Type', 'image/png').header('X-Prog-Message', encodeURIComponent(r.content.slice(0, 1500)));
        return reply.send(r.png);
    });

    app.get('/api/v1/editor/prog/posts', editor, async () => prog.listPosts());
    app.post('/api/v1/editor/prog/posts', editor, async (request) => {
        const post = await prog.createPost(request.body?.spec || {}, request.user.discord_id, { scheduledAt: request.body?.scheduledAt || null });
        await audit(request.user.discord_id, post.status === 'scheduled' ? 'prog.schedule' : 'prog.post', String(post.id), { target: post.target, scheduledAt: post.scheduledAt });
        return post;
    });
    app.get('/api/v1/editor/prog/posts/:id/image', editor, async (request, reply) => {
        const png = await prog.postImage(parseInt(request.params.id, 10));
        if (!png) return reply.code(404).send({ error: 'Image introuvable.' });
        reply.header('Content-Type', 'image/png').header('Cache-Control', 'private, max-age=60');
        return reply.send(png);
    });
    app.post('/api/v1/editor/prog/posts/:id/refresh', editor, async (request) => {
        try {
            const result = await prog.refreshPost(parseInt(request.params.id, 10), { spec: request.body?.spec || null });
            await audit(request.user.discord_id, 'prog.update', request.params.id);
            return result;
        } catch (err) {
            if (err.statusCode) throw err;
            throw httpError(502, `Discord a refusé la modification : ${err.message}`);
        }
    });
    app.post('/api/v1/editor/prog/posts/:id/repost', editor, async (request) => {
        const post = await prog.repost(parseInt(request.params.id, 10), request.user.discord_id);
        await audit(request.user.discord_id, 'prog.post', String(post.id), { repostOf: request.params.id });
        return post;
    });
    app.put('/api/v1/editor/prog/posts/:id', editor, async (request, reply) => {
        const post = await prog.setAutoUpdate(parseInt(request.params.id, 10), request.body?.autoUpdate);
        return post || reply.code(404).send({ error: 'Post introuvable.' });
    });
    app.delete('/api/v1/editor/prog/posts/:id', editor, async (request, reply) => {
        const post = await prog.deletePost(parseInt(request.params.id, 10));
        if (!post) return reply.code(404).send({ error: 'Post introuvable.' });
        await audit(request.user.discord_id, 'prog.delete', request.params.id);
        return post;
    });

    // ================================================================== ADMINISTRATION
    app.post('/api/v1/admin/import/planning', admin, async (request, reply) => {
        try {
            const result = await planning.importFromSheet();
            await audit(request.user.discord_id, 'import.planning', null, result);
            return result;
        } catch (err) {
            return reply.code(502).send({ error: err.message });
        }
    });

    app.post('/api/v1/admin/import/cine', admin, async (request) => {
        const result = await community.importCine();
        await audit(request.user.discord_id, 'import.cine', null, result);
        return result;
    });

    app.post('/api/v1/admin/import/ideas', admin, async (request) => {
        const result = await community.importIdeas();
        await audit(request.user.discord_id, 'import.ideas', null, result);
        return result;
    });

    // Ciné-choix : saisie/correction d'une semaine (rédacteurs), suppression (admin).
    app.put('/api/v1/editor/cine/:date', editor, async (request, reply) => {
        const { week, error } = validateCineWeek({ ...request.body, date: request.params.date });
        if (error) return reply.code(400).send({ error });
        await community.saveCineWeek(week, request.user.discord_id);
        await audit(request.user.discord_id, 'cine.save', week.date, week);
        return community.cineWeeks();
    });
    app.delete('/api/v1/admin/cine/:date', admin, async (request, reply) => {
        if (!(await community.deleteCineWeek(request.params.date))) return reply.code(404).send({ error: 'Semaine introuvable.' });
        await audit(request.user.discord_id, 'cine.delete', request.params.date, null);
        return { ok: true };
    });

    // Boîte à idées : modération.
    app.get('/api/v1/admin/ideas', admin, async (request) => community.ideas({ user: request.user, all: true }));
    app.put('/api/v1/admin/ideas/:id', admin, async (request, reply) => {
        const { idea, error } = validateIdea(request.body, { partial: true });
        if (error) return reply.code(400).send({ error });
        await community.updateIdea(parseInt(request.params.id, 10), idea);
        await audit(request.user.discord_id, 'idea.update', request.params.id, idea);
        return { ok: true };
    });
    app.delete('/api/v1/admin/ideas/:id', admin, async (request, reply) => {
        if (!(await community.deleteIdea(parseInt(request.params.id, 10)))) return reply.code(404).send({ error: 'Idée introuvable.' });
        await audit(request.user.discord_id, 'idea.delete', request.params.id, null);
        return { ok: true };
    });

    app.post('/api/v1/admin/import/birthdays', admin, async (request, reply) => {
        const res = await fetchImpl(CONFIG.BIRTHDAY_CSV_URL).catch(() => null);
        if (!res?.ok) return reply.code(502).send({ error: 'Tableur des anniversaires injoignable.' });
        const { data } = Papa.parse(await res.text(), { header: false, skipEmptyLines: true });
        let imported = 0;
        for (const row of data.slice(2)) {
            const name = String(row[1] || '').trim();
            const m = String(row[3] || '').trim().toLowerCase().match(/^(\d{1,2})\s+([a-zéû]+)$/);
            const date = m && validBirthday(m[1], MONTHS_FR[m[2]]);
            if (!name || !date) continue;
            const visible = String(row[5] || '').trim().toLowerCase() === 'oui';
            const { rows } = await db.query('SELECT id FROM birthdays WHERE lower(name) = lower($1) AND discord_id IS NULL', [name]);
            if (rows[0]) await db.query('UPDATE birthdays SET day = $2, month = $3, visible = $4, updated_at = now() WHERE id = $1', [rows[0].id, date.day, date.month, visible]);
            else await db.query('INSERT INTO birthdays (name, day, month, visible) VALUES ($1, $2, $3, $4)', [name, date.day, date.month, visible]);
            imported++;
        }
        await audit(request.user.discord_id, 'import.birthdays', null, { imported });
        return { imported };
    });

    // Anniversaires (tous, y compris masqués)
    app.get('/api/v1/admin/birthdays', admin, async () => {
        const { rows } = await db.query(
            `SELECT b.id, b.name, b.day, b.month, b.visible, b.discord_id, u.username
             FROM birthdays b LEFT JOIN users u ON u.discord_id = b.discord_id ORDER BY b.month, b.day, b.name`
        );
        return rows.map(r => ({ id: r.id, name: r.name, day: r.day, month: r.month, visible: r.visible, discordId: r.discord_id, username: r.username }));
    });
    async function saveBirthday(request, reply, id = null) {
        const date = validBirthday(request.body?.day, request.body?.month);
        const name = String(request.body?.name || '').trim().slice(0, 80);
        if (!date || !name) return reply.code(400).send({ error: 'Nom et date valides requis.' });
        const discordId = request.body?.discordId ? String(request.body.discordId).replace(/\D/g, '') || null : null;
        if (discordId) {
            await db.query("INSERT INTO users (discord_id, username) VALUES ($1, '(pas encore connecté)') ON CONFLICT DO NOTHING", [discordId]);
        }
        const visible = request.body?.visible !== false;
        try {
            const { rows } = id
                ? await db.query('UPDATE birthdays SET name = $2, day = $3, month = $4, visible = $5, discord_id = $6, updated_at = now() WHERE id = $1 RETURNING *', [id, name, date.day, date.month, visible, discordId])
                : await db.query('INSERT INTO birthdays (name, day, month, visible, discord_id) VALUES ($1, $2, $3, $4, $5) RETURNING *', [name, date.day, date.month, visible, discordId]);
            if (!rows[0]) return reply.code(404).send({ error: 'Anniversaire introuvable.' });
            await audit(request.user.discord_id, id ? 'birthday.update' : 'birthday.create', String(rows[0].id), rows[0]);
            return rows[0];
        } catch (err) {
            if (err.code === '23505') return reply.code(409).send({ error: 'Ce compte Discord a déjà un anniversaire enregistré.' });
            throw err;
        }
    }
    app.post('/api/v1/admin/birthdays', admin, (request, reply) => saveBirthday(request, reply));
    app.put('/api/v1/admin/birthdays/:id', admin, (request, reply) => saveBirthday(request, reply, parseInt(request.params.id, 10)));
    app.delete('/api/v1/admin/birthdays/:id', admin, async (request) => {
        await db.query('DELETE FROM birthdays WHERE id = $1', [parseInt(request.params.id, 10)]);
        await audit(request.user.discord_id, 'birthday.delete', request.params.id);
        return { ok: true };
    });

    // Sondages
    app.get('/api/v1/admin/polls', admin, async (request) => {
        const { rows } = await db.query('SELECT id FROM polls ORDER BY id DESC LIMIT 50');
        return Promise.all(rows.map(r => pollView(r.id, request.user)));
    });
    app.post('/api/v1/admin/polls', admin, async (request, reply) => {
        const question = String(request.body?.question || '').trim().slice(0, 300);
        const options = [...new Set((request.body?.options || []).map(o => String(o).trim().slice(0, 120)).filter(Boolean))];
        if (!question || options.length < 2 || options.length > 12) return reply.code(400).send({ error: 'Une question et 2 à 12 options sont requises.' });
        const open = request.body?.open !== false;
        const pollId = await db.tx(async (t) => {
            if (open) await t.query("UPDATE polls SET status = 'closed' WHERE status = 'open'");
            const { rows } = await t.query('INSERT INTO polls (question, status, created_by) VALUES ($1, $2, $3) RETURNING id', [question, open ? 'open' : 'draft', request.user.discord_id]);
            for (const [i, label] of options.entries()) await t.query('INSERT INTO poll_options (poll_id, label, position) VALUES ($1, $2, $3)', [rows[0].id, label, i]);
            return rows[0].id;
        });
        await audit(request.user.discord_id, 'poll.create', String(pollId), { question, options });
        return reply.code(201).send(await pollView(pollId, request.user));
    });
    app.put('/api/v1/admin/polls/:id', admin, async (request, reply) => {
        const status = request.body?.status;
        if (!['draft', 'open', 'closed'].includes(status)) return reply.code(400).send({ error: 'Statut invalide.' });
        const id = parseInt(request.params.id, 10);
        await db.tx(async (t) => {
            if (status === 'open') await t.query("UPDATE polls SET status = 'closed' WHERE status = 'open' AND id <> $1", [id]);
            await t.query('UPDATE polls SET status = $2 WHERE id = $1', [id, status]);
        });
        await audit(request.user.discord_id, 'poll.status', String(id), { status });
        return (await pollView(id, request.user)) || reply.code(404).send({ error: 'Sondage introuvable.' });
    });
    app.delete('/api/v1/admin/polls/:id', admin, async (request) => {
        await db.query('DELETE FROM polls WHERE id = $1', [parseInt(request.params.id, 10)]);
        await audit(request.user.discord_id, 'poll.delete', request.params.id);
        return { ok: true };
    });

    // Membres, rôles & permissions
    app.get('/api/v1/admin/users', admin, async () => {
        const { rows } = await db.query('SELECT * FROM users ORDER BY (role = \'member\'), lower(COALESCE(global_name, username))');
        return rows.map(u => ({ ...publicUser(u), lastLoginAt: u.last_login_at }));
    });
    app.put('/api/v1/admin/users/:id', admin, async (request, reply) => {
        const id = String(request.params.id).replace(/\D/g, '');
        const role = request.body?.role;
        if (!id || !ROLES.includes(role)) return reply.code(400).send({ error: 'Identifiant ou rôle invalide.' });
        if (id === request.user.discord_id && role !== 'admin') return reply.code(400).send({ error: 'Vous ne pouvez pas retirer votre propre rôle admin.' });
        // Un admin peut attribuer un rôle à un compte qui ne s'est encore jamais connecté.
        const { rows } = await db.query(
            `INSERT INTO users (discord_id, username, role) VALUES ($1, '(pas encore connecté)', $2)
             ON CONFLICT (discord_id) DO UPDATE SET role = EXCLUDED.role RETURNING *`,
            [id, role]
        );
        await audit(request.user.discord_id, 'user.role', id, { role });
        return { ...publicUser(rows[0]), lastLoginAt: rows[0].last_login_at };
    });
    app.put('/api/v1/admin/users/:id/permissions', admin, async (request, reply) => {
        const id = String(request.params.id).replace(/\D/g, '');
        const types = Array.isArray(request.body?.types) ? [...new Set(request.body.types.map(t => String(t).slice(0, 80)))].slice(0, 40) : [];
        const permissions = { ...(types.length ? { types } : {}), ...(request.body?.ownOnly ? { ownOnly: true } : {}) };
        const { rows } = await db.query('UPDATE users SET permissions = $2::jsonb WHERE discord_id = $1 RETURNING *', [id, JSON.stringify(permissions)]);
        if (!rows[0]) return reply.code(404).send({ error: 'Compte inconnu.' });
        await audit(request.user.discord_id, 'user.permissions', id, permissions);
        return { ...publicUser(rows[0]), lastLoginAt: rows[0].last_login_at };
    });

    app.put('/api/v1/admin/settings', admin, async (request) => {
        const b = request.body || {};
        if (b.requireReview !== undefined) await settings.set('editor.requireReview', Boolean(b.requireReview));
        if (Array.isArray(b.checklistDefault)) await settings.set('editor.checklistDefault', b.checklistDefault.map(s => String(s).trim().slice(0, 80)).filter(Boolean).slice(0, 12));
        if (b.discordEventsEnabled !== undefined) await discordEvents.setEnabled(b.discordEventsEnabled);
        await audit(request.user.discord_id, 'settings.update', null, b);
        return { ...(await editorSettings()), discordEvents: await discordEvents.status() };
    });
    app.post('/api/v1/admin/discord-events/sync', admin, async () => discordEvents.sync());
    app.post('/api/v1/admin/discord-commands/register', admin, async (request, reply) => {
        if (!bot.configured) return reply.code(503).send({ error: 'DISCORD_PUBLIC_KEY manquant : commandes Discord désactivées.' });
        const r = await bot.register();
        await audit(request.user.discord_id, 'discord.commands-register', null, r);
        return r;
    });
    app.get('/api/v1/admin/discord-events/diagnose', admin, async () => discordEvents.diagnose());

    app.get('/api/v1/admin/audit', admin, async () => {
        const { rows } = await db.query(
            `SELECT a.id::text AS id, a.discord_id, COALESCE(u.global_name, u.username) AS who, a.action, a.target, a.at
             FROM audit_log a LEFT JOIN users u ON u.discord_id = a.discord_id ORDER BY a.id DESC LIMIT 100`
        );
        return rows;
    });

    return { bot };
}
