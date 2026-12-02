// Programme sur Discord (V3.3) : rendu PNG côté serveur (src/services/ProgRenderer.js, partagé
// avec l'aperçu du Prog Builder) à partir d'une "spec" (période, style, sessions exclues, mise en
// avant, textes personnalisés, message, salon cible), puis :
//  - envoi immédiat ou programmé, sur un des salons configurés (programme, staff pour les tests, autres) ;
//  - historique des posts, avec mise à jour (édition du message Discord), repost et suppression ;
//  - mise à jour automatique d'un post quand le planning de sa période change ;
//  - post automatique du lundi, avec le préréglage du moment (préréglages nommés + saisons).
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import QRCode from 'qrcode';
import { CONFIG } from '../../../src/config.js';
import {
    PROG_BACKGROUNDS, PROG_FORMATS, PROG_RANGES, PROG_DENSITIES, PROG_DEFAULT_OPTIONS,
    resolveRange, bucketRangeEvents, renderProgImage, buildProgMessage
} from '../../../src/services/ProgRenderer.js';
import { getActiveSeason, SEASONS } from '../../../src/services/SeasonalTheme.js';
import { parseTmdbRef } from './tmdbRef.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
let fontsRegistered = false;

const BOOL_KEYS = ['showEmptyDays', 'showBanners', 'showCanceled', 'showQr', 'appendLinks', 'autoUpdate'];
const DEFAULT_PRESET = 'Par défaut';

/** Ne garde que des réglages connus et sûrs (préréglages, specs). */
export function sanitizeOptions(input = {}) {
    const out = {};
    if (!input || typeof input !== 'object') return out;
    if (input.background !== undefined) {
        const bg = String(input.background);
        if (PROG_BACKGROUNDS[bg] || /^asset:\d+$/.test(bg)) out.background = bg;
    }
    if (input.accent !== undefined && /^#[0-9a-f]{6}$/i.test(String(input.accent))) out.accent = String(input.accent);
    if (input.headline !== undefined) out.headline = String(input.headline).slice(0, 60);
    if (input.note !== undefined) out.note = String(input.note).slice(0, 280);
    if (input.title !== undefined) out.title = String(input.title).slice(0, 40);
    if (input.format !== undefined && PROG_FORMATS[input.format]) out.format = input.format;
    if (input.density !== undefined && PROG_DENSITIES[input.density]) out.density = input.density;
    if (input.posterSource !== undefined) out.posterSource = input.posterSource === 'tmdb' ? 'tmdb' : 'local';
    if (input.messageTemplate !== undefined) out.messageTemplate = String(input.messageTemplate).slice(0, 1800);
    if (Array.isArray(input.partnerLogos)) out.partnerLogos = input.partnerLogos.map(id => parseInt(id, 10)).filter(Number.isInteger).slice(0, 6);
    for (const key of BOOL_KEYS) if (input[key] !== undefined) out[key] = Boolean(input[key]);
    return out;
}

// Compatibilité V3.2 (ancien préréglage unique).
export const sanitizePreset = sanitizeOptions;

/** Spec complète d'une image/post. */
export function sanitizeSpec(input = {}, targets = {}) {
    const range = input.range || {};
    const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : undefined);
    const overrides = {};
    for (const [key, o] of Object.entries(input.overrides || {}).slice(0, 100)) {
        const title = o?.title ? String(o.title).slice(0, 80) : undefined;
        const sub = o?.sub !== undefined && o?.sub !== null ? String(o.sub).slice(0, 120) : undefined;
        if (title || sub !== undefined) overrides[String(key).slice(0, 300)] = { ...(title ? { title } : {}), ...(sub !== undefined ? { sub } : {}) };
    }
    return {
        range: {
            kind: PROG_RANGES[range.kind] ? range.kind : 'week',
            offset: Math.max(-4, Math.min(12, parseInt(range.offset, 10) || 0)),
            start: day(range.start),
            end: day(range.end)
        },
        options: sanitizeOptions(input.options),
        excluded: (Array.isArray(input.excluded) ? input.excluded : []).map(k => String(k).slice(0, 300)).slice(0, 300),
        featuredKey: input.featuredKey ? String(input.featuredKey).slice(0, 300) : null,
        overrides,
        target: targets[input.target] ? input.target : 'prog'
    };
}

/** "Label|https://discord.com/api/webhooks/..." séparés par ";" -> salons supplémentaires. */
export function parseExtraWebhooks(value) {
    const out = {};
    for (const part of String(value || '').split(';')) {
        const [label, url] = part.split('|').map(s => s && s.trim());
        if (!label || !url || !/^https:\/\//.test(url)) continue;
        const key = label.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'salon';
        if (!['prog', 'staff'].includes(key)) out[key] = { label, url };
    }
    return out;
}

export function createProgService({ db, env, planning, discord, tmdb, log = console }) {
    const targets = {};
    if (env.progWebhookUrl) targets.prog = { label: 'Salon du programme', url: env.progWebhookUrl };
    if (env.staffWebhookUrl) targets.staff = { label: 'Staff (test)', url: env.staffWebhookUrl };
    Object.assign(targets, parseExtraWebhooks(env.extraProgWebhooks));

    async function getSetting(key) {
        const { rows } = await db.query('SELECT value FROM settings WHERE key = $1', [key]);
        return rows[0]?.value ?? null;
    }
    async function setSetting(key, value) {
        await db.query(
            `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
            [key, JSON.stringify(value)]
        );
    }

    // ------------------------------------------------------------------ rendu
    const imageCache = new Map();
    function canvasEnv() {
        if (!fontsRegistered) {
            for (const weight of [500, 600, 700, 800]) {
                GlobalFonts.registerFromPath(path.join(REPO_ROOT, `assets/fonts/PlusJakartaSans-${weight}.ttf`), 'Plus Jakarta Sans');
            }
            fontsRegistered = true;
        }
        return {
            createCanvas,
            font: "'Plus Jakarta Sans', sans-serif",
            async loadImage(src) {
                if (src.startsWith('./assets/')) return loadImage(path.join(REPO_ROOT, src));
                const asset = /^asset:(\d+)$/.exec(src);
                if (asset) {
                    const { rows } = await db.query('SELECT data FROM assets WHERE id = $1', [Number(asset[1])]);
                    return rows[0] ? loadImage(rows[0].data) : null;
                }
                if (/^https:\/\/image\.tmdb\.org\//.test(src)) {
                    if (!imageCache.has(src)) {
                        imageCache.set(src, fetch(src).then(r => (r.ok ? r.arrayBuffer() : null)).then(b => (b ? Buffer.from(b) : null)).catch(() => null));
                        if (imageCache.size > 200) imageCache.delete(imageCache.keys().next().value);
                    }
                    const buf = await imageCache.get(src);
                    return buf ? loadImage(buf) : null;
                }
                return null;
            },
            async resolvePoster(event) {
                if (!tmdb?.configured) return null;
                const ref = parseTmdbRef(event.meta?.tmdb);
                const info = ref
                    ? await tmdb.lookup({ action: 'details', mediaType: ref.mediaType, id: ref.id })
                    : await tmdb.lookup({ action: 'search', title: event.title.replace(/\s+S\d+\s*$/i, '') });
                return info?.found ? info.imageUrl : null;
            },
            async qrMatrix(text) {
                const q = QRCode.create(text, { errorCorrectionLevel: 'M' });
                return { size: q.modules.size, data: q.modules.data };
            }
        };
    }

    async function renderSpec(spec, now = new Date()) {
        const range = resolveRange(spec.range, now);
        const options = { ...PROG_DEFAULT_OPTIONS, ...(await service.resolvePreset(now)), ...spec.options };
        const eventsByDay = bucketRangeEvents(await planning.instances(), range.start, range.days, { excludedKeys: spec.excluded, showCanceled: options.showCanceled });
        const canvas = await renderProgImage(canvasEnv(), { range, eventsByDay, options, featuredKey: spec.featuredKey, overrides: spec.overrides });
        const png = canvas.toBuffer('image/png');
        const content = buildProgMessage({ template: options.messageTemplate, range, eventsByDay, roleId: env.memberRoleId, siteUrl: env.siteUrl, appendLinks: options.appendLinks });
        return {
            png, content, range, options,
            hash: crypto.createHash('sha256').update(png).update(content).digest('hex'),
            sessions: eventsByDay.flat().filter(e => !e.isCanceled).length
        };
    }

    /** Spec "figée" sur des dates absolues (un post programmé ou mis à jour garde SA période). */
    function freezeSpec(spec, now = new Date()) {
        const range = resolveRange(spec.range, now);
        return { ...spec, range: { kind: range.kind, offset: 0, start: range.startStr, end: range.endStr } };
    }

    const fileName = (range) => `programme-${range.startStr}.png`;

    function postDto(p) {
        return {
            id: p.id, target: p.target, targetLabel: targets[p.target]?.label || p.target, status: p.status,
            spec: p.spec, content: p.content, messageId: p.message_id, autoUpdate: p.auto_update,
            rangeEnd: p.range_end, scheduledAt: p.scheduled_at, postedAt: p.posted_at, updatedAt: p.updated_at,
            error: p.error, createdBy: p.created_by, createdAt: p.created_at, hasImage: Boolean(p.image_hash)
        };
    }

    async function getPost(id) {
        const { rows } = await db.query('SELECT * FROM prog_posts WHERE id = $1', [id]);
        return rows[0] || null;
    }

    async function publish(post, now = new Date()) {
        const target = targets[post.target];
        if (!target) throw new Error('Salon Discord inconnu ou non configuré.');
        const r = await renderSpec(post.spec, now);
        const message = await discord.postWebhook(target.url, { content: r.content, allowed_mentions: { parse: ['roles'] } }, { data: r.png, name: fileName(r.range), type: 'image/png' }, { wait: true });
        const { rows } = await db.query(
            `UPDATE prog_posts SET status = 'posted', message_id = $2, image = $3, image_hash = $4, content = $5, posted_at = now(), updated_at = now(), error = NULL
             WHERE id = $1 RETURNING *`,
            [post.id, message?.id || null, r.png, r.hash, r.content]
        );
        return rows[0];
    }

    const service = {
        targets: () => Object.entries(targets).map(([key, t]) => ({ key, label: t.label })),
        hasTarget: (key) => Boolean(targets[key]),
        sanitizeSpec: (input) => sanitizeSpec(input, targets),
        renderSpec,

        // -------------------------------------------------------------- préréglages
        async getPresets() {
            const presets = (await getSetting('prog.presets')) || {};
            const legacy = await getSetting('prog.preset');
            if (!presets[DEFAULT_PRESET]) presets[DEFAULT_PRESET] = { ...PROG_DEFAULT_OPTIONS, ...(legacy || {}) };
            return {
                presets,
                defaultName: (await getSetting('prog.defaultPreset')) || DEFAULT_PRESET,
                seasonMap: (await getSetting('prog.seasonPresets')) || {},
                seasons: Object.entries(SEASONS).map(([key, s]) => ({ key, label: `${s.emoji} ${s.label}` }))
            };
        },
        async savePreset(name, options) {
            const clean = String(name || '').trim().slice(0, 40);
            if (!clean) throw new Error('Nom de préréglage requis.');
            const { presets } = await service.getPresets();
            presets[clean] = { ...PROG_DEFAULT_OPTIONS, ...sanitizeOptions(options) };
            await setSetting('prog.presets', presets);
            return presets[clean];
        },
        async deletePreset(name) {
            if (name === DEFAULT_PRESET) throw new Error('Le préréglage par défaut ne peut pas être supprimé.');
            const { presets, defaultName, seasonMap } = await service.getPresets();
            delete presets[name];
            await setSetting('prog.presets', presets);
            if (defaultName === name) await setSetting('prog.defaultPreset', DEFAULT_PRESET);
            await setSetting('prog.seasonPresets', Object.fromEntries(Object.entries(seasonMap).filter(([, v]) => v !== name)));
        },
        async configurePresets({ defaultName, seasonMap }) {
            const { presets } = await service.getPresets();
            if (defaultName && presets[defaultName]) await setSetting('prog.defaultPreset', defaultName);
            if (seasonMap && typeof seasonMap === 'object') {
                const clean = Object.fromEntries(Object.entries(seasonMap).filter(([season, name]) => SEASONS[season] && presets[name]));
                await setSetting('prog.seasonPresets', clean);
            }
            return service.getPresets();
        },
        /** Préréglage applicable à une date : celui de la saison s'il y en a un, sinon le défaut. */
        async resolvePreset(now = new Date()) {
            const { presets, defaultName, seasonMap } = await service.getPresets();
            const season = getActiveSeason(now);
            const name = (season && seasonMap[season] && presets[seasonMap[season]]) ? seasonMap[season] : defaultName;
            return { ...PROG_DEFAULT_OPTIONS, ...(presets[name] || presets[DEFAULT_PRESET]), presetName: name };
        },
        // Compatibilité V3.2.
        async getPreset() { return service.resolvePreset(); },
        async setPreset(input) {
            const { defaultName } = await service.getPresets();
            return service.savePreset(defaultName, input);
        },
        lastWeekly: () => getSetting('prog.lastWeekly'),

        // -------------------------------------------------------------- posts
        async listPosts() {
            const { rows } = await db.query("SELECT id, target, status, spec, content, message_id, auto_update, range_end, scheduled_at, posted_at, updated_at, error, created_by, created_at, image_hash FROM prog_posts ORDER BY COALESCE(scheduled_at, created_at) DESC LIMIT 50");
            return rows.map(postDto);
        },
        async postImage(id) {
            const { rows } = await db.query('SELECT image FROM prog_posts WHERE id = $1', [id]);
            return rows[0]?.image || null;
        },

        /** Nouveau post : immédiat, ou programmé si `scheduledAt` est dans le futur. */
        async createPost(input, actorId, { scheduledAt = null, now = new Date() } = {}) {
            const spec = freezeSpec(service.sanitizeSpec(input), now);
            if (!targets[spec.target]) throw Object.assign(new Error('Salon Discord non configuré sur le serveur.'), { statusCode: 503 });
            const autoUpdate = spec.options.autoUpdate ?? (await service.resolvePreset(now)).autoUpdate;
            const when = scheduledAt ? new Date(scheduledAt) : null;
            const scheduled = when && !Number.isNaN(when.getTime()) && when > now;
            const { rows } = await db.query(
                `INSERT INTO prog_posts (target, status, spec, auto_update, range_end, scheduled_at, created_by)
                 VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7) RETURNING *`,
                [spec.target, scheduled ? 'scheduled' : 'failed', JSON.stringify(spec), Boolean(autoUpdate), spec.range.end, scheduled ? when.toISOString() : null, actorId]
            );
            if (scheduled) return postDto(rows[0]);
            try {
                return postDto(await publish(rows[0], now));
            } catch (err) {
                await db.query('UPDATE prog_posts SET error = $2 WHERE id = $1', [rows[0].id, err.message]);
                throw Object.assign(new Error(`Discord a refusé le message : ${err.message}`), { statusCode: 502 });
            }
        },

        /** Re-rend un post publié et modifie le message Discord (spec stockée, ou nouvelle spec). */
        async refreshPost(id, { spec: newSpec = null, onlyIfChanged = false, now = new Date() } = {}) {
            const post = await getPost(id);
            if (!post || post.status !== 'posted' || !post.message_id) throw Object.assign(new Error('Post introuvable ou jamais publié.'), { statusCode: 404 });
            const spec = newSpec ? freezeSpec(service.sanitizeSpec({ ...newSpec, target: post.target }), now) : post.spec;
            const r = await renderSpec(spec, now);
            if (onlyIfChanged && r.hash === post.image_hash) return { changed: false, post: postDto(post) };
            await discord.editWebhookMessage(targets[post.target].url, post.message_id, { content: r.content, allowed_mentions: { parse: ['roles'] }, attachments: [{ id: 0, filename: fileName(r.range) }] }, { data: r.png, name: fileName(r.range), type: 'image/png' });
            const { rows } = await db.query(
                'UPDATE prog_posts SET spec = $2::jsonb, image = $3, image_hash = $4, content = $5, range_end = $6, updated_at = now() WHERE id = $1 RETURNING *',
                [id, JSON.stringify(spec), r.png, r.hash, r.content, spec.range.end]
            );
            return { changed: true, post: postDto(rows[0]) };
        },

        async setAutoUpdate(id, value) {
            const { rows } = await db.query('UPDATE prog_posts SET auto_update = $2 WHERE id = $1 RETURNING *', [id, Boolean(value)]);
            return rows[0] ? postDto(rows[0]) : null;
        },

        async deletePost(id) {
            const post = await getPost(id);
            if (!post) return null;
            if (post.status === 'posted' && post.message_id && targets[post.target]) {
                await discord.deleteWebhookMessage(targets[post.target].url, post.message_id).catch(err => log.warn?.({ err }, 'Suppression du message Discord échouée'));
            }
            const { rows } = await db.query("UPDATE prog_posts SET status = 'deleted', updated_at = now() WHERE id = $1 RETURNING *", [id]);
            return postDto(rows[0]);
        },

        async repost(id, actorId) {
            const post = await getPost(id);
            if (!post) throw Object.assign(new Error('Post introuvable.'), { statusCode: 404 });
            return service.createPost(post.spec, actorId);
        },

        /** Posts programmés arrivés à échéance (appelé chaque minute). */
        async runScheduled(now = new Date()) {
            const { rows } = await db.query("UPDATE prog_posts SET status = 'failed', error = 'envoi en cours' WHERE status = 'scheduled' AND scheduled_at <= $1 RETURNING *", [now.toISOString()]);
            let sent = 0;
            for (const post of rows) {
                try {
                    await publish(post, now);
                    sent++;
                } catch (err) {
                    await db.query('UPDATE prog_posts SET error = $2 WHERE id = $1', [post.id, err.message]);
                    log.warn?.({ err, postId: post.id }, 'Post programmé échoué');
                }
            }
            return { sent };
        },

        /** Met à jour les posts "auto" dont la période n'est pas terminée, si leur rendu a changé. */
        async refreshAutoPosts(now = new Date()) {
            const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
            const { rows } = await db.query("SELECT id FROM prog_posts WHERE status = 'posted' AND auto_update AND message_id IS NOT NULL AND range_end >= $1 ORDER BY id DESC LIMIT 10", [today]);
            let updated = 0;
            for (const { id } of rows) {
                try {
                    if ((await service.refreshPost(id, { onlyIfChanged: true, now })).changed) updated++;
                } catch (err) {
                    log.warn?.({ err, postId: id }, 'Mise à jour automatique du post échouée');
                }
            }
            return { updated };
        },

        /** Post automatique du lundi (une seule fois par semaine, même après un redémarrage). */
        async postWeekly(now = new Date()) {
            if (!targets.prog) return { skipped: 'webhook non configuré' };
            const range = resolveRange({ kind: 'week', offset: 0 }, now);
            const key = `${range.start.getFullYear()}-W${range.weekNumber}`;
            if ((await getSetting('prog.lastWeekly'))?.key === key) return { skipped: 'déjà posté cette semaine' };
            const preset = await service.resolvePreset(now);
            const post = await service.createPost({ range: { kind: 'week', offset: 0 }, options: preset, target: 'prog' }, 'auto-weekly', { now });
            await setSetting('prog.lastWeekly', { key, at: new Date().toISOString(), postId: post.id, preset: preset.presetName });
            log.info?.(`Programme semaine ${range.weekNumber} posté (préréglage « ${preset.presetName} »)`);
            return { posted: key, postId: post.id };
        }
    };
    return service;
}
