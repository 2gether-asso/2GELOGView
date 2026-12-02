// Rappels Discord : un membre connecté qui suit un événement (par TITRE, comme ReminderService
// côté site) est pingé sur le salon du webhook DISCORD_REMINDER_WEBHOOK_URL, `lead` minutes
// avant chaque occurrence. Le responsable d'un événement (V3.3, owner_id) est lui aussi prévenu,
// avec l'état de sa checklist. Appelé chaque minute par le planificateur (voir jobs.js).
const MAX_LATE_MS = 15 * 60000; // après une coupure, on ne rattrape pas des rappels trop vieux
const MAX_TITLES = 300;

export function createReminderService({ db, env, planning, discord, log = console }) {
    function formatTime(start) {
        const [, time] = start.split('T');
        return time ? time.slice(0, 5).replace(':', 'h') : '';
    }

    /** Réserve une livraison (idempotent même si deux ticks se chevauchent). */
    async function reserve(id, eventId) {
        const { rows } = await db.query(
            'INSERT INTO reminder_deliveries (discord_id, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING discord_id',
            [id, eventId]
        );
        return rows.length > 0;
    }
    async function release(id, eventId) {
        await db.query('DELETE FROM reminder_deliveries WHERE discord_id = $1 AND event_id = $2', [id, eventId]);
    }
    const isDue = (startMs, lead, nowMs) => {
        const fireAt = startMs - lead * 60000;
        return nowMs >= fireAt && nowMs < startMs && nowMs - fireAt < MAX_LATE_MS;
    };

    return {
        async get(discordId) {
            const { rows } = await db.query('SELECT title FROM reminder_subscriptions WHERE discord_id = $1 ORDER BY title', [discordId]);
            const { rows: u } = await db.query('SELECT reminder_lead_minutes FROM users WHERE discord_id = $1', [discordId]);
            return { titles: rows.map(r => r.title), leadMinutes: u[0]?.reminder_lead_minutes ?? 15 };
        },

        /** Remplace l'ensemble des abonnements du membre (le site envoie toujours la liste complète). */
        async replace(discordId, { titles, leadMinutes }) {
            const clean = [...new Set((Array.isArray(titles) ? titles : []).map(t => String(t).trim()).filter(t => t && t.length <= 200))].slice(0, MAX_TITLES);
            await db.tx(async (t) => {
                await t.query('DELETE FROM reminder_subscriptions WHERE discord_id = $1', [discordId]);
                for (const title of clean) await t.query('INSERT INTO reminder_subscriptions (discord_id, title) VALUES ($1, $2)', [discordId, title]);
                const lead = parseInt(leadMinutes, 10);
                if (Number.isFinite(lead) && lead >= 0 && lead <= 1440) await t.query('UPDATE users SET reminder_lead_minutes = $2 WHERE discord_id = $1', [discordId, lead]);
            });
            return this.get(discordId);
        },

        async tick(now = new Date()) {
            if (!env.reminderWebhookUrl) return { sent: 0 };
            const nowMs = now.getTime();
            const upcoming = (await planning.instances()).filter(e => !e.isCanceled && !e.isPlanned && !e.allDay && e.heure && new Date(e.start).getTime() > nowMs);
            let sent = 0;

            // --- Abonnés
            const { rows: subs } = await db.query(
                'SELECT s.discord_id, s.title, u.reminder_lead_minutes AS lead FROM reminder_subscriptions s JOIN users u ON u.discord_id = s.discord_id'
            );
            const byTitle = new Map();
            for (const e of upcoming) {
                if (!byTitle.has(e.title)) byTitle.set(e.title, []);
                byTitle.get(e.title).push(e);
            }
            const due = new Map(); // event id -> { event, ids: [] }
            for (const sub of subs) {
                for (const e of byTitle.get(sub.title) || []) {
                    if (!isDue(new Date(e.start).getTime(), sub.lead, nowMs)) continue;
                    if (!due.has(e.id)) due.set(e.id, { event: e, ids: [] });
                    due.get(e.id).ids.push(sub.discord_id);
                }
            }
            for (const { event, ids } of due.values()) {
                const fresh = [];
                for (const id of ids) if (await reserve(id, event.id)) fresh.push(id);
                if (fresh.length === 0) continue;

                const minutes = Math.max(0, Math.round((new Date(event.start).getTime() - nowMs) / 60000));
                const detail = event.episode || event.sub ? ` (${event.episode || event.sub})` : '';
                const mentions = fresh.map(id => `<@${id}>`).join(' ');
                const content = `⏰ ${mentions}\n**${event.title}**${detail} commence à **${formatTime(event.start)}**${minutes > 0 ? ` (dans ${minutes} min)` : ''} !\n${env.siteUrl}`;
                try {
                    await discord.postWebhook(env.reminderWebhookUrl, { content, allowed_mentions: { users: fresh.slice(0, 100) } });
                    sent += fresh.length;
                } catch (err) {
                    for (const id of fresh) await release(id, event.id);
                    log.warn?.({ err, eventId: event.id }, 'Ping de rappel Discord échoué');
                }
            }

            // --- Responsables (owner_id) : rappel + checklist, au délai de rappel de leur compte.
            const owned = upcoming.filter(e => e.ownerId);
            if (owned.length) {
                const ownerIds = [...new Set(owned.map(e => e.ownerId))];
                const { rows: owners } = await db.query('SELECT discord_id, reminder_lead_minutes AS lead FROM users WHERE discord_id = ANY($1)', [ownerIds]);
                const leadOf = new Map(owners.map(o => [o.discord_id, Math.max(o.lead, 30)]));
                const { rows: checklists } = await db.query('SELECT id, checklist FROM event_rows WHERE id = ANY($1)', [[...new Set(owned.map(e => e.rowId))]]);
                const checklistOf = new Map(checklists.map(r => [r.id, r.checklist || []]));
                for (const e of owned) {
                    if (!isDue(new Date(e.start).getTime(), leadOf.get(e.ownerId) ?? 30, nowMs)) continue;
                    const key = `owner:${e.id}`;
                    if (!(await reserve(e.ownerId, key))) continue;
                    const list = checklistOf.get(e.rowId) || [];
                    const todo = list.filter(i => !i.done).map(i => i.label);
                    const check = list.length ? (todo.length ? `\n📋 Checklist ${list.length - todo.length}/${list.length} — reste : ${todo.join(', ')}` : '\n✅ Checklist complète') : '';
                    const content = `🎙️ <@${e.ownerId}> tu es responsable de **${e.title}** à **${formatTime(e.start)}**.${check}`;
                    try {
                        await discord.postWebhook(env.reminderWebhookUrl, { content, allowed_mentions: { users: [e.ownerId] } });
                        sent++;
                    } catch (err) {
                        await release(e.ownerId, key);
                        log.warn?.({ err, eventId: e.id }, 'Rappel responsable échoué');
                    }
                }
            }

            await db.query("DELETE FROM reminder_deliveries WHERE sent_at < now() - interval '30 days'");
            return { sent };
        }
    };
}
