const STORAGE_KEY = 'reminders:subscriptions';

/**
 * Rappels suivis par TITRE (pas par instance/id) : fonctionne sur n'importe quel type
 * d'événement. L'intérêt de suivre par titre plutôt que par occurrence précise se voit
 * surtout pour une série (hebdo, ou épisodes datés dans les Notes/Tags) : EventGenerator
 * génère une instance distincte par date à partir d'une même ligne, mais leur donne toutes
 * le même `title` — l'abonnement couvre donc automatiquement CHAQUE prochaine diffusion du
 * planning, pas seulement celle ouverte au moment du clic. Stocké en localStorage, et
 * synchronisé avec le compte quand le membre est connecté (voir setSyncHandler).
 */
// Synchro avec le compte Discord (V3.2) : quand un membre est connecté, chaque changement
// d'abonnement est aussi envoyé à l'API, qui le pinge sur Discord avant chaque occurrence (voir
// server/src/services/reminders.js). Branché par main.js via setSyncHandler ; localStorage reste
// la source locale (fonctionne toujours sans connexion, notifications du navigateur incluses).
let syncHandler = null;

export class ReminderService {
    /** @param {((titles: string[]) => void)|null} fn */
    static setSyncHandler(fn) {
        syncHandler = fn;
    }

    /** Remplace la liste locale SANS déclencher de synchro (utilisé après fusion avec l'API). */
    static replaceTitles(titles) {
        const existing = new Map(this._readAll().map(r => [r.title, r]));
        localStorage.setItem(STORAGE_KEY, JSON.stringify(titles.map(title => existing.get(title) || { title, addedAt: new Date().toISOString() })));
    }

    static _readAll() {
        try {
            const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }

    static _writeAll(list) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
        if (syncHandler) syncHandler(list.map(r => r.title));
    }

    /** @returns {Array<{title: string, addedAt: string}>} */
    static getAll() {
        return this._readAll();
    }

    static isSet(title) {
        if (!title) return false;
        return this._readAll().some(r => r.title === title);
    }

    static add(title) {
        if (!title) return;
        const all = this._readAll();
        if (!all.some(r => r.title === title)) {
            all.push({ title, addedAt: new Date().toISOString() });
            this._writeAll(all);
        }
    }

    static remove(title) {
        this._writeAll(this._readAll().filter(r => r.title !== title));
    }

    /** Désabonne tout d'un coup (V2.2, QOL) - même geste que le reset des catégories masquées. */
    static clear() {
        this._writeAll([]);
    }

    /** Bascule l'abonnement et renvoie le nouvel état (true = maintenant suivi). */
    static toggle(title) {
        if (this.isSet(title)) {
            this.remove(title);
            return false;
        }
        this.add(title);
        return true;
    }
}
