// Connexion organisateur via Discord (V3.1) - remplace l'ancien mot de passe ?admin.
//
// OAuth2 "implicit grant" (response_type=token, scope `identify`) : le seul flux Discord
// utilisable sans backend - le jeton revient directement dans le fragment (#access_token=...)
// de l'URL de retour, sans échange de code nécessitant un client_secret (qui serait public ici).
// Le jeton ne permet QUE de lire l'identité du compte (id, pseudo, avatar).
//
// ⚠️ La décision "admin ou non" prise ici (ID présent dans CONFIG.DISCORD_AUTH.ADMIN_IDS) n'est
// qu'un affichage : quiconque lit le JS peut la contourner. Ça suffit pour masquer l'interface
// admin (données publiques de toute façon) ; l'envoi sur Discord, lui, est re-vérifié côté n8n
// avec ce même jeton (voir ProgBuilderView.sendToDiscord et GUIDE_ADMIN.md).
import { CONFIG } from '../config.js';

const SESSION_KEY = 'discord:session';
const STATE_KEY = 'discord:oauthState';
const API_BASE = 'https://discord.com/api/v10';

function getRedirectUri() {
    return CONFIG.DISCORD_AUTH.REDIRECT_URI || (window.location.origin + window.location.pathname);
}

function randomState() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function isDiscordAuthConfigured() {
    return Boolean(CONFIG.DISCORD_AUTH.CLIENT_ID);
}

/** Redirige vers la page d'autorisation Discord. */
export function startDiscordLogin() {
    if (!isDiscordAuthConfigured()) return;
    const state = randomState();
    // sessionStorage : le `state` ne doit survivre qu'à l'aller-retour vers Discord dans CET onglet
    // (protection CSRF : un jeton injecté via un lien forgé n'aurait pas le bon state).
    sessionStorage.setItem(STATE_KEY, JSON.stringify({ state, returnSearch: window.location.search }));
    const params = new URLSearchParams({
        client_id: CONFIG.DISCORD_AUTH.CLIENT_ID,
        response_type: 'token',
        redirect_uri: getRedirectUri(),
        scope: 'identify',
        state,
        // Pas d'écran de consentement à chaque fois si l'utilisateur a déjà autorisé l'app.
        prompt: 'none'
    });
    window.location.assign(`https://discord.com/oauth2/authorize?${params}`);
}

/**
 * À appeler au tout début du chargement : si l'URL revient de Discord (#access_token=... ou
 * #error=...), récupère l'identité, mémorise la session et nettoie l'URL.
 * @returns {Promise<{status: 'none'|'ok'|'error', message?: string}>}
 */
export async function handleDiscordRedirect() {
    const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
    if (!hash || (!hash.includes('access_token=') && !hash.includes('error='))) return { status: 'none' };

    const params = new URLSearchParams(hash);
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(STATE_KEY) || 'null'); } catch { /* ignoré */ }
    sessionStorage.removeItem(STATE_KEY);

    // Nettoie le fragment (le jeton ne doit pas rester visible / partagé par copier-coller d'URL),
    // en restaurant les paramètres de recherche présents avant le départ vers Discord.
    const cleanUrl = window.location.pathname + (saved?.returnSearch || window.location.search);
    history.replaceState(null, '', cleanUrl);

    if (params.has('error')) {
        return { status: 'error', message: params.get('error_description') || params.get('error') };
    }
    if (!saved || params.get('state') !== saved.state) {
        return { status: 'error', message: 'Réponse de connexion invalide (state), réessayez.' };
    }

    const token = params.get('access_token');
    const expiresIn = parseInt(params.get('expires_in') || '604800', 10);
    try {
        const res = await fetch(`${API_BASE}/users/@me`, { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const user = await res.json();
        const session = {
            token,
            expiresAt: Date.now() + expiresIn * 1000,
            user: {
                id: user.id,
                username: user.username,
                globalName: user.global_name || null,
                avatar: user.avatar || null
            }
        };
        localStorage.setItem(SESSION_KEY, JSON.stringify(session));
        return { status: 'ok' };
    } catch (err) {
        return { status: 'error', message: `Impossible de lire le profil Discord (${err.message}).` };
    }
}

/** Session courante, ou null si absente/expirée. */
export function getDiscordSession() {
    try {
        const session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
        if (!session?.token || !session?.user?.id) return null;
        // Marge d'une minute : inutile de tenter un envoi avec un jeton sur le point d'expirer.
        if (Date.now() > session.expiresAt - 60000) {
            localStorage.removeItem(SESSION_KEY);
            return null;
        }
        return session;
    } catch {
        return null;
    }
}

export function isDiscordAdmin(session = getDiscordSession()) {
    return Boolean(session && CONFIG.DISCORD_AUTH.ADMIN_IDS.includes(session.user.id));
}

export async function logoutDiscord() {
    const session = getDiscordSession();
    localStorage.removeItem(SESSION_KEY);
    // Révocation best-effort du jeton (un implicit grant n'a pas de secret client : Discord
    // accepte la révocation avec le seul client_id). Échec silencieux : la session locale est
    // de toute façon déjà oubliée.
    if (session && isDiscordAuthConfigured()) {
        try {
            await fetch(`${API_BASE}/oauth2/token/revoke`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ token: session.token, token_type_hint: 'access_token', client_id: CONFIG.DISCORD_AUTH.CLIENT_ID })
            });
        } catch { /* ignoré */ }
    }
}

export function discordDisplayName(user) {
    return user.globalName || user.username;
}

export function discordAvatarUrl(user, size = 64) {
    if (user.avatar) return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=${size}`;
    // Avatar par défaut Discord (nouveau système de pseudos : index = (id >> 22) % 6).
    const index = Number((BigInt(user.id) >> 22n) % 6n);
    return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}
