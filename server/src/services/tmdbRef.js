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
