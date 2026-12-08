// `@tmdb:` d'un événement (même règle que parseTmdbRef dans src/services/TMDBService.js, recopiée
// ici car ce module du site dépend du stockage du navigateur) : URL themoviedb.org ou "tv:2734".
export function parseTmdbRef(value) {
    if (!value) return null;
    const urlMatch = String(value).match(/themoviedb\.org\/(movie|tv)\/(\d+)/i);
    if (urlMatch) return { mediaType: urlMatch[1].toLowerCase(), id: urlMatch[2] };
    const shortMatch = String(value).trim().match(/^(movie|tv)[:/](\d+)$/i);
    if (shortMatch) return { mediaType: shortMatch[1].toLowerCase(), id: shortMatch[2] };
    return null;
}

// Les fonctions suivantes reprennent aussi celles de src/services/TMDBService.js (mêmes règles,
// mêmes cas couverts), pour retrouver la durée des épisodes réellement regardés.

/** "AHS S13", "Lost S1 & S2", "Dexter S12 - Part 2" -> titre de base cherché sur TMDB. */
export function stripSeasonSuffix(title) {
    const t = String(title || '');
    const stripped = t.replace(/\s+S\d+(\s*[-&+]\s*S?\d+)*(\s*-\s*(Part|Partie)\s*\d+)?\s*$/i, '').trim();
    return stripped || t.trim();
}

/** Numéro de saison porté par un texte ("AHS S13" -> 13, "Saison 2" -> 2), null sinon. */
export function parseSeasonNumber(text) {
    const m = String(text || '').match(/\b(?:S|Saison\s*)(\d+)\b/i);
    return m ? parseInt(m[1], 10) : null;
}

const EP_MARKER = '(?:É|E)p?(?:isode)?s?\\.?\\s*';
const SEASON_EPISODE_RE = new RegExp(`\\bS(\\d+)\\s*${EP_MARKER}(\\d+)(?:\\s*(?:-|à|et)\\s*(?:${EP_MARKER})?(\\d+))?\\b`, 'i');

function range(from, to) {
    return to >= from && to - from < 50 ? Array.from({ length: to - from + 1 }, (_, i) => from + i) : [from];
}

/** "S3 E13", "S2 Ep 4 à 6" -> { season, episodes[] } ; null sans numéro de saison. */
export function parseSeasonEpisode(text) {
    const m = String(text || '').match(SEASON_EPISODE_RE);
    if (!m) return null;
    const from = parseInt(m[2], 10);
    return { season: parseInt(m[1], 10), episodes: range(from, m[3] ? parseInt(m[3], 10) : from) };
}

/** Étiquette du générateur ("Épisode 4", "Épisodes 3-5") -> [4] / [3, 4, 5]. */
export function parseEpisodeLabel(label) {
    const m = /^Épisodes? (\d+)(?:-(\d+))?$/.exec(String(label || ''));
    if (!m) return null;
    const from = Number(m[1]);
    return range(from, Number(m[2] || m[1]));
}
