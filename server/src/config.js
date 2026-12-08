// Configuration de l'API, lue UNIQUEMENT depuis les variables d'environnement (voir
// server/.env.example). Aucun secret ne doit jamais être écrit dans ce dépôt public.

function list(value) {
    return String(value || '').split(',').map(s => s.trim()).filter(Boolean);
}

function bool(value, fallback) {
    if (value === undefined || value === '') return fallback;
    return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function int(value, fallback) {
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? n : fallback;
}

export function loadEnv(env = process.env) {
    const siteUrl = (env.SITE_URL || 'https://planning.2gether-asso.fr').replace(/\/$/, '');
    return {
        port: int(env.PORT, 8080),
        databaseUrl: env.DATABASE_URL || '',
        // URL publique de l'API (sert à construire l'URL de retour OAuth Discord).
        publicUrl: (env.PUBLIC_URL || 'http://localhost:8080').replace(/\/$/, ''),
        siteUrl,
        // Origines autorisées (CORS + vérification Origin sur les requêtes d'écriture + URL de
        // retour après connexion). Le site en prod, plus éventuellement un serveur local de dev.
        allowedOrigins: list(env.ALLOWED_ORIGINS).length ? list(env.ALLOWED_ORIGINS) : [new URL(siteUrl).origin],
        cookieSecure: bool(env.COOKIE_SECURE, true),
        sessionDays: int(env.SESSION_DAYS, 30),

        discordClientId: env.DISCORD_CLIENT_ID || '',
        discordClientSecret: env.DISCORD_CLIENT_SECRET || '',
        // Comptes promus admin à leur connexion (amorçage : sans ça, personne ne pourrait
        // attribuer le premier rôle). Les autres rôles se gèrent ensuite depuis le site.
        bootstrapAdminIds: list(env.ADMIN_DISCORD_IDS),

        progWebhookUrl: env.DISCORD_PROG_WEBHOOK_URL || '',
        reminderWebhookUrl: env.DISCORD_REMINDER_WEBHOOK_URL || '',
        memberRoleId: env.DISCORD_MEMBER_ROLE_ID || '',
        // V3.3 : salon staff (envois de test du Prog Builder), salons supplémentaires
        // ("Label|url;Label|url"), salon des annonces de changements (défaut : salon des rappels).
        staffWebhookUrl: env.DISCORD_STAFF_WEBHOOK_URL || '',
        extraProgWebhooks: env.DISCORD_EXTRA_PROG_WEBHOOKS || '',
        announceWebhookUrl: env.DISCORD_ANNOUNCE_WEBHOOK_URL || '',
        // Salon où annoncer le début réel d'une séance (bouton « Démarrer »). Vide = salon d'annonces.
        liveWebhookUrl: env.DISCORD_LIVE_WEBHOOK_URL || '',
        // Bot (facultatif) pour synchroniser les "Événements" natifs du serveur Discord.
        discordBotToken: env.DISCORD_BOT_TOKEN || '',
        discordGuildId: env.DISCORD_GUILD_ID || '',
        // Commandes slash (/planning, /fiche, /live...) : clé publique de l'application (Developer
        // Portal → General Information) ; l'URL d'interactions à y renseigner est
        // PUBLIC_URL/discord/interactions. Vide = commandes désactivées.
        discordPublicKey: (env.DISCORD_PUBLIC_KEY || '').trim(),
        discordApplicationId: env.DISCORD_APPLICATION_ID || '',
        discordEventsDays: Math.max(1, Math.min(60, int(env.DISCORD_EVENTS_DAYS, 14))),
        // Délai avant la mise à jour automatique des posts du programme après une modification
        // (regroupe une rafale de modifications en une seule édition du message Discord).
        progAutoUpdateDelaySeconds: Math.max(0, int(env.PROG_AUTO_UPDATE_DELAY_SECONDS, 90)),

        tmdbApiKey: env.TMDB_API_KEY || '',
        tmdbReadToken: env.TMDB_READ_TOKEN || '',

        progWeeklyEnabled: bool(env.PROG_WEEKLY_ENABLED, true),
        progWeeklyCron: env.PROG_WEEKLY_CRON || '0 9 * * 1',
        remindersEnabled: bool(env.REMINDERS_ENABLED, true),
        // Synchro périodique Google Sheet -> base (minutes, 0 = désactivée). Utile seulement
        // pendant la transition : tant qu'elle tourne, les modifications faites dans l'éditeur
        // du site seraient écrasées au prochain passage (l'éditeur l'affiche en avertissement).
        sheetSyncMinutes: int(env.SHEET_SYNC_MINUTES, 0),
        timezone: env.TZ || 'Europe/Paris'
    };
}
