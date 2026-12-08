import { CONFIG } from './config.js';
import { CSVParser } from './parsers/CSVParser.js';
import { EventGenerator } from './services/EventGenerator.js';
import { EventRepository } from './repositories/EventRepository.js';
import { CalendarView } from './ui/CalendarView.js';
import { ModalView } from './ui/ModalView.js';
import { renderEventCard, isGenuinelyLive, resolveEventImage } from './ui/EventCardTemplate.js';
import { renderSearchResults } from './ui/SearchResultsView.js';
import { renderTimeline } from './ui/TimelineView.js';
import { renderTodayView } from './ui/TodayView.js';
import { renderYearView } from './ui/YearView.js';
import { createCommunityView } from './ui/CommunityView.js';
import { formatEuros } from './parsers/SheetConventions.js';
import { fetchBirthdays } from './services/BirthdayService.js';
import { fetchCurrentPoll, submitVote, getMyVote } from './services/PollService.js';
import { renderPoll } from './ui/PollView.js';
import { initMeetupMap, updateMeetupMap, groupEventsByCity, cityLabel, getKnownCityKeys } from './ui/MeetupMapView.js';
import { renderAdminView } from './ui/AdminView.js';
import { mountProgBuilder } from './ui/ProgBuilderView.js';
import { mountEventEditor } from './ui/EventEditorView.js';
import { createEditorQuickActions } from './ui/EditorQuickActions.js';
import { mountEditorDashboard } from './ui/EditorDashboardView.js';
import { mountPollsAdmin, mountBirthdaysAdmin, mountMembersAdmin } from './ui/AdminManageViews.js';
import {
    initAuth, getCurrentUser, hasRole, onAuthChange, refreshCurrentUser, isAuthAvailable, startDiscordLogin,
    logoutDiscord, discordDisplayName, discordAvatarUrl, ROLE_LABELS, LOGIN_ERROR_MESSAGES
} from './services/DiscordAuth.js';
import { api, isApiEnabled } from './services/ApiClient.js';
import { StatsService } from './services/StatsService.js';
import { SearchEngine } from './services/SearchEngine.js';
import { IcsExporter } from './services/IcsExporter.js';
import { DiscordExporter } from './services/DiscordExporter.js';
import { renderActivityHeatmap } from './ui/ActivityHeatmap.js';
import { DateUtils } from './utils/DateUtils.js';
import { escapeHtml } from './utils/Html.js';
import { formatMinutes, topN, formatCategoryLabel, formatCountdown, formatDurationLong } from './utils/Format.js';
import { validateRows } from './services/DataValidator.js';
import { ReminderService } from './services/ReminderService.js';
import {
    renderRetrospective, getAvailableYears, getBucketEvents, computeOrganizerFacts, renderBadgeShelf,
    renderCategoryBreakdown, renderTopTags, renderTimeOfDayBreakdown, renderPosterWall,
    renderMostRecurringEvent, renderBookendCards, renderHoverBarChart, WEEKDAY_LABELS, computeYearFacts,
    renderAllYearsHistory
} from './ui/RetrospectiveView.js';
import { computeBadges } from './services/BadgeService.js';
import { applySeasonalTheme, resolveActiveSeason, getManualOverride, setManualOverride, SEASONS } from './services/SeasonalTheme.js';
import { Icons } from './ui/Icons.js';
import { showToast } from './ui/Toast.js';
import { startOnboardingTour } from './ui/OnboardingTour.js';
import { renderAvatarInitials } from './utils/Avatar.js';
import { animateCountUp } from './utils/CountUp.js';
import { renderKioskShowcase } from './ui/KioskView.js';
import { initHighlightLightbox, initInlineYouTubePlayers } from './ui/HighlightsView.js';
import { fetchTmdbInfo, hasFreshCacheEntry, isTmdbEligible, pruneTmdbCache, syncTmdbOverrideSignatures } from './services/TMDBService.js';
import { EmptyIllustrations } from './ui/EmptyState.js';

// Petit état vide compact (V2.10) pour les sections de sidebar (Prochainement/Semaine prochaine/
// Historique) : mêmes illustrations que renderEmptyState (EmptyState.js), mais mise en page plus
// resserrée (py-14 y aurait été disproportionné dans un panneau étroit) - un simple texte gris
// jusque-là, jamais accompagné d'une icône dans ces sections précises.
function compactEmptyState(text) {
    return `
        <div class="text-center py-8 space-y-1.5">
            <div class="flex justify-center text-slate-700" aria-hidden="true">${EmptyIllustrations.calendarEmpty('w-8 h-8')}</div>
            <div class="text-xs text-slate-600">${text}</div>
        </div>
    `;
}

const repo = new EventRepository();
let calendarInstance = null;

let currentCategory = "all";
// Set plutôt qu'une seule valeur (V3.0, "combiner plusieurs tags à la fois") : chaque tag cliqué
// bascule indépendamment son appartenance à l'ensemble actif, ET logique entre eux (un événement
// doit porter TOUS les tags sélectionnés) - le sens le plus utile pour affiner une sélection
// plutôt que l'élargir (voir le filtrage dans updateUIState).
let currentTagFilters = new Set();
let currentTypeFilter = null;
let currentHostFilter = null;
let currentSearchQuery = "";
let currentDateFrom = null;
let currentDateTo = null;
// Traité comme un filtre (V3.0), pas une préférence durable façon Mode Compact/Densité : remis à
// zéro par "✕ Annuler les filtres"/le logo, comme les autres filtres juste au-dessus.
let hideCompleted = false;
let dataAnomalies = [];

// Catégories masquées en permanence (QOL #18) : distinct du filtre "actif" à la fois (currentCategory,
// un seul choix affiché) - un ensemble qui exclut ces catégories de TOUTES les vues jusqu'à
// réactivation explicite, mémorisé d'une visite à l'autre.
const HIDDEN_CATEGORIES_KEY = 'ui:hiddenCategories';
let hiddenCategories = new Set();

// Vues favorites (QOL #1) : jeux de filtres nommés, rappelables en un clic depuis le sélecteur
// dédié de la barre de filtres. Ne mémorise que catégorie/type/tag/organisateur (pas la période,
// pour la même raison que saveFiltersToStorage ne la mémorise pas non plus - voir plus bas).
const SAVED_VIEWS_KEY = 'ui:savedViews';
let savedViews = [];

// La sidebar "Prochainement" et le listing de recherche conservent en mémoire
// les événements affichés pour retrouver l'objet complet lors d'un clic (délégation).
let upcomingEventsCache = [];
let nextWeekEventsCache = [];
let searchResultsCache = [];
let timelineCache = [];
let todayViewCache = [];
// Anniversaires des membres (V2.3), chargés une seule fois depuis un tableur annexe (voir
// BirthdayService.js) - pas rafraîchis à chaque loadData() comme le planning principal, un
// tableur d'anniversaires n'a pas besoin d'être re-téléchargé aussi souvent.
let birthdaysList = [];
// Filtre carte par rayon (V2.4, "15") : null = pas de filtre (toutes les villes reconnues),
// sinon { city, km } lu depuis #map-radius-city/#map-radius-km (voir setupMapRadiusFilter).
let mapRadiusFilter = null;
// Année affichée par la vue Année (V2.4, "5") - indépendante de timelineYear (Frise) : rien
// n'empêche de vouloir garder la Frise sur 2025 en cours de consultation, pendant qu'on
// parcourt l'Année sur une autre période.
let yearViewYear = new Date().getFullYear();
// Vue « Ciné & idées » (V3.4, voir CommunityView.js) et lignes « à planifier » qu'elle affiche.
let unscheduledList = [];
let communityView = null;
// Sens d'affichage et année affichée de la vue Frise, modifiables via leurs propres contrôles
// (voir TimelineView.js data-timeline-order-toggle / data-timeline-year) - indépendants du
// reste des filtres.
// Mémorisés (V3.0) - le commentaire ci-dessous parlait déjà de "cohérence avec la Frise" sans
// que ni l'un ni l'autre ne survive en fait à un rechargement de page ; les deux le font
// maintenant, avec la même petite clé chacun plutôt qu'ajoutés à FILTERS_STORAGE_KEY (ce ne sont
// pas des filtres - l'ordre reste valable quel que soit ce qui est affiché).
let timelineSortOrder = localStorage.getItem('ui:timelineSortOrder') === 'desc' ? 'desc' : 'asc'; // 'asc' | 'desc'
let timelineYear = new Date().getFullYear();
// Sens d'affichage de la vue Recherche (V2.2, QOL - cohérence avec la Frise ci-dessus, qui a déjà
// son propre bouton d'inversion) : jusque-là toujours croissant, sans moyen de le changer.
let searchResultsSortOrder = localStorage.getItem('ui:searchSortOrder') === 'desc' ? 'desc' : 'asc';
// La recherche (isSearching) prime toujours sur ce mode : basculer en Frise/Carte/Aujourd'hui
// n'empêche pas de chercher, ça change juste ce qui s'affiche quand la recherche est vide.
// Sur mobile, la grille du calendrier (Mois) est étroite et peu confortable au doigt : la Frise
// (liste verticale, scroll naturel) est un bien meilleur point d'entrée par défaut - inline plutôt
// que via isMobileWidth() (définie plus bas dans le fichier, pas encore accessible ici vu l'ordre
// d'exécution des `let`/`const` de haut en bas).
let currentViewMode = window.matchMedia('(max-width: 639px)').matches ? 'timeline' : 'calendar'; // 'calendar' | 'timeline' | 'map' | 'today' | 'year' | 'community'
// Dernière vue principale réellement affichée (voir updateUIState) : sert uniquement à savoir
// si la vue affichée à CET appel diffère du précédent, pour ne jouer l'animation .view-fade-in
// (V2.2, voir index.html) que lors d'une vraie bascule de vue, pas à chaque filtre/recherche.
let lastVisiblePaneId = null;
// Dernier ensemble filtré affiché (calendrier ou recherche) : utilisé par l'export .ics
// pour exporter "ce que l'utilisateur voit" plutôt que tout le dépôt.
let lastFilteredEvents = [];
// Événement à ouvrir si l'utilisateur clique sur le bandeau "Prochain événement".
let nextEventForBanner = null;

const FILTERS_STORAGE_KEY = 'ui:activeFilters';
// Nom d'organisateur mémorisé (V3.0, voir btn-my-sessions) pour le filtre rapide "Mes sessions" -
// séparé de FILTERS_STORAGE_KEY : une identité, pas un filtre "actif" remis à zéro à chaque
// "✕ Annuler les filtres"/logo (voir resetFiltersAndSearch, qui ne le touche volontairement pas).
const MY_HOST_NAME_KEY = 'ui:myHostName';
const SEEN_EVENTS_KEY = 'seen:upcomingEventIds';

const CATEGORY_BTN_ACTIVE = "px-3 py-1 rounded-lg bg-indigo-600 text-white font-bold shadow-[0_0_15px_rgba(99,102,241,0.4)]";
const CATEGORY_BTN_INACTIVE = "px-3 py-1 rounded-lg bg-white/5 border border-white/5 text-slate-300 hover:text-white hover:bg-white/10 transition-all";

function setActiveCategoryButton(selectedBtn) {
    // Scopé à button[data-cat] (pas tous les <button>) : le petit bouton 👁 masquer/afficher
    // accolé à chaque catégorie (voir renderCategoryFilterBar) est aussi un <button> mais porte
    // data-hide-cat, pas data-cat - il ne doit pas se faire écraser son style par celui-ci.
    document.querySelectorAll('#filter-categories-container button[data-cat]').forEach(b => {
        b.className = (b === selectedBtn) ? CATEGORY_BTN_ACTIVE : CATEGORY_BTN_INACTIVE;
    });
}

function loadHiddenCategories() {
    try {
        const raw = JSON.parse(localStorage.getItem(HIDDEN_CATEGORIES_KEY) || '[]');
        hiddenCategories = new Set(Array.isArray(raw) ? raw : []);
    } catch {
        hiddenCategories = new Set();
    }
}

function saveHiddenCategories() {
    localStorage.setItem(HIDDEN_CATEGORIES_KEY, JSON.stringify([...hiddenCategories]));
}

function updateHiddenCategoriesBadge() {
    const btn = document.getElementById('btn-hidden-categories');
    if (hiddenCategories.size === 0) {
        btn.classList.add('hidden');
        return;
    }
    // btn passe de `hidden` à visible via classList.remove('hidden') uniquement (pas de classe
    // flex ajoutée en JS) : l'icône reste donc `inline` (alignée à la ligne de base via
    // align-middle) plutôt que dans un wrapper inline-flex, pour ne pas dépendre de l'ordre de
    // génération CSS entre les utilitaires `hidden` et `inline-flex` du CDN Tailwind (JIT).
    btn.innerHTML = `${Icons.eyeOff('inline w-3 h-3 align-middle mr-0.5')}${hiddenCategories.size} masquée${hiddenCategories.size > 1 ? 's' : ''}`;
    btn.classList.remove('hidden');
}

// Catégories générées dynamiquement depuis config.js THEMES[...].cat plutôt qu'une liste
// binaire figée ("watch"/"game") : suit automatiquement la taxonomie définie dans la config.
// Chaque pastille porte aussi un petit bouton 👁/🙈 (QOL #18) pour la masquer durablement de
// TOUTES les vues (pas juste "filtrer dessus" comme le clic sur la pastille elle-même) - utile
// pour des catégories qu'on ne veut simplement plus jamais voir (ex: Gazette), sans avoir à
// re-sélectionner "Tous" puis reperdre ce choix à la prochaine visite.
function renderCategoryFilterBar(events = []) {
    const container = document.getElementById('filter-categories-container');
    const categories = [...new Set(
        Object.entries(CONFIG.THEMES).filter(([name]) => name !== 'default').map(([, theme]) => theme.cat)
    )];
    // Compteurs (V2.2, cohérence avec les chips Tags/Organisateurs qui en affichent déjà) :
    // total du dépôt (pas le sous-ensemble déjà filtré), même base que renderHostFilterBar/
    // updateTagsFilterBar - exclut annulés/prévus, pas de vraies sessions à compter ici.
    const counts = {};
    events.forEach(e => { if (!e.isCanceled && !e.isPlanned) counts[e.category] = (counts[e.category] || 0) + 1; });

    const allBtn = `<button data-cat="all" class="${!currentCategory || currentCategory === 'all' ? CATEGORY_BTN_ACTIVE : CATEGORY_BTN_INACTIVE}">Tous</button>`;
    const catBtns = categories.map(cat => {
        const isHidden = hiddenCategories.has(cat);
        const label = escapeHtml(formatCategoryLabel(cat));
        return `
            <span class="inline-flex items-center gap-0.5 ${isHidden ? 'opacity-40' : ''}">
                <button data-cat="${escapeHtml(cat)}" class="${currentCategory === cat ? CATEGORY_BTN_ACTIVE : CATEGORY_BTN_INACTIVE} ${isHidden ? 'line-through' : ''}">${label} <span class="text-3xs opacity-70 ml-0.5">(${counts[cat] || 0})</span></button>
                <button data-hide-cat="${escapeHtml(cat)}" title="${isHidden ? 'Réafficher' : 'Masquer'} la catégorie ${label}" aria-label="${isHidden ? 'Réafficher' : 'Masquer'} la catégorie ${label}" class="text-slate-500 hover:text-amber-300 px-1 py-1 rounded-md hover:bg-white/5 transition-all">${isHidden ? Icons.eyeOff('w-3 h-3') : Icons.eye('w-3 h-3')}</button>
            </span>`;
    }).join('');

    container.innerHTML = allBtn + catBtns;
    updateHiddenCategoriesBadge();
}

// Top organisateurs (par nombre de sessions réelles) pour le filtre "Organisateurs" (QOL #2) -
// même position/rôle que updateTagsFilterBar (barre horizontale scrollable), pour une cohérence
// visuelle entre les deux. Distinct du clic sur un nom dans la sidebar/modale (qui ouvre le
// PROFIL de l'organisateur) : ici on FILTRE le calendrier sur lui, sans quitter la vue courante.
function renderHostFilterBar(events) {
    const container = document.getElementById('filter-hosts-container');
    const counts = {};
    events.forEach(e => {
        if (e.isCanceled || e.isPlanned) return;
        const host = (e.meta?.host || e.meta?.orga || CONFIG.DEFAULT_HOST).trim();
        counts[host] = (counts[host] || 0) + 1;
    });
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 12);

    if (sorted.length === 0) {
        container.innerHTML = `<span class="text-xxs text-slate-600 italic">Aucun organisateur</span>`;
        return;
    }

    container.innerHTML = sorted.map(([host, count]) => {
        const isSelected = currentHostFilter === host;
        const safeHost = escapeHtml(host);
        return `<button data-host="${safeHost}" class="px-3 py-1 text-xxs rounded-lg border whitespace-nowrap transition-all ${isSelected ? 'bg-indigo-600 text-white font-bold border-indigo-400 shadow-[0_0_10px_rgba(99,102,241,0.4)]' : 'bg-white/5 border-white/5 text-slate-300 hover:text-white hover:bg-white/10'}">${safeHost} <span class="text-3xs opacity-70 ml-0.5">(${count})</span></button>`;
    }).join('');
}

// Le panneau "Statistiques" ne porte que sur l'année en cours (pas tout l'historique) :
// un chiffre plus lisible et cohérent d'une rétrospective annuelle à l'autre. L'historique
// complet reste consultable dans le mode Admin (rétrospectives année par année).
function renderDashboardStats(events) {
    const currentYear = new Date().getFullYear();
    document.getElementById('stats-year-label').textContent = currentYear;
    const yearEvents = events.filter(e => new Date(e.start).getFullYear() === currentYear);

    const stats = StatsService.compute(yearEvents);
    const categoriesContainer = document.getElementById('stat-categories-container');
    const sortedCategories = Object.entries(stats.byCategory).sort((a, b) => b[1].t - a[1].t);

    categoriesContainer.innerHTML = sortedCategories.length === 0
        ? `<span class="col-span-2 text-xxs text-slate-600 italic">Aucune session</span>`
        : sortedCategories.map(([cat, stat]) => `
            <div class="glass-panel p-3 rounded-xl flex flex-col shadow-sm">
                <span class="text-2xs font-bold text-slate-400 truncate">${escapeHtml(formatCategoryLabel(cat))}</span>
                <span class="text-base font-black text-slate-100 mt-0.5">${stat.n}</span>
                <span class="text-xxs text-indigo-400 font-bold mt-0.5 truncate">${formatMinutes(stat.t)}</span>
            </div>
        `).join('');

    // Pas de count-up ici (contrairement aux profils/rétrospective) : renderDashboardStats est
    // rappelé à chaque frappe de recherche/filtre, une animation à chaque lettre tapée serait
    // criarde plutôt qu'agréable - réservé aux "reveals" ponctuels (ouverture d'un profil/overlay).
    document.getElementById('stat-canceled-count').innerText = stats.counters.annulations || 0;

    // Top 3 organisateurs (temps cumulé) de l'année en cours : même donnée que la
    // rétrospective admin (StatsService.byHost), condensée ici pour rester visible sans
    // passer par l'Espace Admin.
    const hostsContainer = document.getElementById('stat-hosts-container');
    const topHosts = topN(stats.byHost, 3);
    hostsContainer.innerHTML = topHosts.length === 0
        ? `<span class="text-xxs text-slate-600 italic">Aucune donnée</span>`
        : topHosts.map(([host, minutes]) => `
            <div class="flex items-center justify-between gap-2 text-xxs cursor-pointer hover:text-white transition-colors" data-host="${escapeHtml(host)}">
                <span class="flex items-center gap-1.5 min-w-0">
                    ${renderAvatarInitials(host, 'w-5 h-5 text-3xs')}
                    <span class="text-slate-300 truncate capitalize">${escapeHtml(host)}</span>
                </span>
                <span class="text-slate-500 font-bold shrink-0">${formatMinutes(minutes)}</span>
            </div>
        `).join('');

    // Participants (« Ft. … ») et caritatif (V3.4) : masqués s'il n'y a rien cette année.
    const topParticipants = topN(stats.byParticipant, 6);
    document.getElementById('stat-participants-panel').classList.toggle('hidden', topParticipants.length === 0);
    document.getElementById('stat-participants-container').innerHTML = topParticipants.map(([name, n]) => `
        <button type="button" data-participant-search="${escapeHtml(name)}" class="text-xxs text-slate-300 capitalize bg-white/5 hover:bg-white/10 border border-white/10 rounded-full px-2 py-0.5" title="${n} séance${n > 1 ? 's' : ''} — voir lesquelles">${escapeHtml(name)} <span class="text-slate-500 font-bold">${n}</span></button>
    `).join('');
    const charityPanel = document.getElementById('stat-charity-panel');
    charityPanel.classList.toggle('hidden', stats.charity.total === 0);
    charityPanel.innerHTML = stats.charity.total === 0 ? '' : `💚 <b class="text-emerald-300">${escapeHtml(formatEuros(stats.charity.total))}</b> récoltés lors des événements caritatifs suivis (${stats.charity.events.length})`;
}

function updateTagsFilterBar(events) {
    const container = document.getElementById('filter-tags-container');
    const tagCounts = {};
    events.forEach(e => {
        if (e.tags) e.tags.forEach(t => { tagCounts[t] = (tagCounts[t] || 0) + 1; });
    });

    const sortedTags = Object.entries(tagCounts).sort((a, b) => b[1] - a[1]).slice(0, 15);

    if (sortedTags.length === 0) {
        container.innerHTML = `<span class="text-xxs text-slate-600 italic">Aucun #tag</span>`;
        return;
    }

    container.innerHTML = sortedTags.map(([tag, count]) => {
        const isSelected = currentTagFilters.has(tag);
        const safeTag = escapeHtml(tag);
        return `<button data-tag="${safeTag}" class="px-3 py-1 text-xxs rounded-lg border whitespace-nowrap transition-all backdrop-blur-md ${isSelected ? 'bg-indigo-600 text-white font-bold border-indigo-400 shadow-[0_0_10px_rgba(99,102,241,0.4)]' : 'bg-white/5 border-white/5 text-slate-300 hover:text-white hover:bg-white/10'}" >#${safeTag} <span class="text-3xs opacity-70 ml-0.5">(${count})</span></button>`;
    }).join('');
}

// Chips "Types" générées dynamiquement à partir de CONFIG.THEMES : offre un filtrage
// fin par type exact (Soirée Série, Meet Up, JDR, ...) en plus des 2 catégories larges.
function renderTypeFilterBar(events = []) {
    const container = document.getElementById('filter-types-container');
    const types = Object.keys(CONFIG.THEMES).filter(name => name !== 'default');
    // Compteurs (V2.2, cohérence avec les chips Tags/Organisateurs) : total du dépôt, même base
    // que renderCategoryFilterBar ci-dessus.
    const counts = {};
    events.forEach(e => { if (!e.isCanceled && !e.isPlanned) counts[e.type] = (counts[e.type] || 0) + 1; });

    const allBtn = `<button data-type="" class="px-2.5 py-1 text-xxs rounded-lg border whitespace-nowrap transition-all ${!currentTypeFilter ? 'bg-indigo-600 text-white font-bold border-indigo-400 shadow-[0_0_10px_rgba(99,102,241,0.4)]' : 'bg-white/5 border-white/5 text-slate-300 hover:text-white hover:bg-white/10'}">Tous les types</button>`;

    // Chaque pastille inactive garde un liseré de la couleur propre à son type (voir
    // EventCardTemplate/CalendarView, qui utilisent la même teinte) : un repère visuel pour
    // repérer un type au coup d'œil dans cette liste, sans attendre de le sélectionner.
    const typeBtns = types.map(name => {
        const theme = CONFIG.THEMES[name];
        const isSelected = currentTypeFilter === name;
        const style = isSelected
            ? `background:${theme.col}33; border-color:${theme.col}; color:#fff;`
            : `border-left: 3px solid ${theme.col}99;`;
        return `<button data-type="${name}" class="px-2.5 py-1 text-xxs rounded-lg border whitespace-nowrap transition-all ${isSelected ? 'font-bold' : 'bg-white/5 border-white/5 text-slate-300 hover:text-white hover:bg-white/10'}" style="${style}">${name} <span class="text-3xs opacity-70 ml-0.5">(${counts[name] || 0})</span></button>`;
    }).join('');

    container.innerHTML = allBtn + typeBtns;
}

// Regroupe la sidebar "Prochainement" par horizon temporel plutôt qu'une liste plate :
// plus rapide à scanner pour repérer ce qui se passe aujourd'hui/demain d'un coup d'œil.
function renderUpcomingSidebar(events) {
    const container = document.getElementById('upcoming-list');
    const countLabel = document.getElementById('upcoming-count');
    // toLocalDateStr (pas toISOString) : sinon "aujourd'hui" est décalé d'un jour en arrière
    // pour un fuseau positif (France), et les événements d'hier apparaissaient encore sous
    // "Aujourd'hui" dans la sidebar.
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStr = DateUtils.toLocalDateStr(today);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = DateUtils.toLocalDateStr(tomorrow);
    const weekLimit = new Date(today);
    weekLimit.setDate(weekLimit.getDate() + 7);
    const weekLimitStr = DateUtils.toLocalDateStr(weekLimit);

    const upcoming = events
        .filter(e => e.start.split('T')[0] >= todayStr && !e.isCanceled)
        .sort((a, b) => a.start.localeCompare(b.start))
        .slice(0, 20);

    upcomingEventsCache = upcoming;
    countLabel.innerText = upcoming.length;
    if (upcoming.length === 0) {
        container.innerHTML = compactEmptyState('Aucun événement à venir');
        return;
    }

    const groups = { "Aujourd'hui": [], "Demain": [], "Cette semaine": [], "Plus tard": [] };
    upcoming.forEach((e, idx) => {
        const dayStr = e.start.split('T')[0];
        const item = { e, idx };
        if (dayStr === todayStr) groups["Aujourd'hui"].push(item);
        else if (dayStr === tomorrowStr) groups["Demain"].push(item);
        else if (dayStr < weekLimitStr) groups["Cette semaine"].push(item);
        else groups["Plus tard"].push(item);
    });

    container.innerHTML = Object.entries(groups)
        .filter(([, items]) => items.length > 0)
        .map(([label, items]) => `
            <div class="text-2xs font-bold uppercase tracking-wider text-slate-500 px-0.5 pt-1 first:pt-0">${label}</div>
            ${items.map(({ e, idx }) => {
                const dateObj = new Date(e.start);
                const readableDate = dateObj.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
                return `<div class="cursor-pointer" data-idx="${idx}">${renderEventCard(e, readableDate, 'upcoming-sidebar')}</div>`;
            }).join('')}
        `).join('');
}

// Widget "Semaine prochaine" (V2.3, "16") : distinct de "Prochainement" ci-dessus (qui mélange
// aujourd'hui/demain/cette semaine/plus tard sur les 20 prochains événements) - ici uniquement
// la fenêtre ISO lundi->dimanche qui suit la semaine EN COURS, pour se projeter sur "la semaine
// prochaine" au sens calendaire strict plutôt que sur un simple "7 prochains jours" glissant.
function renderNextWeekSidebar(events) {
    const container = document.getElementById('nextweek-list');
    const countLabel = document.getElementById('nextweek-count');

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    // Lundi de la semaine en cours (firstDay=1, cohérent avec FullCalendar, voir CalendarView.js).
    const currentMonday = new Date(today);
    currentMonday.setDate(currentMonday.getDate() - ((currentMonday.getDay() + 6) % 7));
    const nextMonday = new Date(currentMonday);
    nextMonday.setDate(nextMonday.getDate() + 7);
    const nextSunday = new Date(nextMonday);
    nextSunday.setDate(nextSunday.getDate() + 6);
    const nextMondayStr = DateUtils.toLocalDateStr(nextMonday);
    const nextSundayStr = DateUtils.toLocalDateStr(nextSunday);

    const nextWeek = events
        .filter(e => { const d = e.start.split('T')[0]; return d >= nextMondayStr && d <= nextSundayStr && !e.isCanceled; })
        .sort((a, b) => a.start.localeCompare(b.start));

    nextWeekEventsCache = nextWeek;
    countLabel.innerText = nextWeek.length;
    if (nextWeek.length === 0) {
        container.innerHTML = compactEmptyState('Rien de prévu la semaine prochaine');
        return;
    }

    container.innerHTML = nextWeek.map((e, idx) => {
        const dateObj = new Date(e.start);
        const readableDate = dateObj.toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: '2-digit' });
        return `<div class="cursor-pointer" data-idx="${idx}">${renderEventCard(e, readableDate, 'nextweek-sidebar')}</div>`;
    }).join('');
}

function saveFiltersToStorage() {
    localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify({
        category: currentCategory,
        type: currentTypeFilter,
        tags: [...currentTagFilters],
        host: currentHostFilter,
        hideCompleted
    }));
}

// Restaure les filtres actifs de la dernière visite, pour ne pas perdre son contexte
// de navigation à chaque rechargement de page.
function restoreFiltersFromStorage() {
    try {
        const raw = localStorage.getItem(FILTERS_STORAGE_KEY);
        if (!raw) return;
        const saved = JSON.parse(raw);
        if (saved.category) currentCategory = saved.category;
        if (saved.type) currentTypeFilter = saved.type;
        // `tags` (tableau, V3.0) prime sur l'ancien `tag` (chaîne unique) - rétrocompatible avec
        // un localStorage rempli par une version antérieure du site.
        if (Array.isArray(saved.tags)) currentTagFilters = new Set(saved.tags);
        else if (saved.tag) currentTagFilters = new Set([saved.tag]);
        if (saved.host) currentHostFilter = saved.host;
        if (saved.hideCompleted) {
            hideCompleted = true;
            document.getElementById('btn-toggle-hide-completed')?.setAttribute('aria-checked', 'true');
        }
    } catch {
        // Valeur corrompue : on ignore silencieusement et repart sur les filtres par défaut.
    }
}

// Lien partageable encodant tous les filtres actifs (V2.3, "8") : contrairement aux vues
// favorites (catégorie/type/tag/organisateur seulement, voir setupSavedViews), inclut aussi la
// recherche et la période puisqu'un lien partagé décrit un instant précis, pas une combinaison
// réutilisable dans le temps. "fhost" (et pas "host", déjà pris par openOrganizerProfileFromUrl
// qui OUVRE le profil d'un organisateur plutôt que de filtrer dessus) évite toute collision.
const FILTER_URL_PARAMS = { cat: 'category', type: 'type', tag: 'tag', fhost: 'host', q: 'search', from: 'dateFrom', to: 'dateTo' };

function applyFiltersFromUrl() {
    const params = new URLSearchParams(window.location.search);
    if (![...Object.keys(FILTER_URL_PARAMS)].some(p => params.has(p))) return;

    if (params.has('cat')) currentCategory = params.get('cat');
    if (params.has('type')) currentTypeFilter = params.get('type');
    // `tag` reste le même nom de paramètre (V3.0, pas de rupture des anciens liens déjà partagés)
    // mais accepte maintenant une liste séparée par des virgules - un seul tag ("tag=jeux")
    // continue de fonctionner tel quel (liste à un seul élément une fois découpée).
    if (params.has('tag')) currentTagFilters = new Set(params.get('tag').split(',').filter(Boolean));
    if (params.has('fhost')) currentHostFilter = params.get('fhost');
    if (params.has('from')) currentDateFrom = params.get('from');
    if (params.has('to')) currentDateTo = params.get('to');

    if (params.has('q')) {
        currentSearchQuery = params.get('q');
        const searchInput = document.getElementById('recherche');
        searchInput.value = currentSearchQuery;
        document.getElementById('btn-clear-search').classList.toggle('hidden', !currentSearchQuery);
        document.getElementById('search-icon').classList.toggle('hidden', !!currentSearchQuery);
    }
    if (currentDateFrom) document.getElementById('filter-date-from').value = currentDateFrom;
    if (currentDateTo) document.getElementById('filter-date-to').value = currentDateTo;
    document.getElementById('btn-clear-date-range').classList.toggle('hidden', !currentDateFrom && !currentDateTo);

    saveFiltersToStorage();
}

// Construit l'URL partageable reflétant les filtres actuellement actifs (voir FILTER_URL_PARAMS
// ci-dessus pour la correspondance param -> variable). Repart d'une URL "propre" (sans anciens
// paramètres de filtre déjà présents) pour ne jamais empiler d'anciennes valeurs obsolètes.
function buildFiltersShareUrl() {
    const url = new URL(window.location.href);
    Object.keys(FILTER_URL_PARAMS).forEach(p => url.searchParams.delete(p));
    if (currentCategory && currentCategory !== 'all') url.searchParams.set('cat', currentCategory);
    if (currentTypeFilter) url.searchParams.set('type', currentTypeFilter);
    if (currentTagFilters.size > 0) url.searchParams.set('tag', [...currentTagFilters].join(','));
    if (currentHostFilter) url.searchParams.set('fhost', currentHostFilter);
    if (currentSearchQuery) url.searchParams.set('q', currentSearchQuery);
    if (currentDateFrom) url.searchParams.set('from', currentDateFrom);
    if (currentDateTo) url.searchParams.set('to', currentDateTo);
    return url;
}

function loadSavedViews() {
    try {
        const raw = JSON.parse(localStorage.getItem(SAVED_VIEWS_KEY) || '[]');
        savedViews = Array.isArray(raw) ? raw : [];
    } catch {
        savedViews = [];
    }
}

function persistSavedViews() {
    localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify(savedViews));
}

function renderSavedViewsSelect() {
    const select = document.getElementById('saved-views-select');
    const current = select.value;
    select.innerHTML = `<option value="">— Aucune —</option>` +
        savedViews.map((v, idx) => `<option value="${idx}">${escapeHtml(v.name)}</option>`).join('');
    // Conserve la sélection si elle existe toujours après un ré-rendu (ex: après suppression
    // d'une AUTRE vue, qui décale les index des suivantes dans la liste).
    if ([...select.options].some(o => o.value === current)) select.value = current;
}

// Vue favorite (QOL #1) : jeu de filtres (catégorie/type/tag/organisateur, PAS la période -
// même raison que setupDateRangeFilter ci-dessous) nommé et rappelable en un clic, sans avoir à
// recliquer chaque pastille individuellement à chaque visite pour retrouver une combinaison
// utilisée régulièrement (ex: "mes soirées jeux du mardi").
function setupSavedViews() {
    const select = document.getElementById('saved-views-select');
    const deleteBtn = document.getElementById('btn-delete-view');

    document.getElementById('btn-save-view').addEventListener('click', () => {
        const name = window.prompt("Nom de cette vue favorite (ex: \"Soirées jeux\") :");
        if (!name || !name.trim()) return;
        savedViews.push({
            name: name.trim(),
            category: currentCategory,
            type: currentTypeFilter,
            tags: [...currentTagFilters],
            host: currentHostFilter
        });
        persistSavedViews();
        renderSavedViewsSelect();
        select.value = String(savedViews.length - 1);
        deleteBtn.classList.remove('hidden');
        showToast(`Vue « ${escapeHtml(name.trim())} » enregistrée !`, { icon: Icons.star('w-3.5 h-3.5 shrink-0 text-indigo-300') });
    });

    select.addEventListener('change', () => {
        deleteBtn.classList.toggle('hidden', select.value === "");
        if (select.value === "") return;
        const view = savedViews[Number(select.value)];
        if (!view) return;
        currentCategory = view.category || 'all';
        currentTypeFilter = view.type || null;
        // Rétrocompatible avec une vue enregistrée par une version antérieure (un seul `tag`).
        currentTagFilters = new Set(Array.isArray(view.tags) ? view.tags : (view.tag ? [view.tag] : []));
        currentHostFilter = view.host || null;
        setActiveCategoryButton(document.querySelector(`#filter-categories-container button[data-cat="${currentCategory === 'all' ? 'all' : CSS.escape(currentCategory)}"]`) || document.querySelector('#filter-categories-container button[data-cat="all"]'));
        renderTypeFilterBar(repo.getAll());
        updateTagsFilterBar(repo.getAll());
        renderHostFilterBar(repo.getAll());
        saveFiltersToStorage();
        updateUIState();
    });

    deleteBtn.addEventListener('click', () => {
        if (select.value === "") return;
        const idx = Number(select.value);
        const view = savedViews[idx];
        if (!view || !window.confirm(`Supprimer la vue favorite "${view.name}" ?`)) return;
        savedViews.splice(idx, 1);
        persistSavedViews();
        renderSavedViewsSelect();
        deleteBtn.classList.add('hidden');
    });

    // Lien partageable (V2.3, "8") - voir buildFiltersShareUrl/applyFiltersFromUrl. Même geste
    // copier/coller que les autres liens directs de l'app (organisateur, lieu, événement).
    document.getElementById('btn-share-filters').addEventListener('click', async () => {
        const url = buildFiltersShareUrl();
        try {
            await navigator.clipboard.writeText(url.href);
            showToast('Lien de la vue filtrée copié !', { icon: Icons.link('w-3.5 h-3.5 shrink-0 text-indigo-300') });
        } catch {
            window.prompt("Copiez ce lien :", url.href);
        }
    });
}

// Mini-calendrier (QOL #16) : intégré en permanence en haut de la sidebar Statistiques (V2.2,
// remplace l'ancien popover ouvert depuis "Aller à une date..." dans la sidebar Filtres) - un
// coup d'oeil suffit pour voir le mois entier ET sauter directement à une date précise, plus
// rapide que d'enchaîner les boutons prev/next de FullCalendar quand la cible est éloignée (ex:
// dans 3 mois). Pure navigation (comme prev/next), ne touche à aucun filtre - juste la date
// affichée par le calendrier.
let miniCalendarDate = new Date();

/**
 * Pour un mois donné : quels jours ont au moins un événement (pastille), et pour lesquels
 * peut-on afficher en fond la vignette d'un de ses événements (@image de l'événement, ou celle
 * par défaut du type - voir sanitizeUrl/getIconSrc) ? Calculé sur les événements FILTRÉS passés
 * par l'appelant (V2.4 - avant ce correctif, toujours TOUT le dépôt quels que soient les
 * filtres actifs ailleurs dans l'appli, sur le principe d'une "photo fidèle du programme réel" -
 * retour utilisateur explicite : une recherche/un filtre doit aussi se voir reflété ici, ex.
 * retirer la pastille d'un jour qui n'a rien de pertinent pour la recherche en cours).
 * @param {number} year
 * @param {number} month - 0-11
 * @param {Array<Object>} events - Déjà filtrés par l'appelant
 * @returns {{ hasEvent: Set<number>, images: Map<number, string> }}
 */
function computeMiniCalendarDayInfo(year, month, events) {
    const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}`;
    const hasEvent = new Set();
    const images = new Map();
    events
        .filter(e => !e.isCanceled && e.start.startsWith(monthPrefix))
        .sort((a, b) => a.start.localeCompare(b.start))
        .forEach(e => {
            const day = parseInt(e.start.split('T')[0].split('-')[2], 10);
            hasEvent.add(day);
            if (!images.has(day)) {
                const url = resolveEventImage(e);
                if (url) images.set(day, url);
            }
        });
    return { hasEvent, images };
}

/** Une case-jour : vignette (fond assombri en dégradé pour garder le numéro lisible) si un
 * événement de ce jour en a une, sinon une simple pastille s'il y a au moins un événement. */
function renderMiniCalendarDay(dateStr, day, isToday, imageUrl, hasEvent) {
    const bgAttr = imageUrl ? ` style="background-image:url('${imageUrl}')"` : '';
    const todayRing = isToday ? 'ring-2 ring-indigo-400 ring-inset' : '';
    const colorClasses = imageUrl
        ? 'text-white hover:brightness-125'
        : (isToday ? 'bg-indigo-500/20 text-indigo-200' : 'text-slate-300 hover:bg-white/10');
    return `
        <button data-minical-date="${dateStr}"${bgAttr} aria-label="${day}" class="relative aspect-square w-full rounded-md text-xxs font-bold transition-all overflow-hidden bg-cover bg-center ${todayRing} ${colorClasses}">
            ${imageUrl ? '<span class="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent" aria-hidden="true"></span>' : ''}
            <span class="relative z-10">${day}</span>
            ${hasEvent && !imageUrl ? '<span class="absolute bottom-0.5 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-indigo-400" aria-hidden="true"></span>' : ''}
        </button>`;
}

function renderMiniCalendar(events = lastFilteredEvents) {
    const container = document.getElementById('sidebar-minical');
    if (!container) return;
    const year = miniCalendarDate.getFullYear();
    const month = miniCalendarDate.getMonth();
    const monthLabel = miniCalendarDate.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });

    const firstOfMonth = new Date(year, month, 1);
    const startOffset = (firstOfMonth.getDay() + 6) % 7; // 0 = Lundi
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const todayStr = DateUtils.toLocalDateStr(new Date());
    const { hasEvent, images } = computeMiniCalendarDayInfo(year, month, events);

    let cells = '';
    for (let i = 0; i < startOffset; i++) cells += `<span></span>`;
    for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        cells += renderMiniCalendarDay(dateStr, d, dateStr === todayStr, images.get(d), hasEvent.has(d));
    }

    container.innerHTML = `
        <div class="rounded-xl border border-white/5 bg-black/20 p-3">
            <div class="flex items-center justify-between mb-2">
                <button id="minical-prev" aria-label="Mois précédent" class="text-slate-400 hover:text-white p-1 rounded hover:bg-white/10 transition-all">${Icons.chevronLeft('w-3.5 h-3.5')}</button>
                <span class="text-xxs font-bold text-slate-200 capitalize">${monthLabel}</span>
                <button id="minical-next" aria-label="Mois suivant" class="text-slate-400 hover:text-white p-1 rounded hover:bg-white/10 transition-all">${Icons.chevronRight('w-3.5 h-3.5')}</button>
            </div>
            <div class="grid grid-cols-7 gap-1 text-center text-3xs font-bold text-slate-500 mb-1.5">
                ${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map(d => `<span>${d}</span>`).join('')}
            </div>
            <div class="grid grid-cols-7 gap-1">${cells}</div>
        </div>
    `;
}

// Bascule vers la vue calendrier à une date donnée + la fait briller (V2.2 : factorisé hors de
// setupMiniCalendar pour être réutilisé par la heatmap d'activité, voir setupActivityHeatmapJump).
function jumpToDate(dateStr) {
    if (currentSearchQuery) {
        currentSearchQuery = "";
        document.getElementById('recherche').value = "";
        document.getElementById('btn-clear-search').classList.add('hidden');
        document.getElementById('search-icon').classList.remove('hidden');
    }
    currentViewMode = 'calendar';
    applyViewButtonStyles();
    updateUIState();
    if (calendarInstance) {
        calendarInstance.gotoDate(dateStr);
        // Laisse FullCalendar terminer son propre re-rendu (gotoDate ne met pas le DOM à
        // jour de façon synchrone) avant de chercher la case à faire briller.
        setTimeout(() => highlightCalendarDate(dateStr), 50);
    }
}

// Glisser-déposer (V3.0, souris uniquement - un geste tactile fiable sur des cases aussi petites
// aurait demandé bien plus de gestion de scroll/tap accidentel, les deux champs Du/Au restent
// l'option tactile) pour définir directement la période du filtre de dates sans passer par les
// deux champs texte. Un simple CLIC (mousedown+mouseup sur la MÊME case, sans mouseover
// intermédiaire vers une autre) garde son comportement existant : sauter à cette date dans le
// calendrier. `isDragging` n'est remis à false que dans le clic qui suit le relâchement (pas dans
// mouseup lui-même), pour que ce clic puisse encore le lire et annuler le saut de date.
function setupMiniCalendar() {
    const container = document.getElementById('sidebar-minical');
    let dragStartDate = null;
    let isDragging = false;

    container.addEventListener('mousedown', (e) => {
        const dateBtn = e.target.closest('button[data-minical-date]');
        if (!dateBtn) return;
        dragStartDate = dateBtn.dataset.minicalDate;
    });

    container.addEventListener('mouseover', (e) => {
        if (!dragStartDate) return;
        const dateBtn = e.target.closest('button[data-minical-date]');
        if (!dateBtn || dateBtn.dataset.minicalDate === dragStartDate) return;
        isDragging = true;
    });

    document.addEventListener('mouseup', (e) => {
        if (!dragStartDate) return;
        if (isDragging) {
            const endBtn = e.target.closest('button[data-minical-date]');
            const endDate = endBtn ? endBtn.dataset.minicalDate : dragStartDate;
            const [from, to] = [dragStartDate, endDate].sort();
            document.getElementById('filter-date-from').value = from;
            document.getElementById('filter-date-to').value = to;
            applyDateRangeFilter();
        }
        dragStartDate = null;
    });

    container.addEventListener('click', (e) => {
        if (isDragging) { isDragging = false; return; }
        // .closest() (pas e.target.id direct) : ces boutons contiennent une icône SVG - un clic
        // sur l'icône fait de e.target un <svg>/<path> sans id, jamais le bouton lui-même.
        if (e.target.closest('#minical-prev')) { miniCalendarDate.setMonth(miniCalendarDate.getMonth() - 1); renderMiniCalendar(); return; }
        if (e.target.closest('#minical-next')) { miniCalendarDate.setMonth(miniCalendarDate.getMonth() + 1); renderMiniCalendar(); return; }
        const dateBtn = e.target.closest('button[data-minical-date]');
        if (!dateBtn) return;
        jumpToDate(dateBtn.dataset.minicalDate);
    });
}

// Cellules de la heatmap d'activité cliquables (V2.2, QOL - cohérence avec le mini-calendrier qui
// permet déjà de sauter à une date) : voir data-heatmap-date posé par ActivityHeatmap.js.
function setupActivityHeatmapJump() {
    document.getElementById('activity-heatmap').addEventListener('click', (e) => {
        const cell = e.target.closest('[data-heatmap-date]');
        if (!cell) return;
        jumpToDate(cell.dataset.heatmapDate);
    });
}

/**
 * Fait "briller" brièvement la case correspondant à `dateStr` dans la vue calendrier actuelle
 * (Mois/Semaine/Jour/Planning), sans ouvrir sa modale - juste un repère visuel confirmant "on est
 * arrivé ici" après un saut depuis le mini-calendrier. `[data-date]` est posé par FullCalendar
 * lui-même sur l'élément pertinent quelle que soit la vue (case du mois, colonne de la semaine/
 * jour, ligne d'en-tête de jour en Planning), donc un seul sélecteur générique suffit.
 * @param {string} dateStr - "YYYY-MM-DD"
 */
function highlightCalendarDate(dateStr) {
    const el = document.querySelector(`#calendar [data-date="${dateStr}"]`);
    if (!el) return;
    el.classList.remove('jump-highlight');
    void el.offsetWidth; // reflow : relance l'animation même si la case venait déjà de briller
    el.classList.add('jump-highlight');
    setTimeout(() => el.classList.remove('jump-highlight'), 1300);
}

// La période (Du/Au) n'est volontairement PAS mémorisée d'une visite à l'autre (contrairement
// aux autres filtres) : une plage de dates a peu de sens rechargée plusieurs jours après, et
// resterait invisible/piégeante pour l'utilisateur qui rouvre l'app. Elle peut en revanche être
// partagée explicitement par lien (voir openTodayViewFromUrl, ?today=1).
// Factorisée hors de setupDateRangeFilter (V3.0) pour être aussi appelable depuis le
// glisser-déposer du mini-calendrier (voir setupMiniCalendar) sans dupliquer cette logique.
function applyDateRangeFilter() {
    const fromInput = document.getElementById('filter-date-from');
    const toInput = document.getElementById('filter-date-to');
    currentDateFrom = fromInput.value || null;
    currentDateTo = toInput.value || null;
    document.getElementById('btn-clear-date-range').classList.toggle('hidden', !currentDateFrom && !currentDateTo);
    updateUIState();
}

function setupDateRangeFilter() {
    const fromInput = document.getElementById('filter-date-from');
    const toInput = document.getElementById('filter-date-to');
    const clearBtn = document.getElementById('btn-clear-date-range');

    fromInput.addEventListener('change', applyDateRangeFilter);
    toInput.addEventListener('change', applyDateRangeFilter);
    clearBtn.addEventListener('click', () => {
        fromInput.value = "";
        toInput.value = "";
        applyDateRangeFilter();
    });
}

// Lien direct "aujourd'hui" (?today=1) : pratique à épingler/partager pour retomber
// directement sur les sessions du jour, sans dépendre de la vue calendrier active.
function openTodayViewFromUrl() {
    if (new URLSearchParams(window.location.search).get('today') !== '1') return;
    const todayStr = DateUtils.toLocalDateStr(new Date());
    currentDateFrom = todayStr;
    currentDateTo = todayStr;
    document.getElementById('filter-date-from').value = todayStr;
    document.getElementById('filter-date-to').value = todayStr;
    document.getElementById('btn-clear-date-range').classList.remove('hidden');
}

// Marque `isNew` sur les événements à venir absents de l'ensemble mémorisé lors de la
// dernière visite (badge "🆕 Nouveau"). Ne mémorise que les événements non terminés,
// pour ne pas faire grossir indéfiniment le localStorage avec tout l'historique passé.
function computeAndMarkNewEvents(allEvents) {
    const upcoming = allEvents.filter(e => e.progressStatus !== "Terminé" && !e.isCanceled);

    let stored = null;
    try {
        const raw = localStorage.getItem(SEEN_EVENTS_KEY);
        stored = raw ? JSON.parse(raw) : null;
    } catch {
        stored = null;
    }

    if (Array.isArray(stored)) {
        const storedSet = new Set(stored);
        upcoming.forEach(e => { if (!storedSet.has(e.id)) e.isNew = true; });
    }

    localStorage.setItem(SEEN_EVENTS_KEY, JSON.stringify(upcoming.map(e => e.id)));
}

// Le prochain événement pertinent : celui actuellement "En Cours" en priorité (le plus
// utile à savoir immédiatement), sinon le prochain "Prévu" le plus proche. Calculé sur
// TOUT le dépôt (pas les filtres actifs) : c'est une info globale, pas liée au filtrage.
function computeNextEvent() {
    const all = repo.getAll().filter(e => !e.isCanceled && !e.isPlanned);
    const live = all.find(isGenuinelyLive);
    if (live) return { event: live, isLive: true };

    const now = new Date();
    const future = all
        .filter(e => e.progressStatus === "Prévu" && new Date(e.start) > now)
        .sort((a, b) => a.start.localeCompare(b.start));
    return future.length > 0 ? { event: future[0], isLive: false } : null;
}

function updateNextEventBanner() {
    const banner = document.getElementById('next-event-banner');
    const icon = document.getElementById('next-event-icon');
    const text = document.getElementById('next-event-text');
    const result = computeNextEvent();

    if (!result) {
        banner.classList.add('hidden');
        banner.classList.remove('flex');
        nextEventForBanner = null;
        return;
    }

    nextEventForBanner = result.event;
    banner.classList.remove('hidden');
    banner.classList.add('flex');

    if (result.isLive) {
        // Même pastille animée que sur les cartes (isGenuinelyLive/renderLiveDot) plutôt qu'un
        // emoji 🔴 statique, pour une cohérence visuelle "live" à travers toute l'app.
        icon.innerHTML = `<span class="relative flex h-2.5 w-2.5" aria-hidden="true"><span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-500 opacity-75"></span><span class="relative inline-flex rounded-full h-2.5 w-2.5 bg-rose-500"></span></span>`;
        text.innerHTML = `<b>En direct :</b> ${escapeHtml(result.event.title)}${result.event.heure ? ' · depuis ' + escapeHtml(result.event.heure) : ''}`;
    } else {
        // Anneau pulsant (V2.10) quand l'événement est imminent (< 1h) - un vrai anneau de
        // progression aurait exigé un point de départ arbitraire (progression depuis quand ?
        // 24h avant ? la fin du précédent ?), jamais clairement défini pour "le prochain
        // événement" en général. Ce pouls, lui, communique "ça approche" sans dépendre d'un tel
        // repère inventé - même idiome que la pastille "en direct" juste au-dessus.
        const minutesUntil = (new Date(result.event.start) - Date.now()) / 60000;
        const imminent = minutesUntil > 0 && minutesUntil <= 60;
        icon.innerHTML = imminent
            ? `<span class="relative flex h-3.5 w-3.5 items-center justify-center" aria-hidden="true"><span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-50"></span><span class="relative">${Icons.clock('w-3.5 h-3.5')}</span></span>`
            : Icons.clock('w-3.5 h-3.5');
        text.innerHTML = `<b>Prochain :</b> ${escapeHtml(result.event.title)} — ${formatCountdown(result.event.start) || 'maintenant'}`;
    }
}

// Reflète currentViewMode sur les boutons Frise/Carte (surbrillance du mode actif) - factorisé
// pour être appelable aussi bien depuis leurs propres clics que depuis goHome() (retour logo).
function applyViewButtonStyles() {
    const timelineBtn = document.getElementById('btn-toggle-timeline');
    const mapBtn = document.getElementById('btn-toggle-map');
    const todayBtn = document.getElementById('btn-goto-today');
    const yearBtn = document.getElementById('btn-toggle-year');
    const communityBtn = document.getElementById('btn-toggle-community');
    [[timelineBtn, 'timeline'], [mapBtn, 'map'], [todayBtn, 'today'], [yearBtn, 'year'], [communityBtn, 'community']].forEach(([btn, mode]) => {
        const active = currentViewMode === mode;
        btn.classList.toggle('bg-indigo-500/10', active);
        btn.classList.toggle('border-indigo-500/20', active);
        btn.classList.toggle('text-indigo-300', active);
    });
    // Affordance "Retour au calendrier" (V2.4) : visible sur les 4 vues qui remplacent le
    // calendrier (Aujourd'hui/Frise/Carte/Année), pas sur la Recherche (déjà son propre
    // "✕ Annuler les filtres" pour en sortir en vidant la recherche).
    document.getElementById('btn-close-secondary-view').classList.toggle('hidden', currentViewMode === 'calendar');
}

// Vue "Aujourd'hui" dédiée (QOL #6, voir TodayView.js) : une page de présentation du programme
// du jour à part entière (même statut que Frise/Carte, currentViewMode='today'), pas juste un
// raccourci de navigation dans le calendrier. Quitte aussi la recherche si elle était active,
// pour que ce soit bien elle qui s'affiche.
function goToTodayView() {
    if (currentSearchQuery) {
        currentSearchQuery = "";
        document.getElementById('recherche').value = "";
        document.getElementById('btn-clear-search').classList.add('hidden');
        document.getElementById('search-icon').classList.remove('hidden');
    }
    currentViewMode = currentViewMode === 'today' ? 'calendar' : 'today';
    applyViewButtonStyles();
    updateUIState();
}

// Densité d'affichage des cartes (QOL #17) : bascule une classe sur <html>, lue par les règles
// CSS `.density-compact` (voir index.html) qui resserrent paddings/tailles de police des cartes
// d'événements - utile pour voir plus de sessions à l'écran sans défiler, au prix du confort de
// lecture. Mémorisé d'une visite à l'autre comme les autres préférences d'affichage (thème...).
const DENSITY_KEY = 'ui:density';
function applyDensity(compact) {
    document.documentElement.classList.toggle('density-compact', compact);
    const btn = document.getElementById('btn-toggle-density');
    btn.title = `Densité d'affichage des cartes : ${compact ? 'compacte' : 'confortable'}`;
    // innerHTML (icône SVG + libellé) réécrit ici à chaque bascule : doit reprendre exactement
    // le même gabarit que le bouton statique dans index.html (icône Icons.sliders), sans quoi
    // le premier clic remplacerait l'icône par du texte brut.
    btn.innerHTML = `${Icons.sliders('w-4 h-4 shrink-0')}<span class="hidden sm:inline">${compact ? 'Compact' : 'Confortable'}</span>`;
}
// Mode "grand texte" (V2.4, "17", voir #btn-toggle-large-text dans l'aide) : purement du CSS
// (zoom, voir index.html), pas besoin de re-rendu comme la densité - le texte grossit "pour de
// vrai" (voir la règle CSS pour pourquoi zoom plutôt que transform:scale sur ce site).
const LARGE_TEXT_KEY = 'ui:largeText';
function applyLargeText(enabled) {
    document.documentElement.classList.toggle('a11y-large-text', enabled);
    const btn = document.getElementById('btn-toggle-large-text');
    btn.setAttribute('aria-pressed', String(enabled));
    btn.querySelector('span').textContent = `🔠 Grand texte : ${enabled ? 'Activé' : 'Désactivé'}`;
}
function setupLargeTextToggle() {
    const enabled = localStorage.getItem(LARGE_TEXT_KEY) === '1';
    applyLargeText(enabled);
    document.getElementById('btn-toggle-large-text').addEventListener('click', () => {
        const nowEnabled = !document.documentElement.classList.contains('a11y-large-text');
        applyLargeText(nowEnabled);
        localStorage.setItem(LARGE_TEXT_KEY, nowEnabled ? '1' : '0');
    });
}

// Mode Performance (V2.6.2, "sacrément lag sans accélération matérielle") : coupe tout
// backdrop-filter (voir la règle CSS .perf-mode * dans index.html) plus les animations
// d'ambiance continues - même mécanique/persistance que le mode "grand texte" ci-dessus.
const PERF_MODE_KEY = 'ui:perfMode';
function applyPerfMode(enabled) {
    document.documentElement.classList.toggle('perf-mode', enabled);
    const btn = document.getElementById('btn-toggle-perf-mode');
    btn.setAttribute('aria-pressed', String(enabled));
    btn.querySelector('span').textContent = `🚀 Mode Performance : ${enabled ? 'Activé' : 'Désactivé'}`;
}
function setupPerfModeToggle() {
    const enabled = localStorage.getItem(PERF_MODE_KEY) === '1';
    applyPerfMode(enabled);
    document.getElementById('btn-toggle-perf-mode').addEventListener('click', () => {
        const nowEnabled = !document.documentElement.classList.contains('perf-mode');
        applyPerfMode(nowEnabled);
        localStorage.setItem(PERF_MODE_KEY, nowEnabled ? '1' : '0');
    });
}

// Filtre carte par rayon (V2.4, "15") : centre choisi parmi les villes reconnues
// (CITY_COORDINATES, voir getKnownCityKeys) + un rayon en km - le sélecteur de rayon ne
// s'affiche qu'une fois une ville centre choisie (masqué sinon, inutile tant qu'aucun centre
// n'est fixé). Purement une préférence de session, pas persistée (repart à "Toutes les villes"
// à chaque rechargement, comme le zoom/pan de la carte elle-même).
function setupMapRadiusFilter() {
    const citySelect = document.getElementById('map-radius-city');
    const kmSelect = document.getElementById('map-radius-km');
    getKnownCityKeys().forEach(city => {
        const opt = document.createElement('option');
        opt.value = city;
        opt.textContent = cityLabel(city);
        citySelect.appendChild(opt);
    });

    const apply = () => {
        mapRadiusFilter = citySelect.value ? { city: citySelect.value, km: Number(kmSelect.value) } : null;
        kmSelect.classList.toggle('hidden', !citySelect.value);
        if (currentViewMode === 'map') updateUIState();
    };
    citySelect.addEventListener('change', apply);
    kmSelect.addEventListener('change', apply);
}

function setupDensityToggle() {
    const compact = localStorage.getItem(DENSITY_KEY) === '1';
    applyDensity(compact);
    document.getElementById('btn-toggle-density').addEventListener('click', () => {
        const nowCompact = !document.documentElement.classList.contains('density-compact');
        applyDensity(nowCompact);
        localStorage.setItem(DENSITY_KEY, nowCompact ? '1' : '0');
        // renderEventCard (EventCardTemplate.js) choisit son gabarit (compact ou confortable) en
        // lisant html.density-compact AU MOMENT du rendu : un changement ne prend effet sur les
        // cartes déjà affichées qu'en les re-rendant, d'où ce rafraîchissement immédiat plutôt
        // que d'attendre le prochain changement de filtre/vue pour voir l'effet.
        updateUIState();
    });
}

// Remet à zéro catégorie/type/tag/recherche/période (mais pas la vue Calendrier/Frise/Carte,
// ni les overlays ouvertes) - factorisé pour être appelé aussi bien par "✕ Annuler les filtres"
// que par le clic sur le logo (retour accueil, voir goHome()).
function resetFiltersAndSearch() {
    currentCategory = "all";
    currentTypeFilter = null;
    currentTagFilters.clear();
    currentHostFilter = null;
    currentSearchQuery = "";
    currentDateFrom = null;
    currentDateTo = null;
    hideCompleted = false;
    document.getElementById('btn-toggle-hide-completed').setAttribute('aria-checked', 'false');
    document.getElementById('recherche').value = "";
    document.getElementById('btn-clear-search').classList.add('hidden');
    document.getElementById('search-icon').classList.remove('hidden');
    document.getElementById('filter-date-from').value = "";
    document.getElementById('filter-date-to').value = "";
    document.getElementById('btn-clear-date-range').classList.add('hidden');
    setActiveCategoryButton(document.querySelector('#filter-categories-container button[data-cat="all"]'));
    renderTypeFilterBar(repo.getAll());
    updateTagsFilterBar(repo.getAll());
    renderHostFilterBar(repo.getAll());
    document.getElementById('saved-views-select').value = "";
    document.getElementById('btn-delete-view').classList.add('hidden');
    saveFiltersToStorage();
}

function updateUIState() {
    let filtered = repo.getAll();

    // Catégories masquées durablement (QOL #18) : exclues de TOUTES les vues, indépendamment du
    // filtre "actif" (currentCategory) - appliqué en premier pour qu'aucun autre filtre ne
    // puisse "repêcher" un événement d'une catégorie qu'on a choisi de ne plus jamais voir.
    if (hiddenCategories.size > 0) {
        filtered = filtered.filter(e => !hiddenCategories.has(e.category));
    }
    // Snapshot pour la vue "Aujourd'hui" (voir plus bas) : `filter` renvoie un nouveau tableau à
    // chaque étape (ne mute jamais `filtered` en place), donc cette référence reste valide même
    // une fois que `filtered` continue de se réduire avec les filtres de navigation ci-dessous -
    // "aujourd'hui" doit rester une photo fidèle de la vraie journée (comme le bandeau "Prochain
    // événement" ou le résumé quotidien), pas dépendante d'une catégorie/tag/organisateur/période
    // actuellement sélectionnés ailleurs.
    const eventsForToday = filtered;
    // Filtre par catégorie dynamique (config.js THEMES[...].cat), pas par type exact.
    if (currentCategory !== "all") {
        filtered = filtered.filter(e => e.category === currentCategory);
    }
    if (currentTypeFilter) {
        filtered = filtered.filter(e => e.type === currentTypeFilter);
    }
    if (currentTagFilters.size > 0) {
        // ET logique (V3.0, "combiner plusieurs tags") : un événement doit porter TOUS les tags
        // actifs, pas au moins un - affiner la sélection, pas l'élargir.
        filtered = filtered.filter(e => e.tags && [...currentTagFilters].every(t => e.tags.includes(t)));
    }
    if (currentHostFilter) {
        filtered = filtered.filter(e => (e.meta?.host || e.meta?.orga || CONFIG.DEFAULT_HOST).trim() === currentHostFilter);
    }
    if (hideCompleted) {
        filtered = filtered.filter(e => e.progressStatus !== 'Terminé');
    }
    if (currentDateFrom) {
        filtered = filtered.filter(e => e.start.split('T')[0] >= currentDateFrom);
    }
    if (currentDateTo) {
        filtered = filtered.filter(e => e.start.split('T')[0] <= currentDateTo);
    }

    const calendarEl = document.getElementById('calendar');
    const searchResultsEl = document.getElementById('search-results');
    const timelineEl = document.getElementById('timeline-view');
    const mapEl = document.getElementById('map-view');
    const todayEl = document.getElementById('today-view');
    const yearEl = document.getElementById('year-view');
    const communityEl = document.getElementById('community-view');
    const isSearching = currentSearchQuery.trim().length > 0;

    // Six vues mutuellement exclusives sur la même sélection filtrée : la recherche prime
    // toujours sur Frise/Carte/Aujourd'hui/Année (voir currentViewMode plus haut), qui priment
    // sur le calendrier.
    calendarEl.classList.add('hidden');
    searchResultsEl.classList.add('hidden');
    timelineEl.classList.add('hidden');
    mapEl.classList.add('hidden');
    todayEl.classList.add('hidden');
    yearEl.classList.add('hidden');
    communityEl.classList.add('hidden');

    if (isSearching) {
        filtered = SearchEngine.search(filtered, { query: currentSearchQuery });
        searchResultsCache = [...filtered].sort((a, b) => searchResultsSortOrder === 'asc' ? a.start.localeCompare(b.start) : b.start.localeCompare(a.start));
        searchResultsEl.classList.remove('hidden');
        renderSearchResults(searchResultsEl, searchResultsCache, searchResultsSortOrder, currentSearchQuery);
    } else if (currentViewMode === 'timeline') {
        // Défile jusqu'au repère "Aujourd'hui" seulement quand la Frise vient de devenir
        // visible (pas à chaque changement de filtre/tri une fois déjà ouverte, sans quoi
        // basculer l'ordre d'affichage arracherait l'utilisateur d'un endroit où il aurait
        // déjà fait défiler manuellement) - y compris au tout premier chargement de l'appli
        // (mobile démarre directement en Frise, voir currentViewMode plus haut).
        // `timelineEl.classList.contains('hidden')` ne marche PAS ici : les 5 vues viennent
        // TOUTES d'être masquées inconditionnellement juste au-dessus (voir le bloc juste avant
        // ce if), donc cette classe vaut toujours "hidden" à ce stade, qu'on vienne vraiment
        // d'ouvrir la Frise ou qu'on soit juste en train de retoucher un filtre en restant
        // dessus. `lastVisiblePaneId` (posé par le tout dernier rendu, pas encore mis à jour à ce
        // point de la fonction) donne la vraie réponse.
        const justOpened = lastVisiblePaneId !== 'timeline-view';
        timelineEl.classList.remove('hidden');
        // getAvailableYears(repo.getAll()) (pas `filtered`) : un filtre ne doit jamais bloquer la
        // navigation prev/next vers une année qui a bel et bien des événements, juste pas dans
        // le filtre courant (voir doc du paramètre allYears dans TimelineView.js).
        timelineCache = renderTimeline(timelineEl, filtered, timelineSortOrder, timelineYear, justOpened, getAvailableYears(repo.getAll()));
    } else if (currentViewMode === 'map') {
        // Cadrage automatique sur les marqueurs (V2.2, QOL) seulement à l'ouverture de la Carte
        // (même logique que justOpened pour la Frise ci-dessus) - pas à chaque filtre/recherche
        // une fois déjà dessus, sous peine de faire sauter le zoom/pan choisi par l'utilisateur.
        const mapJustOpened = lastVisiblePaneId !== 'map-view';
        mapEl.classList.remove('hidden');
        updateMeetupMap(filtered, (ev) => ModalView.open(ev), (cityKey) => openLocationProfile(cityKey), mapJustOpened, mapRadiusFilter);
    } else if (currentViewMode === 'today') {
        todayEl.classList.remove('hidden');
        todayViewCache = renderTodayView(todayEl, eventsForToday, birthdaysList, repo.getAll());
    } else if (currentViewMode === 'year') {
        yearEl.classList.remove('hidden');
        // filtered (pas repo.getAll()) : V2.4, mêmes raisons que renderMiniCalendar plus haut -
        // la vue Année doit refléter les filtres/la recherche actifs, pas rester une photo figée
        // de tout le dépôt.
        renderYearView(yearEl, filtered, yearViewYear);
    } else if (currentViewMode === 'community') {
        communityEl.classList.remove('hidden');
        communityView?.render();
    } else {
        calendarEl.classList.remove('hidden');
        CalendarView.sync(calendarInstance, filtered);
    }

    // Anime seulement une vraie bascule de vue (voir lastVisiblePaneId plus haut), pas ce même
    // appel qui masque/réaffiche systématiquement la vue déjà active à chaque filtre/recherche.
    const activePaneId = isSearching ? 'search-results'
        : currentViewMode === 'timeline' ? 'timeline-view'
        : currentViewMode === 'map' ? 'map-view'
        : currentViewMode === 'today' ? 'today-view'
        : currentViewMode === 'year' ? 'year-view'
        : currentViewMode === 'community' ? 'community-view'
        : 'calendar';
    if (activePaneId !== lastVisiblePaneId) {
        const activePaneEl = document.getElementById(activePaneId);
        activePaneEl.classList.remove('view-fade-in');
        void activePaneEl.offsetWidth; // force un reflow : relance l'animation même si la classe était déjà retirée au repaint précédent
        activePaneEl.classList.add('view-fade-in');
        lastVisiblePaneId = activePaneId;
    }

    renderDashboardStats(filtered);
    renderUpcomingSidebar(filtered);
    renderNextWeekSidebar(filtered);
    // Reflète les filtres actifs (V2.4, voir computeMiniCalendarDayInfo) : `filtered` passé
    // explicitement plutôt que de laisser renderMiniCalendar retomber sur son défaut
    // `lastFilteredEvents`, qui n'est mis à jour qu'à la ligne suivante - lire l'ancienne
    // valeur ici afficherait les pastilles d'un cran de retard sur le tout dernier filtre.
    renderMiniCalendar(filtered);
    lastFilteredEvents = filtered;

    const clearBtn = document.getElementById('btn-clear-filters');
    // currentHostFilter manquait ici : le bouton "Annuler les filtres" restait caché quand seul
    // le filtre Organisateur était actif, alors qu'il narrowait bien la sélection affichée.
    const anyFilterActive = currentCategory !== "all" || currentTypeFilter || currentTagFilters.size > 0
        || currentHostFilter || currentDateFrom || currentDateTo || isSearching || hideCompleted;
    clearBtn.classList.toggle('hidden', !anyFilterActive);
    // Navigation calendrier qui saute les mois/semaines vides (voir CalendarView.js) : seulement
    // pertinente quand un filtre restreint réellement ce qui s'affiche, jamais par défaut.
    CalendarView.setFilterActive(anyFilterActive);
}

/**
 * Fabrique un contrôleur pour un panneau repliable (sidebar, barre de filtres...) :
 * centralise la persistance localStorage et le repli par défaut sur mobile, pour
 * éviter de dupliquer cette logique à chaque nouveau panneau repliable.
 * @param {string} storageKey - Clé localStorage (ex: 'ui:sidebarCollapsed')
 * @param {(collapsed: boolean) => void} applyState - Applique visuellement l'état
 */
function createCollapsiblePanel(storageKey, applyState, forceDefaultCollapsed = false) {
    const setCollapsed = (collapsed) => {
        applyState(collapsed);
        if (collapsed) localStorage.setItem(storageKey, '1');
        else localStorage.removeItem(storageKey);
    };

    // Respecte un choix déjà enregistré ; sinon replié par défaut sur petit écran (mobile, où un
    // panneau écraserait le contenu) et ouvert sinon - sauf `forceDefaultCollapsed` (V2.3,
    // Statistiques) qui impose replié par défaut sur TOUTE taille d'écran tant que rien n'a
    // encore été explicitement enregistré (un dépli explicite reste, lui, mémorisé comme
    // d'habitude puisqu'il retire juste la clé plutôt que d'en écrire une "0").
    const stored = localStorage.getItem(storageKey);
    const collapsedByDefault = stored === '1' || (stored === null && (forceDefaultCollapsed || window.matchMedia('(max-width: 639px)').matches));
    applyState(collapsedByDefault);

    return {
        collapse: () => setCollapsed(true),
        expand: () => setCollapsed(false),
        toggle: (currentlyCollapsed) => setCollapsed(!currentlyCollapsed)
    };
}

// Contrôleurs des deux sidebars (Filtres à gauche, Statistiques à droite) : références
// module-level pour que chacune puisse refermer l'AUTRE sur mobile (voir isMobileWidth
// plus bas) - sur un écran étroit, les deux sont des overlays plein écran superposés, donc
// les avoir toutes les deux ouvertes en même temps ne fait que cacher l'une derrière l'autre
// sans le moindre indice visuel de ce qui vient de se passer.
let statsSidebarCtrl = null;
let filtersSidebarCtrl = null;
const isMobileWidth = () => window.matchMedia('(max-width: 639px)').matches;

function setupSidebarToggle() {
    const panel = document.getElementById('sidebar-panel');
    const btnClose = document.getElementById('btn-toggle-sidebar');
    const btnReopen = document.getElementById('btn-reopen-sidebar');
    const refreshCalendarSize = () => setTimeout(() => calendarInstance && calendarInstance.updateSize(), 260);

    statsSidebarCtrl = createCollapsiblePanel('ui:sidebarCollapsed', (collapsed) => {
        panel.classList.toggle('hidden', collapsed);
        btnReopen.classList.toggle('hidden', !collapsed);
    });

    btnClose.addEventListener('click', () => { statsSidebarCtrl.collapse(); refreshCalendarSize(); });
    btnReopen.addEventListener('click', () => {
        if (isMobileWidth()) filtersSidebarCtrl?.collapse();
        statsSidebarCtrl.expand();
        refreshCalendarSize();
    });
}

// Panneau "Statistiques" repliable : une fois replié, le panneau latéral se réduit à
// l'essentiel (mini-calendrier + Semaine prochaine/Prochainement), sans les cartes de stats
// qui prennent le plus de hauteur - replié par défaut (V2.3, forceDefaultCollapsed) tant que
// l'utilisateur ne l'a pas explicitement déplié au moins une fois.
function setupStatsToggle() {
    // #stats-content-collapse (grid-template-rows 1fr/0fr, voir .collapse-wrap dans index.html) :
    // pas #stats-content directement, dont la classe `hidden` (display:none) ne peut pas s'animer.
    const wrap = document.getElementById('stats-content-collapse');
    const btnToggle = document.getElementById('btn-toggle-stats');
    const chevron = document.getElementById('stats-chevron');

    const panelCtrl = createCollapsiblePanel('ui:statsCollapsed', (collapsed) => {
        wrap.style.gridTemplateRows = collapsed ? '0fr' : '1fr';
        wrap.inert = collapsed; // pas de focus/interaction possible sur un contenu réduit à 0px
        // Rotation CSS (-90deg) plutôt qu'un second glyphe ▸ : un seul SVG qui pivote en douceur
        // (transition déjà posée dans index.html) au lieu d'un changement de caractère instantané.
        chevron.classList.toggle('-rotate-90', collapsed);
        btnToggle.setAttribute('aria-expanded', String(!collapsed));
    }, true);

    btnToggle.addEventListener('click', () => {
        panelCtrl.toggle(wrap.style.gridTemplateRows === '0fr');
    });
}

// Panneau "Prochainement" repliable (V2.2) : même mécanique que setupStatsToggle juste au-dessus -
// utile une fois qu'on a déjà repéré ce qui vient, pour laisser plus de place au mini-calendrier/
// aux stats sans avoir à tout refermer d'un coup via #btn-toggle-sidebar.
function setupUpcomingToggle() {
    const wrap = document.getElementById('upcoming-content-collapse');
    const btnToggle = document.getElementById('btn-toggle-upcoming');
    const chevron = document.getElementById('upcoming-chevron');

    const panelCtrl = createCollapsiblePanel('ui:upcomingCollapsed', (collapsed) => {
        wrap.style.gridTemplateRows = collapsed ? '0fr' : '1fr';
        wrap.inert = collapsed;
        chevron.classList.toggle('-rotate-90', collapsed);
        btnToggle.setAttribute('aria-expanded', String(!collapsed));
    });

    btnToggle.addEventListener('click', () => {
        panelCtrl.toggle(wrap.style.gridTemplateRows === '0fr');
    });
}

// Panneau "Semaine prochaine" repliable (V2.3, "16") - même mécanique que setupUpcomingToggle.
function setupNextWeekToggle() {
    const wrap = document.getElementById('nextweek-content-collapse');
    const btnToggle = document.getElementById('btn-toggle-nextweek');
    const chevron = document.getElementById('nextweek-chevron');

    const panelCtrl = createCollapsiblePanel('ui:nextWeekCollapsed', (collapsed) => {
        wrap.style.gridTemplateRows = collapsed ? '0fr' : '1fr';
        wrap.inert = collapsed;
        chevron.classList.toggle('-rotate-90', collapsed);
        btnToggle.setAttribute('aria-expanded', String(!collapsed));
    });

    btnToggle.addEventListener('click', () => {
        panelCtrl.toggle(wrap.style.gridTemplateRows === '0fr');
    });
}

// Sidebar Filtres repliable (voir index.html #filters-sidebar) : même mécanique que
// setupSidebarToggle (panneau Statistiques à droite) - repliée par défaut sur mobile,
// dépliée sur desktop tant qu'on ne l'a pas explicitement refermée (voir createCollapsiblePanel).
function setupFiltersSidebarToggle() {
    const panel = document.getElementById('filters-sidebar');
    const btnClose = document.getElementById('btn-toggle-filters-sidebar');
    const btnReopen = document.getElementById('btn-reopen-filters-sidebar');
    const refreshCalendarSize = () => setTimeout(() => calendarInstance && calendarInstance.updateSize(), 260);

    filtersSidebarCtrl = createCollapsiblePanel('ui:filtersSidebarCollapsed', (collapsed) => {
        panel.classList.toggle('hidden', collapsed);
        btnReopen.classList.toggle('hidden', !collapsed);
    });

    btnClose.addEventListener('click', () => { filtersSidebarCtrl.collapse(); refreshCalendarSize(); });
    btnReopen.addEventListener('click', () => {
        if (isMobileWidth()) statsSidebarCtrl?.collapse();
        filtersSidebarCtrl.expand();
        refreshCalendarSize();
    });
}

// Mode focus (V3.0) : replie/déplie les DEUX sidebars (filtres + tableau de bord) d'un seul clic,
// au lieu de devoir replier chacune séparément - état simple (pas dérivé de celui, potentiellement
// mixte, des deux panneaux au moment du clic) pour un comportement prévisible dans tous les cas.
function setupFocusMode() {
    const btn = document.getElementById('btn-toggle-focus-mode');
    let focusActive = false;
    btn.addEventListener('click', () => {
        focusActive = !focusActive;
        btn.setAttribute('aria-pressed', String(focusActive));
        btn.classList.toggle('bg-indigo-500/10', focusActive);
        btn.classList.toggle('border-indigo-500/20', focusActive);
        btn.classList.toggle('text-indigo-300', focusActive);
        if (focusActive) {
            filtersSidebarCtrl?.collapse();
            statsSidebarCtrl?.collapse();
        } else {
            filtersSidebarCtrl?.expand();
            statsSidebarCtrl?.expand();
        }
        setTimeout(() => calendarInstance && calendarInstance.updateSize(), 260);
    });
}

// Visite guidée interactive (V2.2, premier lancement) : présente les fonctionnalités majeures une
// par une, chacune mise en surbrillance directement sur l'élément réel de la page - voir
// startOnboardingTour dans OnboardingTour.js pour le moteur. Rejouable à tout moment (bouton
// "Revoir la visite guidée" dans l'aide, voir setupHelpOverlay) sans que ça re-déclenche le popup
// "Quoi de neuf ?" juste après (les deux marquent leurs propres clés en localStorage).
const ONBOARDING_DONE_KEY = 'onboarding:completed';
const ONBOARDING_STEPS = [
    { target: null, title: 'Bienvenue sur 2GELOG 👋', text: "Le planning communautaire de 2GETHER. Petit tour rapide des fonctionnalités principales - passez-le à tout moment, vous pourrez le revoir depuis l'aide (?)." },
    { target: '#btn-goto-today', title: "☀️ Aujourd'hui", text: 'Le programme du jour en un coup d\'œil, avec un repère sur ce qui est en cours ou à venir. Raccourci clavier : T.' },
    { target: '#btn-toggle-timeline', title: '🗓️ Vue Frise', text: "Toute l'année organisée en frise chronologique, les séries (hebdo ou à épisodes) regroupées en un seul bloc plutôt qu'éparpillées. Raccourci : F." },
    { target: '#btn-toggle-map', title: '📍 Vue Carte', text: 'Les meetups IRL localisés sur une carte interactive, avec un mini-profil par lieu. Raccourci : C.' },
    { target: '#recherche', title: '🔍 Recherche', text: 'Cherchez un jeu, un stream, un organisateur, un #tag... Raccourci clavier : / pour y accéder directement.' },
    { target: '#filters-sidebar', title: '🗂️ Filtres', text: 'Affinez par catégorie, type, tag ou organisateur - vos choix (et vos vues favorites) sont mémorisés pour la prochaine visite.' },
    { target: '#sidebar-panel', title: '📊 Tableau de bord', text: "Statistiques de l'année, mini-calendrier, activité récente et prochains événements, toujours sous la main." },
    { target: '#btn-open-reminders', title: '🔔 Rappels', text: "Abonnez-vous à un événement (ou une série entière) pour être notifié avant chaque diffusion." },
    { target: '#btn-open-retrospective', title: '🎉 Rétrospective', text: "Un bilan visuel façon \"Wrapped\" de toute une année vécue ensemble : temps passé, MVP, mois le plus actif..." },
    { target: '#btn-toggle-theme', title: '🌗 Thème clair/sombre', text: "Basculez l'apparence selon vos préférences, à tout moment." },
    { target: '#btn-help', title: "Besoin d'aide ?", text: "Toute la légende (catégories, statuts, raccourcis clavier...) est ici, ainsi qu'un lien pour revoir cette visite guidée. Bonne visite sur 2GELOG !" }
];

function setupOnboardingTour() {
    const launch = () => startOnboardingTour(ONBOARDING_STEPS, {
        onDone: () => {
            localStorage.setItem(ONBOARDING_DONE_KEY, '1');
            // Évite un second popup "Quoi de neuf ?" juste après la visite (V2.2, voir
            // setupPatchNotes) : la visite guidée vient déjà de couvrir "ce qu'il y a à savoir".
            localStorage.setItem('patchnotes:seenVersion', PATCH_NOTES_HISTORY[0].version);
        }
    });

    document.getElementById('btn-replay-onboarding').addEventListener('click', () => {
        document.getElementById('help-overlay').classList.add('hidden');
        document.getElementById('help-overlay').classList.remove('flex');
        launch();
    });

    if (!localStorage.getItem(ONBOARDING_DONE_KEY)) launch();
}

// Historique des notes de version (V2.2, "vue dédiée incluant l'historique des mises à jour") :
// un tableau plutôt qu'un objet unique - chaque nouvelle mise à jour s'AJOUTE en tête (la plus
// récente en premier) au lieu d'écraser la précédente, pour que la vue "Nouveautés" reste un
// vrai historique consultable, pas juste "ce qui a changé la dernière fois". Pour publier une
// nouvelle version : ajoutez un nouvel objet EN TÊTE de ce tableau (même forme que le premier),
// avec un `version` différent (déclenche à nouveau la popup automatique une fois par visiteur).
// Historique reconstruit (V2.2) à partir des VRAIS commits git ("revois tous les précédents
// commits pour refaire le détail des versions précédentes") : chaque ancienne version avait déjà
// son propre PATCH_NOTES dans le code à l'époque (voir `git show <hash>:src/main.js`), mais new
// écrasait toujours l'ancien plutôt que de l'archiver - les entrées "V2" et "V2.1" ci-dessous sont
// donc le texte ORIGINAL de l'auteur à ces dates-là (git show 95648af / 61ec710), pas une
// reformulation. "V1" (avant l'existence même d'un PATCH_NOTES dans le code) et "V2.2" (jamais
// documentée nulle part avant aujourd'hui) ont dû être reconstruites depuis les diffs réels.
const PATCH_NOTES_HISTORY = [
    {
        version: "2026-12-02",
        label: CONFIG.APP_VERSION,
        sections: [
            {
                title: "🖼️ Prog Builder",
                items: [
                    "Période au choix : semaine, week-end, 2 semaines, mois ou dates libres ; formats portrait, carré, story 9:16 et bannière 16:9 ; densité automatique.",
                    "Session « à la une », texte modifiable image par image, tampons ANNULÉ / REPORTÉ, affiches TMDB, QR code vers le planning et logos partenaires.",
                    "Préréglages nommés (et préréglage automatique selon la saison), fonds et logos importés, message Discord avec variables ({semaine}, {liste}, {nb_sessions}…) et liens de chaque session.",
                    "Aperçu façon Discord (PC / mobile), avertissements avant envoi, envoi test au staff, salons multiples, envois programmés.",
                    "Historique des posts : mise à jour du message déjà posté (y compris automatiquement quand le planning change), repost ou suppression."
                ]
            },
            {
                title: "✍️ Administration de la prog",
                items: [
                    "Annuler ou déplacer UNE date d'une série sans toucher aux autres, avec annonce automatique sur Discord et ping des membres qui suivent l'événement.",
                    "Vue Semaine avec glisser-déposer, sélection multiple et actions groupées, copie d'une semaine, ajout rapide en langage naturel (« ven 21h film Dune 2h30 ») et modèles d'événements.",
                    "Brouillons et publication programmée, corbeille (30 jours), historique de chaque événement avec retour à une version précédente.",
                    "Recherche TMDB et envoi d'image dans le formulaire, saisie assistée des animateurs / plateformes / lieux / tags.",
                    "Responsable et checklist par événement (avec rappel personnel avant la session), nouveau Tableau de bord de la rédaction.",
                    "Temps réel entre rédacteurs (qui modifie quoi), permissions fines par rédacteur, validation des modifications par un admin (optionnelle) et événements Discord créés automatiquement."
                ]
            }
        ]
    },
    {
        version: "2026-12-02",
        label: "V3.2",
        sections: [
            {
                title: "🚀 Nouveautés",
                items: [
                    "🗳️ Sondages : on vote désormais avec son compte Discord (un vote par membre, modifiable) - fini les votes multiples depuis plusieurs navigateurs.",
                    "🎂 Anniversaires : une fois connecté, ajoutez (ou retirez) vous-même votre anniversaire depuis le menu compte.",
                    "🔔 Rappels : connecté avec Discord, chaque événement suivi vous vaut aussi un ping sur le Discord au moment du rappel, même site fermé. La liste suivie est synchronisée entre vos appareils.",
                    "✍️ Nouveau rôle \"Rédacteur de la prog\" : éditeur complet d'événements directement sur le site (créer, modifier, reporter, annuler, restaurer, dupliquer), avec aperçu en direct.",
                    "🛡️ Espace Admin : gestion des sondages, des anniversaires et des rôles des membres, plus un journal des modifications."
                ]
            },
            {
                title: "🔧 Coulisses",
                items: [
                    "Le planning, les sondages, les anniversaires et le cache TMDB vivent maintenant sur notre propre API (hébergée par l'asso) au lieu de Google Sheets, Grist et n8n.",
                    "Le post automatique du programme du lundi est fait par l'API, avec le style enregistré depuis le Prog Builder."
                ]
            }
        ]
    },
    {
        version: "2026-11-29",
        label: "V3.1",
        sections: [
            {
                title: "🚀 Nouveautés",
                items: [
                    "🔐 Espace organisateur via Discord : connexion avec son compte Discord (icône dans l'en-tête) à la place de l'ancien mot de passe ?admin - les comptes autorisés accèdent directement à tous les outils d'administration.",
                    "🖼️ Prog Builder (Espace Admin) : compose une jolie image du programme de la semaine (fond, couleur d'accent, accroche, note, sessions à inclure) avec aperçu en direct, puis l'envoie sur Discord, la télécharge ou la copie.",
                    "📅 Le programme de la semaine est désormais posté automatiquement sur Discord chaque lundi matin, avec le même rendu que le Prog Builder."
                ]
            }
        ]
    },
    {
        version: "2026-09-16",
        label: "V3.0",
        sections: [
            {
                title: "🚀 Nouveautés",
                items: [
                    "🗄️ Cache TMDB partagé entre TOUS les visiteurs : le proxy n8n vérifie désormais un tableau Grist avant d'appeler TMDB et y écrit chaque nouvelle fiche/saison trouvée - une recherche faite par une seule personne profite immédiatement à tout le monde, beaucoup moins d'appels TMDB redondants.",
                    "🩺 Mode Admin, panneau \"Cache TMDB (Grist)\" : 3 boutons pour forcer le remplissage du cache partagé (Tout recharger / Fiches uniquement / Saisons uniquement), avec progression en direct et un compteur \"servi depuis Grist vs vrai appel TMDB\".",
                    "🔁 Tag #redif dans les Notes : étiquette \"Rediffusion\" sur la tuile/carte de l'événement, même principe que #highlight.",
                    "🔄 Le point de statut de l'en-tête devient un bouton : actualise le planning sans réinitialiser filtres/recherche/vue (contrairement au logo), avec une notification \"Planning mis à jour\"/\"déjà à jour\".",
                    "📣 Bannière \"Nouvelle version disponible\" quand un onglet resté ouvert pendant un déploiement détecte que l'app a été mise à jour entre-temps."
                ]
            },
            {
                title: "🎨 Interface & ressenti",
                items: [
                    "Modale TMDB : logos de fournisseurs de streaming sur fond blanc (plusieurs étaient illisibles sur fond sombre), noms du casting qui ne se coupent plus en plein mot, barre \"Épisode X/Y\" dont la couleur évolue avec l'avancement, léger effet de zoom continu sur l'image d'en-tête.",
                    "Cartes d'événement légèrement teintées par couleur de catégorie, discrète élévation au survol, cartes annulées : le barré ne concerne plus que le titre (les badges restent lisibles, moins assombris qu'avant).",
                    "Highlights : vignette sur le fond flouté du carrousel plein écran, anneau pulsant sur les boutons de lecture (clips, bande-annonce, vidéo en Notes) pour mieux signaler que c'est cliquable.",
                    "Mode Kiosque : même effet de zoom lent sur les affiches en rotation, pour un rendu plus \"vitrine\" que diaporama statique.",
                    "Icône thème clair/sombre animée (fondu + rotation) plutôt qu'un changement instantané.",
                    "Résultats de recherche : la portion du titre qui correspond à la requête est surlignée.",
                    "Notifications (toasts) : une fine barre de progression indique le temps restant avant disparition automatique.",
                    "Petites illustrations sur les sections vides des panneaux latéraux (\"Rien de prévu la semaine prochaine\"...) plutôt qu'un simple texte gris."
                ]
            },
            {
                title: "🛠️ Corrections & optimisations",
                items: [
                    "Cache TMDB local entièrement revu : fraîcheur de quelques jours avec revalidation en tâche de fond (stale-while-revalidate) au lieu d'un unique délai de 30 jours qui pouvait laisser une fiche périmée bien après une correction du tableur ; stockage par entrée (une clé par titre/saison) au lieu d'un seul gros bloc réécrit en entier à chaque mise à jour ; invalidation immédiate si un tag @tmdb: est ajouté/corrigé/retiré sur un titre déjà en cache.",
                    "Contraste insuffisant de plusieurs badges colorés (Highlights, Rediffusion, genres TMDB...) en thème clair, corrigé.",
                    "La touche Échap pouvait cesser de fonctionner pour TOUTE la session si un panneau attendu manquait du DOM.",
                    "Sur mobile, le bouton \"Retour au calendrier\" pouvait recouvrir le contenu de la première carte affichée - réduit à une icône seule comme les autres boutons d'en-tête.",
                    "Le script de suivi d'erreurs (Sentry) ne bloque plus le tout premier rendu de la page ; préconnexion ajoutée vers les domaines externes les plus sollicités (TMDB, Google Sheets, n8n) ; images secondaires de la modale (casting, fournisseurs) chargées en différé.",
                    "Plusieurs correctifs sur le webhook n8n TMDB (identifiant renvoyé sous forme d'URL au lieu d'un nombre brut, routes mal formées) qui empêchaient certaines saisons/fiches de se charger correctement."
                ]
            }
        ]
    },
    {
        version: "2026-09-08",
        label: "V2.7",
        sections: [
            {
                title: "🚀 Nouveautés",
                items: [
                    "🎬 Intégration TMDB : jaquette automatique dans la modale et les tuiles pour vos Soirées Film/Série quand aucune image n'est renseignée (priorité Image personnalisée > affiche TMDB > bannière par défaut), synopsis + note et lien direct vers la fiche TMDB affichés dans la modale, vignettes et noms des épisodes pour une série. Tag @tmdb pour forcer manuellement une fiche si la recherche automatique se trompe ou ne trouve rien - avec repli automatique par recherche si cette fiche forcée ne répond plus (id supprimé/faute de frappe).",
                    "🖼️ Modale d'événement repensée : l'affiche (personnalisée ou TMDB) devient le fond du bandeau titre/tags/icône plutôt qu'un bloc à part souvent mal recadré, avec un fondu doux quand l'affiche TMDB arrive après coup ; rappel réduit en icône cloche à côté du bouton copier le lien ; plateforme (ou durée à défaut, y compris la durée officielle TMDB pour un film pas encore vu) affichée dans l'espace resté vide jusque-là.",
                    "🎠 Le lecteur plein écran des Highlights devient un vrai carrousel façon Instagram quand une session en a plusieurs : cartes voisines visibles en réduit de part et d'autre de celle affichée, fond flouté reprenant ses couleurs, navigation à la flèche/au clavier/par points/glisser du doigt avec des transitions fluides d'un clip à l'autre.",
                    "🔗 Un lien YouTube collé directement dans les Notes complémentaires (souvent une rediffusion) est désormais détecté et transformé en lecteur vidéo intégré en un clic, sans avoir besoin de la métadonnée @clip: dédiée.",
                    "🎞️ Fiche TMDB enrichie dans la modale (quand disponible) : genres, classification d'âge, bande-annonce intégrée, casting principal et fournisseurs de streaming (\"Disponible sur...\").",
                    "📊 Pour une série suivie sur plusieurs semaines : barre de progression \"Épisode X/Y de la saison\" et liste des épisodes déjà couverts par les diffusions précédentes.",
                    "🛰️ Secours hors-ligne : si le tableur ne répond plus, le dernier planning chargé avec succès reste affiché (avec un avertissement) plutôt qu'un écran d'erreur bloquant.",
                    "🩺 Mode Admin : nouveau journal des problèmes TMDB détectés en arrière-plan (fiche introuvable, ambiguë, ou @tmdb: cassé), consultable et à ignorer/effacer au cas par cas."
                ]
            },
            {
                title: "🛠️ Corrections & optimisations",
                items: [
                    "Une ligne de notes portant deux tags collés (ex: \"#GarticPhone #AmongUs\") n'en comptait qu'un seul.",
                    "Les épisodes datés d'une série (\"JJ/MM/AAAA : ...\") apparaissaient en double dans \"Notes complémentaires\", alors qu'ils sont déjà affichés dans le bloc \"Épisode(s)\" de chaque occurrence.",
                    "Le bloc \"Tags indexés\" restait visible (vide) dans la modale pour un événement n'en portant réellement aucun.",
                    "Le cache TMDB (localStorage) était entièrement relu à chaque tuile/carte affichée - désormais gardé en mémoire (sensible sur un planning de plusieurs centaines de sessions) et purgé de ses entrées expirées automatiquement.",
                    "Miniatures YouTube (Highlights, bande-annonce) en meilleure résolution, avec repli automatique si la haute résolution n'existe pas pour une vidéo donnée."
                ]
            }
        ]
    },
    {
        version: "2026-09-06",
        label: "V2.6",
        sections: [
            {
                title: "🚀 Nouveautés",
                items: [
                    "✨ Highlights : Les meilleurs moments d'une session avec le tag #highlight - clips/shorts YouTube et captures d'écran affichés en vignettes cliquables (dans la modale ET sous les cartes du jour/de l'an dernier de la vue \"Aujourd'hui\"), ouvrent une visionneuse plein écran au clic.",
                    "🖥️ Mode Kiosque repensé en showcase animé façon Netflix : \"Aujourd'hui\" fixe en haut, défilement continu du reste du mois en dessous.",
                    "🚀 Mode Performance (dans l'Aide) : coupe les effets de flou et les animations d'ambiance pour qui rencontre des ralentissements sans accélération matérielle.",
                    "🔄 Cliquer sur le logo \"2GELOG\" force maintenant une resynchronisation complète du tableur, en plus de réinitialiser filtres/recherche/vue."
                ]
            },
            {
                title: "🛠️ Corrections",
                items: [
                    "Fond de carte (vue Carte) qui affichait \"API KEY REQUIRED\" en filigrane depuis que CARTO a fermé l'accès public à ses tuiles - remplacé par un fond Esri toujours public.",
                    "Sur la vue Carte, le bouton \"Voir la fiche du lieu\" pouvait déborder du popup au tout premier clic sur un marqueur."
                ]
            }
        ]
    },
    {
        version: "2026-08-18",
        label: "V2.5",
        sections: [
            {
                title: "🚀 Nouveautés",
                items: [
                    "🗳️ Sondage communautaire directement dans l'app : votez pour la prochaine soirée (film, jeu...), résultats en direct, changez d'avis à tout moment.",
                    "🧭 Navigation rapide dans la Frise façon répertoire de contacts : un rail avec les mois de l'année, cliquez pour sauter directement dessus au lieu de tout faire défiler.",
                    "🔠 Bouton \"Retour au calendrier\" clairement visible sur Aujourd'hui/Frise/Carte/Année, plutôt que de deviner qu'il fallait recliquer le même bouton pour en sortir.",
                    "🖼️ L'image exportée du planning s'adapte maintenant à la vue affichée : une vraie liste en vue Planning/Jour, plutôt qu'une grille mensuelle qui ne ressemblait à rien à l'écran.",
                    "🔍 Le mini-calendrier (panneau Statistiques) et la vue Année reflètent maintenant les filtres/la recherche actifs, comme le reste de l'app."
                ]
            },
            {
                title: "🛠️ Corrections",
                items: [
                    "Un filtre actif (ex: une catégorie) pouvait bloquer la navigation entre années dans la Frise, même quand l'année visée avait bel et bien d'autres événements (juste pas dans le filtre).",
                    "Mode d'affichage Compact sans effet sur les vues Recherche et Frise.",
                    "Bouton d'export image cliquable mais inactif en vue \"Toute l'histoire\" de la Rétrospective.",
                    "Widget \"Il y a un an, ce jour-là\" affichant la mauvaise date les 29 février.",
                    "Bouton \"Aujourd'hui\" stylé différemment des autres boutons de vue, pouvant laisser croire qu'il n'était pas cliquable."
                ]
            }
        ]
    },
    {
        version: "2026-08-14b",
        label: "V2.4",
        sections: [
            {
                title: "🚀 Nouveautés",
                items: [
                    "🗓️ Nouvelle vue Année : les 12 mois d'un coup d'oeil, chaque jour cliquable pour sauter directement dessus en vue Calendrier.",
                    "📜 \"Toute l'histoire\" dans la Rétrospective : un résumé de chaque année disponible en un seul défilement, plutôt que naviguée une par une.",
                    "🔥 Carte des lieux : les pins se teintent désormais selon la fréquentation relative (plus foncé = plus de sessions), en plus du chiffre déjà affiché.",
                    "📍 Filtre carte par rayon : centrez sur une ville reconnue et limitez l'affichage à un rayon choisi (50 à 500 km).",
                    "🔠 Mode \"grand texte\" (accessibilité) dans l'aide, pour agrandir tout le texte de l'appli en un clic.",
                    "⌨️ Navigation clavier complète de la grille du calendrier (Mois) : flèches pour se déplacer entre les jours, Entrée pour ouvrir la vue Jour."
                ]
            }
        ]
    },
    {
        version: "2026-08-14",
        label: "V2.3",
        sections: [
            {
                title: "🚀 Nouveautés",
                items: [
                    "⏱️ Compte à rebours en direct sur vos rappels suivis (panneau Rappels et modale d'un événement) : \"dans 2j 4h\", \"dans 45 min\"...",
                    "🔔 Alerte automatique si une session que vous suivez change d'horaire ou est annulée, détectée d'une visite à l'autre.",
                    "🖼️ Image récap de la rétrospective annuelle téléchargeable (même principe que le profil organisateur), pour la partager où vous voulez.",
                    "🔗 Lien qui encode tous vos filtres actifs (catégorie, type, tag, organisateur, recherche, période) : copiez-le pour partager exactement la vue que vous regardez.",
                    "🖼️ Image téléchargeable du planning affiché : bouton dédié dans la barre du calendrier, grille structurée façon planning plutôt qu'une simple capture d'écran.",
                    "📊 La rétrospective compare désormais chaque catégorie à l'année précédente (▲/▼ %), en plus du total déjà comparé.",
                    "📅 \"Il y a un an, ce jour-là\" sur la page Aujourd'hui : un petit rappel de ce qui s'est passé à la même date l'an dernier, quand il y a quelque chose à montrer.",
                    "🔮 Nouveau widget \"Semaine prochaine\" dans le panneau Statistiques, distinct de \"Prochainement\" : uniquement les sessions de la semaine calendaire qui suit.",
                    "🔊 Signal sonore discret optionnel sur les rappels et le résumé quotidien, à activer dans le panneau Rappels.",
                    "🎂 Bandeau anniversaire sur la page Aujourd'hui, alimenté par la liste des membres l'ayant partagé volontairement."
                ]
            }
        ]
    },
    {
        version: "2026-08-12",
        label: "V2.2",
        sections: [
            {
                title: "🚀 Nouveautés",
                items: [
                    "☀️ Nouvelle page \"Aujourd'hui sur 2GETHER\" (bouton dédié de l'en-tête) : le programme du jour à part entière, avec un repère \"maintenant\" sur la session en cours ou à venir.",
                    "⭐ Vues favorites : enregistrez un jeu de filtres (catégories, types, tags, organisateur) sous un nom, pour le rappeler en un clic depuis la barre de filtres.",
                    "🙈 Masquez durablement une catégorie de TOUTES les vues (pas juste un filtre ponctuel qu'il faut refaire à chaque visite), directement depuis la barre de filtres.",
                    "🗓️ Mini-calendrier désormais intégré en permanence dans le panneau Statistiques (remplace l'ancien popover \"Aller à une date...\").",
                    "📋 Densité d'affichage des cartes (Confortable / Compact), pour voir plus de sessions à l'écran sans défiler.",
                    "🌙 \"Ne pas déranger\" : coupe temporairement tous les rappels (globaux et individuels) sans avoir à se désabonner de quoi que ce soit.",
                    "🔔 Résumé quotidien en une seule notification groupée, au lieu d'une par session.",
                    "📲 Badge sur l'icône de l'app installée : nombre de sessions du jour visible sans avoir à l'ouvrir.",
                    "Rétrospective encore enrichie : mur des affiches, premier/dernier moment de l'année, l'événement qui revient le plus, répartition par tranche horaire de la journée.",
                    "Vues Semaine/Jour repensées pour mobile : Planning et Jour proposés par défaut sur petit écran, plage horaire ajustée automatiquement aux horaires réellement utilisés.",
                    "Nouveau jeu d'icônes dans tout le \"chrome\" de l'appli (en-tête, menus, boutons des modales), à la place des emoji.",
                    "Menu \"⋯\" qui regroupe les outils d'organisateur (Discord, Webhook, Kiosque, Admin) pour désencombrer l'en-tête.",
                    "Fiche complète pour chaque lieu de meetup sur la vue Carte (historique + sessions à venir), en plus du profil par organisateur."
                ]
            }
        ]
    },
    {
        version: "2026-07-26c",
        label: "V2.1",
        sections: [
            {
                title: "🚀 V2.1",
                items: [
                    "🗓️ Nouvelle vue Frise : la sélection filtrée organisée par mois, une série entière (hebdo ou notée) regroupée en un seul bloc plutôt que dispersée en autant de lignes que de diffusions.",
                    "🗺️ Nouvelle vue Carte : les meetups IRL localisés sur une carte interactive (Montpellier, Paris, Grenoble pour commencer, facilement extensible).",
                    "🏅 Badges communautaires dans la rétrospective (régularité, diversité, fiabilité...), et un mini-profil par organisateur (cliquez son nom dans \"Top organisateurs\" ou dans la modale d'un événement) avec ses propres badges.",
                    "📲 App installable : ajoutez 2GELOG à votre écran d'accueil, fonctionne même hors-ligne avec les dernières données connues.",
                    "🎨 Thème saisonnier automatique (Halloween, Noël, St-Valentin) — désactivable en un clic sur le badge de l'en-tête si besoin.",
                    "🧩 Widget \"Prochains événements\" embarquable ailleurs (description de salon Discord, Notion, autre site) : <code>widget/index.html?count=6</code>.",
                    "💬 Digest Discord hebdomadaire automatique (en plus du bouton manuel existant) — nécessite qu'un organisateur configure un webhook (voir README)."
                ]
            },
            {
                title: "🚀 Nouveautés",
                items: [
                    "Rétrospective enrichie : mur des affiches, premier/dernier moment de l'année, jour de la semaine et tranche horaire préférés, événement qui revient le plus, taux de fiabilité du planning, plus longue série de semaines actives... Survolez un mois/jour du graphique pour un résumé, cliquez dessus pour la liste complète des sessions.",
                    "Aperçu automatique sur Discord : le lien copié (bouton 🔗 dans la modale) affiche désormais titre, date et affiche de l'événement dès qu'il est collé dans un salon, sans avoir à cliquer.",
                    "🎉 Rétrospective annuelle : un bilan visuel de l'année façon \"Wrapped\" (temps passé ensemble, répartition par catégorie, MVP organisateur, mois le plus actif, tags favoris...) — accessible à tous via le bouton 🎉 Rétrospective de l'en-tête, une année à la fois.",
                    "Rappels repensés : \"🔔 M'envoyer un rappel\" fonctionne sur n'importe quel événement — pour une série (dates hebdo ou notées), le même abonnement suit automatiquement chaque prochaine diffusion, pas seulement celle ouverte. Le bouton 🔔 Rappels de l'en-tête ouvre désormais la liste de vos abonnements, avec un interrupteur pour tout activer d'un coup.",
                    "Bouton 💬 Discord : copie en un clic un message prêt à coller dans un salon d'annonces, avec le programme des 7 prochains jours.",
                    "Nouveaux boutons dans la modale : 💬 lien direct vers le salon Discord de l'événement (<code>@salon</code>), 🗳️ lien vers un sondage (<code>@sondage</code>) pour voter le prochain film/jeu.",
                    "Filtre par période (\"Du / Au\") dans la barre de filtres, et lien direct <code>?today=1</code> pour n'afficher que les sessions du jour.",
                    "Mode Kiosque (🖥️) : affichage plein écran sans interaction, idéal sur un écran dédié affiché en continu.",
                    "Top organisateurs de l'année ajouté au panneau Statistiques.",
                    "Durées d'épisodes qui varient trop pour une moyenne : une annotation <code>(1h,23min,45min,1h)</code> en fin de ligne datée donne la durée réelle de chacun."
                ]
            },
            {
                title: "🛠️ Corrections",
                items: [
                    "Durée d'un épisode couvrant plusieurs semaines à la fois (ex: \"Episodes 3 à 6\") : n'est plus diluée à parts égales entre toutes les semaines de la série, mais répartie au prorata du nombre d'épisodes de chacune.",
                    "Discord et Kiosque sont désormais regroupés avec le mode Admin (moins utiles en usage courant), pour ne pas encombrer l'en-tête.",
                    "Nouvelle colonne <b>Tags</b> dans le tableur : toutes les balises (#tag, @host, @lieu...) peuvent désormais y être saisies séparément, en laissant Notes pour du texte libre uniquement.",
                    "Organisateur affiché par défaut : « Helldwin » si aucun @host n'est précisé, au lieu de rester vide.",
                    "Statuts Prévu/En Cours/Terminé recalculés plus finement par occurrence : une série sans durée réelle connue reste \"En Cours\" plutôt que d'être annoncée \"Terminée\" à tort.",
                    "Le bandeau \"En direct\" et la pastille animée ne se fient plus indéfiniment à un statut \"En Cours\" incertain : passé quelques heures sans confirmation, l'événement n'est plus annoncé comme diffusé \"maintenant\".",
                    "Vue Semaine : la plage horaire affichée est resserrée à la fenêtre réellement utilisée (14h → 2h du matin)."
                ]
            },
            {
                title: "ℹ️ À savoir",
                items: [
                    "Le lieu par défaut des événements est désormais « Discord 2GETHER » sauf indication contraire.",
                    "Un événement peut toujours être annulé ou reporté à la dernière minute : pensez à vérifier le calendrier avant chaque session.",
                    "Le bouton 📅 .ics est un export ponctuel à réimporter manuellement ; pour une synchronisation automatique, préférez 🔗 S'abonner (lien webcal://, régénéré côté serveur toutes les heures)."
                ]
            }
        ]
    },
    {
        version: "2026-07-06",
        label: "V2",
        sections: [
            {
                title: "🚀 Nouveautés",
                items: [
                    "Recherche améliorée : les soirées répétées (saisons, soirées hebdo) sont regroupées en une seule ligne avec le détail de chaque date et la durée cumulée.",
                    "Statut 🔵 Prévu / 🟢 En Cours / ⚪ Terminé affiché directement sur chaque tuile du calendrier.",
                    "Mode Admin (rétrospectives annuelles + détection d'anomalies dans le tableur), protégé par mot de passe.",
                    "Barre de filtres et panneau de statistiques désormais repliables, pour un calendrier plus dégagé.",
                    "Meilleure prise en charge sur mobile."
                ]
            },
            {
                title: "ℹ️ À savoir",
                items: [
                    "Le lieu par défaut des événements est désormais « Discord 2GETHER » sauf indication contraire, et certains horaires par défaut ont été corrigés dans le tableur.",
                    "Un événement peut toujours être annulé ou reporté à la dernière minute : pensez à vérifier le calendrier avant chaque session."
                ]
            }
        ]
    },
    {
        version: "2026-05-04",
        label: "Lancement",
        sections: [
            {
                title: "🚀 Au programme dès le premier jour",
                items: [
                    "Calendrier communautaire alimenté en direct par un Google Sheet public (aucune saisie manuelle côté site, tout se passe dans le tableur).",
                    "Icônes et couleurs dédiées par type de soirée (Jeux, Film, Série, JDR, Minecraft, Meet Up, événements spéciaux).",
                    "Statistiques cumulées de temps Visionnage / Gaming.",
                    "Recherche et filtres par catégorie.",
                    "Détection automatique des soirées annulées ou reportées, des soirées partenaires/sanctuaires, et génération des séries hebdomadaires à partir des notes.",
                    "Modale de détail au clic sur un événement."
                ]
            }
        ]
    }
];

// Popup "Quoi de neuf ?" affichée une seule fois par version (localStorage) - voir aussi
// #btn-open-patchnotes (V2.2) qui rouvre la même vue à tout moment, historique complet inclus.
function setupPatchNotes() {
    const overlay = document.getElementById('patchnotes-overlay');
    const content = document.getElementById('patchnotes-content');
    const latestVersion = PATCH_NOTES_HISTORY[0].version;

    // Historique complet (V2.2) : chaque entrée de PATCH_NOTES_HISTORY sous son propre en-tête de
    // version, la plus récente en premier - un seul rendu sert à la fois pour la popup "Quoi de
    // neuf ?" automatique ET pour la vue rouverte à la demande (#btn-open-patchnotes).
    content.innerHTML = PATCH_NOTES_HISTORY.map((release, i) => `
        <div class="space-y-4 ${i > 0 ? 'pt-4 border-t border-white/10' : ''}">
            <div class="flex items-center gap-2">
                ${release.label ? `<span class="text-2xs font-black text-indigo-300 bg-indigo-500/10 border border-indigo-500/20 px-2 py-0.5 rounded-md uppercase tracking-wider">${escapeHtml(release.label)}</span>` : ''}
                <span class="text-2xs text-slate-500">${escapeHtml(release.version)}</span>
            </div>
            ${release.sections.map(section => `
                <div>
                    <h3 class="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">${section.title}</h3>
                    <ul class="space-y-1.5 list-disc list-inside">
                        ${section.items.map(item => `<li>${item}</li>`).join('')}
                    </ul>
                </div>
            `).join('')}
        </div>
    `).join('');

    const close = () => {
        overlay.classList.add('hidden');
        overlay.classList.remove('flex');
        localStorage.setItem('patchnotes:seenVersion', latestVersion);
    };
    const open = () => {
        // classList.add('flex') en plus de remove('hidden') : sans ça, l'overlay retombe en
        // display:block par défaut (aucune classe flex/grid statique) et "items-center
        // justify-center" n'a plus aucun effet - la carte se retrouve collée en haut à gauche
        // au lieu d'être centrée (même mécanique que reminders-overlay/help-overlay).
        content.scrollTop = 0;
        overlay.classList.remove('hidden');
        overlay.classList.add('flex');
    };

    document.getElementById('btn-close-patchnotes').addEventListener('click', close);
    document.getElementById('btn-dismiss-patchnotes').addEventListener('click', close);
    // Bouton permanent d'en-tête (V2.2, QOL) : rouvre l'historique complet à tout moment, pas
    // seulement à la sortie d'une nouvelle version - marque aussi la version comme "vue" pour ne
    // pas redéclencher la popup automatique juste après une consultation volontaire.
    document.getElementById('btn-open-patchnotes').addEventListener('click', () => {
        localStorage.setItem('patchnotes:seenVersion', latestVersion);
        open();
    });
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    // Pas de popup automatique pour un tout nouveau visiteur (V2.2) : la visite guidée
    // (setupOnboardingTour) couvre déjà "ce qu'il y a à savoir maintenant" - un historique de
    // changements n'a pas de sens avant d'avoir vu l'appli une première fois. Reste accessible
    // à tout moment via #btn-open-patchnotes.
    const isFirstEverVisit = !localStorage.getItem(ONBOARDING_DONE_KEY) && !localStorage.getItem('patchnotes:seenVersion');
    if (!isFirstEverVisit && localStorage.getItem('patchnotes:seenVersion') !== latestVersion) {
        open();
    }
}

const NOTIF_ENABLED_KEY = 'notif:enabled';
const NOTIF_NOTIFIED_KEY = 'notif:notifiedIds';
// Délai de rappel configurable (QOL #8, remplace l'ancienne constante fixe à 15 min) - voir
// #reminder-lead-select dans le panneau Rappels.
const NOTIF_LEAD_KEY = 'notif:leadMinutes';
const NOTIF_LEAD_DEFAULT = 15;
// Ne pas déranger (QOL #19) : timestamp jusqu'auquel TOUS les rappels (global + abonnements
// individuels) sont mis en pause, sans rien désabonner - juste une pause temporaire.
const NOTIF_DND_UNTIL_KEY = 'notif:dndUntil';
// Résumé quotidien (QOL #9) : une notification par jour (pas par session) avec le programme du
// jour - DAILY_DIGEST_SENT_KEY retient la date du dernier envoi pour n'en déclencher qu'un
// par jour même si checkDailyDigest() est rappelée toutes les 30s (voir setInterval plus bas).
const DAILY_DIGEST_ENABLED_KEY = 'notif:dailyDigest';
const DAILY_DIGEST_SENT_KEY = 'notif:dailyDigestSentDate';

function getReminderLeadMinutes() {
    return parseInt(localStorage.getItem(NOTIF_LEAD_KEY), 10) || NOTIF_LEAD_DEFAULT;
}

function hasNotificationPermission() {
    return typeof Notification !== 'undefined' && Notification.permission === 'granted';
}

function isDndActive() {
    const until = parseInt(localStorage.getItem(NOTIF_DND_UNTIL_KEY), 10) || 0;
    return Date.now() < until;
}

function isBlanketRemindersEnabled() {
    return hasNotificationPermission() && localStorage.getItem(NOTIF_ENABLED_KEY) === '1';
}

// Un événement déclenche un rappel si l'interrupteur global "Tout activer" est actif, OU si
// son titre (voir ReminderService) est suivi individuellement - sauf pendant une pause "Ne pas
// déranger" (QOL #19), qui prime sur les deux sans qu'il faille se désabonner de quoi que ce soit.
function shouldRemindFor(event) {
    return hasNotificationPermission() && !isDndActive() && (isBlanketRemindersEnabled() || ReminderService.isSet(event.title));
}

function updateBlanketReminderButton() {
    const btn = document.getElementById('btn-toggle-all-reminders');
    const enabled = isBlanketRemindersEnabled();
    btn.innerHTML = `<span class="inline-flex items-center gap-1.5">${enabled ? Icons.bell('w-3.5 h-3.5 shrink-0') : Icons.bellOff('w-3.5 h-3.5 shrink-0')}${enabled ? 'Activé' : 'Désactivé'}</span>`;
    btn.setAttribute('aria-pressed', String(enabled));
    btn.className = `shrink-0 text-xxs font-bold px-3 py-1.5 rounded-lg border transition-all ${enabled ? 'bg-indigo-600/80 border-indigo-400 text-white' : 'bg-white/5 border-white/10 text-slate-400 hover:bg-white/10 hover:text-slate-200'}`;
}

function updateDailyDigestButton() {
    const btn = document.getElementById('btn-toggle-daily-digest');
    const enabled = hasNotificationPermission() && localStorage.getItem(DAILY_DIGEST_ENABLED_KEY) === '1';
    btn.innerHTML = `<span class="inline-flex items-center gap-1.5">${enabled ? Icons.bell('w-3.5 h-3.5 shrink-0') : Icons.bellOff('w-3.5 h-3.5 shrink-0')}${enabled ? 'Activé' : 'Désactivé'}</span>`;
    btn.setAttribute('aria-pressed', String(enabled));
    btn.className = `shrink-0 text-xxs font-bold px-3 py-1.5 rounded-lg border transition-all ${enabled ? 'bg-indigo-600/80 border-indigo-400 text-white' : 'bg-white/5 border-white/10 text-slate-400 hover:bg-white/10 hover:text-slate-200'}`;
}

// Contrairement aux autres boutons "Activé/Désactivé" de ce panneau, celui-ci ne dépend d'aucune
// permission navigateur (Web Audio n'en demande pas) : bascule directement, sans passage par
// Notification.requestPermission().
function updateNotifSoundButton() {
    const btn = document.getElementById('btn-toggle-notif-sound');
    const enabled = localStorage.getItem(NOTIF_SOUND_KEY) === '1';
    btn.innerHTML = `<span class="inline-flex items-center gap-1.5">${enabled ? '🔊' : '🔕'}${enabled ? 'Activé' : 'Désactivé'}</span>`;
    btn.setAttribute('aria-pressed', String(enabled));
    btn.className = `shrink-0 text-xxs font-bold px-3 py-1.5 rounded-lg border transition-all ${enabled ? 'bg-indigo-600/80 border-indigo-400 text-white' : 'bg-white/5 border-white/10 text-slate-400 hover:bg-white/10 hover:text-slate-200'}`;
}
function toggleNotifSound() {
    const enabled = localStorage.getItem(NOTIF_SOUND_KEY) === '1';
    localStorage.setItem(NOTIF_SOUND_KEY, enabled ? '0' : '1');
    updateNotifSoundButton();
    // Aperçu immédiat au clic (V2.3) : sans ça, impossible de savoir à quoi ressemble le son
    // avant qu'une vraie notification finisse par se déclencher.
    if (!enabled) playNotificationSound();
}

function updateDndUI() {
    const active = isDndActive();
    document.getElementById('btn-clear-dnd').classList.toggle('hidden', !active);
    document.getElementById('dnd-options').classList.toggle('hidden', active);
    const desc = document.getElementById('reminders-dnd-desc');
    if (active) {
        const until = new Date(parseInt(localStorage.getItem(NOTIF_DND_UNTIL_KEY), 10));
        desc.textContent = `Rappels en pause jusqu'à ${until.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.`;
    } else {
        desc.textContent = 'Met en pause tous les rappels temporairement, sans rien désabonner.';
    }
}

// Rappel navigateur (opt-in, Web Notification API) : la permission une fois accordée par
// le navigateur ne peut pas être révoquée depuis le JS, donc "désactiver" ne fait que
// couper notre propre déclenchement (localStorage), la permission système reste accordée.
async function toggleBlanketReminders() {
    if (isBlanketRemindersEnabled()) {
        localStorage.setItem(NOTIF_ENABLED_KEY, '0');
        updateBlanketReminderButton();
        return;
    }
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission === 'granted') {
        localStorage.setItem(NOTIF_ENABLED_KEY, '1');
        new Notification('2GELOG', { body: `Rappels activés : vous serez prévenu ${getReminderLeadMinutes()} minutes avant chaque session.` });
    }
    updateBlanketReminderButton();
}

async function toggleDailyDigest() {
    const enabled = hasNotificationPermission() && localStorage.getItem(DAILY_DIGEST_ENABLED_KEY) === '1';
    if (enabled) {
        localStorage.setItem(DAILY_DIGEST_ENABLED_KEY, '0');
        updateDailyDigestButton();
        return;
    }
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission === 'granted') {
        localStorage.setItem(DAILY_DIGEST_ENABLED_KEY, '1');
        new Notification('2GELOG', { body: "Résumé quotidien activé : un rappel chaque matin s'il y a un programme aujourd'hui." });
    }
    updateDailyDigestButton();
}

// Programme du jour en une seule notification (QOL #9), plutôt qu'une par session - vérifié à
// chaque appel de checkUpcomingNotifications (toutes les 30s) mais n'envoie réellement qu'une
// fois par jour civil (DAILY_DIGEST_SENT_KEY retient la date du dernier envoi effectif).
// Son discret optionnel (V2.3) : petit carillon à deux notes généré via Web Audio API
// (pas de fichier audio à charger/héberger, fonctionne hors-ligne comme le reste de l'app) -
// désactivé par défaut, voir #btn-toggle-notif-sound dans le panneau Rappels.
const NOTIF_SOUND_KEY = 'notif:soundEnabled';
function playNotificationSound() {
    if (localStorage.getItem(NOTIF_SOUND_KEY) !== '1') return;
    try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const now = ctx.currentTime;
        [880, 1318.5].forEach((freq, i) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.value = freq;
            const start = now + i * 0.12;
            gain.gain.setValueAtTime(0, start);
            gain.gain.linearRampToValueAtTime(0.15, start + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, start + 0.3);
            osc.connect(gain).connect(ctx.destination);
            osc.start(start);
            osc.stop(start + 0.32);
        });
        setTimeout(() => ctx.close(), 600);
    } catch {
        // Web Audio indisponible/bloqué (ex: politique navigateur exigeant une interaction
        // utilisateur préalable) : échoue silencieusement, la notification reste affichée.
    }
}

function checkDailyDigest() {
    if (!hasNotificationPermission() || isDndActive()) return;
    if (localStorage.getItem(DAILY_DIGEST_ENABLED_KEY) !== '1') return;

    const todayStr = DateUtils.toLocalDateStr(new Date());
    if (localStorage.getItem(DAILY_DIGEST_SENT_KEY) === todayStr) return;

    const todayEvents = repo.getAll()
        .filter(e => !e.isCanceled && !e.isPlanned && e.start.split('T')[0] === todayStr)
        .sort((a, b) => a.start.localeCompare(b.start));

    localStorage.setItem(DAILY_DIGEST_SENT_KEY, todayStr);
    if (todayEvents.length === 0) return;

    const body = todayEvents.length === 1
        ? `${todayEvents[0].title}${todayEvents[0].heure ? ' · ' + todayEvents[0].heure : ''}`
        : todayEvents.slice(0, 4).map(e => `${e.heure ? e.heure + ' ' : ''}${e.title}`).join('\n') + (todayEvents.length > 4 ? `\n+${todayEvents.length - 4} autre(s)` : '');

    new Notification(`🌅 ${todayEvents.length} session${todayEvents.length > 1 ? 's' : ''} aujourd'hui`, { body, tag: 'daily-digest-' + todayStr });
    playNotificationSound();
}

// Panneau "Suivis individuellement" (abonnements ReminderService, par titre) : affiche la
// prochaine occurrence connue de chaque titre suivi, avec un bouton pour se désabonner.
function renderRemindersList() {
    const container = document.getElementById('reminders-list');
    const reminders = ReminderService.getAll();
    document.getElementById('btn-clear-all-reminders').classList.toggle('hidden', reminders.length === 0);

    if (reminders.length === 0) {
        container.innerHTML = `<div class="text-xxs text-slate-600 italic">Aucun événement suivi individuellement pour l'instant. Ouvrez-en un et cliquez sur "M'envoyer un rappel".</div>`;
        return;
    }

    const now = new Date();
    const all = repo.getAll();
    // Triés par prochaine occurrence (V2.2, QOL) - le plus proche en premier, ceux sans date
    // connue relégués en fin de liste plutôt que mélangés dans l'ordre d'abonnement d'origine.
    const withNext = reminders.map(({ title }) => ({
        title,
        next: all
            .filter(e => e.title === title && !e.isCanceled && new Date(e.start) > now)
            .sort((a, b) => a.start.localeCompare(b.start))[0] || null
    })).sort((a, b) => {
        if (!a.next && !b.next) return 0;
        if (!a.next) return 1;
        if (!b.next) return -1;
        return a.next.start.localeCompare(b.next.start);
    });

    container.innerHTML = withNext.map(({ title, next }) => {
        const nextLabel = next
            ? new Date(next.start).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) + (next.heure ? ' · ' + next.heure : '')
            : "Aucune prochaine date connue";
        // Compte à rebours (V2.3, QOL #2) : "dans 2j 4h" en plus de la date, pour ne pas avoir à
        // calculer soi-même l'écart avec aujourd'hui - voir formatCountdown dans utils/Format.js.
        const countdown = next ? formatCountdown(next.start, now) : null;
        return `
            <div class="glass-card flex items-center justify-between gap-2 p-2.5 rounded-xl">
                <div class="min-w-0">
                    <div class="text-xs font-bold text-slate-200 truncate">${escapeHtml(title)}</div>
                    <div class="text-xxs text-slate-500">Prochaine : ${escapeHtml(nextLabel)}${countdown ? ` <span class="text-indigo-400 font-bold">· ${escapeHtml(countdown)}</span>` : ''}</div>
                </div>
                <button data-remove-title="${escapeHtml(title)}" title="Ne plus suivre" aria-label="Ne plus suivre ${escapeHtml(title)}" class="shrink-0 text-slate-500 hover:text-rose-400 text-xs p-1.5 rounded-md hover:bg-rose-500/10 transition-all">✕</button>
            </div>
        `;
    }).join('');
}

// Sondage communautaire (V2.4) : seule brique dynamique du site, portée par un service n8n
// externe plutôt qu'un vrai backend (voir PollService.js/config.js) - le bouton reste caché
// tant qu'aucun sondage actif n'a été trouvé au chargement, pour ne jamais afficher un bouton
// mort si le service est en panne ou qu'il n'y a simplement rien à voter en ce moment.
let currentPoll = null;
// Rebranchées par setupPoll (appelées aussi par la connexion et l'onglet Sondages de l'Espace Admin).
let renderCurrentPoll = () => {};
let reloadPoll = () => {};
function setupPoll() {
    const overlay = document.getElementById('poll-overlay');
    const content = document.getElementById('poll-content');
    const btn = document.getElementById('btn-open-poll');

    // V3.2 : un vote = un compte Discord connecté (voir PollService.js) - les visiteurs voient
    // les résultats et une invitation à se connecter.
    const needsLogin = () => isAuthAvailable() && !getCurrentUser();
    const renderCurrent = () => {
        if (!currentPoll) return;
        renderPoll(content, currentPoll, getMyVote(currentPoll.id, currentPoll));
        if (needsLogin()) {
            content.insertAdjacentHTML('afterbegin', `
                <div class="mb-4 flex items-center justify-between gap-3 rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-xxs text-indigo-200">
                    <span>Connectez-vous avec Discord pour voter (un vote par membre).</span>
                    <button type="button" data-poll-login class="shrink-0 font-bold text-white bg-[#5865f2] hover:bg-[#4752c4] rounded-lg px-2.5 py-1 transition-all">Se connecter</button>
                </div>`);
        }
    };
    renderCurrentPoll = renderCurrent;

    const open = () => {
        renderCurrent();
        overlay.classList.remove('hidden');
        overlay.classList.add('flex');
    };
    const close = () => { overlay.classList.add('hidden'); overlay.classList.remove('flex'); };

    btn.addEventListener('click', open);
    document.getElementById('btn-close-poll').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    content.addEventListener('click', async (e) => {
        if (e.target.closest('[data-poll-login]')) {
            startDiscordLogin();
            return;
        }
        const optionBtn = e.target.closest('button[data-poll-option]');
        if (!optionBtn || !currentPoll) return;
        const chosen = optionBtn.dataset.pollOption;
        if (needsLogin()) {
            showToast('Connectez-vous avec Discord pour voter.', { icon: Icons.alertTriangle('w-3.5 h-3.5 shrink-0 text-amber-300') });
            return;
        }

        // Mise à jour optimiste (V2.4) : le round-trip vers n8n peut prendre 1-2 secondes, assez
        // pour qu'un écran figé donne l'impression que le clic n'a rien fait et pousse à
        // recliquer plusieurs fois. On affiche donc IMMÉDIATEMENT le tally comme si le vote était
        // déjà pris en compte (en retirant l'ancien vote de cette personne s'il y en avait un),
        // avec un spinner pendant que la vraie requête part en arrière-plan - remplacé par la
        // vraie réponse du serveur une fois arrivée (ou par un rollback silencieux si ça échoue,
        // voir renderCurrent() dans le else ci-dessous).
        const previousVote = getMyVote(currentPoll.id, currentPoll);
        const optimisticPoll = {
            ...currentPoll,
            options: currentPoll.options.map(o => {
                let count = o.count - (previousVote === o.label ? 1 : 0);
                if (o.label === chosen) count++;
                return { ...o, count };
            })
        };
        optimisticPoll.total = optimisticPoll.options.reduce((sum, o) => sum + o.count, 0);
        renderPoll(content, optimisticPoll, chosen, { pending: true });

        const updated = await submitVote(currentPoll.id, chosen);
        if (updated?.error === 'auth') {
            showToast('Session expirée : reconnectez-vous avec Discord pour voter.', { icon: Icons.alertTriangle('w-3.5 h-3.5 shrink-0 text-amber-300') });
            refreshCurrentUser();
        } else if (updated) {
            currentPoll = updated;
        } else {
            showToast('Vote non enregistré, réessayez plus tard.', { icon: Icons.xCircle('w-3.5 h-3.5 shrink-0 text-rose-300') });
        }
        renderCurrent();
    });

    // Vérifié une seule fois au chargement, pas de polling continu ensuite : un sondage reste
    // ouvert plusieurs heures/jours, pas besoin de solliciter en direct un service externe dont
    // on ne maîtrise pas l'hébergement juste pour rafraîchir la pastille "actif" du bouton.
    reloadPoll = () => fetchCurrentPoll().then(poll => {
        currentPoll = poll || null;
        btn.classList.toggle('hidden', !poll);
        if (!poll && !overlay.classList.contains('hidden')) close();
        else if (!overlay.classList.contains('hidden')) renderCurrent();
    }).catch(() => {});
    reloadPoll();
}

function setupRemindersOverlay() {
    const overlay = document.getElementById('reminders-overlay');
    const leadSelect = document.getElementById('reminder-lead-select');
    const open = () => {
        updateBlanketReminderButton();
        updateDailyDigestButton();
        updateNotifSoundButton();
        updateDndUI();
        leadSelect.value = String(getReminderLeadMinutes());
        renderRemindersList();
        updateReminderPingNote();
        overlay.classList.remove('hidden');
        overlay.classList.add('flex');
    };
    const close = () => { overlay.classList.add('hidden'); overlay.classList.remove('flex'); };

    document.getElementById('btn-open-reminders').addEventListener('click', open);
    document.getElementById('btn-close-reminders').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    document.getElementById('btn-toggle-all-reminders').addEventListener('click', toggleBlanketReminders);
    document.getElementById('btn-toggle-daily-digest').addEventListener('click', toggleDailyDigest);
    document.getElementById('btn-toggle-notif-sound').addEventListener('click', toggleNotifSound);

    leadSelect.addEventListener('change', () => {
        localStorage.setItem(NOTIF_LEAD_KEY, leadSelect.value);
    });

    // Ne pas déranger (QOL #19) : chaque bouton porte sa propre durée en heures
    // (data-dnd-hours), convertie en timestamp d'expiration stocké tel quel.
    document.getElementById('dnd-options').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-dnd-hours]');
        if (!btn) return;
        const hours = Number(btn.dataset.dndHours);
        localStorage.setItem(NOTIF_DND_UNTIL_KEY, String(Date.now() + hours * 3600000));
        updateDndUI();
    });
    document.getElementById('btn-clear-dnd').addEventListener('click', () => {
        localStorage.removeItem(NOTIF_DND_UNTIL_KEY);
        updateDndUI();
    });

    document.getElementById('reminders-list').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-remove-title]');
        if (!btn) return;
        ReminderService.remove(btn.dataset.removeTitle);
        renderRemindersList();
        updateUIState(); // Rafraîchit le badge 🔔 sur les tuiles concernées.
    });

    document.getElementById('btn-clear-all-reminders').addEventListener('click', () => {
        ReminderService.clear();
        renderRemindersList();
        updateUIState();
    });
}

function getNotifiedIds() {
    try {
        const parsed = JSON.parse(localStorage.getItem(NOTIF_NOTIFIED_KEY) || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

// Badge sur l'icône de l'app (QOL #10, Badging API) : nombre de sessions du jour, visible sur
// l'icône même app fermée/en arrière-plan (PWA installée - support variable selon plateforme,
// ignoré silencieusement si l'API n'existe pas, ex: Firefox). Rafraîchi au même rythme que les
// notifications (voir son appel dans checkUpcomingNotifications) pour rester à jour toute la
// journée, y compris après minuit (repasse à 0 puis recompte sur le nouveau "aujourd'hui").
function updatePwaBadge() {
    if (!('setAppBadge' in navigator)) return;
    const todayStr = DateUtils.toLocalDateStr(new Date());
    const count = repo.getAll().filter(e => !e.isCanceled && !e.isPlanned && e.start.split('T')[0] === todayStr).length;
    const setter = count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge();
    setter.catch(() => {});
}

// Cherche, sur TOUT le dépôt (pas les filtres actifs à l'écran : le rappel doit sonner pour
// n'importe quelle session à venir), les événements démarrant dans moins du délai configuré
// (voir getReminderLeadMinutes, QOL #8) et concernés par un rappel (global ou par abonnement
// individuel) et déclenche une notification navigateur une seule fois chacun. Vérifie aussi le
// résumé quotidien (QOL #9) et le badge d'icône (QOL #10) au passage, sur le même intervalle
// (voir son appel dans initApp).
// Alerte de changement (V2.3) : signale qu'un événement individuellement suivi (voir
// ReminderService) a changé d'heure ou a été annulé depuis la dernière visite - pas seulement
// "vous serez prévenu avant qu'il commence" (checkUpcomingNotifications ci-dessous), mais "ce que
// vous attendiez a bougé". Contrainte du site 100% statique (pas de backend, pas de push) : ne
// peut comparer qu'à la dernière fois que CETTE PAGE a été chargée (voir SUBSCRIPTION_SNAPSHOT_KEY),
// pas en temps réel pendant qu'un onglet reste ouvert sans être rechargé - suffisant pour la
// plupart des usages (on rouvre le site plutôt que de garder un onglet ouvert en permanence).
const SUBSCRIPTION_SNAPSHOT_KEY = 'reminders:snapshot';
function checkSubscriptionChanges() {
    const subs = ReminderService.getAll();
    let snapshot;
    try { snapshot = JSON.parse(localStorage.getItem(SUBSCRIPTION_SNAPSHOT_KEY) || '{}'); } catch { snapshot = {}; }
    if (subs.length === 0) { localStorage.setItem(SUBSCRIPTION_SNAPSHOT_KEY, '{}'); return; }

    const now = new Date();
    const all = repo.getAll();
    const nextSnapshot = {};

    subs.forEach(({ title }) => {
        const sameTitle = all.filter(e => e.title === title && !e.isPlanned);
        const nextReal = sameTitle
            .filter(e => !e.isCanceled && new Date(e.start) > now)
            .sort((a, b) => a.start.localeCompare(b.start))[0];
        if (nextReal) nextSnapshot[title] = { start: nextReal.start, heure: nextReal.heure || null };

        // Ne compare que si la précédente "prochaine occurrence connue" pour ce titre devrait
        // ENCORE être à venir aujourd'hui - sinon elle a simplement eu lieu normalement entre
        // temps, pas "changé".
        const prev = snapshot[title];
        if (!prev || new Date(prev.start) <= now) return;
        const stillThere = sameTitle.some(e => e.start === prev.start && !e.isCanceled);
        if (stillThere) return;

        const nowCanceled = sameTitle.some(e => e.start === prev.start && e.isCanceled);
        if (nowCanceled) {
            showToast(`🚫 "${title}" a été annulé`, { icon: Icons.xCircle('w-3.5 h-3.5 shrink-0 text-rose-300') });
        } else if (nextReal) {
            const dateLabel = new Date(nextReal.start).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
            showToast(`⏰ "${title}" a changé d'horaire : ${dateLabel}${nextReal.heure ? ' · ' + nextReal.heure : ''}`, { icon: Icons.bell('w-3.5 h-3.5 shrink-0 text-indigo-300') });
        }
    });

    localStorage.setItem(SUBSCRIPTION_SNAPSHOT_KEY, JSON.stringify(nextSnapshot));
}

function checkUpcomingNotifications() {
    checkDailyDigest();
    updatePwaBadge();
    if (!hasNotificationPermission() || isDndActive()) return;
    const now = new Date();
    const leadMs = getReminderLeadMinutes() * 60000;
    const notified = new Set(getNotifiedIds());

    const due = repo.getAll().filter(e => {
        if (e.isCanceled || e.isPlanned || notified.has(e.id) || !shouldRemindFor(e)) return false;
        const diff = new Date(e.start) - now;
        return diff > 0 && diff <= leadMs;
    });
    if (due.length === 0) return;

    due.forEach(e => {
        new Notification(`🔴 ${e.title}`, {
            body: `Commence dans ${Math.round((new Date(e.start) - now) / 60000)} min${e.heure ? ' · ' + e.heure : ''}`,
            tag: e.id
        });
        notified.add(e.id);
    });
    // Un seul son pour tout le lot (V2.3), pas un par événement dû : plusieurs
    // notifications simultanées ne doivent pas rejouer le même carillon en rafale.
    playNotificationSound();

    // Purge les ids de plus de 2 jours pour ne pas faire grossir indéfiniment le localStorage
    // (l'id embarque la date de début : "2026-07-14T20:00:00__Titre", voir EventGenerator).
    const cutoff = new Date(now.getTime() - 2 * 24 * 3600000);
    const pruned = [...notified].filter(id => new Date(id.split('T')[0]) >= cutoff);
    localStorage.setItem(NOTIF_NOTIFIED_KEY, JSON.stringify(pruned));
}

let kioskRefreshTimer = null;

// Mode Kiosque : showcase animé façon Netflix (voir KioskView.js), pensé pour un écran dédié
// affiché en continu (ex: partagé dans un salon vocal Discord) - pas un "vrai" currentViewMode,
// juste une bascule hidden/visible de #kiosk-view par-dessus la vue déjà active (peu importe
// laquelle), restaurée telle quelle à la sortie sans avoir à en sauvegarder l'état.
function renderKiosk() {
    renderKioskShowcase(document.getElementById('kiosk-view'), repo.getAll());
}

function enterKioskMode() {
    document.body.classList.add('kiosk-mode');
    document.getElementById('btn-exit-kiosk').classList.remove('hidden');
    document.documentElement.requestFullscreen?.().catch(() => {});

    document.getElementById('kiosk-view').classList.remove('hidden');
    renderKiosk();

    // Affichage passif potentiellement laissé ouvert des heures (voire des jours) sur un écran
    // dédié : sans ce rafraîchissement périodique, "Aujourd'hui" resterait figé sur le jour où
    // le Kiosque a été démarré, et un événement fraîchement Terminé continuerait à apparaitre
    // dans le défilement du mois. Pas de re-fetch réseau ici (juste un nouveau rendu depuis le
    // repo déjà chargé) : suffisant pour ces deux cas, sans risquer de perturber l'affichage
    // avec l'overlay de chargement en plein Kiosque.
    kioskRefreshTimer = setInterval(renderKiosk, 5 * 60 * 1000);
}

function exitKioskMode() {
    document.body.classList.remove('kiosk-mode');
    document.getElementById('btn-exit-kiosk').classList.add('hidden');
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    clearInterval(kioskRefreshTimer);
    kioskRefreshTimer = null;

    document.getElementById('kiosk-view').classList.add('hidden');
}

function setupKioskMode() {
    document.getElementById('btn-kiosk-mode').addEventListener('click', enterKioskMode);
    document.getElementById('btn-exit-kiosk').addEventListener('click', exitKioskMode);
    // La sortie plein écran par Échap (raccourci natif du navigateur) doit aussi
    // désactiver proprement le mode Kiosque (arrêter la rotation, réafficher les contrôles).
    document.addEventListener('fullscreenchange', () => {
        if (!document.fullscreenElement && document.body.classList.contains('kiosk-mode')) {
            exitKioskMode();
        }
    });
}

// Thème saisonnier (voir SeasonalTheme.js) : purement cosmétique (teinte de fond + pastille
// d'en-tête), jamais bloquant. Couvre désormais TOUTE l'année (V2.2, voir SEASONS dans
// SeasonalTheme.js) - toujours "compris en un coup d'oeil" via le badge + son survol (title), et
// signalé par un toast au moment où la saison change réellement (pas à chaque rechargement).
const SEASON_LAST_SEEN_KEY = 'seasonal-theme:lastSeenId';

// Dernier emoji de particule effectivement rendu (V2.2) : évite de reconstruire le nuage de
// particules (et de faire sauter leur animation en cours) quand refreshSeasonalTheme() est
// rappelé sans que la saison n'ait réellement changé (ex: réouverture du sélecteur sur "Auto").
let lastRenderedParticle = undefined;

/**
 * (Re)construit le nuage de particules discrètes de la saison active (❄️ à Noël/en hiver, 🍂 en
 * automne...) dans #seasonal-particles, voir le champ `particle` de SEASONS. Purement décoratif
 * et non-interactif (pointer-events:none sur le conteneur) : entièrement sauté sous
 * prefers-reduced-motion plutôt que figé, comme les autres animations d'ambiance de l'app.
 * @param {string|null} season
 */
function setupSeasonalParticles(season) {
    const container = document.getElementById('seasonal-particles');
    const cfg = season && SEASONS[season];
    const particle = cfg?.particle || null;

    if (particle === lastRenderedParticle) return;
    lastRenderedParticle = particle;
    container.innerHTML = '';

    if (!particle) return;
    if (!window.matchMedia('(prefers-reduced-motion: no-preference)').matches) return;

    const COUNT = 16;
    for (let i = 0; i < COUNT; i++) {
        const span = document.createElement('span');
        span.className = 'seasonal-particle';
        span.textContent = particle;
        span.style.left = `${Math.random() * 100}%`;
        span.style.fontSize = `${10 + Math.random() * 14}px`;
        span.style.setProperty('--particle-opacity', String(0.25 + Math.random() * 0.35));
        span.style.setProperty('--particle-drift', `${(Math.random() - 0.5) * 120}px`);
        const duration = 9 + Math.random() * 10;
        span.style.animationDuration = `${duration}s`;
        span.style.animationDelay = `-${Math.random() * duration}s`;
        container.appendChild(span);
    }
}

function refreshSeasonalTheme() {
    const season = resolveActiveSeason();
    const cfg = applySeasonalTheme(season);
    setupSeasonalParticles(season);
    const badge = document.getElementById('seasonal-badge');
    if (!cfg) {
        badge.classList.add('hidden');
        return;
    }
    badge.textContent = `${cfg.emoji} ${cfg.label}`;
    badge.title = cfg.note;
    badge.style.color = cfg.color;
    badge.style.borderColor = `${cfg.color}40`;
    badge.style.background = `${cfg.color}1a`;
    badge.classList.remove('hidden');

    // Un petit mot dans un toast (pas une vraie popup à fermer) quand la saison affichée vient de
    // changer par rapport au dernier chargement connu - jamais en mode forcé manuellement (ça
    // spammerait le toast à chaque rechargement d'une saison choisie exprès, pas juste "détectée").
    if (getManualOverride() === 'auto' && localStorage.getItem(SEASON_LAST_SEEN_KEY) !== season) {
        localStorage.setItem(SEASON_LAST_SEEN_KEY, season);
        showToast(`${cfg.emoji} ${cfg.label} — ${cfg.note}`);
    }
}

// Thème saisonnier : "Auto" (par défaut) suit la date réelle, ou un choix manuel (forcer un
// thème toute l'année, ou le désactiver complètement) via le sélecteur d'en-tête - persisté
// dans localStorage (voir SeasonalTheme.js). Cliquer le badge rappelle son petit mot (title déjà
// posé par refreshSeasonalTheme, sans effet réel au survol tactile sur mobile - ce clic couvre
// ce cas), il ne désactive rien : le sélecteur reste l'unique commande pour ça.
function setupSeasonalTheme() {
    const select = document.getElementById('theme-select');
    select.value = getManualOverride();
    refreshSeasonalTheme();

    select.addEventListener('change', () => {
        setManualOverride(select.value);
        refreshSeasonalTheme();
    });

    document.getElementById('seasonal-badge').addEventListener('click', () => {
        const season = resolveActiveSeason();
        const cfg = season && SEASONS[season];
        if (cfg) showToast(`${cfg.emoji} ${cfg.label} — ${cfg.note}`);
    });
}

// Thème clair/sombre (V2.2) : bascule manuelle indépendante du thème SAISONNIER ci-dessus (celui-
// ci ne fait que teinter le fond sombre par défaut, jamais l'inverser) - persisté en localStorage,
// posé en attribut sur <html> pour que tout le CSS clair (voir index.html) s'applique d'un coup.
const THEME_KEY = 'ui-theme';
function getStoredTheme() {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
}
function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    document.getElementById('theme-toggle-icon-moon').classList.toggle('theme-icon-hidden', theme === 'light');
    document.getElementById('theme-toggle-icon-sun').classList.toggle('theme-icon-hidden', theme !== 'light');
    // Couleur de la barre système/PWA (meta theme-color) : suit le thème actif, comme le reste du chrome.
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f4f5f7' : '#161b22');
}
function setupThemeToggle() {
    applyTheme(getStoredTheme());
    document.getElementById('btn-toggle-theme').addEventListener('click', () => {
        const next = getStoredTheme() === 'light' ? 'dark' : 'light';
        localStorage.setItem(THEME_KEY, next);
        applyTheme(next);
    });
}

// Menu déroulant "⋯" regroupant les outils d'organisateur (V2.2, voir #admin-tools-menu dans
// index.html) — même mécanique clic-dehors-pour-fermer que le popover du mini-calendrier
// (setupMiniCalendar) : pas un vrai overlay géré par setupEscapeToClose(), juste un petit menu.
function setupAdminToolsMenu() {
    const toggle = document.getElementById('btn-admin-tools-toggle');
    const dropdown = document.getElementById('admin-tools-dropdown');

    const closeDropdown = () => {
        dropdown.classList.add('hidden');
        toggle.setAttribute('aria-expanded', 'false');
    };
    const openDropdown = () => {
        dropdown.classList.remove('hidden');
        toggle.setAttribute('aria-expanded', 'true');
    };

    toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        if (dropdown.classList.contains('hidden')) openDropdown(); else closeDropdown();
    });
    dropdown.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', (e) => {
        if (!dropdown.classList.contains('hidden') && !dropdown.contains(e.target) && e.target !== toggle) closeDropdown();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !dropdown.classList.contains('hidden')) closeDropdown();
    });
}

// Compte & Espace Admin (V3.2) : connexion Discord gérée par l'API (voir DiscordAuth.js), qui
// renvoie un rôle - member (tout compte connecté : vote, anniversaire, pings de rappel), editor
// ("Rédacteur de la prog" : éditeur d'événements + Prog Builder), admin (tout, dont les rôles).
// L'interface ne fait que masquer/afficher : chaque action est re-vérifiée côté API.
const adminViews = {};
const ADMIN_TABS = [
    { id: 'dashboard', role: 'editor', container: 'admin-dashboard-content' },
    { id: 'stats', role: 'editor', container: 'admin-content' },
    { id: 'events', role: 'editor', container: 'admin-events-content' },
    { id: 'prog', role: 'editor', container: 'prog-builder-content' },
    { id: 'polls', role: 'admin', container: 'admin-polls-content' },
    { id: 'birthdays', role: 'admin', container: 'admin-birthdays-content' },
    { id: 'members', role: 'admin', container: 'admin-members-content' }
];
const MONTH_NAMES = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

function renderAccountUi() {
    const user = getCurrentUser();
    const editor = hasRole('editor');
    document.getElementById('btn-editor-fab')?.classList.toggle('hidden', !(editor && isApiEnabled()));
    // Boutons ✎ de la rédaction sur le calendrier : apparaissent / disparaissent avec la connexion.
    if (calendarInstance && CalendarView._lastEvents) CalendarView._applyEvents(calendarInstance, CalendarView._lastEvents);
    const panel = document.getElementById('account-panel');
    const toggle = document.getElementById('btn-admin-tools-toggle');
    const avatar = document.getElementById('account-toggle-avatar');
    const icon = document.getElementById('account-toggle-icon');

    if (user) {
        const name = escapeHtml(discordDisplayName(user));
        const roleColor = user.role === 'admin' ? 'text-amber-400' : user.role === 'editor' ? 'text-emerald-400' : 'text-slate-500';
        panel.innerHTML = `
            <div class="flex items-center gap-2">
                <img src="${escapeHtml(discordAvatarUrl(user))}" alt="" class="w-8 h-8 rounded-full shrink-0">
                <div class="min-w-0">
                    <div class="font-bold text-slate-200 truncate">${name}</div>
                    <div class="text-3xs ${roleColor}">${escapeHtml(ROLE_LABELS[user.role] || user.role)}</div>
                </div>
            </div>
            <form data-my-birthday class="mt-2 pt-2 border-t border-white/10 space-y-1.5">
                <div class="text-3xs font-bold text-slate-400">🎂 Mon anniversaire</div>
                <div class="flex items-center gap-1">
                    <select name="day" aria-label="Jour" class="bg-black/40 border border-white/10 rounded-md px-1 py-1 text-3xs text-slate-200 focus:outline-none focus:border-indigo-500">
                        <option value="">Jour</option>${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('')}
                    </select>
                    <select name="month" aria-label="Mois" class="flex-1 min-w-0 bg-black/40 border border-white/10 rounded-md px-1 py-1 text-3xs text-slate-200 focus:outline-none focus:border-indigo-500">
                        <option value="">Mois</option>${MONTH_NAMES.map((m, i) => `<option value="${i + 1}">${m}</option>`).join('')}
                    </select>
                </div>
                <div class="flex items-center gap-1">
                    <button type="submit" class="flex-1 text-3xs font-bold text-white bg-indigo-500/80 hover:bg-indigo-500 rounded-md px-2 py-1 transition-all">Enregistrer</button>
                    <button type="button" data-my-birthday-delete class="hidden text-3xs font-bold text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 rounded-md px-2 py-1 transition-all">Retirer</button>
                </div>
            </form>
            ${editor ? '' : `<p class="text-3xs text-slate-500 mt-2 leading-relaxed">Rédacteur de la prog ? Transmettez cet identifiant à un admin : <code class="select-all text-slate-300">${escapeHtml(user.id)}</code></p>`}
        `;
        loadMyBirthday(panel.querySelector('[data-my-birthday]'));
        avatar.src = discordAvatarUrl(user);
        avatar.classList.remove('hidden');
        icon.classList.add('hidden');
        toggle.classList.toggle('ring-2', editor);
        toggle.classList.toggle('ring-amber-400/60', editor);
        toggle.title = `${discordDisplayName(user)} · ${ROLE_LABELS[user.role] || user.role}`;
    } else {
        panel.innerHTML = `
            <div class="font-bold text-slate-200">Mon compte</div>
            <p class="text-3xs text-slate-500 mt-1 leading-relaxed">${isAuthAvailable()
                ? 'Connectez-vous avec Discord pour voter aux sondages, ajouter votre anniversaire et recevoir un ping Discord pour vos rappels.'
                : "Connexion indisponible : l'API n'est pas configurée (CONFIG.API_URL)."}</p>
        `;
        avatar.classList.add('hidden');
        icon.classList.remove('hidden');
        toggle.classList.remove('ring-2', 'ring-amber-400/60');
        toggle.title = 'Mon compte (connexion Discord)';
    }

    const items = document.getElementById('admin-tools-items');
    items.classList.toggle('hidden', !editor);
    items.classList.toggle('flex', editor);
    const login = document.getElementById('btn-discord-login');
    login.classList.toggle('hidden', Boolean(user));
    login.disabled = !isAuthAvailable();
    login.classList.toggle('opacity-50', !isAuthAvailable());
    document.getElementById('btn-discord-logout').classList.toggle('hidden', !user);
    document.getElementById('admin-anomaly-dot').classList.toggle('hidden', !editor || dataAnomalies.length === 0);

    // Onglets selon le rôle ; déconnexion/rétrogradation pendant que l'Espace Admin est ouvert : on le referme.
    document.querySelectorAll('[data-admin-tab]').forEach(btn => {
        const tab = ADMIN_TABS.find(t => t.id === btn.dataset.adminTab);
        btn.classList.toggle('hidden', !tab || !hasRole(tab.role));
    });
    if (!editor) document.getElementById('admin-overlay').classList.add('hidden');
}

async function loadMyBirthday(form) {
    if (!form) return;
    const del = form.querySelector('[data-my-birthday-delete]');
    try {
        const { birthday } = await api('/api/v1/me/birthday');
        if (birthday) {
            form.day.value = String(birthday.day);
            form.month.value = String(birthday.month);
            del.classList.remove('hidden');
        }
    } catch { /* hors ligne : le formulaire reste vide */ }

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!form.day.value || !form.month.value) {
            showToast('Choisissez un jour et un mois.');
            return;
        }
        try {
            await api('/api/v1/me/birthday', { method: 'PUT', json: { day: Number(form.day.value), month: Number(form.month.value) } });
            del.classList.remove('hidden');
            showToast('Anniversaire enregistré 🎂', { icon: Icons.checkCircle('w-4 h-4 text-emerald-400 shrink-0') });
            refreshBirthdays();
        } catch (err) {
            showToast(`Enregistrement impossible : ${escapeHtml(err.message)}`, { icon: Icons.alertTriangle('w-4 h-4 text-rose-400 shrink-0'), duration: 5000 });
        }
    });
    del.addEventListener('click', async () => {
        try {
            await api('/api/v1/me/birthday', { method: 'DELETE' });
            form.reset();
            del.classList.add('hidden');
            showToast('Anniversaire retiré');
            refreshBirthdays();
        } catch (err) {
            showToast(`Suppression impossible : ${escapeHtml(err.message)}`, { icon: Icons.alertTriangle('w-4 h-4 text-rose-400 shrink-0'), duration: 5000 });
        }
    });
}

// Rappels (V3.2) : une fois connecté, la liste des événements suivis est synchronisée avec l'API,
// qui envoie un ping Discord (<@id>) via webhook au moment du rappel - en plus des notifications
// navigateur, qui ne fonctionnent que si le site est ouvert.
let reminderSyncTimer = null;
let reminderPingsEnabled = false;

function pushRemindersToApi() {
    if (!getCurrentUser()) return;
    clearTimeout(reminderSyncTimer);
    reminderSyncTimer = setTimeout(async () => {
        try {
            const res = await api('/api/v1/me/reminders', {
                method: 'PUT',
                json: { titles: ReminderService.getAll().map(r => r.title), leadMinutes: getReminderLeadMinutes() }
            });
            reminderPingsEnabled = Boolean(res.pingsEnabled);
        } catch { /* réessayé au prochain changement */ }
    }, 600);
}

async function pullRemindersFromApi() {
    try {
        const remote = await api('/api/v1/me/reminders');
        reminderPingsEnabled = Boolean(remote.pingsEnabled);
        const local = ReminderService.getAll().map(r => r.title);
        const merged = [...new Set([...local, ...(remote.titles || [])])];
        if (merged.length !== local.length) ReminderService.replaceTitles(merged);
        // Pas de délai local explicite : on reprend celui du compte (autre appareil).
        if (!localStorage.getItem(NOTIF_LEAD_KEY) && remote.leadMinutes) localStorage.setItem(NOTIF_LEAD_KEY, String(remote.leadMinutes));
        const remoteSet = new Set(remote.titles || []);
        if (merged.length !== remoteSet.size || merged.some(t => !remoteSet.has(t)) || remote.leadMinutes !== getReminderLeadMinutes()) {
            pushRemindersToApi();
        }
    } catch { /* hors ligne */ }
    updateReminderPingNote();
}

function updateReminderPingNote() {
    const note = document.getElementById('reminder-ping-note');
    if (!note) return;
    const user = getCurrentUser();
    if (!isAuthAvailable()) {
        note.classList.add('hidden');
        return;
    }
    note.classList.remove('hidden');
    note.innerHTML = user
        ? (reminderPingsEnabled
            ? `🔔 Connecté en tant que <strong class="text-slate-200">${escapeHtml(discordDisplayName(user))}</strong> : vous recevrez aussi un ping sur le Discord pour chaque événement suivi, même site fermé.`
            : "🔕 Pings Discord pas encore activés sur le serveur : seules les notifications navigateur s'appliquent.")
        : `💡 <button type="button" data-reminder-login class="underline text-indigo-300 hover:text-indigo-200">Connectez-vous avec Discord</button> pour recevoir un ping sur le Discord à chaque rappel, même site fermé.`;
}

function setupReminderSync() {
    ReminderService.setSyncHandler(() => pushRemindersToApi());
    document.getElementById('reminder-lead-select')?.addEventListener('change', () => pushRemindersToApi());
    document.getElementById('reminder-ping-note')?.addEventListener('click', (e) => {
        if (e.target.closest('[data-reminder-login]')) startDiscordLogin();
    });
}

async function refreshBirthdays() {
    try {
        birthdaysList = await fetchBirthdays();
        updateUIState();
    } catch { /* l'affichage existant reste en place */ }
}

async function setupAdminMode() {
    const overlay = document.getElementById('admin-overlay');
    const content = document.getElementById('admin-content');
    const tabs = [...document.querySelectorAll('[data-admin-tab]')];

    // Boutons câblés AVANT l'attente de l'API : le menu reste utilisable même si elle traîne.
    document.getElementById('btn-discord-login').addEventListener('click', startDiscordLogin);
    document.getElementById('btn-discord-logout').addEventListener('click', async () => {
        await logoutDiscord();
        showToast('Déconnecté');
    });

    const onPlanningChanged = async () => {
        await loadData({ quiet: true });
        adminViews.prog?.refresh();
        adminViews.dashboard?.refresh();
    };

    const mountTab = (id, root) => {
        switch (id) {
            case 'dashboard': return mountEditorDashboard(root, { getAnomalies: () => dataAnomalies, openTab: (id) => selectTab(id), onPlanningChanged });
            case 'events': return mountEventEditor(root, { onPlanningChanged });
            case 'prog': return mountProgBuilder(root, () => repo.getAll());
            case 'polls': return mountPollsAdmin(root, { onChanged: () => reloadPoll() });
            case 'birthdays': return mountBirthdaysAdmin(root, { onChanged: refreshBirthdays });
            case 'members': return mountMembersAdmin(root, {
                onPlanningChanged,
                onSelfChanged: () => { refreshCurrentUser(); refreshBirthdays(); }
            });
            default: return null;
        }
    };

    const selectTab = (id) => {
        const tab = ADMIN_TABS.find(t => t.id === id && hasRole(t.role)) || ADMIN_TABS[0];
        tabs.forEach(btn => {
            const active = btn.dataset.adminTab === tab.id;
            btn.classList.toggle('bg-amber-500/20', active);
            btn.classList.toggle('text-amber-200', active);
            btn.classList.toggle('text-slate-400', !active);
            btn.setAttribute('aria-selected', String(active));
        });
        ADMIN_TABS.forEach(t => document.getElementById(t.container)?.classList.toggle('hidden', t.id !== tab.id));
        if (tab.id === 'stats') {
            renderAdminView(content, repo.getAll(), dataAnomalies);
            return;
        }
        if (adminViews[tab.id]) adminViews[tab.id].refresh();
        else adminViews[tab.id] = mountTab(tab.id, document.getElementById(tab.container));
    };
    tabs.forEach(btn => btn.addEventListener('click', () => selectTab(btn.dataset.adminTab)));

    const openAdmin = async (tab = 'dashboard') => {
        // Rôle re-lu à chaque ouverture : il a pu changer (ou la session expirer) depuis le chargement.
        await refreshCurrentUser();
        if (!hasRole('editor')) {
            showToast('Accès réservé aux rédacteurs de la prog et aux admins connectés avec Discord.');
            return;
        }
        selectTab(tab);
        overlay.classList.remove('hidden');
    };

    document.getElementById('btn-admin-view').addEventListener('click', () => openAdmin('dashboard'));
    document.getElementById('btn-prog-builder').addEventListener('click', () => openAdmin('prog'));

    // Rédaction directement depuis le calendrier et les fiches (voir EditorQuickActions.js) :
    // bouton ＋, clic sur un créneau vide, ✎ / clic droit sur un événement, barre dans la fiche.
    const openEditorWith = async (fn) => {
        await openAdmin('events');
        if (!hasRole('editor') || !adminViews.events) return;
        await adminViews.events.ready;
        fn(adminViews.events);
    };
    const quickActions = createEditorQuickActions({
        openEditorRow: (id) => openEditorWith(view => view.openRow(id)),
        openEditorNew: (row) => openEditorWith(view => view.openNew(row)),
        onChanged: () => onPlanningChanged()
    });
    CalendarView.editorHooks = {
        canEdit: quickActions.canEdit,
        onEventMenu: (ev, point) => quickActions.menuFor(ev, point),
        onCreate: (date, time, point) => quickActions.createMenu(date, time, point)
    };
    ModalView.onOpen = (ev) => quickActions.renderModalBar(ev, document.getElementById('modal-editor-actions'), { beforeAction: () => ModalView.hide() });
    document.getElementById('btn-editor-fab')?.addEventListener('click', () => openEditorWith(view => view.openNew({})));

    document.getElementById('btn-close-admin').addEventListener('click', () => {
        overlay.classList.add('hidden');
    });

    // Lignes d'anomalies cliquables (V2.2, QOL) quand un événement correspondant a pu être
    // retrouvé (voir renderAnomaliesSection dans AdminView.js) - ferme l'Admin avant d'ouvrir la
    // modale (ModalView z-50 est sous Admin z-60, resterait invisible sinon).
    content.addEventListener('click', (e) => {
        const row = e.target.closest('[data-event-id]');
        if (!row) return;
        overlay.classList.add('hidden');
        openEventById(row.dataset.eventId);
    });

    let previousUserId = null;
    onAuthChange((user) => {
        renderAccountUi();
        updateReminderPingNote();
        reloadPoll();
        const id = user?.id || null;
        if (id && id !== previousUserId) pullRemindersFromApi();
        previousUserId = id;
    });
    setupReminderSync();

    // Retour de Discord (#login=ok|error) : traité sans bloquer le reste de l'initialisation.
    const redirect = await initAuth();
    if (redirect.status === 'ok') {
        const user = getCurrentUser();
        if (user) {
            showToast(`Connecté en tant que ${escapeHtml(discordDisplayName(user))} · ${escapeHtml(ROLE_LABELS[user.role] || user.role)}`, { icon: Icons.checkCircle('w-4 h-4 text-emerald-400 shrink-0'), duration: 4000 });
        } else {
            showToast("Connexion Discord réussie mais le cookie de session n'a pas été accepté par le navigateur.", { icon: Icons.alertTriangle('w-4 h-4 text-rose-400 shrink-0'), duration: 6000 });
        }
    } else if (redirect.status === 'error') {
        showToast(`Connexion Discord échouée : ${escapeHtml(LOGIN_ERROR_MESSAGES[redirect.reason] || redirect.reason)}`, { icon: Icons.xCircle('w-3.5 h-3.5 shrink-0 text-rose-300'), duration: 5000 });
    }
}

let currentRetrospectiveYear = null;
// "Toute l'histoire" (V2.4, "9") : bascule entre le détail d'une année (renderRetrospective,
// par défaut) et le résumé multi-années (renderAllYearsHistory) - voir btn-retro-history dans
// setupRetrospective. Remise à false à chaque (ré)ouverture de l'overlay.
let retroShowingHistory = false;
// Événements du dernier mois/jour de semaine ouvert en détail (voir openBucketDetail) :
// indexé de la même façon que le rendu, pour retrouver l'objet complet au clic sur une carte.
let bucketDetailCache = [];
// D'où vient le détail actuellement affiché (V2.2, voir renderBucketBreadcrumb) : conditionne le
// texte du fil d'ariane ET le comportement du bouton "retour" (closeBucketDetail) puisque les
// deux parents possibles ne se comportent pas pareil - la Rétrospective reste visible en dessous
// (bucket-detail-overlay est simplement posé par-dessus, même z-index empilable), alors que le
// Profil organisateur, lui, est explicitement masqué avant l'ouverture du détail (voir
// openOrganizerWeekdayDetail) et doit donc être explicitement réaffiché au retour.
let bucketDetailOrigin = null;

/** Fil d'ariane "vous êtes ici" du détail mois/jour de semaine : 1er segment cliquable = retour au parent. */
function renderBucketBreadcrumb(parentLabel, currentLabel) {
    document.getElementById('bucket-detail-breadcrumb').innerHTML = `
        <button id="bucket-detail-breadcrumb-back" class="hover:text-indigo-300 transition-colors">${escapeHtml(parentLabel)}</button>
        <span aria-hidden="true">›</span>
        <span class="text-slate-300">${escapeHtml(currentLabel)}</span>
    `;
}

/** Rend bucketDetailCache (déjà rempli par l'appelant) dans #bucket-detail-title/#bucket-detail-content et affiche l'overlay - factorisé entre les 4 origines possibles (mois/jour de semaine × rétrospective/profil, + "événement récurrent" ci-dessous). */
function fillBucketDetailOverlay(titleText) {
    document.getElementById('bucket-detail-title').textContent = titleText;
    document.getElementById('bucket-detail-content').innerHTML = bucketDetailCache.map((e, idx) => {
        const readableDate = new Date(e.start).toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
        return `<div class="cursor-pointer" data-idx="${idx}">${renderEventCard(e, readableDate, 'bucket-detail')}</div>`;
    }).join('');
    document.getElementById('bucket-detail-overlay').classList.remove('hidden');
}

/**
 * Liste complète (et non plus seulement le résumé "top 3" de l'infobulle) des sessions d'un
 * mois ou jour de semaine de la rétrospective, ouverte au clic sur une barre des graphiques
 * (voir renderHoverBarChart dans RetrospectiveView.js).
 */
function openBucketDetail(kind, label, index) {
    bucketDetailCache = getBucketEvents(repo.getAll(), currentRetrospectiveYear, kind, index);
    bucketDetailOrigin = 'retrospective';
    renderBucketBreadcrumb(`Rétrospective ${currentRetrospectiveYear}`, label);
    const count = bucketDetailCache.length;
    fillBucketDetailOverlay(`${label} ${currentRetrospectiveYear} · ${count} session${count > 1 ? 's' : ''}`);
}

// Toutes les occurrences d'un même titre (voir renderMostRecurringEvent dans RetrospectiveView.js,
// V2.2 : "augmenter les interactions" de la rétrospective) - ouvert au clic sur la tuile "l'évènement
// qui revient le plus", pour lister ses séances au lieu de se contenter du résumé (nombre + durée).
function openRetroRecurringDetail(title) {
    bucketDetailCache = repo.getAll()
        .filter(e => !e.isCanceled && !e.isPlanned && new Date(e.start).getFullYear() === currentRetrospectiveYear && e.title === title)
        .sort((a, b) => new Date(b.start) - new Date(a.start));
    bucketDetailOrigin = 'retrospective';
    renderBucketBreadcrumb(`Rétrospective ${currentRetrospectiveYear}`, title);
    fillBucketDetailOverlay(`${title} · ${bucketDetailCache.length} session${bucketDetailCache.length > 1 ? 's' : ''}`);
}

// Ouvre l'événement (poster/carte "premier/dernier moment") référencé par data-event-id dans les
// sections enrichies de la rétrospective/du profil organisateur (V2.2) - recherche dans TOUT le
// dépôt plutôt que dans un sous-ensemble : ces tuiles montrent un événement précis et unique,
// identifié par son id stable, pas une position dans une liste filtrée qui pourrait avoir bougé.
function openEventById(id) {
    const event = repo.getAll().find(e => e.id === id);
    if (event) ModalView.open(event);
}

// Lance une recherche par tag depuis un tag cliqué dans la rétrospective/le profil organisateur
// (V2.2) - même geste que le clic sur un tag DANS la modale d'événement (voir ModalView.init),
// pour que "cliquer un tag" se comporte pareil partout dans l'app.
function applyTagSearchFromOverlay(tag) {
    document.getElementById('recherche').value = `#${tag}`;
    document.getElementById('btn-clear-search').classList.remove('hidden');
    document.getElementById('search-icon').classList.add('hidden');
    currentSearchQuery = `#${tag}`;
    updateUIState();
}

// Sessions du dernier organisateur ouvert en profil (voir openOrganizerProfile) : indexé de la
// même façon que le rendu, pour retrouver l'objet complet au clic sur une carte.
let organizerProfileCache = [];
// Mêmes sessions que organizerProfileCache mais non triées (juste facts.realSessions) : source
// pour le filtrage par jour de semaine du graphique "hostWeekday" (voir openOrganizerWeekdayDetail).
let organizerWeekdayCache = [];
// Organisateur actuellement affiché (nom tel que cliqué + facts déjà calculées) : lu par les
// boutons d'export .ics/image du profil (pas besoin de tout recalculer à leur propre clic).
let currentOrganizerHostName = null;
let currentOrganizerFacts = null;

// Fiche de lieu (vue Carte, voir openLocationProfile) : même idée que le profil organisateur
// ci-dessus, mais deux caches séparés (à venir / historique) puisque ce sont deux sections
// distinctes de la fiche plutôt qu'une seule liste unique.
let locationProfileUpcomingCache = [];
let locationProfileHistoryCache = [];
let currentLocationKey = null;

/**
 * Mini-profil d'un organisateur (toutes années confondues) : total de sessions/temps animé,
 * répartition par catégorie/tags/moment de la journée, jour de semaine préféré, événement qui
 * revient le plus, premier/dernier moment, mur des affiches, badges personnels (réutilise
 * BadgeService/computeOrganizerFacts - même mécanique que la rétrospective annuelle), et la
 * liste complète de ses sessions. Ouvert depuis le "Top organisateurs" de la sidebar ou le
 * champ "Organisé par" de la modale d'un événement.
 * @param {string} hostName - Nom tel que cliqué (pas forcément déjà normalisé)
 */
function openOrganizerProfile(hostName) {
    if (!hostName) return;
    const normalized = hostName.trim().toLowerCase();
    const allEvents = repo.getAll();
    const facts = computeOrganizerFacts(allEvents, normalized);

    organizerProfileCache = [...facts.realSessions].sort((a, b) => new Date(b.start) - new Date(a.start));
    organizerWeekdayCache = facts.realSessions;
    currentOrganizerHostName = hostName;
    currentOrganizerFacts = facts;

    // Lien direct partageable (QOL #13, ?host=<nom>), même mécanique que ModalView pour
    // ?event=<id> : remplace l'entrée d'historique courante plutôt que d'en empiler une.
    const url = new URL(window.location.href);
    url.searchParams.set('host', hostName);
    window.history.replaceState(null, '', url);

    const currentYear = new Date().getFullYear();
    const yearStats = StatsService.compute(allEvents.filter(e => new Date(e.start).getFullYear() === currentYear));
    const isTopHostThisYear = (topN(yearStats.byHost, 1)[0] || [])[0] === normalized;

    document.getElementById('organizer-profile-title').innerHTML = `<span class="inline-flex items-center gap-2">${renderAvatarInitials(hostName, 'w-6 h-6 text-2xs')}<span class="capitalize">${escapeHtml(hostName)}</span></span>`;
    document.getElementById('organizer-profile-summary').innerHTML = `
        <div class="grid grid-cols-3 sm:grid-cols-5 gap-3 mb-3">
            <div class="glass-panel rounded-xl p-3 text-center">
                <div id="op-stat-sessions" class="text-xl font-black text-white">0</div>
                <div class="text-3xs uppercase tracking-wider text-slate-500 mt-0.5">Sessions organisées</div>
            </div>
            <div class="glass-panel rounded-xl p-3 text-center">
                <div id="op-stat-time" class="text-xl font-black text-indigo-400">${formatMinutes(0)}</div>
                <div class="text-3xs uppercase tracking-wider text-slate-500 mt-0.5">Temps animé (cumulé)</div>
            </div>
            <div class="glass-panel rounded-xl p-3 text-center">
                <div id="op-stat-types" class="text-xl font-black text-white">0</div>
                <div class="text-3xs uppercase tracking-wider text-slate-500 mt-0.5">Types différents</div>
            </div>
            <div class="glass-panel rounded-xl p-3 text-center">
                <div id="op-stat-reliability" class="text-xl font-black text-emerald-400">0%</div>
                <div class="text-3xs uppercase tracking-wider text-slate-500 mt-0.5">Sessions maintenues</div>
            </div>
            <div class="glass-panel rounded-xl p-3 text-center">
                <div id="op-stat-streak" class="text-xl font-black text-white">0</div>
                <div class="text-3xs uppercase tracking-wider text-slate-500 mt-0.5">${facts.streak > 1 ? "Semaines d'affilée (record)" : 'Semaine active'}</div>
            </div>
        </div>
        ${isTopHostThisYear ? `<div class="inline-flex items-center gap-1.5 w-full justify-center text-xs font-bold text-amber-300 mb-3">${Icons.crown('w-3.5 h-3.5 shrink-0')}MVP de ${currentYear}</div>` : ''}
        ${renderBadgeShelf(computeBadges(facts))}
    `;
    animateCountUp(document.getElementById('op-stat-sessions'), facts.totalSessions);
    animateCountUp(document.getElementById('op-stat-time'), facts.totalTime, formatMinutes);
    animateCountUp(document.getElementById('op-stat-types'), facts.distinctTypes);
    animateCountUp(document.getElementById('op-stat-reliability'), facts.reliabilityPct, (n) => `${n}%`);
    animateCountUp(document.getElementById('op-stat-streak'), facts.streak);

    // Sections enrichies : mêmes briques que la rétrospective annuelle (voir RetrospectiveView.js),
    // réutilisées telles quelles mais recentrées sur les seules sessions de CET organisateur.
    // "hostWeekday" (au lieu de "weekday") distingue ce graphique de celui de la rétrospective
    // annuelle : son clic doit filtrer organizerWeekdayCache, pas rouvrir getBucketEvents (qui
    // ne connaît qu'une année et tous organisateurs confondus).
    const weekdayChart = facts.weekdayBuckets.some(b => b.count > 0)
        ? renderHoverBarChart(WEEKDAY_LABELS, facts.weekdayBuckets, Icons.calendarDays('w-4 h-4 shrink-0'), (peak) => `Jour préféré pour organiser : ${peak}`, 'hostWeekday')
        : '';
    document.getElementById('organizer-profile-sections').innerHTML = [
        renderCategoryBreakdown(facts.stats.byCategory),
        weekdayChart,
        renderTimeOfDayBreakdown(facts.realSessions),
        renderMostRecurringEvent(facts.realSessions),
        renderTopTags(facts.stats.byTag),
        renderBookendCards(facts.realSessions, {
            first: 'Premier moment organisé',
            last: 'Dernier moment organisé',
            only: 'Le seul moment organisé',
            showYear: true
        }),
        renderPosterWall(facts.realSessions)
    ].filter(Boolean).join('');

    document.getElementById('organizer-profile-content').innerHTML = organizerProfileCache.map((e, idx) => {
        const readableDate = new Date(e.start).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
        return `<div class="cursor-pointer" data-idx="${idx}">${renderEventCard(e, readableDate, 'organizer-profile')}</div>`;
    }).join('');

    document.getElementById('organizer-profile-overlay').classList.remove('hidden');
}

// Sessions du dernier jour de semaine ouvert en détail depuis LE PROFIL D'UN ORGANISATEUR (pas
// depuis la rétrospective annuelle, voir openBucketDetail) : toutes années confondues, propres
// à ce seul organisateur - un compartiment que getBucketEvents() ne sait pas produire (année +
// tous organisateurs confondus).
function openOrganizerWeekdayDetail(label, index) {
    bucketDetailCache = organizerWeekdayCache
        .filter(e => (new Date(e.start).getDay() + 6) % 7 === index)
        .sort((a, b) => new Date(b.start) - new Date(a.start));
    bucketDetailOrigin = 'organizer';
    renderBucketBreadcrumb(`Profil de ${currentOrganizerHostName}`, label);
    // Ferme le profil avant d'ouvrir le détail (ModalView/bucket-detail-overlay ne sont pas
    // empilables par z-index avec ce panneau, voir bucketDetailOrigin plus haut).
    document.getElementById('organizer-profile-overlay').classList.add('hidden');
    fillBucketDetailOverlay(`${label} · ${bucketDetailCache.length} session${bucketDetailCache.length > 1 ? 's' : ''}`);
}

// Même idée qu'openRetroRecurringDetail, mais recentrée sur CET organisateur (toutes années
// confondues, voir currentOrganizerFacts.realSessions déjà scopé par openOrganizerProfile).
function openHostRecurringDetail(title) {
    bucketDetailCache = (currentOrganizerFacts?.realSessions || [])
        .filter(e => e.title === title)
        .sort((a, b) => new Date(b.start) - new Date(a.start));
    bucketDetailOrigin = 'organizer';
    renderBucketBreadcrumb(`Profil de ${currentOrganizerHostName}`, title);
    document.getElementById('organizer-profile-overlay').classList.add('hidden');
    fillBucketDetailOverlay(`${title} · ${bucketDetailCache.length} session${bucketDetailCache.length > 1 ? 's' : ''}`);
}

function setupOrganizerProfile() {
    const overlay = document.getElementById('organizer-profile-overlay');
    const close = () => {
        overlay.classList.add('hidden');
        const url = new URL(window.location.href);
        url.searchParams.delete('host');
        window.history.replaceState(null, '', url);
        currentOrganizerHostName = null;
        currentOrganizerFacts = null;
    };

    document.getElementById('btn-close-organizer-profile').addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) { close(); return; }
        const bar = e.target.closest('[data-bucket-kind="hostWeekday"]');
        if (bar) { openOrganizerWeekdayDetail(bar.dataset.bucketLabel, Number(bar.dataset.bucketIndex)); return; }
        // Sections enrichies cliquables (V2.2, "augmenter les interactions") : mêmes
        // data-attributes que la rétrospective annuelle, voir RetrospectiveView.js.
        const recurringTile = e.target.closest('[data-recurring-title]');
        if (recurringTile) { openHostRecurringDetail(recurringTile.dataset.recurringTitle); return; }
        const tagBtn = e.target.closest('button[data-tag]');
        if (tagBtn) { close(); applyTagSearchFromOverlay(tagBtn.dataset.tag); return; }
        const eventTile = e.target.closest('[data-event-id]');
        if (eventTile) { close(); openEventById(eventTile.dataset.eventId); return; }
        const card = e.target.closest('[data-idx]');
        if (!card) return;
        const ev = organizerProfileCache[Number(card.dataset.idx)];
        if (ev) { close(); ModalView.open(ev); }
    });

    // Export .ics des seules sessions de cet organisateur (QOL #4) - réutilise IcsExporter
    // telle quelle, comme l'export global de l'en-tête, juste sur un lot d'événements différent.
    document.getElementById('btn-organizer-export-ics').addEventListener('click', () => {
        if (!currentOrganizerFacts) return;
        const filename = `planning-${currentOrganizerHostName.toLowerCase().replace(/\s+/g, '-')}-2gelog.ics`;
        IcsExporter.download(currentOrganizerFacts.realSessions, filename);
    });

    // Image récap partageable (QOL #12) - voir generateOrganizerRecapImage.
    document.getElementById('btn-organizer-export-image').addEventListener('click', () => {
        if (!currentOrganizerFacts || !currentOrganizerHostName) return;
        generateOrganizerRecapImage(currentOrganizerHostName, currentOrganizerFacts);
    });

    // Lien direct vers ce profil (QOL #13, ?host=<nom>) - même geste que 🔗 dans la modale
    // d'un événement (copie, ou repli sur window.prompt si le presse-papiers est indisponible).
    document.getElementById('btn-organizer-copy-link').addEventListener('click', async () => {
        if (!currentOrganizerHostName) return;
        const url = new URL(window.location.href);
        url.searchParams.set('host', currentOrganizerHostName);
        try {
            await navigator.clipboard.writeText(url.href);
            showToast('Lien copié !', { icon: Icons.link('w-3.5 h-3.5 shrink-0 text-indigo-300') });
        } catch {
            window.prompt("Copiez ce lien :", url.href);
        }
    });

    // Délégation de clic sur le "Top organisateurs" de la sidebar (voir renderDashboardStats).
    document.getElementById('stat-hosts-container').addEventListener('click', (e) => {
        const row = e.target.closest('[data-host]');
        if (row) openOrganizerProfile(row.dataset.host);
    });
}

/**
 * Fiche d'un lieu de meetup IRL (vue Carte, refonte V2.2) : résumé + sessions à venir + tout
 * l'historique - toujours calculée sur TOUT le dépôt (comme le profil organisateur), pas les
 * événements actuellement filtrés à l'écran, pour rester une vraie mémoire du lieu.
 * @param {string} cityKey - Clé ville normalisée (voir CityCoordinates.js), ex: "montpellier"
 */
function openLocationProfile(cityKey) {
    if (!cityKey) return;
    const byCity = groupEventsByCity(repo.getAll());
    const cityEvents = byCity.get(cityKey) || [];
    const todayStr = DateUtils.toLocalDateStr(new Date());

    const upcoming = cityEvents
        .filter(e => !e.isCanceled && e.start.split('T')[0] >= todayStr)
        .sort((a, b) => a.start.localeCompare(b.start));
    const history = cityEvents
        .filter(e => e.isCanceled || e.start.split('T')[0] < todayStr)
        .sort((a, b) => new Date(b.start) - new Date(a.start));

    locationProfileUpcomingCache = upcoming;
    locationProfileHistoryCache = history;
    currentLocationKey = cityKey;

    // Lien direct partageable (?lieu=<clé>), même mécanique que ?host= pour le profil organisateur.
    const url = new URL(window.location.href);
    url.searchParams.set('lieu', cityKey);
    window.history.replaceState(null, '', url);

    document.querySelector('#location-profile-title span').textContent = cityLabel(cityKey);

    const realHistory = history.filter(e => !e.isCanceled);
    const first = [...realHistory].sort((a, b) => a.start.localeCompare(b.start))[0];
    document.getElementById('location-profile-summary').innerHTML = `
        <div class="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-1">
            <div class="glass-panel rounded-xl p-3 text-center">
                <div id="lp-stat-total" class="text-xl font-black text-white">0</div>
                <div class="text-3xs uppercase tracking-wider text-slate-500 mt-0.5">Sessions au total</div>
            </div>
            <div class="glass-panel rounded-xl p-3 text-center">
                <div id="lp-stat-upcoming" class="text-xl font-black text-indigo-400">0</div>
                <div class="text-3xs uppercase tracking-wider text-slate-500 mt-0.5">À venir</div>
            </div>
            <div class="glass-panel rounded-xl p-3 text-center">
                <div class="text-xl font-black text-white">${first ? new Date(first.start).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—'}</div>
                <div class="text-3xs uppercase tracking-wider text-slate-500 mt-0.5">Premier meetup ici</div>
            </div>
        </div>
    `;
    animateCountUp(document.getElementById('lp-stat-total'), cityEvents.length);
    animateCountUp(document.getElementById('lp-stat-upcoming'), upcoming.length);

    const upcomingSection = document.getElementById('location-profile-upcoming-section');
    upcomingSection.classList.toggle('hidden', upcoming.length === 0);
    document.getElementById('location-profile-upcoming').innerHTML = upcoming.map((e, idx) => {
        const readableDate = new Date(e.start).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
        return `<div class="cursor-pointer" data-upcoming-idx="${idx}">${renderEventCard(e, readableDate, 'location-profile-upcoming')}</div>`;
    }).join('');

    const historyContent = document.getElementById('location-profile-content');
    historyContent.innerHTML = history.length > 0
        ? history.map((e, idx) => {
            const readableDate = new Date(e.start).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
            return `<div class="cursor-pointer" data-history-idx="${idx}">${renderEventCard(e, readableDate, 'location-profile-history')}</div>`;
        }).join('')
        : compactEmptyState("Aucune session passée pour l'instant.");

    document.getElementById('location-profile-overlay').classList.remove('hidden');
}

function setupLocationProfile() {
    const overlay = document.getElementById('location-profile-overlay');
    const close = () => {
        overlay.classList.add('hidden');
        const url = new URL(window.location.href);
        url.searchParams.delete('lieu');
        window.history.replaceState(null, '', url);
        currentLocationKey = null;
    };

    document.getElementById('btn-close-location-profile').addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) { close(); return; }
        const upcomingCard = e.target.closest('[data-upcoming-idx]');
        if (upcomingCard) {
            const ev = locationProfileUpcomingCache[Number(upcomingCard.dataset.upcomingIdx)];
            if (ev) { close(); ModalView.open(ev); }
            return;
        }
        const historyCard = e.target.closest('[data-history-idx]');
        if (historyCard) {
            const ev = locationProfileHistoryCache[Number(historyCard.dataset.historyIdx)];
            if (ev) { close(); ModalView.open(ev); }
        }
    });

    // Export .ics des seules sessions (passées + à venir) de ce lieu.
    document.getElementById('btn-location-export-ics').addEventListener('click', () => {
        if (!currentLocationKey) return;
        const filename = `planning-${currentLocationKey}-2gelog.ics`;
        IcsExporter.download([...locationProfileUpcomingCache, ...locationProfileHistoryCache], filename);
    });

    // Lien direct vers cette fiche (?lieu=<clé>) - même geste que pour le profil organisateur.
    document.getElementById('btn-location-copy-link').addEventListener('click', async () => {
        if (!currentLocationKey) return;
        const url = new URL(window.location.href);
        url.searchParams.set('lieu', currentLocationKey);
        try {
            await navigator.clipboard.writeText(url.href);
            showToast('Lien copié !', { icon: Icons.link('w-3.5 h-3.5 shrink-0 text-indigo-300') });
        } catch {
            window.prompt("Copiez ce lien :", url.href);
        }
    });
}

/** Ouvre directement une fiche de lieu depuis l'URL (?lieu=<clé>), même mécanique que
 * openOrganizerProfileFromUrl pour ?host=. */
function openLocationProfileFromUrl() {
    const cityKey = new URLSearchParams(window.location.search).get('lieu');
    if (cityKey) openLocationProfile(cityKey);
}

// Rétrospective annuelle "vitrine" (voir RetrospectiveView.js) : accessible à tous, contrairement
// au mode Admin (anomalies/tableaux techniques, réservé aux organisateurs via ?admin).
function setupRetrospective() {
    const overlay = document.getElementById('retrospective-overlay');
    const content = document.getElementById('retrospective-content');

    const historyBtn = document.getElementById('btn-retro-history');
    const exportImageBtn = document.getElementById('btn-retro-export-image');
    const renderCurrentYear = () => {
        if (retroShowingHistory) {
            renderAllYearsHistory(content, repo.getAll(), getAvailableYears(repo.getAll()));
        } else {
            renderRetrospective(content, repo.getAll(), currentRetrospectiveYear);
        }
        historyBtn.setAttribute('aria-pressed', String(retroShowingHistory));
        historyBtn.classList.toggle('text-indigo-300', retroShowingHistory);
        historyBtn.classList.toggle('bg-indigo-500/10', retroShowingHistory);
        // N'a de sens que sur le détail d'une année précise (voir le handler de clic plus bas) -
        // réellement masqué ici (pas juste un no-op silencieux au clic) pour ne jamais laisser un
        // bouton cliquable qui ne fait rien en vue "Toute l'histoire".
        exportImageBtn.classList.toggle('hidden', retroShowingHistory);
    };

    const open = () => {
        const years = getAvailableYears(repo.getAll());
        const thisYear = new Date().getFullYear();
        // Ouvre sur l'année en cours si elle a des données, sinon la plus récente disponible.
        currentRetrospectiveYear = years.includes(thisYear) ? thisYear : (years[0] || thisYear);
        retroShowingHistory = false;
        renderCurrentYear();
        overlay.classList.remove('hidden');
    };
    const close = () => overlay.classList.add('hidden');

    document.getElementById('btn-open-retrospective').addEventListener('click', open);
    document.getElementById('btn-close-retrospective').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    historyBtn.addEventListener('click', () => {
        retroShowingHistory = !retroShowingHistory;
        renderCurrentYear();
    });

    // Image récap partageable de l'année (V2.3) - voir generateRetrospectiveRecapImage. N'a de
    // sens que sur le détail d'une année précise (masqué en vue "Toute l'histoire").
    document.getElementById('btn-retro-export-image').addEventListener('click', () => {
        if (retroShowingHistory) return;
        const facts = computeYearFacts(repo.getAll(), currentRetrospectiveYear);
        generateRetrospectiveRecapImage(currentRetrospectiveYear, facts);
    });

    content.addEventListener('click', (e) => {
        const bar = e.target.closest('[data-bucket-kind]');
        if (bar) {
            openBucketDetail(bar.dataset.bucketKind, bar.dataset.bucketLabel, Number(bar.dataset.bucketIndex));
            return;
        }
        // Sections enrichies cliquables (V2.2, "augmenter les interactions") : affiche/mur des
        // affiches/tags favoris/évènement récurrent - voir RetrospectiveView.js pour les
        // data-attributes correspondants posés sur chaque tuile. close() d'abord pour data-event-id
        // (ModalView, z-50, sous la rétrospective z-62 - resterait invisible sinon) ; pas pour
        // data-recurring-title (bucket-detail-overlay, z-63, déjà au-dessus, se pose par-dessus
        // sans avoir besoin de fermer, voir openBucketDetail au-dessus qui fait pareil).
        const eventTile = e.target.closest('[data-event-id]');
        if (eventTile) { close(); openEventById(eventTile.dataset.eventId); return; }
        const recurringTile = e.target.closest('[data-recurring-title]');
        if (recurringTile) { openRetroRecurringDetail(recurringTile.dataset.recurringTitle); return; }
        const tagBtn = e.target.closest('button[data-tag]');
        if (tagBtn) { close(); applyTagSearchFromOverlay(tagBtn.dataset.tag); return; }

        // Carte "Toute l'histoire" (V2.4, "9") : rebascule sur le détail de l'année cliquée.
        const historyCard = e.target.closest('[data-history-year]');
        if (historyCard) {
            currentRetrospectiveYear = Number(historyCard.dataset.historyYear);
            retroShowingHistory = false;
            renderCurrentYear();
            return;
        }

        const btn = e.target.closest('button[data-retro-year]');
        if (!btn || btn.disabled) return;
        currentRetrospectiveYear = Number(btn.dataset.retroYear);
        renderCurrentYear();
    });
    // Accessibilité clavier : les barres sont des div focusables (role="button"), Entrée/Espace
    // doivent donc les activer comme le ferait un vrai <button> (même besoin que next-event-banner).
    content.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const bar = e.target.closest('[data-bucket-kind]');
        if (bar) { e.preventDefault(); openBucketDetail(bar.dataset.bucketKind, bar.dataset.bucketLabel, Number(bar.dataset.bucketIndex)); return; }
        const eventTile = e.target.closest('[data-event-id]');
        if (eventTile) { e.preventDefault(); close(); openEventById(eventTile.dataset.eventId); return; }
        const recurringTile = e.target.closest('[data-recurring-title]');
        if (recurringTile) { e.preventDefault(); openRetroRecurringDetail(recurringTile.dataset.recurringTitle); return; }
        const historyCard = e.target.closest('[data-history-year]');
        if (historyCard) {
            e.preventDefault();
            currentRetrospectiveYear = Number(historyCard.dataset.historyYear);
            retroShowingHistory = false;
            renderCurrentYear();
        }
    });

    const bucketOverlay = document.getElementById('bucket-detail-overlay');
    // Origin-aware (V2.2, voir bucketDetailOrigin) : depuis le Profil organisateur, ce dernier a
    // été explicitement masqué à l'ouverture du détail (z-index non empilable avec bucket-detail,
    // voir openOrganizerWeekdayDetail) et doit donc être explicitement réaffiché ici - depuis la
    // Rétrospective, elle est restée visible en dessous tout du long, rien d'autre à faire.
    const closeBucketDetail = () => {
        bucketOverlay.classList.add('hidden');
        if (bucketDetailOrigin === 'organizer') {
            document.getElementById('organizer-profile-overlay').classList.remove('hidden');
        }
        bucketDetailOrigin = null;
    };
    document.getElementById('btn-close-bucket-detail').addEventListener('click', closeBucketDetail);
    document.getElementById('bucket-detail-breadcrumb').addEventListener('click', (e) => {
        if (e.target.closest('#bucket-detail-breadcrumb-back')) closeBucketDetail();
    });
    bucketOverlay.addEventListener('click', (e) => {
        if (e.target === bucketOverlay) { closeBucketDetail(); return; }
        const card = e.target.closest('[data-idx]');
        if (!card) return;
        const ev = bucketDetailCache[Number(card.dataset.idx)];
        if (!ev) return;
        // Ferme les deux overlays de la rétrospective avant d'ouvrir la modale : ModalView
        // (z-50) est sous les deux (z-62/63), elle resterait invisible sinon.
        closeBucketDetail();
        close();
        ModalView.open(ev);
    });
}

// Lien partageable direct (?event=<id>, voir ModalView) : rouvre la modale de
// l'événement visé si l'id est encore présent dans le dépôt fraîchement chargé.
function openEventFromUrl() {
    const id = new URLSearchParams(window.location.search).get('event');
    if (!id) return;
    const ev = repo.getAll().find(e => e.id === id);
    if (ev) ModalView.open(ev);
}

// Lien partageable direct vers un profil organisateur (QOL #13, ?host=<nom>, voir
// openOrganizerProfile) : rouvre son profil au chargement si le paramètre est présent.
function openOrganizerProfileFromUrl() {
    const host = new URLSearchParams(window.location.search).get('host');
    if (host) openOrganizerProfile(host);
}

// Image récap partageable d'un profil organisateur (QOL #12) : dessinée sur un <canvas> (pas de
// dépendance externe façon html2canvas, cohérent avec le reste de l'app qui n'a aucune étape de
// build - voir package.json) puis téléchargée en PNG. Format carré (1080×1080), lisible aussi
// bien en aperçu Discord qu'en story/post réseaux sociaux.
function generateOrganizerRecapImage(hostName, facts) {
    const SIZE = 1080;
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext('2d');
    const FONT = "'Plus Jakarta Sans', sans-serif";

    // Fond : même dégradé que le corps de l'app (voir index.html body { background: radial-gradient(...) }).
    const bgGrad = ctx.createRadialGradient(SIZE / 2, 0, 0, SIZE / 2, 0, SIZE);
    bgGrad.addColorStop(0, '#111827');
    bgGrad.addColorStop(1, '#06080c');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, SIZE, SIZE);

    // En-tête marque.
    ctx.fillStyle = '#6366f1';
    ctx.font = `800 32px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText('2GELOG', 64, 96);
    ctx.fillStyle = '#8b949e';
    ctx.font = `600 26px ${FONT}`;
    ctx.fillText('PROFIL ORGANISATEUR', 64, 130);

    // Nom.
    ctx.fillStyle = '#f0f6fc';
    ctx.font = `900 76px ${FONT}`;
    ctx.fillText(hostName, 64, 250, SIZE - 128);

    if (facts.topWeekday) {
        ctx.fillStyle = '#a5b4fc';
        ctx.font = `700 30px ${FONT}`;
        ctx.fillText(`📆 Organise surtout le ${facts.topWeekday === 'Lun' ? 'lundi' : facts.topWeekday}`, 64, 300);
    }

    // Tuiles de stats (2 colonnes x 2 lignes).
    const tiles = [
        { value: String(facts.totalSessions), label: 'SESSIONS ORGANISÉES', color: '#f0f6fc' },
        { value: formatMinutes(facts.totalTime), label: 'TEMPS ANIMÉ CUMULÉ', color: '#818cf8' },
        { value: `${facts.reliabilityPct}%`, label: 'SESSIONS MAINTENUES', color: '#34d399' },
        { value: String(facts.streak), label: "SEMAINES D'AFFILÉE (RECORD)", color: '#f0f6fc' }
    ];
    const tileW = (SIZE - 64 * 2 - 24) / 2;
    const tileH = 190;
    const tileTop = 380;
    tiles.forEach((t, i) => {
        const col = i % 2;
        const row = Math.floor(i / 2);
        const x = 64 + col * (tileW + 24);
        const y = tileTop + row * (tileH + 24);
        ctx.fillStyle = 'rgba(255,255,255,0.04)';
        roundRect(ctx, x, y, tileW, tileH, 24);
        ctx.fill();
        ctx.fillStyle = t.color;
        ctx.font = `900 64px ${FONT}`;
        ctx.fillText(t.value, x + 32, y + 90, tileW - 64);
        ctx.fillStyle = '#8b949e';
        ctx.font = `700 22px ${FONT}`;
        ctx.fillText(t.label, x + 32, y + 130, tileW - 64);
    });

    // Badges débloqués (emojis uniquement, en ligne).
    const achieved = computeBadges(facts).filter(b => b.achieved);
    if (achieved.length > 0) {
        ctx.fillStyle = '#8b949e';
        ctx.font = `700 24px ${FONT}`;
        ctx.fillText('BADGES DÉBLOQUÉS', 64, tileTop + 2 * (tileH + 24) + 40);
        ctx.font = `56px ${FONT}`;
        ctx.fillStyle = '#f0f6fc';
        ctx.fillText(achieved.map(b => b.emoji).join('   '), 64, tileTop + 2 * (tileH + 24) + 110);
    }

    // Pied de page.
    ctx.fillStyle = '#64748b';
    ctx.font = `600 22px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText(`Généré le ${new Date().toLocaleDateString('fr-FR')} · planning.2gether-asso.fr`, SIZE - 64, SIZE - 48);

    canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `profil-${hostName.toLowerCase().replace(/\s+/g, '-')}-2gelog.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }, 'image/png');
}

// Image récap partageable de la rétrospective annuelle (V2.3) : même gabarit que
// generateOrganizerRecapImage (voir ci-dessus) - canvas 1080x1080, aucune dépendance externe -
// mais avec les chiffres-clés de l'année entière plutôt que d'un seul organisateur.
function generateRetrospectiveRecapImage(year, facts) {
    const SIZE = 1080;
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext('2d');
    const FONT = "'Plus Jakarta Sans', sans-serif";

    const bgGrad = ctx.createRadialGradient(SIZE / 2, 0, 0, SIZE / 2, 0, SIZE);
    bgGrad.addColorStop(0, '#111827');
    bgGrad.addColorStop(1, '#06080c');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, SIZE, SIZE);

    ctx.fillStyle = '#6366f1';
    ctx.font = `800 32px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText('2GELOG', 64, 96);
    ctx.fillStyle = '#8b949e';
    ctx.font = `600 26px ${FONT}`;
    ctx.fillText('RÉTROSPECTIVE ANNUELLE', 64, 130);

    ctx.fillStyle = '#f0f6fc';
    ctx.font = `900 120px ${FONT}`;
    ctx.fillText(String(year), 64, 260);

    if (facts.topHost) {
        ctx.fillStyle = '#a5b4fc';
        ctx.font = `700 30px ${FONT}`;
        ctx.fillText(`👑 Organisateur le plus actif : ${facts.topHost}`, 64, 300);
    }

    const tiles = [
        { value: String(facts.totalSessions), label: 'SESSIONS ORGANISÉES', color: '#f0f6fc' },
        { value: formatDurationLong(facts.totalTime), label: 'TEMPS CUMULÉ', color: '#818cf8' },
        { value: `${facts.reliabilityPct}%`, label: 'SESSIONS MAINTENUES', color: '#34d399' },
        { value: String(facts.distinctHosts), label: 'ORGANISATEURS DIFFÉRENTS', color: '#f0f6fc' }
    ];
    const tileW = (SIZE - 64 * 2 - 24) / 2;
    const tileH = 190;
    const tileTop = 380;
    tiles.forEach((t, i) => {
        const col = i % 2;
        const row = Math.floor(i / 2);
        const x = 64 + col * (tileW + 24);
        const y = tileTop + row * (tileH + 24);
        ctx.fillStyle = 'rgba(255,255,255,0.04)';
        roundRect(ctx, x, y, tileW, tileH, 24);
        ctx.fill();
        ctx.fillStyle = t.color;
        ctx.font = `900 64px ${FONT}`;
        ctx.fillText(t.value, x + 32, y + 90, tileW - 64);
        ctx.fillStyle = '#8b949e';
        ctx.font = `700 22px ${FONT}`;
        ctx.fillText(t.label, x + 32, y + 130, tileW - 64);
    });

    const achieved = computeBadges(facts).filter(b => b.achieved);
    if (achieved.length > 0) {
        ctx.fillStyle = '#8b949e';
        ctx.font = `700 24px ${FONT}`;
        ctx.fillText('BADGES DÉBLOQUÉS', 64, tileTop + 2 * (tileH + 24) + 40);
        ctx.font = `56px ${FONT}`;
        ctx.fillStyle = '#f0f6fc';
        ctx.fillText(achieved.map(b => b.emoji).join('   '), 64, tileTop + 2 * (tileH + 24) + 110);
    }

    ctx.fillStyle = '#64748b';
    ctx.font = `600 22px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText(`Généré le ${new Date().toLocaleDateString('fr-FR')} · planning.2gether-asso.fr`, SIZE - 64, SIZE - 48);

    canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `retrospective-${year}-2gelog.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }, 'image/png');
}

/** Rectangle aux coins arrondis, réutilisé par generateOrganizerRecapImage (pas de roundRect natif fiable sur tous les navigateurs ciblés). */
function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

// Image du planning affiché (V2.3, "10", bouton 🖼️ Image de CalendarView.js) : remplace
// l'approche window.print()/@media print initiale (mise en page navigateur - marges, sauts de
// page - trop peu fiable d'un navigateur/OS à l'autre pour un rendu garanti) par un canvas
// dessiné nous-mêmes. Le VRAI rendu dépend de la vue FullCalendar affichée au moment du clic
// (V2.4 - avant ce correctif, un quadrillage mensuel était généré même en vue Planning/Jour, ne
// ressemblant à rien de ce qu'il y avait réellement à l'écran) : Mois/Semaine restent un
// quadrillage (generateGridCalendarImage), Planning/Jour deviennent une vraie liste
// (generateListCalendarImage) qui reprend la mise en page de la vue Planning de FullCalendar.
function generateMonthCalendarImage(calendar) {
    const viewType = calendar.view.type;
    if (viewType === 'listMonth' || viewType === 'timeGridDay') {
        generateListCalendarImage(calendar);
    } else {
        generateGridCalendarImage(calendar);
    }
}

// Fond clair (contrairement aux images récap organisateur/rétrospective) : pensé pour être
// imprimé/partagé tel quel, un fond sombre y gaspillerait de l'encre. `lastFilteredEvents` (pas
// repo.getAll()) : reflète les filtres actuellement actifs, comme les autres exports (.ics...).
function generateGridCalendarImage(calendar) {
    const view = calendar.view;
    const monthStart = view.currentStart;
    const gridStart = view.activeStart;
    const gridEnd = view.activeEnd;
    const monthLabel = monthStart.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    const capMonthLabel = monthLabel.charAt(0).toUpperCase() + monthLabel.slice(1);

    const days = [];
    for (let d = new Date(gridStart); d < gridEnd; d.setDate(d.getDate() + 1)) days.push(new Date(d));
    const numWeeks = Math.max(1, Math.round(days.length / 7));

    const byDay = {};
    lastFilteredEvents.forEach(e => {
        if (e.isPlanned) return;
        const key = e.start.split('T')[0];
        (byDay[key] = byDay[key] || []).push(e);
    });
    Object.values(byDay).forEach(list => list.sort((a, b) => a.start.localeCompare(b.start)));

    const CELL_W = 240, CELL_H = 190, PAD = 56, HEADER_H = 100, DOW_H = 40;
    const WIDTH = PAD * 2 + 7 * CELL_W;
    const HEIGHT = PAD * 2 + HEADER_H + DOW_H + numWeeks * CELL_H;

    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const ctx = canvas.getContext('2d');
    const FONT = "'Plus Jakarta Sans', sans-serif";

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#6366f1';
    ctx.font = `800 24px ${FONT}`;
    ctx.fillText('2GELOG', PAD, PAD + 26);
    ctx.fillStyle = '#14161b';
    ctx.font = `900 42px ${FONT}`;
    ctx.fillText(capMonthLabel, PAD, PAD + 78);

    const dowY = PAD + HEADER_H;
    WEEKDAY_LABELS.forEach((label, i) => {
        ctx.fillStyle = '#8b949e';
        ctx.font = `700 18px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.fillText(label.toUpperCase(), PAD + i * CELL_W + CELL_W / 2, dowY + DOW_H - 12);
    });

    const gridTop = dowY + DOW_H;
    const todayStr = DateUtils.toLocalDateStr(new Date());
    const MAX_ROWS = 4;

    days.forEach((day, idx) => {
        const col = idx % 7;
        const row = Math.floor(idx / 7);
        const x = PAD + col * CELL_W;
        const y = gridTop + row * CELL_H;
        const dayStr = DateUtils.toLocalDateStr(day);
        const inMonth = day.getMonth() === monthStart.getMonth();
        const isToday = dayStr === todayStr;

        ctx.strokeStyle = 'rgba(0,0,0,0.12)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x, y, CELL_W, CELL_H);
        if (isToday) {
            ctx.fillStyle = 'rgba(99,102,241,0.08)';
            ctx.fillRect(x, y, CELL_W, CELL_H);
        }

        ctx.textAlign = 'right';
        ctx.fillStyle = inMonth ? (isToday ? '#6366f1' : '#14161b') : '#c3c7cf';
        ctx.font = `800 20px ${FONT}`;
        ctx.fillText(String(day.getDate()), x + CELL_W - 12, y + 26);

        const dayEvents = byDay[dayStr] || [];
        let chipY = y + 42;
        dayEvents.slice(0, MAX_ROWS).forEach(e => {
            ctx.fillStyle = e.col || '#6366f1';
            ctx.fillRect(x + 8, chipY, 4, 18);
            ctx.textAlign = 'left';
            ctx.fillStyle = e.isCanceled ? '#c3c7cf' : '#2a2f3a';
            ctx.font = `${e.isCanceled ? '400' : '600'} 14px ${FONT}`;
            const label = (e.heure ? e.heure + ' ' : '') + e.title;
            let display = label;
            while (ctx.measureText(display).width > CELL_W - 28 && display.length > 3) display = display.slice(0, -2);
            if (display !== label) display += '…';
            ctx.fillText(display, x + 18, chipY + 14);
            chipY += 22;
        });
        if (dayEvents.length > MAX_ROWS) {
            ctx.fillStyle = '#8b949e';
            ctx.font = `700 12px ${FONT}`;
            ctx.textAlign = 'left';
            ctx.fillText(`+${dayEvents.length - MAX_ROWS} de plus`, x + 18, chipY + 10);
        }
    });

    ctx.fillStyle = '#94a3b8';
    ctx.font = `600 15px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText(`Généré le ${new Date().toLocaleDateString('fr-FR')} · planning.2gether-asso.fr`, WIDTH - PAD, HEIGHT - 18);

    canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `planning-${monthStart.getFullYear()}-${String(monthStart.getMonth() + 1).padStart(2, '0')}-2gelog.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }, 'image/png');
}

// Rendu "Planning"/"Jour" (V2.4) : une vraie liste chronologique (bandeau de jour puis une ligne
// par événement dessous), pas un quadrillage - reprend l'esprit de la vue Planning de
// FullCalendar (.fc-list-day-cushion) plutôt que de forcer un gabarit mensuel qui ne ressemble à
// rien de ce qu'il y a réellement à l'écran dans ces deux vues (voir generateMonthCalendarImage).
function generateListCalendarImage(calendar) {
    const view = calendar.view;
    const gridStart = view.activeStart;
    const gridEnd = view.activeEnd;
    const rawTitle = view.title;
    const title = rawTitle.charAt(0).toUpperCase() + rawTitle.slice(1);

    const byDay = {};
    lastFilteredEvents.forEach(e => {
        if (e.isPlanned) return;
        const dayStr = e.start.split('T')[0];
        const d = new Date(dayStr + 'T12:00:00');
        if (d < gridStart || d >= gridEnd) return;
        (byDay[dayStr] = byDay[dayStr] || []).push(e);
    });
    const dayKeys = Object.keys(byDay).sort();
    dayKeys.forEach(k => byDay[k].sort((a, b) => a.start.localeCompare(b.start)));

    const PAD = 56, HEADER_H = 100, WIDTH = 900;
    const DAY_HEADER_H = 52, ROW_H = 44, GAP_AFTER_DAY = 16;
    const FONT = "'Plus Jakarta Sans', sans-serif";

    let bodyHeight = 0;
    dayKeys.forEach(k => { bodyHeight += DAY_HEADER_H + byDay[k].length * ROW_H + GAP_AFTER_DAY; });
    const emptyMsgHeight = dayKeys.length === 0 ? 60 : 0;
    const HEIGHT = Math.max(300, PAD * 2 + HEADER_H + bodyHeight + emptyMsgHeight);

    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#6366f1';
    ctx.font = `800 24px ${FONT}`;
    ctx.fillText('2GELOG', PAD, PAD + 26);
    ctx.fillStyle = '#14161b';
    ctx.font = `900 34px ${FONT}`;
    ctx.fillText(title, PAD, PAD + 72, WIDTH - PAD * 2);

    let y = PAD + HEADER_H;

    if (dayKeys.length === 0) {
        ctx.fillStyle = '#8b949e';
        ctx.font = `600 18px ${FONT}`;
        ctx.fillText('Aucun événement à afficher avec les filtres actuels.', PAD, y + 30);
    }

    const todayStr = DateUtils.toLocalDateStr(new Date());
    dayKeys.forEach(dayStr => {
        const dateObj = new Date(dayStr + 'T12:00:00');
        const isToday = dayStr === todayStr;
        const dayLabel = dateObj.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
        const capDayLabel = dayLabel.charAt(0).toUpperCase() + dayLabel.slice(1);

        // Bandeau de jour (même esprit que .fc-list-day-cushion à l'écran : barre colorée à
        // gauche, fond légèrement teinté pour "aujourd'hui").
        ctx.fillStyle = isToday ? 'rgba(99,102,241,0.10)' : 'rgba(15,23,42,0.04)';
        ctx.fillRect(PAD, y, WIDTH - PAD * 2, DAY_HEADER_H - 8);
        ctx.fillStyle = isToday ? '#6366f1' : '#c3c7cf';
        ctx.fillRect(PAD, y, 4, DAY_HEADER_H - 8);
        ctx.fillStyle = isToday ? '#4338ca' : '#14161b';
        ctx.font = `800 18px ${FONT}`;
        ctx.textAlign = 'left';
        ctx.fillText(capDayLabel, PAD + 16, y + (DAY_HEADER_H - 8) / 2 + 6);
        y += DAY_HEADER_H;

        byDay[dayStr].forEach(e => {
            ctx.fillStyle = e.col || '#6366f1';
            ctx.fillRect(PAD + 4, y + 8, 4, ROW_H - 20);
            ctx.textAlign = 'left';
            ctx.fillStyle = e.isCanceled ? '#c3c7cf' : '#475569';
            ctx.font = `700 15px ${FONT}`;
            ctx.fillText(e.heure || '', PAD + 20, y + ROW_H / 2 + 5, 70);

            ctx.fillStyle = e.isCanceled ? '#c3c7cf' : '#14161b';
            ctx.font = `${e.isCanceled ? '400' : '600'} 16px ${FONT}`;
            let label = e.title;
            while (ctx.measureText(label).width > WIDTH - PAD * 2 - 100 && label.length > 3) label = label.slice(0, -2);
            if (label !== e.title) label += '…';
            ctx.fillText(label, PAD + 100, y + ROW_H / 2 + 5);
            y += ROW_H;
        });
        y += GAP_AFTER_DAY;
    });

    ctx.fillStyle = '#94a3b8';
    ctx.font = `600 15px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText(`Généré le ${new Date().toLocaleDateString('fr-FR')} · planning.2gether-asso.fr`, WIDTH - PAD, HEIGHT - 18);

    canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'planning-liste-2gelog.png';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }, 'image/png');
}

// Affiche l'heure de la dernière synchronisation réussie (sur la pastille d'en-tête, déjà
// existante) : utile en PWA hors-ligne, où le Service Worker (voir sw.js) peut servir la
// dernière copie connue du CSV de façon totalement transparente pour ce code - impossible de
// distinguer une réponse réseau fraîche d'une réponse mise en cache, donc on se contente
// d'enregistrer "la dernière fois que ça a marché", vrai dans les deux cas.
const LAST_SYNCED_KEY = 'csv:lastSyncedAt';
// Dernier CSV principal chargé AVEC SUCCÈS (V2.8, secours hors-ligne) : distinct du cache HTTP
// du Service Worker (sw.js, volontairement `cache:'no-store'` sur cette requête - voir
// CSVParser.fetch) qui garantit la fraîcheur mais ne garde donc rien en réserve. Un vrai échec
// réseau (Google Sheets indisponible, coupure...) affichait jusque-là un simple message
// d'erreur bloquant, même si l'app avait déjà des données parfaitement affichables en mémoire
// depuis la dernière visite - on les garde ici pour retomber dessus plutôt que sur un écran vide.
const CSV_FALLBACK_KEY = 'csv:lastRows:v1';

// Rechargement plus spontané (V2.10) : le Google Sheet change 2-3 fois par jour, mais CSVParser
// force déjà un vrai aller-retour réseau à chaque appel (cache-busting - Google n'expose aucun
// ETag/Last-Modified exploitable sur cet endpoint pour éviter ce téléchargement lui-même, vérifié
// empiriquement). Ce qui PEUT en revanche être évité : reconstruire tout le dépôt + rafraîchir
// toute l'UI (coûteux sur ~1000 lignes) quand le contenu retélécharge est IDENTIQUE à celui déjà
// affiché - fréquent vu qu'un clic sur "Actualiser" n'a souvent rien de neuf à trouver. `null`
// signifie "encore aucun chargement réussi" (tout premier chargement de la page) - distinct d'une
// vraie égalité de contenu, pour ne jamais comparer/notifier sur ce tout premier chargement.
let lastRawRowsSignature = null;

/**
 * Bannière "nouvelle version disponible" (V2.10, voir l'écouteur `controllerchange` dans
 * initApp) - persistante (pas le système de toast auto-masqué, voir Toast.js) puisqu'elle attend
 * une action explicite plutôt que de disparaître toute seule après 2s. Élément créé à la volée
 * plutôt qu'un bloc dédié dans index.html : ne concerne qu'un scénario précis et rare (un onglet
 * resté ouvert à travers un déploiement), pas besoin d'alourdir le HTML pour ça.
 */
function showUpdateAvailableBanner() {
    if (document.getElementById('sw-update-banner')) return;
    const banner = document.createElement('div');
    banner.id = 'sw-update-banner';
    banner.setAttribute('role', 'status');
    banner.className = 'fixed bottom-4 left-1/2 -translate-x-1/2 z-[100] flex items-center gap-3 bg-indigo-600 text-white text-xs font-bold px-4 py-2.5 rounded-xl shadow-2xl shadow-black/40';
    banner.innerHTML = `
        <span>Nouvelle version disponible</span>
        <button type="button" class="bg-white/20 hover:bg-white/30 px-2.5 py-1 rounded-lg transition-all">Recharger</button>
    `;
    banner.querySelector('button').addEventListener('click', () => window.location.reload());
    document.body.appendChild(banner);
}

function updateLastSyncedTooltip() {
    const btn = document.getElementById('btn-quick-refresh');
    const raw = localStorage.getItem(LAST_SYNCED_KEY);
    if (!btn || !raw) return;
    const time = new Date(parseInt(raw, 10)).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    btn.title = `Dernière synchronisation : ${time} — cliquer pour actualiser`;
}

/** Reconstruit tout l'état dérivé (dépôt, filtres, vues, badges...) à partir des lignes CSV déjà
 * obtenues (fraîches ou de secours, voir loadData) - factorisé pour être appelé depuis les deux
 * chemins sans dupliquer cette longue séquence. */
function applyLoadedRows(rawRows) {
    dataAnomalies = validateRows(rawRows);
    // Badge (V2.2, QOL) : signale des anomalies dans le tableur sans attendre qu'un
    // organisateur pense à ouvrir le Mode Admin par curiosité (voir renderAnomaliesSection).
    const anomalyBadge = document.getElementById('admin-anomaly-badge');
    anomalyBadge.textContent = dataAnomalies.length;
    anomalyBadge.classList.toggle('hidden', dataAnomalies.length === 0);
    document.getElementById('admin-anomaly-dot')?.classList.toggle('hidden', dataAnomalies.length === 0 || !hasRole('editor'));

    repo.clear();
    rawRows.forEach(row => {
        const instances = EventGenerator.generate(row);
        // Ligne d'origine (API seulement) : sert aux actions de la rédaction depuis le calendrier.
        const rowId = row._rowId ?? null;
        instances.forEach(inst => repo.add(rowId ? { ...inst, rowId } : inst));
    });
    // « À planifier » (V3.4) : lignes sans date, qui ne génèrent aucune occurrence.
    unscheduledList = rawRows.map(row => EventGenerator.unscheduled(row)).filter(Boolean);
    computeAndMarkNewEvents(repo.getAll());

    updateTagsFilterBar(repo.getAll());
    renderTypeFilterBar(repo.getAll());
    renderCategoryFilterBar(repo.getAll());
    renderHostFilterBar(repo.getAll());
    // currentViewMode peut déjà valoir 'timeline' au tout premier rendu (défaut mobile, voir
    // sa déclaration plus haut) : sans cet appel ici, le bouton Frise de l'en-tête ne
    // recevrait sa mise en surbrillance "actif" qu'au premier clic, pas dès le chargement.
    applyViewButtonStyles();
    updateUIState();
    updateNextEventBanner();
    checkSubscriptionChanges();
    checkUpcomingNotifications();
    renderActivityHeatmap(document.getElementById('activity-heatmap'), repo.getAll());
    openEventFromUrl();
    openOrganizerProfileFromUrl();
    openLocationProfileFromUrl();

    // Invalidation ciblée (V2.10, voir syncTmdbOverrideSignatures) : si un organisateur vient
    // d'ajouter/corriger/retirer un @tmdb: sur un titre déjà en cache, la fiche périmée est jetée
    // ICI plutôt que d'attendre jusqu'à 30 jours - avant le prefetch juste en dessous, pour que le
    // titre concerné redevienne un candidat de CE MÊME lot plutôt que du suivant.
    syncTmdbOverrideSignatures(repo.getAll());

    // Pré-chargement en arrière-plan (jamais bloquant, voir prefetchTmdbImages) : sans lui,
    // une tuile Film/Série sans @image propre n'affiche l'affiche TMDB qu'après avoir ouvert
    // sa modale au moins une fois (seul autre déclencheur du cache).
    prefetchTmdbImages(repo.getAll());
}

// Récupère le CSV, régénère le dépôt et rafraîchit l'UI. Isolée d'initApp() pour
// pouvoir être rejouée par le bouton "Réessayer" sans dupliquer les écouteurs.
// `quiet` (V2.10, voir btn-quick-refresh) : pas d'overlay de chargement plein écran ni de bandeau
// d'erreur bloquant - juste un toast, pour une actualisation qui ne dérange pas quelqu'un déjà en
// train de consulter le planning (contrairement au premier chargement/goHome/bouton Réessayer,
// où cet overlay reste approprié).
async function loadData({ quiet = false } = {}) {
    const loadingEl = document.getElementById('loading-overlay');
    const errorEl = document.getElementById('error-banner');
    if (!quiet) {
        errorEl.classList.add('hidden');
        loadingEl.classList.remove('hidden');
    }

    try {
        const [rawRows, fetchedBirthdays] = await Promise.all([
            // V3.2 : l'API (Postgres) est la source du planning ; le Google Sheet ne sert plus
            // qu'en mode sans API (CONFIG.API_URL vide).
            isApiEnabled() ? api('/api/v1/rows', { timeout: 20000 }) : CSVParser.fetch(CONFIG.CSV_URL),
            fetchBirthdays()
        ]);
        birthdaysList = fetchedBirthdays;

        // Ne reconstruit le dépôt + ne rafraîchit l'UI que si le contenu a réellement changé
        // depuis la dernière fois (voir lastRawRowsSignature ci-dessus) - un rechargement sans
        // rien de neuf (fréquent) reste alors quasi gratuit après le téléchargement lui-même.
        const signature = JSON.stringify(rawRows);
        const isFirstLoad = lastRawRowsSignature === null;
        const unchanged = !isFirstLoad && signature === lastRawRowsSignature;
        if (!unchanged) applyLoadedRows(rawRows);
        lastRawRowsSignature = signature;

        // Toast uniquement pour un rechargement EXPLICITE (le point de statut) sur une app déjà
        // en main - jamais au tout premier chargement (rien à comparer/annoncer à quelqu'un qui
        // vient d'arriver).
        if (quiet && !isFirstLoad) {
            if (unchanged) {
                showToast("Planning déjà à jour", { icon: Icons.checkCircle('w-3.5 h-3.5 shrink-0 text-emerald-300') });
            } else {
                const newCount = repo.getAll().filter(e => e.isNew).length;
                showToast(newCount > 0 ? `Planning mis à jour — ${newCount} nouvel${newCount > 1 ? 'les' : ''} événement${newCount > 1 ? 's' : ''}` : "Planning mis à jour", { icon: Icons.checkCircle('w-3.5 h-3.5 shrink-0 text-emerald-300') });
            }
        }

        try { localStorage.setItem(CSV_FALLBACK_KEY, JSON.stringify(rawRows)); } catch { /* quota plein - tant pis, juste pas de secours pour la prochaine panne */ }
        localStorage.setItem(LAST_SYNCED_KEY, Date.now().toString());
        updateLastSyncedTooltip();
        if (!quiet) loadingEl.classList.add('hidden');
    } catch (error) {
        console.error("❌ Erreur de chargement du planning :", error);

        if (quiet) {
            showToast("Actualisation impossible - réessayez plus tard", { icon: Icons.alertTriangle('w-3.5 h-3.5 shrink-0 text-amber-300') });
            return;
        }

        // Secours (V2.8) : le dernier CSV chargé avec succès, s'il y en a un, plutôt qu'un écran
        // d'erreur bloquant - un visiteur qui revoit le planning (même un peu daté) reste bien
        // mieux servi que face à une page vide. Le bandeau d'erreur habituel reste affiché SI ce
        // secours lui-même échoue (première visite sans jamais de succès antérieur, ou
        // localStorage indisponible).
        let fallbackRows = null;
        try { fallbackRows = JSON.parse(localStorage.getItem(CSV_FALLBACK_KEY)); } catch { /* rien d'exploitable */ }

        if (Array.isArray(fallbackRows) && fallbackRows.length > 0) {
            applyLoadedRows(fallbackRows);
            lastRawRowsSignature = JSON.stringify(fallbackRows);
            loadingEl.classList.add('hidden');
            showToast("Impossible de recharger le planning - affichage de la dernière version connue", { icon: Icons.alertTriangle('w-3.5 h-3.5 shrink-0 text-amber-300') });
        } else {
            loadingEl.classList.add('hidden');
            errorEl.classList.remove('hidden');
        }
    }
}

// Pré-chargement en arrière-plan des affiches TMDB (V2.7) pour les événements Film/Série sans
// @image propre - volontairement borné (TMDB_PREFETCH_LIMIT titres distincts) et espacé
// (TMDB_PREFETCH_DELAY_MS) : des centaines de titres distincts d'un coup saturerait inutilement
// le proxy n8n/TMDB, surtout sur un cache tout juste vidé. Priorité aux événements les PLUS
// PROCHES dans le temps (passés ou à venir) : les plus susceptibles d'être consultés bientôt.
// Ne re-rend la vue courante qu'une fois à la fin (pas tuile par tuile) pour éviter des dizaines
// de re-rendus successifs.
// Par petits LOTS concurrents (V2.10, TMDB_PREFETCH_BATCH_SIZE) plutôt qu'un titre à la fois : le
// proxy n8n servant désormais depuis un cache Grist rapide plutôt que TMDB à chaque appel (voir
// GUIDE_METADONNEES.md §12), quelques requêtes en parallèle ne le sollicitent pas davantage qu'une
// seule - juste le lot entier terminé plus vite pour un même total de titres.
const TMDB_PREFETCH_LIMIT = 30;
const TMDB_PREFETCH_BATCH_SIZE = 4;
const TMDB_PREFETCH_DELAY_MS = 350;

/** Délai entre deux lots du prefetch (V2.10) : pendant un temps mort du navigateur quand
 * disponible (requestIdleCallback), plutôt qu'un setTimeout à intervalle fixe qui peut retomber
 * en pleine interaction utilisateur - jamais en concurrence avec un rendu/scroll/clic. Repli sur
 * setTimeout pur sur un navigateur qui ne le supporte pas (ex: Safari desktop/iOS à cette date). */
function idlePrefetchDelay(ms) {
    return new Promise(resolve => {
        if (typeof requestIdleCallback === 'function') {
            requestIdleCallback(() => resolve(), { timeout: ms });
        } else {
            setTimeout(resolve, ms);
        }
    });
}

async function prefetchTmdbImages(events) {
    const now = Date.now();
    const seen = new Set();
    const candidates = events
        .filter(e => !e.isCanceled && !e.isPlanned && isTmdbEligible(e) && !e.hasCustomImage)
        .sort((a, b) => Math.abs(new Date(a.start) - now) - Math.abs(new Date(b.start) - now))
        .filter(e => {
            if (seen.has(e.title) || hasFreshCacheEntry(e.title)) return false;
            seen.add(e.title);
            return true;
        })
        .slice(0, TMDB_PREFETCH_LIMIT);

    let foundAny = false;
    for (let i = 0; i < candidates.length; i += TMDB_PREFETCH_BATCH_SIZE) {
        const batch = candidates.slice(i, i + TMDB_PREFETCH_BATCH_SIZE);
        const results = await Promise.all(batch.map(event => fetchTmdbInfo(event)));
        if (results.some(Boolean)) foundAny = true;
        await idlePrefetchDelay(TMDB_PREFETCH_DELAY_MS);
    }
    // Un seul re-rendu global une fois le lot terminé : chaque tuile/carte affichée relit le
    // cache via resolveEventImage (EventCardTemplate.js) au moment du rendu, aucun câblage
    // supplémentaire par vue n'est nécessaire ici.
    if (foundAny) updateUIState();
}

// Bouton d'aide/légende (statuts, catégories, tags...) pour les nouveaux arrivants.
function setupHelpOverlay() {
    const overlay = document.getElementById('help-overlay');
    const open = () => { overlay.classList.remove('hidden'); overlay.classList.add('flex'); };
    const close = () => { overlay.classList.add('hidden'); overlay.classList.remove('flex'); };

    document.getElementById('btn-help').addEventListener('click', open);
    document.getElementById('btn-close-help').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
}

// Recherche : la saisie est temporisée (200ms) pour éviter de relancer le filtrage sur
// chaque frappe (recherche + rendu sur plus d'un millier d'événements), et le raccourci
// clavier "/" y donne le focus directement (sauf si un autre champ est déjà en cours de
// saisie), comme dans la plupart des apps web.
// Historique des recherches (QOL #3) : les 8 dernières requêtes non vides, la plus récente en
// tête, dédupliquées (une requête déjà présente remonte en tête plutôt que de créer un doublon).
// Purement local (localStorage), comme les autres préférences de cet appareil.
const SEARCH_HISTORY_KEY = 'ui:searchHistory';
let searchHistory = [];

function loadSearchHistory() {
    try {
        const raw = JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) || '[]');
        searchHistory = Array.isArray(raw) ? raw : [];
    } catch {
        searchHistory = [];
    }
}

function pushSearchHistory(query) {
    const trimmed = query.trim();
    if (!trimmed) return;
    searchHistory = [trimmed, ...searchHistory.filter(q => q.toLowerCase() !== trimmed.toLowerCase())].slice(0, 8);
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(searchHistory));
}

// Gestion manuelle de l'historique (V2.2, QOL) : jusque-là seul le repli automatique "8 dernières
// requêtes" existait, sans moyen de retirer une entrée gênante (recherche tapée par erreur) ou de
// tout effacer d'un coup - même logique de reset que btn-hidden-categories pour les catégories masquées.
function removeSearchHistoryItem(query) {
    searchHistory = searchHistory.filter(q => q !== query);
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(searchHistory));
}
function clearSearchHistory() {
    searchHistory = [];
    localStorage.removeItem(SEARCH_HISTORY_KEY);
}

function setupSearchInput() {
    const input = document.getElementById('recherche');
    const clearBtn = document.getElementById('btn-clear-search');
    const icon = document.getElementById('search-icon');
    const suggestions = document.getElementById('search-suggestions');
    let debounceTimer = null;

    const toggleClearBtn = (hasValue) => {
        clearBtn.classList.toggle('hidden', !hasValue);
        icon.classList.toggle('hidden', hasValue);
    };

    const applyQuery = (value) => {
        currentSearchQuery = value;
        toggleClearBtn(value.length > 0);
        updateUIState();
    };

    const hideSuggestions = () => suggestions.classList.add('hidden');
    const renderSuggestions = () => {
        // Vide aussi le contenu (pas seulement masqué) : sans ça, effacer l'historique en cours
        // de session (voir data-clear-history plus bas, V2.2) laissait les anciens boutons morts
        // dans le DOM, invisibles mais toujours là - inoffensif visuellement, mais pas propre.
        if (searchHistory.length === 0) { suggestions.innerHTML = ''; hideSuggestions(); return; }
        suggestions.innerHTML = `
            <div class="flex items-center justify-between px-2 pt-1 pb-1.5">
                <span class="text-3xs font-bold uppercase tracking-wider text-slate-500">🕓 Recherches récentes</span>
                <button data-clear-history class="text-3xs font-bold text-slate-500 hover:text-rose-300 transition-colors">Effacer</button>
            </div>
            ${searchHistory.map(q => `
                <div class="flex items-center group">
                    <button data-query="${escapeHtml(q)}" class="flex-1 min-w-0 text-left text-xs text-slate-300 hover:text-white hover:bg-white/5 px-2 py-1.5 rounded-lg truncate transition-all">${escapeHtml(q)}</button>
                    <button data-remove-query="${escapeHtml(q)}" title="Retirer cette recherche" aria-label="Retirer cette recherche" class="shrink-0 p-1.5 rounded-lg text-slate-600 hover:text-rose-300 hover:bg-rose-500/10 opacity-0 group-hover:opacity-100 transition-all">${Icons.x('w-3 h-3 shrink-0')}</button>
                </div>
            `).join('')}
        `;
        suggestions.classList.remove('hidden');
    };

    input.addEventListener('input', (e) => {
        toggleClearBtn(e.target.value.length > 0);
        hideSuggestions();
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => applyQuery(e.target.value), 200);
    });

    input.addEventListener('focus', () => {
        if (!input.value) renderSuggestions();
    });
    // Délai avant de masquer : sans lui, le blur (déclenché par le mousedown sur une
    // suggestion) masquerait la liste AVANT que son propre clic n'ait pu être traité.
    input.addEventListener('blur', () => setTimeout(hideSuggestions, 150));

    suggestions.addEventListener('click', (e) => {
        const clearHistoryBtn = e.target.closest('button[data-clear-history]');
        if (clearHistoryBtn) { clearSearchHistory(); renderSuggestions(); return; }
        const removeBtn = e.target.closest('button[data-remove-query]');
        if (removeBtn) { removeSearchHistoryItem(removeBtn.dataset.removeQuery); renderSuggestions(); return; }
        const btn = e.target.closest('button[data-query]');
        if (!btn) return;
        input.value = btn.dataset.query;
        toggleClearBtn(true);
        applyQuery(btn.dataset.query);
        pushSearchHistory(btn.dataset.query);
        hideSuggestions();
    });

    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && input.value.trim()) {
            pushSearchHistory(input.value);
            hideSuggestions();
        }
    });

    clearBtn.addEventListener('click', () => {
        input.value = "";
        applyQuery("");
        input.focus();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key !== '/') return;
        const activeTag = document.activeElement?.tagName;
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
        e.preventDefault();
        input.focus();
    });
}

// Halo qui suit le curseur au survol d'une carte (V2.2, voir .glass-card::before dans index.html) :
// UN SEUL écouteur mousemove délégué sur tout le document plutôt qu'un par carte (des dizaines à
// des centaines de cartes existent selon la vue) - throttlé via requestAnimationFrame pour ne
// jamais poser plus d'une mise à jour de style par frame, même si mousemove se déclenche plus
// souvent que ça. Ignore lui-même le tactile (aucun mousemove n'y est émis de toute façon), la
// media query (hover:hover) dans le CSS s'occupe déjà d'exclure visuellement ce cas.
function setupCardCursorGlow() {
    let pendingEvent = null;
    let rafScheduled = false;

    const apply = () => {
        rafScheduled = false;
        const card = pendingEvent.target.closest('.glass-card');
        if (!card) return;
        const rect = card.getBoundingClientRect();
        card.style.setProperty('--mouse-x', `${pendingEvent.clientX - rect.left}px`);
        card.style.setProperty('--mouse-y', `${pendingEvent.clientY - rect.top}px`);
    };

    document.addEventListener('mousemove', (e) => {
        pendingEvent = e;
        if (!rafScheduled) {
            rafScheduled = true;
            requestAnimationFrame(apply);
        }
    });
}

// Raccourcis clavier supplémentaires (QOL #20), en plus de "/" (recherche, voir
// setupSearchInput) et Échap (voir setupEscapeToClose) : T pour aujourd'hui, F/C pour Frise/Carte
// (V2.2, cohérence : T avait son raccourci mais pas ses deux voisins du même groupe de boutons
// d'en-tête), ←/→ pour naviguer dans le calendrier - toujours désactivés pendant la frappe dans
// un champ, et les flèches seulement quand le calendrier est bien la vue affichée (pas en
// recherche/Frise/Carte, où elles n'auraient aucun sens et pourraient surprendre en cas de focus
// resté sur la page).
function setupExtraKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const activeTag = document.activeElement?.tagName;
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;

        if (e.key === 't' || e.key === 'T') {
            e.preventDefault();
            goToTodayView();
            return;
        }
        if (e.key === 'f' || e.key === 'F') {
            e.preventDefault();
            document.getElementById('btn-toggle-timeline').click();
            return;
        }
        if (e.key === 'c' || e.key === 'C') {
            e.preventDefault();
            document.getElementById('btn-toggle-map').click();
            return;
        }
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        if (!calendarInstance || currentViewMode !== 'calendar' || currentSearchQuery) return;
        e.preventDefault();
        if (e.key === 'ArrowLeft') CalendarView.goPrev(calendarInstance); else CalendarView.goNext(calendarInstance);
    });
}

// Ferme la modale/popup au premier plan avec Échap (celles qui n'ont qu'un clic en dehors
// ou un bouton dédié jusqu'ici) : geste attendu par réflexe sur la plupart des sites.
function setupEscapeToClose() {
    const overlayCloseButtons = [
        ['patchnotes-overlay', 'btn-close-patchnotes'],
        ['help-overlay', 'btn-close-help'],
        ['reminders-overlay', 'btn-close-reminders'],
        ['poll-overlay', 'btn-close-poll'],
        ['bucket-detail-overlay', 'btn-close-bucket-detail'],
        ['organizer-profile-overlay', 'btn-close-organizer-profile'],
        ['location-profile-overlay', 'btn-close-location-profile'],
        ['retrospective-overlay', 'btn-close-retrospective'],
        ['admin-overlay', 'btn-close-admin']
    ];
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        // Si plusieurs de ces panneaux sont visibles à la fois (ex: Détail ouvert par-dessus
        // Rétrospective), Échap doit fermer celui du DESSUS (le plus grand z-index), pas le
        // premier trouvé dans une liste figée — sinon il "ne se passe rien" à l'écran : le
        // panneau du dessous se ferme bien mais reste invisible derrière celui resté ouvert.
        let topMost = null;
        for (const [overlayId, btnId] of overlayCloseButtons) {
            const overlay = document.getElementById(overlayId);
            if (!overlay || overlay.classList.contains('hidden')) continue;
            const z = parseInt(getComputedStyle(overlay).zIndex, 10) || 0;
            if (!topMost || z > topMost.z) topMost = { btnId, z };
        }
        if (topMost) document.getElementById(topMost.btnId).click();
    });
}

async function initApp() {
    try {
        // Purement cosmétique et indépendant des données du tableur : posé tôt, avant même
        // le chargement du CSV.
        setupSeasonalTheme();
        setupThemeToggle();

        // Numéro de version (CONFIG.APP_VERSION, voir config.js) : synchronise le titre d'onglet
        // et le badge d'en-tête, tous deux figés en dur dans index.html à défaut d'un template -
        // un seul bump à faire au bon endroit plutôt que trois copies à tenir manuellement à jour.
        document.title = `2GELOG ${CONFIG.APP_VERSION} - UwU`;
        const versionBadge = document.getElementById('app-version-badge');
        if (versionBadge) versionBadge.textContent = `Planning ${CONFIG.APP_VERSION}`;

        // Purge du cache TMDB expiré (V2.8, voir TMDBService.js) - auto-limitée à une fois par
        // jour, jamais bloquant.
        pruneTmdbCache();

        // PWA : coquille + dernier CSV connu mis en cache pour un fonctionnement hors-ligne
        // (voir sw.js). Ignoré silencieusement sur un navigateur qui ne supporte pas les
        // service workers - dégradation gracieuse, jamais bloquant.
        if ('serviceWorker' in navigator) {
            const hadControllerBefore = Boolean(navigator.serviceWorker.controller);
            navigator.serviceWorker.register('./sw.js').catch(err => console.warn('⚠️ Enregistrement du Service Worker échoué :', err));

            // Bannière "nouvelle version" (V2.10) : sw.js appelle déjà skipWaiting()+
            // clients.claim() à chaque déploiement (voir son commentaire) - une nouvelle version
            // prend donc le contrôle de la page quasi immédiatement plutôt que de rester "en
            // attente" d'un onglet fermé, `controllerchange` est le signal que ça vient d'arriver.
            // `hadControllerBefore` distingue un vrai changement de version (onglet déjà ouvert
            // depuis un déploiement précédent) du tout premier enregistrement du Service Worker
            // sur ce navigateur (clients.claim() déclenche aussi controllerchange dans ce cas,
            // mais il n'y a rien à "mettre à jour" pour un visiteur qui vient d'arriver).
            navigator.serviceWorker.addEventListener('controllerchange', () => {
                if (!hadControllerBefore) return;
                showUpdateAvailableBanner();
            });
        }
        // Reflète tout de suite la dernière synchro connue (visite précédente), avant même que
        // le chargement en cours n'ait eu le temps d'aboutir ou d'échouer.
        updateLastSyncedTooltip();

        // Restaure les filtres de la dernière visite avant le premier rendu, pour que
        // les barres de filtres et le calendrier reflètent directement le bon état.
        restoreFiltersFromStorage();
        // Un lien partagé (voir buildFiltersShareUrl) prime sur les filtres restaurés du
        // localStorage - même logique que ?today=1 ci-dessous : intention explicite de la
        // personne qui vient de cliquer ce lien précis.
        applyFiltersFromUrl();
        loadHiddenCategories();
        loadSavedViews();
        renderSavedViewsSelect();
        loadSearchHistory();
        // ?today=1 (lien partageable) prime sur les filtres restaurés : intention explicite
        // de l'utilisateur qui a cliqué ce lien précis.
        openTodayViewFromUrl();

        // ModalView pilote la modale existante ; le clic sur un tag relance une recherche.
        ModalView.init((tag) => {
            document.getElementById('recherche').value = `#${tag}`;
            document.getElementById('btn-clear-search').classList.remove('hidden');
            document.getElementById('search-icon').classList.add('hidden');
            currentSearchQuery = `#${tag}`;
            updateUIState();
        }, () => updateUIState(), (host) => openOrganizerProfile(host), () => repo.getAll());
        // Participant « Ft. » cliqué dans la modale (V3.4) : recherche libre sur son pseudo
        // (les participants font partie de l'index de recherche, voir SearchEngine).
        const runSearch = (q) => {
            document.getElementById('recherche').value = q;
            document.getElementById('btn-clear-search').classList.remove('hidden');
            document.getElementById('search-icon').classList.add('hidden');
            currentSearchQuery = q;
            updateUIState();
        };
        ModalView.setSearchHandler(runSearch);
        document.getElementById('stat-participants-container').addEventListener('click', (e) => {
            const chip = e.target.closest('[data-participant-search]');
            if (chip) runSearch(chip.dataset.participantSearch);
        });
        communityView = createCommunityView(document.getElementById('community-view'), {
            getUnscheduled: () => unscheduledList,
            onSearch: runSearch
        });
        document.getElementById('btn-toggle-community').addEventListener('click', () => {
            currentViewMode = currentViewMode === 'community' ? 'calendar' : 'community';
            applyViewButtonStyles();
            updateUIState();
        });

        // Visionneuse plein écran des Highlights (V2.6.1, voir HighlightsView.js) : un seul
        // écouteur délégué sur `document`, posé une fois ici plutôt que par chaque vue qui
        // affiche des vignettes (modale d'événement, "Aujourd'hui sur 2GETHER"...).
        initHighlightLightbox();
        // Lecteur YouTube intégré (V2.9) pour un lien YouTube détecté tel quel dans les Notes
        // complémentaires libres d'un événement (voir ModalView._renderNotesVideo) - même
        // logique d'écouteur délégué unique que ci-dessus.
        initInlineYouTubePlayers();

        // Délégation de clic sur la sidebar "Prochainement" : ouvre la modale
        // avec l'objet événement complet (pas de lookup global requis).
        document.getElementById('upcoming-list').addEventListener('click', (e) => {
            const card = e.target.closest('[data-idx]');
            if (!card) return;
            const ev = upcomingEventsCache[Number(card.dataset.idx)];
            if (ev) ModalView.open(ev);
        });

        // Idem pour le widget "Semaine prochaine" (V2.3, "16").
        document.getElementById('nextweek-list').addEventListener('click', (e) => {
            const card = e.target.closest('[data-idx]');
            if (!card) return;
            const ev = nextWeekEventsCache[Number(card.dataset.idx)];
            if (ev) ModalView.open(ev);
        });

        // Idem pour le listing complet affiché lors d'une recherche.
        document.getElementById('search-results').addEventListener('click', (e) => {
            const orderToggle = e.target.closest('[data-search-order-toggle]');
            if (orderToggle) {
                searchResultsSortOrder = searchResultsSortOrder === 'asc' ? 'desc' : 'asc';
                localStorage.setItem('ui:searchSortOrder', searchResultsSortOrder);
                updateUIState();
                return;
            }
            const card = e.target.closest('[data-idx]');
            if (!card) return;
            const ev = searchResultsCache[Number(card.dataset.idx)];
            if (ev) ModalView.open(ev);
        });

        // Idem pour la vue Frise (mêmes lignes/groupes que la vue Recherche, voir TimelineView.js).
        document.getElementById('timeline-view').addEventListener('click', (e) => {
            const orderToggle = e.target.closest('[data-timeline-order-toggle]');
            if (orderToggle) {
                timelineSortOrder = timelineSortOrder === 'asc' ? 'desc' : 'asc';
                localStorage.setItem('ui:timelineSortOrder', timelineSortOrder);
                updateUIState();
                return;
            }
            // Bouton persistant "Aujourd'hui" (V2.2, QOL) : re-scroll jusqu'au repère sans
            // attendre le seul auto-scroll à l'ouverture de la Frise (voir justOpened plus bas).
            if (e.target.closest('[data-timeline-scroll-today]')) {
                document.getElementById('timeline-today-marker')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                return;
            }
            // Rail de navigation rapide mois/année (V2.4) - voir renderMonthRail dans
            // TimelineView.js. Un mois désactivé (sans id="timeline-month-N" dans le DOM, pas
            // d'événement cette année-là) ne matche simplement aucun élément ici.
            const monthJump = e.target.closest('[data-timeline-jump-month]');
            if (monthJump) {
                document.getElementById(`timeline-month-${monthJump.dataset.timelineJumpMonth}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
                return;
            }
            const yearBtn = e.target.closest('[data-timeline-year]');
            if (yearBtn) {
                timelineYear = Number(yearBtn.dataset.timelineYear);
                updateUIState();
                return;
            }
            const card = e.target.closest('[data-idx]');
            if (!card) return;
            const ev = timelineCache[Number(card.dataset.idx)];
            if (ev) ModalView.open(ev);
        });

        // Idem pour la vue "Aujourd'hui" (voir TodayView.js).
        document.getElementById('today-view').addEventListener('click', (e) => {
            const card = e.target.closest('[data-idx]');
            if (card) { const ev = todayViewCache[Number(card.dataset.idx)]; if (ev) ModalView.open(ev); return; }
            // "Il y a un an, ce jour-là" (V2.3, "14") : ces tuiles ne font pas partie de
            // todayViewCache (voir TodayView.js) - identifiées par data-event-id, pas data-idx.
            const yearAgoCard = e.target.closest('[data-event-id]');
            if (yearAgoCard) openEventById(yearAgoCard.dataset.eventId);
        });

        // Bascule Calendrier <-> Frise/Carte : la recherche (isSearching) prime toujours sur ce
        // choix, voir updateUIState(). Un seul bouton actif à la fois (retour au calendrier si
        // on reclique le bouton déjà actif, ou si on active l'autre vue).
        const timelineBtn = document.getElementById('btn-toggle-timeline');
        const mapBtn = document.getElementById('btn-toggle-map');
        timelineBtn.addEventListener('click', () => {
            const opening = currentViewMode !== 'timeline';
            currentViewMode = opening ? 'timeline' : 'calendar';
            // Recommence toujours sur l'année en cours à l'ouverture (pas seulement la toute
            // première fois de la session) : "commence par défaut par aujourd'hui" doit rester
            // vrai à chaque fois qu'on ouvre la Frise, même après être resté sur une année
            // passée lors d'une visite précédente de cette vue.
            if (opening) timelineYear = new Date().getFullYear();
            applyViewButtonStyles();
            updateUIState();
        });
        mapBtn.addEventListener('click', () => {
            currentViewMode = currentViewMode === 'map' ? 'calendar' : 'map';
            applyViewButtonStyles();
            if (currentViewMode === 'map') {
                const map = initMeetupMap('meetup-map');
                // Le conteneur est encore caché (display:none) à ce stade - Leaflet mesurerait une
                // boîte à 0px s'il fallait attendre updateUIState() plus bas pour le révéler (V2.2,
                // bug corrigé après retour : le cadrage automatique fitBounds du tout premier
                // affichage, calculé par updateMeetupMap DANS updateUIState juste après, se basait
                // alors sur cette taille à 0px et produisait un cadrage aberrant - un
                // invalidateSize() différé de 50ms ne le rattrapait pas, puisqu'il ne fait que
                // corriger la taille, jamais refaire le fitBounds lui-même). Révélé et mesuré ICI,
                // avant tout calcul de cadrage, pour que updateMeetupMap parte d'une taille correcte.
                document.getElementById('map-view').classList.remove('hidden');
                map.invalidateSize();
            }
            updateUIState();
        });

        // Vue Année (V2.4, "5") - même bascule que Frise/Carte/Aujourd'hui ci-dessus.
        const yearBtn = document.getElementById('btn-toggle-year');
        yearBtn.addEventListener('click', () => {
            currentViewMode = currentViewMode === 'year' ? 'calendar' : 'year';
            // Reparle toujours de l'année en cours à l'ouverture (même logique que timelineYear
            // pour la Frise) : "commence par défaut par aujourd'hui" doit rester vrai même après
            // être resté sur une autre année lors d'une visite précédente de cette vue.
            if (currentViewMode === 'year') yearViewYear = new Date().getFullYear();
            applyViewButtonStyles();
            updateUIState();
        });
        document.getElementById('year-view').addEventListener('click', (e) => {
            if (e.target.closest('#year-view-prev')) { yearViewYear--; renderYearView(document.getElementById('year-view'), lastFilteredEvents, yearViewYear); return; }
            if (e.target.closest('#year-view-next')) { yearViewYear++; renderYearView(document.getElementById('year-view'), lastFilteredEvents, yearViewYear); return; }
            const dateBtn = e.target.closest('button[data-year-date]');
            if (dateBtn) jumpToDate(dateBtn.dataset.yearDate);
        });

        document.getElementById('btn-goto-today').addEventListener('click', goToTodayView);

        // "Retour au calendrier" (V2.4) - voir applyViewButtonStyles pour l'affichage/masquage.
        document.getElementById('btn-close-secondary-view').addEventListener('click', () => {
            currentViewMode = 'calendar';
            applyViewButtonStyles();
            updateUIState();
        });

        setupDensityToggle();
        setupLargeTextToggle();
        setupPerfModeToggle();
        setupMapRadiusFilter();

        setupSidebarToggle();
        setupStatsToggle();
        setupUpcomingToggle();
        setupNextWeekToggle();
        setupFiltersSidebarToggle();
        setupFocusMode();
        setupAdminToolsMenu();
        setupAdminMode();
        setupRetrospective();
        setupOrganizerProfile();
        setupLocationProfile();
        setupOnboardingTour();
        setupPatchNotes();
        setupHelpOverlay();
        setupEscapeToClose();
        setupExtraKeyboardShortcuts();
        setupCardCursorGlow();
        setupRemindersOverlay();
        setupPoll();
        setupKioskMode();

        document.getElementById('btn-retry-load').addEventListener('click', () => loadData());

        const openNextEventBanner = () => { if (nextEventForBanner) ModalView.open(nextEventForBanner); };
        document.getElementById('next-event-banner').addEventListener('click', openNextEventBanner);
        // Accessibilité clavier : le bandeau est un div focusable (role="button"), Entrée/Espace
        // doivent donc l'activer comme le ferait un vrai <button>.
        document.getElementById('next-event-banner').addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openNextEventBanner();
            }
        });
        // Rafraîchit le compte à rebours et vérifie les rappels à déclencher régulièrement,
        // sans dépendre d'un rechargement des données.
        setInterval(() => { updateNextEventBanner(); checkUpcomingNotifications(); }, 30000);

        document.getElementById('btn-export-ics').addEventListener('click', () => {
            const filename = `planning-2gelog-${DateUtils.toLocalDateStr(new Date())}.ics`;
            IcsExporter.download(lastFilteredEvents, filename);
            // Toast (V2.2, QOL - cohérence avec btn-subscribe-ics/btn-export-discord qui
            // confirment déjà leur action) : sans ça, rien à l'écran ne confirmait que le
            // téléchargement avait bien démarré.
            showToast(`Fichier .ics téléchargé (${lastFilteredEvents.length} événement${lastFilteredEvents.length > 1 ? 's' : ''})`, { icon: Icons.calendarPlus('w-3.5 h-3.5 shrink-0 text-indigo-300') });
        });

        // Lien d'abonnement (webcal://) vers le flux régénéré en continu par la CI (voir
        // scripts/generate-ics.js) : à la différence du bouton 📅 .ics ci-dessus (un instantané
        // ponctuel à réimporter à la main), ce lien ne se copie qu'une fois dans l'appli
        // calendrier de l'utilisateur, qui se resynchronise ensuite tout seul.
        document.getElementById('btn-subscribe-ics').addEventListener('click', async () => {
            const webcalUrl = CONFIG.SITE_URL.replace(/^https?:\/\//, 'webcal://') + 'ics/planning.ics';
            try {
                await navigator.clipboard.writeText(webcalUrl);
                showToast("Lien d'abonnement copié !", { icon: Icons.rss('w-3.5 h-3.5 shrink-0 text-indigo-300') });
            } catch {
                window.prompt("Copiez ce lien d'abonnement dans votre appli calendrier :", webcalUrl);
            }
        });

        document.getElementById('btn-export-discord').addEventListener('click', async () => {
            const copied = await DiscordExporter.copyToClipboard(repo.getAll());
            if (copied) showToast('Message copié !', { icon: Icons.messageCircle('w-3.5 h-3.5 shrink-0 text-indigo-300') });
        });

        // CalendarView pilote entièrement l'instance FullCalendar (rendu + clic).
        calendarInstance = CalendarView.create('calendar', (ev) => ModalView.open(ev), (cal) => generateMonthCalendarImage(cal));
        calendarInstance.render();

        setupSearchInput();
        setupDateRangeFilter();
        setupSavedViews();
        setupMiniCalendar();
        setupActivityHeatmapJump();

        document.getElementById('filter-categories-container').addEventListener('click', (e) => {
            const hideBtn = e.target.closest('button[data-hide-cat]');
            if (hideBtn) {
                const cat = hideBtn.dataset.hideCat;
                if (hiddenCategories.has(cat)) hiddenCategories.delete(cat); else hiddenCategories.add(cat);
                // Une catégorie qu'on vient de masquer ne doit pas rester le filtre actif affiché
                // (sinon le calendrier se retrouve filtré sur une catégorie qu'on vient de dire
                // vouloir ne plus jamais voir) - repli sur "Tous".
                if (currentCategory === cat && hiddenCategories.has(cat)) currentCategory = 'all';
                saveHiddenCategories();
                renderCategoryFilterBar(repo.getAll());
                saveFiltersToStorage();
                updateUIState();
                return;
            }
            const btn = e.target.closest('button[data-cat]');
            if (!btn) return;
            // Reclique sur la catégorie déjà active -> repli sur "Tous" (V2.2, cohérence avec
            // types/tags/organisateurs qui basculent tous de la même façon sur un second clic) :
            // avant, seul le bouton "Tous" permettait de désactiver un filtre de catégorie.
            const cat = btn.dataset.cat;
            currentCategory = (currentCategory === cat && cat !== 'all') ? 'all' : cat;
            setActiveCategoryButton(document.querySelector(`#filter-categories-container button[data-cat="${currentCategory === 'all' ? 'all' : CSS.escape(currentCategory)}"]`));
            saveFiltersToStorage();
            updateUIState();
        });

        document.getElementById('btn-hidden-categories').addEventListener('click', () => {
            hiddenCategories.clear();
            saveHiddenCategories();
            renderCategoryFilterBar(repo.getAll());
            updateUIState();
        });

        document.getElementById('btn-toggle-hide-completed').addEventListener('click', (e) => {
            hideCompleted = !hideCompleted;
            e.currentTarget.setAttribute('aria-checked', String(hideCompleted));
            saveFiltersToStorage();
            updateUIState();
        });

        document.getElementById('filter-types-container').addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn) return;
            const type = btn.dataset.type;
            currentTypeFilter = (currentTypeFilter === type || type === "") ? null : type;
            renderTypeFilterBar(repo.getAll());
            saveFiltersToStorage();
            updateUIState();
        });

        document.getElementById('filter-tags-container').addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn) return;
            const tag = btn.dataset.tag;
            // Bascule indépendante (V3.0) : chaque tag s'ajoute/se retire de l'ensemble actif sans
            // affecter les autres déjà sélectionnés (au lieu d'un remplacement single-select).
            if (currentTagFilters.has(tag)) currentTagFilters.delete(tag); else currentTagFilters.add(tag);
            updateTagsFilterBar(repo.getAll());
            saveFiltersToStorage();
            updateUIState();
        });

        document.getElementById('filter-hosts-container').addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-host]');
            if (!btn) return;
            const host = btn.dataset.host;
            currentHostFilter = (currentHostFilter === host) ? null : host;
            renderHostFilterBar(repo.getAll());
            saveFiltersToStorage();
            updateUIState();
        });

        // "Mes sessions" (V3.0) : mémorise le nom d'organisateur une fois (prompt au premier clic,
        // comme btn-save-view pour le nom d'une vue favorite), puis filtre directement dessus à
        // chaque clic suivant. Un clic sur "Moi" alors que le filtre est DÉJÀ actif sur ce nom le
        // désactive (même bascule que cliquer un chip organisateur normal), sans redemander le nom.
        document.getElementById('btn-my-sessions').addEventListener('click', () => {
            let myName = localStorage.getItem(MY_HOST_NAME_KEY);
            if (myName && currentHostFilter === myName) {
                currentHostFilter = null;
            } else {
                if (!myName) {
                    myName = window.prompt("Quel est votre nom d'organisateur tel qu'il apparaît dans le tableur (@host/@orga) ?");
                    if (!myName || !myName.trim()) return;
                    myName = myName.trim();
                    localStorage.setItem(MY_HOST_NAME_KEY, myName);
                }
                currentHostFilter = myName;
            }
            renderHostFilterBar(repo.getAll());
            saveFiltersToStorage();
            updateUIState();
        });

        document.getElementById('btn-clear-filters').addEventListener('click', () => {
            resetFiltersAndSearch();
            updateUIState();
        });

        // Logo/titre d'en-tête : retour à l'accueil (réinitialise filtres/recherche/vue, ferme
        // toute overlay ouverte). Ignore les clics venant du badge saisonnier imbriqué dedans
        // (purement indicatif désormais, mais autant éviter un double effet de bord si son
        // wrapper capte quand même le clic).
        // Force aussi une resynchro complète du tableur (voir loadData) : l'app ne se resynchronise
        // sinon jamais toute seule après le chargement initial (pas de polling périodique), donc un
        // onglet resté ouvert un moment peut se retrouver avec des données périmées - "retour à
        // l'accueil" est le geste le plus naturel pour un utilisateur qui veut "recharger" l'app,
        // autant qu'il resynchronise vraiment plutôt que de juste réafficher les mêmes données.
        const goHome = () => {
            resetFiltersAndSearch();
            if (currentViewMode !== 'calendar') {
                currentViewMode = 'calendar';
                applyViewButtonStyles();
            }
            ['help-overlay', 'reminders-overlay', 'retrospective-overlay', 'admin-overlay',
                'bucket-detail-overlay', 'organizer-profile-overlay', 'patchnotes-overlay'
            ].forEach(id => document.getElementById(id)?.classList.add('hidden'));
            ModalView.hide();
            loadData();
        };
        const homeBtn = document.getElementById('btn-go-home');
        homeBtn.addEventListener('click', (e) => {
            if (e.target.closest('#seasonal-badge')) return;
            goHome();
        });
        homeBtn.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goHome(); }
        });

        // Actualisation légère (V2.10, voir loadData({quiet:true})) : resynchro du tableur sans
        // toucher filtres/recherche/vue, contrairement à goHome() ci-dessus - désactivé pendant
        // l'appel pour éviter un double-clic qui chevaucherait deux resynchros en parallèle.
        const quickRefreshBtn = document.getElementById('btn-quick-refresh');
        quickRefreshBtn.addEventListener('click', async () => {
            if (quickRefreshBtn.disabled) return;
            quickRefreshBtn.disabled = true;
            quickRefreshBtn.classList.add('opacity-40');
            try {
                await loadData({ quiet: true });
            } finally {
                quickRefreshBtn.disabled = false;
                quickRefreshBtn.classList.remove('opacity-40');
            }
        });

        await loadData();

    } catch (error) {
        console.error("❌ Erreur d'initialisation de l'UI Glassmorphism :", error);
        document.getElementById('loading-overlay').classList.add('hidden');
        document.getElementById('error-banner').classList.remove('hidden');
    }
}

document.addEventListener('DOMContentLoaded', initApp);
