// Synchronisation avec les "Événements" natifs du serveur Discord (V3.3, optionnelle) : chaque
// session publiée des N prochains jours devient un événement Discord (onglet Événements du
// serveur : "Intéressé", rappel natif Discord...). Créé, mis à jour ou supprimé à chaque passage
// (toutes les 10 min) pour rester aligné sur le planning. Nécessite un bot présent sur le serveur
// avec la permission "Gérer les événements" (DISCORD_BOT_TOKEN + DISCORD_GUILD_ID).
//
// Chaque événement porte une description (type, animateur, épisodes, fiche TMDB : synopsis, note,
// genres, durée) et une image de couverture (@image de l'événement, sinon l'image TMDB, sinon la
// bannière du type), recadrée au format des événements Discord (2,5:1).
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { eventHost } from '../../../src/services/ProgRenderer.js';

const MAX_OPS_PER_RUN = 25;
const DESCRIPTION_MAX = 1000;
const COVER = { width: 1000, height: 400 };
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const CATEGORY_EMOJI = { visionnage: '🎬', jeux: '🎮', special: '✨', 'hors prog': '🌀', irl: '📍', gazette: '📰' };

function clip(text, max) {
    const t = String(text || '').trim();
    if (max <= 1) return '';
    return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

export function formatMinutes(minutes) {
    const m = Math.round(minutes);
    if (m < 60) return `${m} min`;
    return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}

/** Clé stable : ligne + date d'origine (une occurrence déplacée garde la même clé). */
export function scheduledEventKey(inst) {
    return `${inst.rowId}|${(inst.originalStart || inst.start).slice(0, 16)}`;
}

/**
 * Corps de l'événement Discord d'une occurrence.
 * @param {Object} inst - occurrence du planning
 * @param {string} siteUrl
 * @param {{tmdb?: Object|null, runtime?: number|null}} [extra] - fiche TMDB et durée TMDB (minutes)
 * @returns {Object} payload ; `image` y est la SOURCE de l'image (URL ou chemin), remplacée par
 *   l'image encodée juste avant l'envoi (le hash de synchro porte ainsi sur la source seule).
 */
export function scheduledEventPayload(inst, siteUrl, { tmdb = null, runtime = null } = {}) {
    const start = new Date(inst.start);
    const after = (minutes) => new Date(start.getTime() + minutes * 60000);
    // Fin : réelle (date de fin ou « Durée réelle ») > durée TMDB > estimation du planning > 2 h.
    let end = inst.end && inst.end.includes('T') && !inst.endIsEstimate ? new Date(inst.end) : null;
    if ((!end || end <= start) && runtime > 0) end = after(runtime);
    if ((!end || end <= start) && inst.end && inst.end.includes('T')) end = new Date(inst.end);
    if (!end || end <= start) end = after(inst.dur > 0 ? inst.dur : 120);

    const host = eventHost(inst);
    const emoji = CATEGORY_EMOJI[inst.category] || '📅';
    const head = [`${emoji} ${[inst.type, host ? `Animé par ${host}` : null].filter(Boolean).join(' · ')}`];
    const episode = [...new Set([inst.episode, inst.sub].filter(Boolean))].join(' · ');
    if (episode) head.push(`📺 ${episode}`);
    if (inst.participants?.length) head.push(`👥 Avec ${inst.participants.slice(0, 8).join(', ')}`);
    if (tmdb) {
        const facts = [
            `${tmdb.title}${tmdb.year ? ` (${tmdb.year})` : ''}`,
            runtime > 0 ? `⏱️ ${formatMinutes(runtime)}` : null,
            tmdb.rating > 0 ? `⭐ ${String(tmdb.rating).replace('.', ',')}/10` : null,
            tmdb.genres?.length ? tmdb.genres.slice(0, 3).join(', ') : null,
            tmdb.certification && !/^(TP|U|0)$/i.test(tmdb.certification) ? `🔞 ${tmdb.certification}` : null
        ].filter(Boolean);
        head.push(`🎞️ ${facts.join(' · ')}`);
    }
    const link = `🔗 ${siteUrl}/?event=${encodeURIComponent(inst.id)}`;
    const headText = clip(head.join('\n'), 400);
    // Le reste de la place va aux notes de la rédaction, puis au synopsis TMDB.
    let budget = DESCRIPTION_MAX - headText.length - link.length - 4;
    const notes = clip(inst.notes, Math.min(350, budget - 2));
    budget -= notes ? notes.length + 2 : 0;
    const overview = tmdb?.overview ? clip(tmdb.overview, budget - 2) : '';
    const description = [headText, notes, overview, link].filter(Boolean).join('\n\n').slice(0, DESCRIPTION_MAX);

    const location = String(inst.location || '').trim();
    const imageSource = (inst.hasCustomImage && inst.image)
        || (tmdb?.imageUrl ? tmdb.imageUrl.replace('/w1280/', '/w780/') : null)
        || inst.image
        || null;
    return {
        name: inst.title.slice(0, 100),
        description,
        scheduled_start_time: start.toISOString(),
        scheduled_end_time: end.toISOString(),
        privacy_level: 2,
        entity_type: 3,
        entity_metadata: { location: (location && location.length <= 100 ? location : siteUrl.replace(/^https?:\/\//, '')).slice(0, 100) },
        ...(imageSource ? { image: imageSource } : {})
    };
}

export function createDiscordEventsService({ db, env, planning, discord, tmdb = null, fetchImpl = fetch, log = console }) {
    let lastRun = null;

    /** Octets d'une image : envoi de la rédaction, fichier du dépôt (bannières) ou URL https. */
    async function readImage(src) {
        const assetPrefix = `${env.publicUrl}/api/v1/assets/`;
        const asset = /^asset:(\d+)$/.exec(src) || (src.startsWith(assetPrefix) ? /^(\d+)$/.exec(src.slice(assetPrefix.length)) : null);
        if (asset) {
            const { rows } = await db.query('SELECT data FROM assets WHERE id = $1', [Number(asset[1])]);
            return rows[0]?.data || null;
        }
        if (/^\.?\/?assets\//.test(src)) {
            const file = path.resolve(REPO_ROOT, src);
            if (!file.startsWith(path.join(REPO_ROOT, 'assets') + path.sep)) return null;
            return fs.readFile(file);
        }
        if (!/^https:\/\//i.test(src)) return null;
        const res = await fetchImpl(src, { signal: AbortSignal.timeout(10000) });
        if (!res.ok || !/^image\//.test(res.headers.get('content-type') || 'image/')) return null;
        const buf = Buffer.from(await res.arrayBuffer());
        return buf.length <= MAX_IMAGE_BYTES ? buf : null;
    }

    /** Image de couverture recadrée (2,5:1), encodée pour l'API Discord ; null si illisible. */
    async function coverImage(src) {
        try {
            const buf = await readImage(src);
            if (!buf) return null;
            const img = await loadImage(buf);
            const canvas = createCanvas(COVER.width, COVER.height);
            const scale = Math.max(COVER.width / img.width, COVER.height / img.height);
            const w = img.width * scale;
            const h = img.height * scale;
            canvas.getContext('2d').drawImage(img, (COVER.width - w) / 2, (COVER.height - h) / 2, w, h);
            return `data:image/jpeg;base64,${canvas.toBuffer('image/jpeg', 85).toString('base64')}`;
        } catch (err) {
            log.warn?.({ err, src }, "Image de l'événement Discord illisible");
            return null;
        }
    }

    /** Fiche et durée TMDB d'une occurrence ; jamais bloquant pour la synchro. */
    async function enrich(inst) {
        if (!tmdb?.configured) return {};
        try {
            const r = await tmdb.forInstance(inst);
            return r ? { tmdb: r.info, runtime: r.runtime?.minutes || null } : {};
        } catch (err) {
            log.warn?.({ err }, 'Fiche TMDB indisponible pour un événement Discord');
            return {};
        }
    }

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
                const payload = scheduledEventPayload(inst, env.siteUrl, await enrich(inst));
                const hash = crypto.createHash('sha1').update(JSON.stringify(payload)).digest('hex');
                const row = known.get(key);
                if (row && row.payload_hash === hash) continue;
                ops++;
                try {
                    if (payload.image) {
                        const cover = await coverImage(payload.image);
                        if (cover) payload.image = cover;
                        else delete payload.image;
                    }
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
