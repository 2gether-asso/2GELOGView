// Synchronisation avec les "Événements" natifs du serveur Discord (V3.3, optionnelle) : chaque
// session publiée des N prochains jours devient un événement Discord (onglet Événements du
// serveur : "Intéressé", rappel natif Discord...). Créé, mis à jour ou supprimé à chaque passage
// (toutes les 10 min) pour rester aligné sur le planning. Nécessite un bot présent sur le serveur
// avec la permission "Gérer les événements" (DISCORD_BOT_TOKEN + DISCORD_GUILD_ID).
import crypto from 'node:crypto';
import { eventHost } from '../../../src/services/ProgRenderer.js';

const MAX_OPS_PER_RUN = 25;

/** Clé stable : ligne + date d'origine (une occurrence déplacée garde la même clé). */
export function scheduledEventKey(inst) {
    return `${inst.rowId}|${(inst.originalStart || inst.start).slice(0, 16)}`;
}

export function scheduledEventPayload(inst, siteUrl) {
    const start = new Date(inst.start);
    let end = inst.end && inst.end.includes('T') ? new Date(inst.end) : null;
    if (!end || end <= start) end = new Date(start.getTime() + (inst.dur > 0 ? inst.dur : 120) * 60000);
    const host = eventHost(inst);
    const details = [inst.type, inst.episode || inst.sub, host ? `Animé par ${host}` : null].filter(Boolean).join(' · ');
    const link = `${siteUrl}/?event=${encodeURIComponent(inst.id)}`;
    const location = String(inst.location || '').trim();
    return {
        name: inst.title.slice(0, 100),
        description: `${details}${inst.notes ? `\n\n${inst.notes}` : ''}`.slice(0, 900) + `\n\n${link}`,
        scheduled_start_time: start.toISOString(),
        scheduled_end_time: end.toISOString(),
        privacy_level: 2,
        entity_type: 3,
        entity_metadata: { location: (location && location.length <= 100 ? location : siteUrl.replace(/^https?:\/\//, '')).slice(0, 100) }
    };
}

export function createDiscordEventsService({ db, env, planning, discord, log = console }) {
    let lastRun = null;

    async function getEnabled() {
        const { rows } = await db.query("SELECT value FROM settings WHERE key = 'discordEvents.enabled'");
        return rows[0] ? rows[0].value === true : true;
    }

    return {
        get configured() { return discord.botConfigured; },
        diagnose: () => discord.diagnoseBot(),
        async status() {
            const { rows } = await db.query('SELECT COUNT(*)::int AS n FROM discord_scheduled_events');
            return { configured: discord.botConfigured, enabled: await getEnabled(), synced: rows[0].n, days: env.discordEventsDays, lastRun };
        },
        async setEnabled(value) {
            await db.query(
                `INSERT INTO settings (key, value, updated_at) VALUES ('discordEvents.enabled', $1::jsonb, now())
                 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
                [JSON.stringify(Boolean(value))]
            );
        },

        /**
         * Passe l'événement Discord d'une occurrence « en cours » (2) ou « terminé » (3), si le bot
         * l'avait créé. Sans effet (null) sinon : bot absent, événement jamais synchronisé...
         */
        async setLiveStatus(inst, status) {
            if (!discord.botConfigured || !inst?.rowId) return null;
            const { rows } = await db.query('SELECT event_id FROM discord_scheduled_events WHERE key = $1', [scheduledEventKey(inst)]);
            if (!rows[0]) return null;
            try {
                await discord.updateScheduledEvent(rows[0].event_id, { status: status === 'active' ? 2 : 3 });
                if (status !== 'active') await db.query('DELETE FROM discord_scheduled_events WHERE key = $1', [scheduledEventKey(inst)]);
                return { ok: true };
            } catch (err) {
                log.warn?.({ err }, "Statut de l'événement Discord non mis à jour");
                return { ok: false, error: err.message };
            }
        },

        async sync(now = new Date()) {
            if (!discord.botConfigured) return { skipped: true, reason: 'Bot non configuré (DISCORD_BOT_TOKEN / DISCORD_GUILD_ID).' };
            if (!(await getEnabled())) return { skipped: true, reason: 'Option désactivée dans les réglages de la rédaction.' };
            const limit = now.getTime() + env.discordEventsDays * 86400000;
            const desired = new Map();
            // Séances démarrées en direct : leur événement Discord est « en cours », on n'y touche plus
            // (ni modification, ni suppression) jusqu'à « Terminer ».
            const liveKeys = new Set();
            for (const inst of await planning.instances()) {
                if (inst.isLive && inst.rowId) { liveKeys.add(scheduledEventKey(inst)); continue; }
                if (inst.isCanceled || inst.isPlanned || inst.allDay || !inst.rowId) continue;
                const t = new Date(inst.start).getTime();
                // Discord refuse de créer un événement déjà commencé.
                if (t <= now.getTime() + 60000 || t > limit) continue;
                desired.set(scheduledEventKey(inst), inst);
            }
            const { rows: existing } = await db.query('SELECT * FROM discord_scheduled_events');
            const known = new Map(existing.map(r => [r.key, r]));
            let ops = 0;
            const result = { created: 0, updated: 0, deleted: 0, errors: 0, pending: false, lastError: null };
            const fail = (err, key, what) => {
                result.errors++;
                // Message lisible dans l'Espace Admin (sans le jeton, jamais présent dans le message).
                result.lastError = String(err?.message || err).slice(0, 400);
                log.warn?.({ err, key }, what);
            };

            for (const [key, inst] of desired) {
                if (ops >= MAX_OPS_PER_RUN) { result.pending = true; break; }
                const payload = scheduledEventPayload(inst, env.siteUrl);
                const hash = crypto.createHash('sha1').update(JSON.stringify(payload)).digest('hex');
                const row = known.get(key);
                if (row && row.payload_hash === hash) continue;
                ops++;
                try {
                    let updated = false;
                    if (row) {
                        try {
                            await discord.updateScheduledEvent(row.event_id, payload);
                            updated = true;
                        } catch (err) {
                            // Supprimé à la main dans Discord (404) : on le recrée plutôt que d'échouer
                            // à chaque passage, pour toujours.
                            if (err.status !== 404) throw err;
                            await db.query('DELETE FROM discord_scheduled_events WHERE key = $1', [key]);
                        }
                    }
                    if (updated) {
                        await db.query('UPDATE discord_scheduled_events SET payload_hash = $2, starts_at = $3, updated_at = now() WHERE key = $1', [key, hash, payload.scheduled_start_time]);
                        result.updated++;
                    } else {
                        const created = await discord.createScheduledEvent(payload);
                        await db.query('INSERT INTO discord_scheduled_events (key, event_id, payload_hash, starts_at) VALUES ($1, $2, $3, $4)', [key, created.id, hash, payload.scheduled_start_time]);
                        result.created++;
                    }
                } catch (err) {
                    fail(err, key, 'Synchro événement Discord échouée');
                }
            }

            for (const row of existing) {
                if (desired.has(row.key) || liveKeys.has(row.key)) continue;
                // Déjà commencé : on garde la correspondance 24 h (pour pouvoir le passer « terminé »
                // depuis le bouton Terminer), puis on l'oublie ; Discord clôt seul les anciens.
                if (new Date(row.starts_at).getTime() <= now.getTime()) {
                    if (now.getTime() - new Date(row.starts_at).getTime() > 86400000) await db.query('DELETE FROM discord_scheduled_events WHERE key = $1', [row.key]);
                    continue;
                }
                if (ops >= MAX_OPS_PER_RUN) { result.pending = true; break; }
                ops++;
                try {
                    await discord.deleteScheduledEvent(row.event_id);
                    await db.query('DELETE FROM discord_scheduled_events WHERE key = $1', [row.key]);
                    result.deleted++;
                } catch (err) {
                    fail(err, row.key, 'Suppression événement Discord échouée');
                }
            }
            lastRun = { at: now.toISOString(), ...result };
            return result;
        }
    };
}
