// Client de l'API 2GELOG (V3.2, voir server/) : toutes les requêtes passent par ici, avec le
// cookie de session (credentials: 'include'). CONFIG.API_URL vide = ancien mode sans API
// (Google Sheet / n8n), conservé uniquement comme repli de transition.
import { CONFIG } from '../config.js';

export function isApiEnabled() {
    return Boolean(CONFIG.API_URL);
}

export function apiUrl(path) {
    return CONFIG.API_URL.replace(/\/$/, '') + path;
}

export class ApiError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

/**
 * @param {string} path - ex: "/api/v1/me"
 * @param {{method?: string, json?: any, form?: FormData, timeout?: number}} [options]
 * @returns {Promise<any>} JSON de la réponse (ou null pour une réponse vide)
 * @throws {ApiError}
 */
export async function api(path, { method = 'GET', json, form, timeout = 15000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let res;
    try {
        res = await fetch(apiUrl(path), {
            method,
            credentials: 'include',
            headers: json !== undefined ? { 'Content-Type': 'application/json' } : undefined,
            body: json !== undefined ? JSON.stringify(json) : form,
            signal: controller.signal
        });
    } catch {
        throw new ApiError(0, 'Serveur injoignable.');
    } finally {
        clearTimeout(timer);
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) throw new ApiError(res.status, data?.error || `Erreur ${res.status}`);
    return data;
}

/**
 * Variante binaire (images PNG du Prog Builder : rendu serveur, miniatures des posts).
 * @returns {Promise<{blob: Blob, headers: Headers}>}
 */
export async function apiBlob(path, { method = 'GET', json, timeout = 30000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let res;
    try {
        res = await fetch(apiUrl(path), {
            method,
            credentials: 'include',
            headers: json !== undefined ? { 'Content-Type': 'application/json' } : undefined,
            body: json !== undefined ? JSON.stringify(json) : undefined,
            signal: controller.signal
        });
    } catch {
        throw new ApiError(0, 'Serveur injoignable.');
    } finally {
        clearTimeout(timer);
    }
    if (!res.ok) {
        let message = `Erreur ${res.status}`;
        try { message = (await res.json()).error || message; } catch { /* corps non JSON */ }
        throw new ApiError(res.status, message);
    }
    return { blob: await res.blob(), headers: res.headers };
}
