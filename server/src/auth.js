// Connexion Discord (OAuth2 "authorization code", côté serveur) + sessions par cookie httpOnly.
//
// Le site (planning.2gether-asso.fr) et l'API (planning-api.2gether-asso.fr) sont deux sous-domaines du
// même site : un cookie `SameSite=Lax` posé par l'API est donc bien envoyé par les fetch du site
// (credentials: 'include'), et jamais par un site tiers.
import crypto from 'node:crypto';

export const ROLES = ['member', 'editor', 'admin'];
const RANK = { member: 0, editor: 1, admin: 2 };
const SESSION_COOKIE = 'sid';
const STATE_COOKIE = 'oauth_state';

export function hasRole(user, role) {
    return Boolean(user) && RANK[user.role] >= RANK[role];
}

function hashToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

export function publicUser(u) {
    return u && { id: u.discord_id, username: u.username, globalName: u.global_name, avatar: u.avatar, role: u.role, reminderLeadMinutes: u.reminder_lead_minutes, permissions: u.permissions || {} };
}

/** Garde de route : 401 si pas connecté, 403 si rôle insuffisant. */
export function requireRole(role) {
    return async (request, reply) => {
        if (!request.user) return reply.code(401).send({ error: 'Connexion requise.' });
        if (!hasRole(request.user, role)) return reply.code(403).send({ error: 'Accès refusé pour ce rôle.' });
    };
}

function isAllowedReturn(url, env) {
    try {
        return env.allowedOrigins.includes(new URL(url).origin);
    } catch {
        return false;
    }
}

export async function authPlugin(app, { db, env, discord, audit }) {
    const cookieBase = { path: '/', httpOnly: true, secure: env.cookieSecure, sameSite: 'lax' };

    // Résout l'utilisateur de la requête depuis le cookie de session.
    app.decorateRequest('user', null);
    app.addHook('onRequest', async (request) => {
        const token = request.cookies?.[SESSION_COOKIE];
        if (!token) return;
        const { rows } = await db.query(
            `SELECT u.* FROM web_sessions s JOIN users u ON u.discord_id = s.discord_id
             WHERE s.token_hash = $1 AND s.expires_at > now()`,
            [hashToken(token)]
        );
        request.user = rows[0] || null;
    });

    app.get('/auth/discord', async (request, reply) => {
        const returnTo = isAllowedReturn(request.query.return, env) ? request.query.return : env.siteUrl + '/';
        if (!env.discordClientId || !env.discordClientSecret) {
            return reply.redirect(`${returnTo.split('#')[0]}#login=error&reason=config`);
        }
        const state = crypto.randomBytes(16).toString('hex');
        reply.setCookie(STATE_COOKIE, JSON.stringify({ state, returnTo }), { ...cookieBase, maxAge: 600, signed: true });
        return reply.redirect(discord.authorizeUrl(state));
    });

    app.get('/auth/callback', async (request, reply) => {
        const raw = request.cookies?.[STATE_COOKIE];
        const unsigned = raw ? request.unsignCookie(raw) : { valid: false };
        let saved = null;
        try { saved = unsigned.valid ? JSON.parse(unsigned.value) : null; } catch { saved = null; }
        reply.clearCookie(STATE_COOKIE, { path: '/' });

        const back = (saved?.returnTo || env.siteUrl + '/').split('#')[0];
        if (!saved || request.query.state !== saved.state) return reply.redirect(`${back}#login=error&reason=state`);
        if (request.query.error || !request.query.code) return reply.redirect(`${back}#login=error&reason=denied`);

        try {
            const accessToken = await discord.exchangeCode(request.query.code);
            const profile = await discord.fetchUser(accessToken);
            const bootstrapAdmin = env.bootstrapAdminIds.includes(profile.id);
            const { rows } = await db.query(
                `INSERT INTO users (discord_id, username, global_name, avatar, role, last_login_at)
                 VALUES ($1, $2, $3, $4, $5, now())
                 ON CONFLICT (discord_id) DO UPDATE SET username = EXCLUDED.username, global_name = EXCLUDED.global_name,
                     avatar = EXCLUDED.avatar, last_login_at = now(),
                     role = CASE WHEN $6 THEN 'admin' ELSE users.role END
                 RETURNING *`,
                [profile.id, profile.username, profile.global_name || null, profile.avatar || null, bootstrapAdmin ? 'admin' : 'member', bootstrapAdmin]
            );
            const token = crypto.randomBytes(32).toString('base64url');
            const expires = new Date(Date.now() + env.sessionDays * 86400000);
            await db.query('INSERT INTO web_sessions (token_hash, discord_id, expires_at) VALUES ($1, $2, $3)', [hashToken(token), rows[0].discord_id, expires]);
            await db.query('DELETE FROM web_sessions WHERE expires_at < now()');
            await audit(rows[0].discord_id, 'login');
            reply.setCookie(SESSION_COOKIE, token, { ...cookieBase, expires });
            return reply.redirect(`${back}#login=ok`);
        } catch (err) {
            request.log.warn({ err }, 'Connexion Discord échouée');
            return reply.redirect(`${back}#login=error&reason=discord`);
        }
    });

    app.post('/auth/logout', async (request, reply) => {
        const token = request.cookies?.[SESSION_COOKIE];
        if (token) await db.query('DELETE FROM web_sessions WHERE token_hash = $1', [hashToken(token)]);
        reply.clearCookie(SESSION_COOKIE, { path: '/' });
        return { ok: true };
    });

    // Utilisé par les tests : crée une session sans passer par Discord.
    app.decorate('createSessionFor', async (discordId) => {
        const token = crypto.randomBytes(32).toString('base64url');
        await db.query('INSERT INTO web_sessions (token_hash, discord_id, expires_at) VALUES ($1, $2, now() + interval \'1 day\')', [hashToken(token), discordId]);
        return token;
    });
}
