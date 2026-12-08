import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import crypto from 'node:crypto';
import { authPlugin } from './auth.js';
import { registerRoutes } from './routes.js';
import { createDiscordClient } from './services/discord.js';
import { createPlanningService } from './services/planning.js';
import { createTmdbService } from './services/tmdb.js';
import { createReminderService } from './services/reminders.js';
import { createProgService } from './services/prog.js';
import { createAnnouncementService } from './services/announcements.js';
import { createDiscordEventsService } from './services/discordEvents.js';
import { createLiveService } from './services/live.js';
import { createCommunityService } from './services/community.js';

/**
 * Construit l'application (sans l'écouter) : utilisé par index.js et par les tests.
 * @param {{db: Object, env: Object, fetchImpl?: Function, logger?: boolean|Object, cookieSecret?: string}} options
 */
export async function buildApp({ db, env, fetchImpl = fetch, logger = true, cookieSecret }) {
    const app = Fastify({ logger, trustProxy: true, bodyLimit: 1024 * 1024 });

    await app.register(cookie, { secret: cookieSecret || process.env.COOKIE_SECRET || crypto.randomBytes(32).toString('hex') });
    await app.register(cors, {
        origin: env.allowedOrigins,
        credentials: true,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
    });
    await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
    await app.register(multipart, { limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 8 } });

    // Protection CSRF : une requête d'écriture venant d'un navigateur doit provenir d'une origine
    // autorisée (en plus du cookie SameSite=Lax). Les appels sans en-tête Origin (curl, tests)
    // ne portent pas de cookie de session tiers, ils ne sont donc pas concernés.
    app.addHook('onRequest', async (request, reply) => {
        if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
        const origin = request.headers.origin;
        if (origin && !env.allowedOrigins.includes(origin)) return reply.code(403).send({ error: 'Origine non autorisée.' });
    });

    const audit = async (discordId, action, target = null, payload = null) => {
        await db.query('INSERT INTO audit_log (discord_id, action, target, payload) VALUES ($1, $2, $3, $4::jsonb)', [discordId, action, target, payload === null ? null : JSON.stringify(payload)]);
    };

    const discord = createDiscordClient({ env, fetchImpl });
    const planning = createPlanningService({ db, fetchImpl, log: app.log });
    const tmdb = createTmdbService({ db, env, fetchImpl });
    const reminders = createReminderService({ db, env, planning, discord, log: app.log });
    const prog = createProgService({ db, env, planning, discord, tmdb, log: app.log });
    const announcements = createAnnouncementService({ db, env, discord, log: app.log });
    const discordEvents = createDiscordEventsService({ db, env, planning, discord, tmdb, fetchImpl, log: app.log });
    const live = createLiveService({ log: app.log });
    const community = createCommunityService({ db, fetchImpl });

    // Réactions aux changements du planning : annonces Discord, temps réel, posts "auto".
    let autoUpdateTimer = null;
    planning.onChange(async (change) => {
        live.broadcast({ type: 'rows', kind: change.kind, by: change.actorId, ids: [change.after?.id ?? change.before?.id].filter(Boolean) });
        if (change.announce && change.before && change.after) await announcements.announce(change.before, change.after);
        if (change.kind === 'checklist') return;
        clearTimeout(autoUpdateTimer);
        autoUpdateTimer = setTimeout(() => {
            prog.refreshAutoPosts().catch(err => app.log.warn({ err }, 'Mise à jour automatique des posts échouée'));
        }, env.progAutoUpdateDelaySeconds * 1000);
        autoUpdateTimer.unref?.();
    });
    app.addHook('onClose', async () => { clearTimeout(autoUpdateTimer); live.close(); });

    await authPlugin(app, { db, env, discord, audit });
    const { bot } = await registerRoutes(app, { db, env, planning, tmdb, reminders, prog, announcements, discordEvents, live, community, discord, audit, fetchImpl });

    app.decorate('services', { planning, tmdb, reminders, prog, discord, announcements, discordEvents, live, community, bot });
    return app;
}
