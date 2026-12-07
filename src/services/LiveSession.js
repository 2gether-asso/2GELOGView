// Séance lancée en direct (bouton « Démarrer » de l'éditeur) : l'heure RÉELLE de début est notée
// dans les Tags de la ligne, comme les exceptions @sauf/@déplacé, pour que le site, l'API, l'export
// CSV et la synchro des événements Discord partagent le même état sans table à part :
//
//   @live:09/12/2026 22:07
//
// Tant que cette ligne est présente, l'occurrence la plus proche (±12 h) est « En cours ».
// « Terminer » retire la ligne et inscrit la vraie durée dans « Durée Réelle » (voir l'API).
const LIVE_LINE_RE = /^@live\s*:\s*(\d{2})\/(\d{2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*$/im;
const LIVE_LINE_RE_G = /^@live\s*:.*$\n?/gim;

/** Sécurité : une séance oubliée (jamais terminée) n'est plus « en cours » au-delà. */
export const LIVE_MAX_HOURS = 12;

const pad = (n) => String(n).padStart(2, '0');

/** @returns {string|null} début réel "YYYY-MM-DDTHH:MM:00" (heure locale), ou null */
export function parseLive(text) {
    const m = LIVE_LINE_RE.exec(String(text || ''));
    if (!m) return null;
    return `${m[3]}-${m[2]}-${m[1]}T${pad(m[4])}:${m[5]}:00`;
}

/** Ajoute (ou remplace) la ligne @live avec l'heure `date`. */
export function setLive(tags, date) {
    const line = `@live:${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    const rest = removeLive(tags);
    return rest ? `${rest}\n${line}` : line;
}

export function removeLive(tags) {
    return String(tags || '').replace(LIVE_LINE_RE_G, '').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Occurrence concernée par un début réel : la plus proche, non annulée, à 12 h près.
 * @returns {Object|null}
 */
export function findLiveOccurrence(instances, liveIso) {
    if (!liveIso) return null;
    const t = new Date(liveIso).getTime();
    let best = null;
    let bestGap = Infinity;
    for (const inst of instances) {
        if (inst.isCanceled || inst.isPlanned) continue;
        const gap = Math.abs(new Date(inst.start).getTime() - t);
        if (gap < bestGap) { best = inst; bestGap = gap; }
    }
    return bestGap <= LIVE_MAX_HOURS * 3600000 ? best : null;
}

/** "02:35" (format Durée Réelle) depuis des minutes. */
export function minutesToDuration(minutes) {
    const m = Math.max(0, Math.round(minutes));
    return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}
