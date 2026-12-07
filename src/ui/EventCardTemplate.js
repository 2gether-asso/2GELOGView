import { escapeHtml, sanitizeUrl } from '../utils/Html.js';
import { CONFIG } from '../config.js';
import { ReminderService } from '../services/ReminderService.js';
import { Icons } from './Icons.js';
import { hasHighlights, getHighlightItems } from './HighlightsView.js';
import { getCachedImageUrl } from '../services/TMDBService.js';
import { formatEuros } from '../parsers/SheetConventions.js';

/**
 * Badges issus des conventions du Google Sheet (V3.4) : séance remplacée (« Remplacé par … »
 * sur une Contre Soirée) et événement caritatif (« € récoltés »). Discrets, une seule ligne.
 */
function renderSheetBadges(e) {
    let out = '';
    if (e.replacedBy) {
        out += `<span class="text-xxs font-semibold text-sky-300 bg-sky-500/10 px-2 py-0.5 rounded border border-sky-500/20" title="Prévu : ${escapeHtml(e.originalTitle || '')}">🔄 ${escapeHtml(e.replacedBy)}</span>`;
    }
    if (e.raised) {
        out += `<span class="text-xxs font-semibold text-emerald-300 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20" title="${escapeHtml(e.beneficiary ? `Au profit de ${e.beneficiary}` : 'Événement caritatif')}">💚 ${escapeHtml(formatEuros(e.raised))}</span>`;
    }
    return out;
}

/**
 * Image affichée pour un événement, dans l'ordre de priorité voulu (V2.7) : @image propre à
 * l'événement > backdrop TMDB déjà en cache (Film/Série sans @image, voir TMDBService.js et
 * prefetchTmdbImages dans main.js) > bannière générique du type (déjà repliée dans e.image par
 * EventGenerator si aucune des deux précédentes n'est disponible). Utilisé partout où une
 * affiche/jaquette est affichée (cartes, modale, mini-calendrier, Kiosque, Rétrospective...)
 * plutôt que `sanitizeUrl(e.image)` directement, pour que ce même ordre de priorité s'applique
 * uniformément - et pour que les vues se mettent à jour automatiquement dès qu'une image TMDB
 * arrive en cache (un simple nouveau rendu suffit, aucun câblage supplémentaire par vue).
 * @param {Object} e
 * @returns {string}
 */
export function resolveEventImage(e) {
    if (e.hasCustomImage) return sanitizeUrl(e.image);
    return sanitizeUrl(getCachedImageUrl(e.title)) || sanitizeUrl(e.image);
}

// Les visuels sources sont en format portrait (~8:9). On force ce ratio sur les
// vignettes plutôt qu'un cadre carré pour éviter le crop "object-cover" sur un carré.
const ICON_ASPECT_CLASS = "aspect-[8/9]";

// Pastille pleine plutôt qu'un emoji rond (🔵🟢⚪) : rendu identique quel que soit l'OS/
// navigateur (V2.2, voir Icons.js pour la même logique côté icônes SVG).
const STATUS_STYLES = {
    "Prévu": { dot: "bg-sky-400", classes: "text-sky-400 bg-sky-500/10 border-sky-500/20" },
    "En Cours": { dot: "bg-emerald-400", classes: "text-emerald-400 bg-emerald-500/10 border-emerald-500/20" },
    "Terminé": { dot: "bg-slate-400", classes: "text-slate-400 bg-white/5 border-white/10" }
};

/**
 * Badge "Prévu / En Cours / Terminé", calculé par EventGenerator selon la présence
 * et le dépassement (ou non) d'une date de fin.
 */
export function renderStatusBadge(status) {
    const style = STATUS_STYLES[status];
    if (!style) return '';
    return `<span class="inline-flex items-center gap-1 text-xxs font-bold px-2 py-0.5 rounded-md border ${style.classes}"><span class="w-1.5 h-1.5 rounded-full ${style.dot} shrink-0" aria-hidden="true"></span>${escapeHtml(status)}</span>`;
}

/**
 * @episode/@diffusion explicite > texte de la ligne datée ("DD/MM/YYYY: ...") > numéro
 * auto-généré. Fonctionne pour tous les types (série ou non) : dès qu'une info
 * d'épisode existe, elle s'affiche. Partagé par toutes les vues (tuiles, recherche,
 * modale) pour n'avoir qu'un seul endroit où cette priorité est définie.
 * @param {Object} e
 * @returns {string}
 */
export function getEpisodeLabel(e) {
    return e.meta?.episode || e.meta?.diffusion || e.sub || e.episode || "";
}

// Racine du dépôt (dossier contenant assets/), calculée depuis l'URL de CE module : une carte
// affichée depuis une page en sous-dossier (ex: widget/) doit résoudre l'icône vers assets/ à
// la racine, pas vers un assets/ relatif à sa propre page (voir même idiom dans utils/Html.js).
const REPO_ROOT_URL = new URL('../..', import.meta.url).href;

/** Chemin de l'icône de catégorie (assets/img/badges/), avec repli sur l'icône générique "Hors Prog". */
export function getIconSrc(e) {
    const fileName = e.img || 'hors-prog.png';
    return new URL(`assets/img/badges/${fileName}`, REPO_ROOT_URL).href;
}

/**
 * Heure de fin d'un événement ponctuel qui chevauche minuit (ex: 23h30 → 01h10 le
 * lendemain). FullCalendar ne scinde pas toujours ce genre de bandeau court en deux
 * segments visuels selon la vue ; on le rend donc explicite directement sur la carte,
 * quelle que soit la vue, plutôt que de dépendre de ce découpage.
 * @param {Object} e
 * @returns {string} " → 01:10 (+1j)" ou "" si non applicable
 */
export function getOvernightSuffix(e) {
    if (!e.isMultiDay || e.allDay || !e.end || !e.end.includes('T')) return "";
    const endHeure = e.end.split('T')[1].slice(0, 5);
    return ` → ${endHeure} (+1j)`;
}

/**
 * Un "En Cours" est-il vraiment en train de se dérouler MAINTENANT, ou juste "pas confirmé
 * terminé" (voir CONFIG.LIVE_GRACE_HOURS) ? Partagé par la pastille animée et le bandeau
 * "Prochain événement" (main.js) pour qu'un même événement ne soit jamais annoncé "en direct"
 * dans l'un et pas dans l'autre.
 * @param {Object} e
 * @returns {boolean}
 */
export function isGenuinelyLive(e) {
    if (e.progressStatus !== "En Cours") return false;
    // Démarrée par un organisateur (bouton « La séance commence », voir LiveSession.js) : en direct
    // tant qu'elle n'est pas terminée, même si elle commence en avance ou déborde.
    if (e.isLive) return true;
    if (e.end && !e.endIsEstimate) return true;
    return (new Date() - new Date(e.start)) <= CONFIG.LIVE_GRACE_HOURS * 3600000;
}

/**
 * Pourcentage écoulé d'un événement "En Cours" dont la fin est connue et fiable (V2.2) - null
 * si non applicable (pas en direct, annulé, pas de fin connue, ou fin seulement estimée : voir
 * isGenuinelyLive, mêmes critères de confiance que la pastille/le bandeau "Prochain événement").
 * @param {Object} e
 * @returns {number|null} 0-100, ou null
 */
export function liveProgressPercent(e) {
    if (!isGenuinelyLive(e) || e.isCanceled || !e.end || e.endIsEstimate) return null;
    const start = new Date(e.start).getTime();
    const end = new Date(e.end).getTime();
    if (!(end > start)) return null;
    return Math.max(0, Math.min(100, ((Date.now() - start) / (end - start)) * 100));
}

/** Fine barre de progression en bas de carte pour un "En Cours" dont la fin est fiable (V2.2). */
function renderLiveProgressBar(e) {
    const pct = liveProgressPercent(e);
    if (pct === null) return '';
    return `<div class="absolute bottom-0 left-0 right-0 h-[3px] bg-black/40" aria-hidden="true"><div class="h-full bg-emerald-400" style="width:${pct.toFixed(1)}%"></div></div>`;
}

/** Petite pastille animée pour les événements "En Cours", en plus du badge de statut texte. */
function renderLiveDot(e) {
    if (!isGenuinelyLive(e) || e.isCanceled) return '';
    return `
        <span class="relative flex h-2 w-2 shrink-0" aria-hidden="true">
            <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
            <span class="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
        </span>
    `;
}

/** Badge "Nouveau" pour un événement ajouté au tableur depuis la dernière visite (voir main.js). */
function renderNewBadge(e) {
    if (!e.isNew) return '';
    return `<span class="inline-flex items-center gap-1 text-xxs font-bold text-amber-300 bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20">${Icons.badgePlus('w-3 h-3 shrink-0')}Nouveau</span>`;
}

/** Badge "Rappel activé" si ce titre (série entière) est suivi, voir ReminderService/ModalView. */
function renderReminderBadge(e) {
    if (!ReminderService.isSet(e.title)) return '';
    return `<span class="inline-flex items-center gap-1 text-xxs font-bold text-indigo-300 bg-indigo-500/10 px-1.5 py-0.5 rounded border border-indigo-500/20">${Icons.bell('w-3 h-3 shrink-0')}Rappel activé</span>`;
}

/**
 * Petit indicateur "cet événement a des Highlights" (V2.6.1, voir HighlightsView.js) sur les
 * tuiles/cartes elles-mêmes, pas seulement dans la modale une fois ouverte - pour que la
 * présence de clips/shorts/captures se découvre en survolant le calendrier/la recherche/la
 * frise, sans avoir à ouvrir chaque événement "au cas où". Volontairement juste un badge (pas
 * les vignettes elles-mêmes, trop lourd pour une tuile) : le détail reste dans la modale.
 * S'il y en a PLUSIEURS (V2.8), un effet de pile (ombres portées décalées, façon cartes
 * empilées) + le nombre distinguent d'un coup d'œil "un seul clip" de "toute une compilation",
 * avant même d'ouvrir la modale pour le découvrir.
 */
function renderHighlightBadge(e) {
    const { clipItems, screenUrls } = getHighlightItems(e);
    const count = clipItems.length + screenUrls.length;
    if (count === 0) return '';
    const stackClass = count > 1 ? 'shadow-[2px_2px_0_0_rgba(244,63,94,0.35),4px_4px_0_0_rgba(244,63,94,0.18)]' : '';
    const label = count > 1 ? `${count} Highlights disponibles` : 'Highlight disponible';
    return `<span class="inline-flex items-center gap-1 text-xxs font-bold text-rose-300 bg-rose-500/10 px-1.5 py-0.5 rounded border border-rose-500/20 ${stackClass}" title="${label}">${Icons.sparkles('w-3 h-3 shrink-0')}Highlights${count > 1 ? ` ×${count}` : ''}</span>`;
}

/**
 * Étiquette "Rediffusion" (V2.10) - événement tagué #redif dans ses Notes, même principe que
 * renderHighlightBadge juste au-dessus (#highlight) : un simple indicateur visuel directement sur
 * la tuile/carte, pour repérer une rediffusion en un coup d'œil sans avoir à ouvrir la modale.
 * Tag dédié plutôt que déduit d'un lien YouTube dans les Notes (voir ModalView._renderNotesVideo) :
 * un lien YouTube n'est pas toujours une rediffusion (bande-annonce, référence...), alors qu'un
 * tag posé à la main par l'organisateur est sans ambiguïté.
 */
function renderRedifBadge(e) {
    if (!(e.tags || []).includes('redif')) return '';
    return `<span class="inline-flex items-center gap-1 text-xxs font-bold text-cyan-300 bg-cyan-500/10 px-1.5 py-0.5 rounded border border-cyan-500/20" title="Rediffusion">${Icons.repeat('w-3 h-3 shrink-0')}Rediffusion</span>`;
}

/**
 * Attributs `data-umami-event*` (tracking analytics Umami, voir docs.umami.is/docs/track-events)
 * posés sur la tuile d'un événement, quelle que soit la vue qui l'affiche - Umami écoute les
 * clics globalement via cet attribut, aucun écouteur JS dédié n'est nécessaire ici. `view`
 * identifie l'endroit d'où vient le clic (calendrier, sidebar, recherche...) pour distinguer les
 * vues dans les statistiques Umami sans dupliquer la logique de tracking à chaque appelant.
 * @param {Object} e
 * @param {string} [view]
 */
export function umamiCardAttrs(e, view = '') {
    return `data-umami-event="planning-item-click" data-umami-event-view="${escapeHtml(view)}" data-umami-event-title="${escapeHtml(e.title || '')}" data-umami-event-type="${escapeHtml(e.type || '')}" data-umami-event-status="${escapeHtml(e.progressStatus || '')}"`;
}

/**
 * Gabarit compact (QOL #17, densité d'affichage) : 2 lignes plutôt que la carte complète
 * multi-blocs - pour voir davantage de sessions à l'écran sans défiler, sans pour autant tronquer
 * l'essentiel. Ligne 1 (identité + timing, ce qu'on scanne en premier) : Icône / Titre / Heure.
 * Ligne 2 (le reste, contexte secondaire) : Type, Statut, Épisode, date. Basculé automatiquement
 * par renderEventCard selon html.density-compact (voir setupDensityToggle dans main.js). Tailles
 * de police/badges volontairement identiques au gabarit confortable habituel.
 */
function renderCompactRow(e, readableDate, view) {
    const title = escapeHtml(e.title);
    const type = escapeHtml(e.type || 'Événement');
    const detailsEpisode = escapeHtml(getEpisodeLabel(e));
    const iconSrc = getIconSrc(e);

    const liveBorderCompact = isGenuinelyLive(e) && !e.isCanceled ? 'live-glow-border' : '';
    return `
        <!-- Annulé (V2.10) : barré réservé au SEUL titre (pas toute la carte) + opacité moins
             agressive (60% au lieu de 30%) - avant, badges de type/statut/tags devenaient
             quasi illisibles (30% d'opacité sur une pastille déjà semi-transparente), au lieu
             de rester scannables sur une carte qu'on comprend juste comme "désactivée". -->
        <!-- Fond très légèrement teinté par catégorie (V2.10, background-image plutôt que
             background pour composer avec la couleur de fond déjà posée par .glass-card) - avant,
             seule une fine bordure gauche signalait la couleur ; un repérage visuel par catégorie
             dans une longue liste/grille devient plus rapide avec toute la carte teintée, même
             discrètement. -->
        <div class="glass-card relative flex items-start gap-2 w-full text-left px-2.5 py-1.5 my-0.5 rounded-lg overflow-hidden ${e.isCanceled ? 'opacity-60' : ''} ${liveBorderCompact}" style="border-left: 3px solid ${e.col}; background-image: linear-gradient(135deg, ${e.col}14, transparent 65%);" ${umamiCardAttrs(e, view)}>
            <img src="${iconSrc}" alt="" class="w-6 ${ICON_ASPECT_CLASS} rounded object-cover shrink-0 mt-0.5" onerror="this.style.display='none'">
            <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 min-w-0 whitespace-nowrap">
                    ${renderLiveDot(e)}
                    <span class="text-sm font-bold text-slate-100 truncate flex-1 min-w-0 ${e.isCanceled ? 'line-through' : ''}" title="${title}">${title}</span>
                    ${e.heure ? `<span class="inline-flex items-center gap-1 text-xxs font-extrabold text-indigo-400 shrink-0">${Icons.clock('w-3 h-3 shrink-0')}${e.heure}${escapeHtml(getOvernightSuffix(e))}</span>` : ''}
                </div>
                <div class="flex items-center gap-1.5 mt-0.5 min-w-0 flex-wrap">
                    <span class="text-2xs font-bold shrink-0 px-1.5 py-0.5 rounded border" style="color:${e.col}; background:linear-gradient(135deg, ${e.col}26, ${e.col}0d); border-color:${e.col}40;" title="${type}">${type}</span>
                    ${renderStatusBadge(e.progressStatus)}
                    ${renderHighlightBadge(e)}
                    ${renderRedifBadge(e)}
                    ${detailsEpisode ? `<span class="inline-flex items-center gap-1 text-xxs font-medium text-amber-400 bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20 truncate">${Icons.tv('w-3 h-3 shrink-0')}${detailsEpisode}</span>` : ''}
                    ${readableDate ? `<span class="text-xxs font-black text-indigo-400 bg-indigo-500/10 px-1.5 py-0.5 rounded border border-indigo-500/20 shrink-0">${readableDate}</span>` : ''}
                </div>
            </div>
            ${renderLiveProgressBar(e)}
        </div>
    `;
}

export function renderEventCard(e, readableDate = null, view = '') {
    if (typeof document !== 'undefined' && document.documentElement.classList.contains('density-compact')) {
        return renderCompactRow(e, readableDate, view);
    }

    const detailsEpisode = escapeHtml(getEpisodeLabel(e));
    // e.location est toujours renseigné par EventGenerator (avec un lieu par défaut).
    const location = e.location && e.location !== CONFIG.DEFAULT_LOCATION ? escapeHtml(e.location) : "";
    const title = escapeHtml(e.title);
    const type = escapeHtml(e.type || 'Événement');

    const iconSrc = getIconSrc(e);
    // e.image (résolu par EventGenerator : @image de l'événement, sinon celle par défaut
    // du type) : affiche/jaquette du film, de la série ou du jeu, en fond translucide de
    // la tuile (voir GUIDE_METADONNEES.md).
    const posterUrl = resolveEventImage(e);

    const tagsRender = (e.tags && e.tags.length > 0)
        ? `<div class="flex flex-wrap gap-1 mt-1.5">
            ${e.tags.slice(0, 4).map(t => `<span class="text-xxs bg-black/40 text-slate-400 px-1.5 py-0.5 rounded border border-white/5">#${escapeHtml(t)}</span>`).join('')}
           </div>`
        : '';

    const posterLayer = posterUrl
        ? `<div class="absolute inset-0 bg-cover bg-center opacity-25" style="background-image:url('${posterUrl}')"></div>
           <div class="absolute inset-0 bg-gradient-to-t from-black/80 via-black/50 to-black/20"></div>`
        : '';

    const liveBorder = isGenuinelyLive(e) && !e.isCanceled ? 'live-glow-border' : '';
    // `has-poster` (V2.2, thème clair) : le dégradé sombre de posterLayer ci-dessus reste sombre
    // dans les deux thèmes (lisibilité du texte sur une AFFICHE/photo, indépendante du thème de
    // l'appli) - cette classe permet à index.html de restaurer le texte clair par-dessus en thème
    // clair, là où le reste du texte de l'appli passe sombre (voir html[data-theme="light"] .has-poster).
    return `
        <!-- Annulé (V2.10) : voir la même note dans renderCompactRow plus haut - barré réservé au
             titre, opacité de carte moins agressive pour garder les badges scannables. -->
        <!-- Fond teinté par catégorie (V2.10) seulement SANS affiche (voir renderCompactRow pour
             la même idée) - avec une affiche, posterLayer ci-dessous fait déjà le travail visuel,
             superposer une teinte dessous n'apporterait rien et compliquerait son propre dégradé. -->
        <div class="glass-card relative overflow-hidden flex flex-col w-full text-left p-3 my-1 rounded-xl ${e.isCanceled ? 'opacity-60' : ''} ${liveBorder} ${posterUrl ? 'has-poster' : ''}" style="border-left: 3px solid ${e.col};${posterUrl ? '' : ` background-image: linear-gradient(135deg, ${e.col}14, transparent 65%);`}" ${umamiCardAttrs(e, view)}>
            ${posterLayer}
            <div class="relative z-10 flex flex-col">
                <div class="flex items-start justify-between space-x-1.5 w-full">
                    <div class="flex items-start space-x-2 min-w-0">
                        <img src="${iconSrc}" alt="" class="w-9 ${ICON_ASPECT_CLASS} rounded-lg object-cover mt-0.5 shrink-0" onerror="this.style.display='none'">
                        <div class="min-w-0">
                            <div class="flex items-center gap-1.5 min-w-0">
                                ${renderLiveDot(e)}
                                <div class="text-sm font-bold text-slate-100 truncate tracking-tight ${e.isCanceled ? 'line-through' : ''}" title="${title}">${title}</div>
                            </div>
                            <div class="text-xxs font-bold text-slate-400 mt-1 flex flex-wrap items-center gap-1.5">
                                <span class="text-xxs tracking-wide px-1.5 py-0.5 rounded-md border" style="color:${e.col}; background:linear-gradient(135deg, ${e.col}26, ${e.col}0d); border-color:${e.col}40;">${type}</span>
                                ${e.heure ? `<span class="inline-flex items-center gap-1 text-indigo-400 font-extrabold">${Icons.clock('w-3 h-3 shrink-0')}${e.heure}${escapeHtml(getOvernightSuffix(e))}</span>` : ''}
                            </div>
                        </div>
                    </div>
                    ${readableDate ? `<div class="text-xxs font-black text-indigo-400 bg-indigo-500/10 px-1.5 py-0.5 rounded border border-indigo-500/20 shrink-0">${readableDate}</div>` : ''}
                </div>

                <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
                    ${renderStatusBadge(e.progressStatus)}
                    ${renderNewBadge(e)}
                    ${renderReminderBadge(e)}
                    ${renderHighlightBadge(e)}
                    ${renderRedifBadge(e)}
                    ${renderSheetBadges(e)}
                    ${detailsEpisode ? `<span class="inline-flex items-center gap-1 text-xxs font-medium text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/20">${Icons.tv('w-3 h-3 shrink-0')}${detailsEpisode}</span>` : ''}
                    ${location ? `<span class="inline-flex items-center gap-1 text-xxs font-semibold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">${Icons.mapPin('w-3 h-3 shrink-0')}${location}</span>` : ''}
                </div>

                ${tagsRender}
            </div>
            ${renderLiveProgressBar(e)}
        </div>
    `;
}

/**
 * Rendu du/des segment(s) de continuation d'un événement multi-jours (chevauche minuit,
 * ou bandeau Meet Up/Partenaire/Sanctuaire étalé sur plusieurs jours). FullCalendar découpe
 * ces événements en un segment par jour traversé et appelle `eventContent` pour chacun : sans
 * ce rendu dédié, la carte complète (icône, titre, badges) se répéterait telle quelle sur
 * chaque jour, ce qui est à la fois redondant et illisible sur un segment souvent très étroit.
 * @param {Object} e
 * @param {boolean} isLastSegment - Vrai sur le dernier jour couvert (arg.isEnd)
 */
export function renderContinuationChip(e, isLastSegment, view = '') {
    const color = e.col || '#6366f1';
    const title = escapeHtml(e.title);
    const endHeure = e.end && e.end.includes('T') ? e.end.split('T')[1].slice(0, 5) : null;
    const suffix = isLastSegment && endHeure ? ` · jusqu'à ${escapeHtml(endHeure)}` : ' (suite)';
    return `
        <div class="flex items-center gap-1 w-full h-full px-1.5 py-0.5 overflow-hidden rounded-md border-l-2 opacity-80 ${e.isCanceled ? 'line-through' : ''}" style="background: ${color}1a; border-color: ${color};" ${umamiCardAttrs(e, view)}>
            <span class="text-xxs text-white/60 shrink-0">↳</span>
            <span class="text-xxs text-white/70 truncate">${title}${suffix}</span>
        </div>
    `;
}

/**
 * Rendu compact pour les vues à créneaux horaires (semaine/jour) où la carte complète
 * ne tient pas dans une colonne étroite. Affiche l'essentiel : icône, heure, titre, épisode.
 */
export function renderCompactEventChip(e, view = '') {
    const iconSrc = getIconSrc(e);
    const detailsEpisode = escapeHtml(getEpisodeLabel(e));
    const title = escapeHtml(e.title);
    const color = e.col || '#6366f1';

    // FullCalendar neutralise le fond/bordure natifs du .fc-event (voir CSS globale) :
    // on recrée l'accent couleur nous-mêmes sur ce wrapper interne pour distinguer
    // les événements les uns des autres dans une colonne horaire étroite.
    return `
        <div class="flex items-center gap-1.5 w-full h-full px-1.5 py-1 overflow-hidden rounded-md border-l-2 ${e.isCanceled ? 'opacity-40 line-through' : ''}" style="background: ${color}26; border-color: ${color};" ${umamiCardAttrs(e, view)}>
            <img src="${iconSrc}" alt="" class="w-6 ${ICON_ASPECT_CLASS} rounded object-cover shrink-0" onerror="this.style.display='none'">
            <div class="min-w-0 flex-1 leading-tight">
                <div class="flex items-center gap-1 min-w-0">
                    ${renderLiveDot(e)}
                    <div class="text-13 font-bold text-white truncate" title="${title}">${title}</div>
                </div>
                <div class="text-xxs text-white/70 truncate">${e.heure ? e.heure + getOvernightSuffix(e) : ''}${detailsEpisode ? ' · ' + detailsEpisode : ''}</div>
            </div>
        </div>
    `;
}
