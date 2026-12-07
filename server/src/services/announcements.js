// Annonces automatiques des changements de la prog (V3.3) : quand une date à venir est annulée,
// déplacée (ou rétablie), un message part sur le salon des annonces et MENTIONNE les membres qui
// suivent cet événement (abonnements de rappel, voir reminders.js) - ils sont prévenus sans avoir
// à surveiller le site.
import { rowInstances } from './planning.js';
import { formatOccurrenceDate } from '../../../src/services/OccurrenceExceptions.js';

const WINDOW_DAYS = 60;

/** Clé stable d'une occurrence : sa date d'origine (une occurrence déplacée garde la sienne). */
const originKey = (inst) => (inst.originalStart || inst.start);

/**
 * Compare les occurrences futures d'une ligne avant/après une modification.
 * @returns {Array<{kind: 'canceled'|'moved'|'restored', title: string, start: string, to?: string, reason?: string}>}
 */
export function diffOccurrences(beforeRow, afterRow, now = new Date()) {
    const visible = (row) => row && !row.deleted_at && (row.status || 'published') === 'published';
    // Brouillon -> publié (ou l'inverse) : ce n'est pas un changement à annoncer.
    if (!visible(beforeRow) || !visible(afterRow)) return [];

    // Les débuts d'occurrence sont en heure locale ("YYYY-MM-DDTHH:MM:SS", TZ du conteneur).
    const localIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const from = localIso(new Date(now.getTime() - 60000));
    const to = localIso(new Date(now.getTime() + WINDOW_DAYS * 86400000));
    const inWindow = (start) => start.slice(0, 16) >= from && start.slice(0, 16) <= to;

    const index = (row) => {
        const active = new Map();
        const canceled = new Map();
        for (const inst of rowInstances(row)) {
            if (inst.isPlanned) continue;
            if (inst.isCanceled) canceled.set(inst.start, inst);
            else active.set(originKey(inst), inst);
        }
        return { active, canceled };
    };
    const before = index(beforeRow);
    const after = index(afterRow);
    const changes = [];

    for (const [key, inst] of before.active) {
        if (!inWindow(inst.start) && !inWindow(key)) continue;
        const now2 = after.active.get(key);
        if (now2) {
            if (now2.start !== inst.start) changes.push({ kind: 'moved', title: inst.title, start: inst.start, to: now2.start, reason: now2.exception?.reason || '' });
            continue;
        }
        const ghost = after.canceled.get(key) || after.canceled.get(inst.start);
        if (ghost) changes.push({ kind: 'canceled', title: inst.title, start: inst.start, reason: ghost.exception?.reason || '' });
    }
    for (const [key, inst] of after.active) {
        if (before.active.has(key) || !inWindow(inst.start)) continue;
        if (before.canceled.has(key)) changes.push({ kind: 'restored', title: inst.title, start: inst.start });
    }
    return changes;
}

export function formatChange(change) {
    const withTime = (start) => !start.endsWith('T12:00:00');
    const when = formatOccurrenceDate(change.start, withTime(change.start));
    const reason = change.reason ? ` (${change.reason})` : '';
    if (change.kind === 'canceled') return `❌ **${change.title}** du ${when} est **annulé**${reason}.`;
    if (change.kind === 'moved') return `🔁 **${change.title}** du ${when} est **déplacé au ${formatOccurrenceDate(change.to, withTime(change.to))}**${reason}.`;
    return `✅ **${change.title}** du ${when} est **finalement maintenu** !`;
}

export function createAnnouncementService({ db, env, discord, log = console }) {
    const webhook = () => env.announceWebhookUrl || env.reminderWebhookUrl || env.progWebhookUrl;

    const liveWebhook = () => env.liveWebhookUrl || webhook();

    return {
        get configured() { return Boolean(webhook()); },
        get liveConfigured() { return Boolean(liveWebhook()); },

        /**
         * « C'est parti ! » : annonce le début réel d'une séance (bouton Démarrer de l'éditeur),
         * en mentionnant les membres qui la suivent et, si demandé, le rôle des membres.
         */
        async announceLive(inst, { message = '', pingRole = false } = {}) {
            if (!liveWebhook()) return { sent: 0, error: 'Aucun webhook Discord configuré pour les annonces.' };
            const { rows } = await db.query('SELECT DISTINCT discord_id FROM reminder_subscriptions WHERE title = $1', [inst.title]);
            const ids = rows.map(r => r.discord_id).slice(0, 90);
            const detail = [inst.episode || inst.sub, inst.meta?.plateforme || inst.meta?.platform].filter(Boolean).join(' · ');
            const salon = inst.meta?.salon || inst.meta?.discord;
            const role = pingRole && env.memberRoleId ? `<@&${env.memberRoleId}> ` : '';
            const lines = [
                `${role}🔴 **C'est parti !** **${inst.title}** commence maintenant${detail ? ` (${detail})` : ''}.`,
                String(message || '').trim().slice(0, 600),
                salon && /^https?:\/\//.test(salon) ? `👉 Rejoindre : ${salon}` : (inst.location && inst.location !== 'Discord 2GETHER' ? `📍 ${inst.location}` : ''),
                ids.length ? ids.map(id => `<@${id}>`).join(' ') : '',
                `${env.siteUrl}/?event=${encodeURIComponent(inst.id)}`
            ].filter(Boolean);
            try {
                await discord.postWebhook(liveWebhook(), {
                    content: lines.join('\n').slice(0, 1990),
                    allowed_mentions: { users: ids, roles: role ? [env.memberRoleId] : [] }
                });
                return { sent: 1 };
            } catch (err) {
                log.warn?.({ err }, 'Annonce de début de séance échouée');
                return { sent: 0, error: err.message };
            }
        },

        /** Annonce les changements d'une modification (no-op si rien de notable). */
        async announce(beforeRow, afterRow, now = new Date()) {
            const changes = diffOccurrences(beforeRow, afterRow, now);
            if (changes.length === 0 || !webhook()) return { sent: 0, changes };
            const titles = [...new Set(changes.map(c => c.title))];
            const { rows } = await db.query('SELECT DISTINCT discord_id FROM reminder_subscriptions WHERE title = ANY($1)', [titles]);
            const ids = rows.map(r => r.discord_id).slice(0, 90);
            const lines = changes.slice(0, 10).map(formatChange);
            if (changes.length > 10) lines.push(`… et ${changes.length - 10} autre(s) changement(s).`);
            const mentions = ids.length ? `\n${ids.map(id => `<@${id}>`).join(' ')}` : '';
            const content = `📣 **Changement de programme**\n${lines.join('\n')}${mentions}\n${env.siteUrl}`.slice(0, 1990);
            try {
                await discord.postWebhook(webhook(), { content, allowed_mentions: { users: ids } });
                return { sent: 1, changes };
            } catch (err) {
                log.warn?.({ err }, 'Annonce de changement Discord échouée');
                return { sent: 0, changes, error: err.message };
            }
        }
    };
}
