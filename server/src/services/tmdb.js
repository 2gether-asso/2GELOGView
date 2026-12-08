// Proxy TMDB + cache partagé en base (remplace le workflow n8n /tmdb-lookup et Grist).
// Contrat de réponse identique à celui qu'attend src/services/TMDBService.js côté site :
//  - search/details -> { found, id, mediaType, title, year, imageUrl, tmdbUrl, overview, rating,
//                        genres, runtime, cast[{name, character, photoUrl}], trailerKey,
//                        providers[{name, logoUrl}], certification, alternates, _source }
//  - season         -> { found, episodes[{episodeNumber, name, stillUrl, runtime}], _source }
// En plus (serveur seulement) : forInstance()/runtimeForRow() donnent la durée TMDB d'une séance
// (film : durée du film ; série : somme des épisodes regardés), pour estimer une fin ou
// pré-remplir « Durée réelle ».
import { parseTmdbRef, stripSeasonSuffix, parseSeasonNumber, parseSeasonEpisode, parseEpisodeLabel } from './tmdbRef.js';

const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p';
const FOUND_TTL_MS = 7 * 86400000;
const NOT_FOUND_TTL_MS = 86400000;

export function normalizeTitle(title) {
    return String(title || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

function yearOf(date) {
    return date ? Number(String(date).slice(0, 4)) || null : null;
}

export function createTmdbService({ db, env, fetchImpl = fetch }) {
    const configured = Boolean(env.tmdbApiKey || env.tmdbReadToken);

    async function call(pathname, params = {}) {
        const url = new URL(API + pathname);
        for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
        const headers = { Accept: 'application/json' };
        if (env.tmdbReadToken) headers.Authorization = `Bearer ${env.tmdbReadToken}`;
        else url.searchParams.set('api_key', env.tmdbApiKey);
        const res = await fetchImpl(url, { headers });
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`TMDB HTTP ${res.status}`);
        return res.json();
    }

    async function cached(key, force, producer) {
        if (!force) {
            const { rows } = await db.query('SELECT found, payload, fetched_at FROM tmdb_cache WHERE key = $1', [key]);
            const hit = rows[0];
            if (hit && Date.now() - new Date(hit.fetched_at).getTime() < (hit.found ? FOUND_TTL_MS : NOT_FOUND_TTL_MS)) {
                return { ...hit.payload, _source: 'cache' };
            }
        }
        const payload = await producer();
        await db.query(
            `INSERT INTO tmdb_cache (key, found, payload, fetched_at) VALUES ($1, $2, $3::jsonb, now())
             ON CONFLICT (key) DO UPDATE SET found = EXCLUDED.found, payload = EXCLUDED.payload, fetched_at = now()`,
            [key, Boolean(payload.found), JSON.stringify(payload)]
        );
        return { ...payload, _source: 'tmdb' };
    }

    async function details(mediaType, id) {
        const append = mediaType === 'movie' ? 'credits,videos,watch/providers,release_dates' : 'credits,videos,watch/providers,content_ratings';
        const d = await call(`/${mediaType}/${id}`, { language: 'fr-FR', append_to_response: append, include_video_language: 'fr,en' });
        if (!d) return { found: false };

        const videos = d.videos?.results || [];
        const trailer = videos.find(v => v.site === 'YouTube' && v.type === 'Trailer' && v.iso_639_1 === 'fr')
            || videos.find(v => v.site === 'YouTube' && v.type === 'Trailer')
            || videos.find(v => v.site === 'YouTube');
        const fr = d['watch/providers']?.results?.FR;
        let certification = null;
        if (mediaType === 'movie') {
            certification = d.release_dates?.results?.find(r => r.iso_3166_1 === 'FR')?.release_dates?.find(r => r.certification)?.certification || null;
        } else {
            certification = d.content_ratings?.results?.find(r => r.iso_3166_1 === 'FR')?.rating || null;
        }

        return {
            found: true,
            id: String(d.id),
            mediaType,
            title: d.title || d.name || '',
            year: yearOf(d.release_date || d.first_air_date),
            imageUrl: d.backdrop_path ? `${IMG}/w1280${d.backdrop_path}` : (d.poster_path ? `${IMG}/w780${d.poster_path}` : null),
            tmdbUrl: `https://www.themoviedb.org/${mediaType}/${d.id}`,
            overview: d.overview || '',
            rating: typeof d.vote_average === 'number' ? Math.round(d.vote_average * 10) / 10 : 0,
            genres: (d.genres || []).map(g => g.name),
            runtime: d.runtime || d.episode_run_time?.[0] || null,
            seasons: d.number_of_seasons || null,
            cast: (d.credits?.cast || []).slice(0, 10).map(c => ({ name: c.name, character: c.character || '', photoUrl: c.profile_path ? `${IMG}/w185${c.profile_path}` : null })),
            trailerKey: trailer?.key || null,
            providers: (fr?.flatrate || []).map(p => ({ name: p.provider_name, logoUrl: p.logo_path ? `${IMG}/w92${p.logo_path}` : null })),
            certification
        };
    }

    async function search(title) {
        // "Annabelle : La Maison du mal (2019)" -> titre + année pour départager les homonymes.
        const yearMatch = /\((\d{4})\)\s*$/.exec(title);
        const query = title.replace(/\(\d{4}\)\s*$/, '').trim();
        const data = await call('/search/multi', { query, language: 'fr-FR', include_adult: 'false' });
        let results = (data?.results || []).filter(r => r.media_type === 'movie' || r.media_type === 'tv');
        if (yearMatch) {
            const y = Number(yearMatch[1]);
            const sameYear = results.filter(r => yearOf(r.release_date || r.first_air_date) === y);
            if (sameYear.length) results = sameYear;
        }
        if (results.length === 0) return { found: false };

        const wanted = normalizeTitle(query);
        const exact = results.filter(r => [r.title, r.name, r.original_title, r.original_name].some(t => normalizeTitle(t) === wanted));
        const best = exact[0] || results[0];
        const info = await details(best.media_type, best.id);
        if (!info.found) return info;
        info.alternates = exact.slice(1, 4).map(r => ({ id: String(r.id), mediaType: r.media_type, title: r.title || r.name, year: yearOf(r.release_date || r.first_air_date) }));
        return info;
    }

    async function season(tmdbId, seasonNumber) {
        const d = await call(`/tv/${tmdbId}/season/${seasonNumber}`, { language: 'fr-FR' });
        if (!d) return { found: false };
        return {
            found: true,
            episodes: (d.episodes || []).map(e => ({ episodeNumber: e.episode_number, name: e.name || '', stillUrl: e.still_path ? `${IMG}/w300${e.still_path}` : null, runtime: e.runtime || null }))
        };
    }

    async function lookup(body, { force = false } = {}) {
        if (body.action === 'search') {
            const title = String(body.title || '').trim().slice(0, 200);
            if (!title) return { found: false };
            return cached(`search:${normalizeTitle(title)}`, force, () => search(title));
        }
        if (body.action === 'details') {
            const mediaType = body.mediaType === 'movie' ? 'movie' : body.mediaType === 'tv' ? 'tv' : null;
            const id = String(body.id || '').match(/\d+/)?.[0];
            if (!mediaType || !id) return { found: false };
            return cached(`details:${mediaType}:${id}`, force, () => details(mediaType, id));
        }
        if (body.action === 'season') {
            const id = String(body.tmdbId || '').match(/\d+/)?.[0];
            const n = parseInt(body.season, 10);
            if (!id || !Number.isFinite(n) || n < 0) return { found: false };
            // v2 : les épisodes portent leur durée (les entrées v1 en cache ne l'avaient pas).
            return cached(`season:v2:${id}:${n}`, force, () => season(id, n));
        }
        return null;
    }

    /**
     * Durée TMDB d'une occurrence. Film : sa durée. Série : somme des durées des épisodes
     * regardés (saison lue dans "S2 Ep 3 à 5", sinon dans le titre "Lost S2", sinon saison 1 si la
     * série n'en a qu'une) ; à défaut, durée moyenne d'un épisode × nombre d'épisodes.
     * @returns {Promise<{minutes: number, detail: string}|null>}
     */
    async function runtimeOf(info, inst) {
        if (info.mediaType === 'movie') return info.runtime ? { minutes: info.runtime, detail: 'durée du film' } : null;
        const se = parseSeasonEpisode(inst.sub);
        const seasonNum = se?.season ?? parseSeasonNumber(inst.title) ?? parseSeasonNumber(inst.sub) ?? (info.seasons === 1 ? 1 : null);
        const episodes = se?.episodes || parseEpisodeLabel(inst.episode);
        const count = episodes?.length || 1;
        if (seasonNum !== null) {
            const s = await lookup({ action: 'season', tmdbId: info.id, season: seasonNum });
            const known = (s?.episodes || []).filter(e => e.runtime > 0);
            if (episodes) {
                const runtimes = episodes.map(n => known.find(e => e.episodeNumber === n)?.runtime);
                if (runtimes.every(Boolean)) {
                    const label = episodes.length > 1 ? `E${episodes[0]}-${episodes[episodes.length - 1]}` : `E${episodes[0]}`;
                    return { minutes: runtimes.reduce((a, b) => a + b, 0), detail: `S${seasonNum} ${label}` };
                }
            }
            if (known.length) {
                const avg = known.reduce((a, e) => a + e.runtime, 0) / known.length;
                return { minutes: Math.round(avg * count), detail: `${count} épisode(s) × ${Math.round(avg)} min (moyenne S${seasonNum})` };
            }
        }
        return info.runtime ? { minutes: info.runtime * count, detail: `${count} épisode(s) × ${info.runtime} min` } : null;
    }

    /**
     * Fiche TMDB + durée d'une occurrence du planning : par `@tmdb:` si renseigné, sinon par
     * recherche du titre, mais seulement pour un visionnage (pas de recherche TMDB pour une soirée
     * jeux). null si TMDB n'est pas configuré ou ne trouve rien.
     * @returns {Promise<{info: Object, runtime: {minutes: number, detail: string}|null}|null>}
     */
    async function forInstance(inst) {
        if (!configured || !inst || inst.originalTitle) return null;
        const ref = parseTmdbRef(inst.meta?.tmdb);
        if (!ref && inst.category !== 'visionnage') return null;
        const info = ref
            ? await lookup({ action: 'details', mediaType: ref.mediaType, id: ref.id })
            : await lookup({ action: 'search', title: stripSeasonSuffix(inst.title) });
        if (!info?.found) return null;
        return { info, runtime: await runtimeOf(info, inst) };
    }

    return {
        configured,
        forInstance,

        /**
         * Durée TMDB cumulée des occurrences (non annulées) d'une ligne : la valeur à mettre dans
         * « Durée réelle » quand on n'a pas chronométré la séance.
         * @param {Array<Object>} instances - occurrences générées de la ligne
         */
        async runtimeForInstances(instances) {
            const list = instances.filter(i => !i.isCanceled && !i.isPlanned).slice(0, 60);
            let minutes = 0;
            const details = [];
            let title = null;
            for (const inst of list) {
                const r = await forInstance(inst);
                if (!r?.runtime) return { found: false, reason: r ? 'Durée inconnue sur TMDB pour cette séance.' : 'Aucune fiche TMDB trouvée (ajoutez @tmdb).' };
                title = r.info.title;
                minutes += r.runtime.minutes;
                details.push(r.runtime.detail);
            }
            if (!list.length) return { found: false, reason: 'Aucune séance à chiffrer (date manquante ?).' };
            return { found: true, minutes, title, occurrences: list.length, details };
        },
        /** Liste de résultats (recherche dans l'éditeur : choisir la bonne fiche). */
        async list(query) {
            const q = String(query || '').trim().slice(0, 200);
            if (!q) return [];
            const data = await call('/search/multi', { query: q, language: 'fr-FR', include_adult: 'false' });
            return (data?.results || []).filter(r => r.media_type === 'movie' || r.media_type === 'tv').slice(0, 8).map(r => ({
                id: String(r.id),
                mediaType: r.media_type,
                title: r.title || r.name || '',
                year: yearOf(r.release_date || r.first_air_date),
                posterUrl: r.poster_path ? `${IMG}/w185${r.poster_path}` : null,
                overview: (r.overview || '').slice(0, 220)
            }));
        },
        /** @param {{action: string, title?: string, mediaType?: string, id?: string, tmdbId?: string, season?: number}} body */
        lookup
    };
}
