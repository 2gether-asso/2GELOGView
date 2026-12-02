// Connexion Discord (V3.2) : gérée par l'API (server/src/auth.js, flux OAuth2 "authorization
// code" avec secret côté serveur + cookie de session httpOnly). Le site ne voit jamais de jeton :
// il redirige vers l'API pour se connecter, puis lit son identité et son rôle via /api/v1/me.
//
// Rôles : member (tout compte connecté : vote, anniversaire, pings de rappel) < editor
// ("rédacteur de la prog" : éditeur d'événements, Prog Builder) < admin (tout, dont les rôles).
// L'interface se contente d'afficher/masquer selon le rôle : chaque action est re-vérifiée par l'API.
import { api, apiUrl, isApiEnabled } from './ApiClient.js';

const RANK = { member: 0, editor: 1, admin: 2 };
export const ROLE_LABELS = { member: 'Membre', editor: 'Rédacteur de la prog', admin: 'Admin' };

let currentUser = null;
const listeners = new Set();

export function isAuthAvailable() {
    return isApiEnabled();
}

export function getCurrentUser() {
    return currentUser;
}

export function hasRole(role, user = currentUser) {
    return Boolean(user) && RANK[user.role] >= RANK[role];
}

/** Abonnement aux changements de connexion (appelé immédiatement avec l'état courant). */
export function onAuthChange(fn) {
    listeners.add(fn);
    fn(currentUser);
    return () => listeners.delete(fn);
}

function setUser(user) {
    currentUser = user;
    listeners.forEach(fn => fn(user));
}

/** Relit l'identité auprès de l'API (après une connexion, ou si un rôle a pu changer). */
export async function refreshCurrentUser() {
    if (!isAuthAvailable()) return null;
    try {
        const { user } = await api('/api/v1/me');
        setUser(user);
    } catch {
        setUser(null);
    }
    return currentUser;
}

/**
 * À appeler au démarrage : traite le retour de connexion (#login=ok|error) puis charge l'identité.
 * @returns {Promise<{status: 'none'|'ok'|'error', reason?: string}>}
 */
export async function initAuth() {
    let status = { status: 'none' };
    const hash = window.location.hash.slice(1);
    if (hash.startsWith('login=')) {
        const params = new URLSearchParams(hash);
        status = params.get('login') === 'ok' ? { status: 'ok' } : { status: 'error', reason: params.get('reason') || 'inconnue' };
        history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    await refreshCurrentUser();
    return status;
}

export function startDiscordLogin() {
    if (!isAuthAvailable()) return;
    const back = window.location.origin + window.location.pathname + window.location.search;
    window.location.assign(apiUrl(`/auth/discord?return=${encodeURIComponent(back)}`));
}

export async function logoutDiscord() {
    try { await api('/auth/logout', { method: 'POST' }); } catch { /* session déjà expirée */ }
    setUser(null);
}

export function discordDisplayName(user) {
    return user.globalName || user.username;
}

export function discordAvatarUrl(user, size = 64) {
    if (user.avatar) return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=${size}`;
    const index = Number((BigInt(user.id) >> 22n) % 6n);
    return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

export const LOGIN_ERROR_MESSAGES = {
    state: 'la connexion a expiré, réessayez.',
    denied: 'autorisation refusée sur Discord.',
    config: "la connexion Discord n'est pas encore configurée sur le serveur.",
    discord: 'Discord ne répond pas, réessayez dans un instant.'
};
