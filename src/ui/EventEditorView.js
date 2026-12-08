// Éditeur d'événements (V3.3) - onglet "Événements" de l'Espace Admin, réservé aux rédacteurs de
// la prog et aux admins. Chaque événement reste une "ligne" aux mêmes champs/formats que l'ancien
// Google Sheet (Titre, Type, Date de début/fin, Durée réelle, Tags, Notes, voir
// GUIDE_METADONNEES.md), interprétée par le MÊME EventGenerator que l'affichage du site.
//
// Nouveautés V3.3 :
//  - vue Liste ou Semaine (glisser-déposer pour déplacer une session), filtres, sélection multiple
//    et actions groupées, corbeille, historique avec restauration d'une version ;
//  - modèles d'événements, ajout rapide en langage naturel, copie d'une semaine ;
//  - recherche TMDB, envoi d'image (@image), saisie assistée des métadonnées (hôtes, lieux…) ;
//  - responsable + checklist, brouillon / publication programmée, annonce Discord des changements ;
//  - annuler / déplacer UNE date d'une série (@sauf / @déplacé, voir OccurrenceExceptions.js) ;
//  - temps réel : la liste se recharge quand un autre rédacteur modifie le planning, et on voit
//    qui est en train de modifier quel événement.
import { CONFIG } from '../config.js';
import { EventGenerator } from '../services/EventGenerator.js';
import { validateRows } from '../services/DataValidator.js';
import { addSkip, addMove, removeException } from '../services/OccurrenceExceptions.js';
import { parseQuickAdd } from '../services/QuickAddParser.js';
import { findLiveOccurrence, LIVE_MAX_HOURS } from '../services/LiveSession.js';
import { api, apiUrl, ApiError } from '../services/ApiClient.js';
import { getCurrentUser, hasRole } from '../services/DiscordAuth.js';
import { escapeHtml } from '../utils/Html.js';
import { showToast } from './Toast.js';
import { Icons } from './Icons.js';

const COL = {
    name: "Nom de l'event", type: "Type d'event", start_raw: 'Date de début', end_raw: 'Date de fin',
    duration_raw: 'Durée Réelle', tags: 'Tags', notes: 'Notes'
};
const STATUS_LINE_RE = /^\s*(annul[ée]e?s?|report[ée]e?s?)\s*\.?\s*$/gim;
const TAG_SNIPPETS = ['#highlight', '#redif', 'hebdo', '@url:', '@tmdb:'];
const META_KEYS = [
    { key: 'host', label: 'Animé par', list: 'hosts' },
    { key: 'plateforme', label: 'Plateforme', list: 'platforms' },
    { key: 'loc', label: 'Lieu', list: 'locations' },
    { key: '#', label: 'Tag', list: 'tags' }
];
const DAY_NAMES = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];

const input = 'w-full bg-black/40 border border-white/10 rounded-lg px-3 py-2 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-indigo-500';
const label = 'block text-2xs text-slate-500 uppercase font-bold mb-1';
const btn = 'inline-flex items-center justify-center gap-1.5 text-xs font-bold px-3 py-2 rounded-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed';
const chip = 'text-3xs font-bold px-1.5 py-0.5 rounded';

const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const mondayOf = (d) => addDays(new Date(d.getFullYear(), d.getMonth(), d.getDate()), -((d.getDay() + 6) % 7));
const frDay = (iso) => iso.split('-').reverse().join('/');
const occKey = (e) => (e.originalStart || e.start).slice(0, 10);
const toast = (text, kind = 'ok') => showToast(escapeHtml(text), {
    icon: kind === 'ok' ? Icons.checkCircle('w-3.5 h-3.5 shrink-0 text-emerald-300') : Icons.alertTriangle('w-3.5 h-3.5 shrink-0 text-rose-300'),
    duration: kind === 'ok' ? 3000 : 5500
});

function toSheet(row) {
    return Object.fromEntries(Object.entries(COL).map(([k, h]) => [h, row[k] || '']));
}

function occurrences(row) {
    try { return EventGenerator.generate(toSheet(row)); } catch { return []; }
}

/**
 * Panneau « Séance en direct » : visible si une séance de l'événement est à ±12 h de maintenant,
 * ou si elle est déjà démarrée. Démarrer = annonce Discord « C'est parti ! » + événement Discord
 * « en cours » ; Terminer = la vraie durée est inscrite dans Durée réelle.
 */
function livePanel(row, input, btn) {
    if (!row.id) return '';
    const occ = occurrences(row);
    const live = occ.find(i => i.isLive);
    const hm = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    if (live) {
        const mins = Math.max(0, Math.floor((Date.now() - new Date(live.liveStartedAt)) / 60000));
        return `
            <div class="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3 space-y-2">
                <div class="text-xs font-bold text-emerald-200 flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>En direct depuis ${hm(live.liveStartedAt)} (${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, '0')})</div>
                <button data-ee-live="end" class="${btn} w-full text-white bg-emerald-600 hover:bg-emerald-500">⏹ Terminer la séance</button>
                <p class="text-3xs text-emerald-200/70">Inscrit la durée réelle (cumulée pour une série) et clôt l’événement Discord.</p>
                <button data-ee-live="cancel" class="text-3xs text-slate-400 hover:text-slate-200 underline">Annuler le démarrage (démarré par erreur)</button>
            </div>`;
    }
    const target = findLiveOccurrence(occ, new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19));
    if (!target) return '';
    return `
        <div class="bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 space-y-2">
            <div class="text-xs font-bold text-rose-200">🔴 Séance de ${hm(target.start)}${target.episode || target.sub ? ` · ${escapeHtml(target.episode || target.sub)}` : ''}</div>
            <textarea data-ee-live-message rows="2" maxlength="600" placeholder="Message en plus (facultatif) : « On lance dans 2 min, venez ! »" class="${input} resize-y"></textarea>
            <label class="flex items-center gap-1.5 text-3xs text-rose-100/80"><input type="checkbox" data-ee-live-announce checked class="accent-rose-500">Annoncer « C’est parti ! » sur Discord (mentionne ceux qui suivent l’événement)</label>
            <label class="flex items-center gap-1.5 text-3xs text-rose-100/80"><input type="checkbox" data-ee-live-role class="accent-rose-500">Mentionner aussi le rôle des membres</label>
            <button data-ee-live="start" class="${btn} w-full text-white bg-rose-600 hover:bg-rose-500">▶ La séance commence</button>
            <p class="text-3xs text-rose-200/70">Passe la séance « En cours » sur le site et dans l’onglet Événements de Discord, jusqu’à « Terminer » (${LIVE_MAX_HOURS} h max).</p>
        </div>`;
}

/** "24/12/2026 21:30" -> { date: "2026-12-24", time: "21:30" } */
function splitRaw(raw) {
    // Secondes tolérées ("09/12/2026 22:00:00", format d'export Google Sheets) : sans ça, une
    // ligne importée s'ouvrait avec des dates vides, effacées à l'enregistrement.
    const m = /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/.exec((raw || '').trim());
    if (!m) return { date: '', time: '' };
    return { date: `${m[3]}-${m[2]}-${m[1]}`, time: m[4] ? `${m[4].padStart(2, '0')}:${m[5]}` : '' };
}

/** "2:00:00" (export Google Sheets) -> "02:00", accepté par le champ et l'API. */
function normalizeDuration(raw) {
    const m = /^(\d{1,3}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec((raw || '').trim());
    return m ? `${m[1].padStart(2, '0')}:${m[2]}` : (raw || '');
}

function joinRaw(date, time) {
    if (!date) return '';
    const [y, m, d] = date.split('-');
    return `${d}/${m}/${y}${time ? ` ${time}` : ''}`;
}

function shiftRawDays(raw, days) {
    const { date, time } = splitRaw(raw);
    if (!date) return raw;
    const [y, m, d] = date.split('-').map(Number);
    return joinRaw(isoDay(new Date(y, m - 1, d + days)), time);
}

function isCanceledText(row) {
    return /annul[eé]|report[eé]/i.test(`${row.tags}\n${row.notes}`) || row.type === 'Annulé / Reporté';
}

function stripStatusLines(text) {
    return (text || '').replace(STATUS_LINE_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}

function formatOccurrence(e) {
    const d = new Date(e.start);
    const date = d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    const time = e.allDay || !e.heure ? '' : ` · ${e.heure.replace(':', 'h')}`;
    return `${date}${time}`;
}

const fmtWhen = (iso) => new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function rowSummary(row) {
    const occ = occurrences(row);
    const now = Date.now();
    const next = occ.find(e => !e.isCanceled && new Date(e.start).getTime() >= now - 3 * 3600000)
        || occ.find(e => new Date(e.start).getTime() >= now - 3 * 3600000);
    const first = occ[0];
    let status = '';
    if (occ.length === 0) status = '<span class="text-rose-300">Aucune date</span>';
    else if (occ.every(e => e.isCanceled)) status = `<span class="text-rose-300">${/report/i.test(`${row.tags}\n${row.notes}`) ? 'Reporté' : 'Annulé'}</span>`;
    else if (occ.some(e => e.isPlanned)) status = '<span class="text-sky-300">Prévu</span>';
    else if (occ.length > 1) status = `<span class="text-slate-400">${occ.filter(e => !e.isCanceled).length} dates</span>`;
    return { occ, next, first, status, sortKey: (next || occ[occ.length - 1] || { start: '0000' }).start };
}

function checklistInfo(row) {
    const list = row.checklist || [];
    if (!list.length) return null;
    const done = list.filter(i => i.done).length;
    return { done, total: list.length, complete: done === list.length };
}

/**
 * @param {HTMLElement} root
 * @param {{ onPlanningChanged: () => void }} options
 */
export function mountEventEditor(root, { onPlanningChanged }) {
    let rows = [];
    let filter = 'upcoming';
    let view = 'list';
    let query = '';
    let weekStart = mondayOf(new Date());
    let editing = null; // ligne en cours d'édition ({...} ou {id: null} pour une création)
    let busy = false;
    let selected = new Set();
    let panel = null; // 'trash' | 'history' | null
    let people = [];
    let suggestions = { hosts: [], platforms: [], locations: [], tags: [] };
    let templates = [];
    let editorSettings = { requireReview: false, checklistDefault: [], announceConfigured: false };
    let presence = [];
    let stream = null;
    let reloadTimer = null;
    let presenceTimer = null;

    const me = () => getCurrentUser();
    const isAdmin = () => hasRole('admin');
    const themeTypes = Object.keys(CONFIG.THEMES).filter(t => t !== 'default');
    const allowedTypes = () => {
        const perms = me()?.permissions || {};
        return !isAdmin() && Array.isArray(perms.types) && perms.types.length ? perms.types : themeTypes;
    };
    const personName = (id) => people.find(p => p.id === id)?.name || (id ? `#${id}` : '');

    root.innerHTML = `
        <div class="space-y-4">
            <div data-ee-warning class="hidden"></div>
            <div data-ee-presence class="hidden"></div>
            <div class="flex items-center gap-2 flex-wrap">
                <input data-ee-search type="search" placeholder="Rechercher…" class="${input} flex-1 min-w-[160px]">
                <div class="flex gap-1 bg-black/20 p-1 rounded-xl border border-white/5" role="group" aria-label="Vue">
                    <button data-ee-view="list" class="text-xs font-bold px-3 py-1.5 rounded-lg">Liste</button>
                    <button data-ee-view="week" class="text-xs font-bold px-3 py-1.5 rounded-lg">Semaine</button>
                </div>
                <button data-ee-new class="${btn} !px-4 text-white bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 shadow-lg shadow-indigo-900/40">${Icons.badgePlus('w-4 h-4 shrink-0')}Nouvel événement</button>
                <select data-ee-template-pick class="${input} !w-auto" aria-label="Créer depuis un modèle"><option value="">Depuis un modèle…</option></select>
                <button data-ee-trash class="${btn} text-slate-300 bg-white/5 hover:bg-white/10">${Icons.trash('w-4 h-4 shrink-0')}Corbeille</button>
            </div>
            <div class="flex items-center gap-2 bg-gradient-to-r from-amber-500/10 to-transparent border border-amber-500/20 rounded-xl p-1.5 pl-3">
                <span class="text-amber-300 shrink-0" aria-hidden="true">${Icons.zap('w-4 h-4')}</span>
                <input data-ee-quick aria-label="Ajout rapide" placeholder="Ajout rapide : « ven 21h film Dune 2h30 », « demain 20h30 jdr La Tour #oneshot »" class="flex-1 bg-transparent border-0 text-xs text-slate-200 placeholder-slate-500 focus:outline-none py-1.5">
                <button data-ee-quick-go class="${btn} text-amber-950 bg-amber-400 hover:bg-amber-300">Ajouter ↵</button>
            </div>
            <div data-ee-filters class="flex gap-1 flex-wrap" role="group" aria-label="Filtre">
                ${[['upcoming', 'À venir'], ['past', 'Passés'], ['drafts', 'Brouillons'], ['mine', 'Mes événements'], ['todo', 'Checklist incomplète'], ['all', 'Tous']]
                    .map(([k, l]) => `<button data-ee-filter="${k}" class="text-xs font-bold px-3 py-1.5 rounded-lg border border-white/5">${l}</button>`).join('')}
            </div>
            <div data-ee-bulk class="hidden"></div>
            <div data-ee-panel class="hidden"></div>
            <div data-ee-form class="hidden"></div>
            <div data-ee-list class="space-y-1.5"><div class="text-xs text-slate-500">Chargement…</div></div>
            <datalist id="ee-dl-hosts"></datalist><datalist id="ee-dl-platforms"></datalist><datalist id="ee-dl-locations"></datalist><datalist id="ee-dl-tags"></datalist>
        </div>
    `;
    const $ = (s) => root.querySelector(s);
    const $$ = (s) => [...root.querySelectorAll(s)];

    // ------------------------------------------------------------------ chargement
    let markReady;
    const ready = new Promise(resolve => { markReady = resolve; });

    async function load() {
        try {
            rows = await api('/api/v1/editor/rows');
            const ids = new Set(rows.map(r => r.id));
            selected = new Set([...selected].filter(id => ids.has(id)));
            render();
        } catch (err) {
            $('[data-ee-list]').innerHTML = `<div class="text-xs text-rose-300">Impossible de charger les événements : ${escapeHtml(err.message)}</div>`;
        } finally {
            markReady();
        }
    }

    const defaultChecklist = () => (editorSettings.checklistDefault || []).map(label => ({ label, done: false }));

    async function loadSide() {
        const [status, sugg, ppl, tpls, sett] = await Promise.allSettled([
            api('/api/v1/editor/status'), api('/api/v1/editor/suggestions'), api('/api/v1/editor/people'),
            api('/api/v1/editor/templates'), api('/api/v1/editor/settings')
        ]);
        if (status.value?.sheetSyncMinutes > 0) {
            const warn = $('[data-ee-warning]');
            warn.className = 'flex items-start gap-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200';
            warn.innerHTML = `${Icons.alertTriangle('w-4 h-4 shrink-0')}<span>La synchronisation avec le Google Sheet est encore active (toutes les ${status.value.sheetSyncMinutes} min) : les modifications faites ici seront écrasées. Désactivez-la sur le serveur (SHEET_SYNC_MINUTES=0) une fois la transition terminée.</span>`;
        }
        if (sugg.value) {
            suggestions = sugg.value;
            for (const [list, values] of Object.entries(suggestions)) {
                const dl = root.querySelector(`#ee-dl-${list}`);
                if (dl) dl.innerHTML = values.map(v => `<option value="${escapeHtml(v)}">`).join('');
            }
        }
        if (ppl.value) people = ppl.value;
        if (tpls.value) { templates = tpls.value; renderTemplatePicker(); }
        if (sett.value) editorSettings = sett.value;
        render();
    }

    function renderTemplatePicker() {
        $('[data-ee-template-pick]').innerHTML = `<option value="">Depuis un modèle…</option>${templates.map(t => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)}</option>`).join('')}`;
    }

    // ------------------------------------------------------------------ rendu liste / semaine
    function setActive(nodes, isActive) {
        nodes.forEach(b => {
            const active = isActive(b);
            b.classList.toggle('bg-indigo-600', active);
            b.classList.toggle('text-white', active);
            b.classList.toggle('text-slate-400', !active);
            b.setAttribute('aria-pressed', String(active));
        });
    }

    function filteredItems() {
        const today = isoDay(new Date());
        const q = query.trim().toLowerCase();
        const myId = me()?.id;
        return rows
            .map(r => ({ row: r, ...rowSummary(r) }))
            .filter(({ row, next, occ }) => {
                if (q && !`${row.name} ${row.type} ${row.tags} ${row.notes}`.toLowerCase().includes(q)) return false;
                if (filter === 'upcoming') return Boolean(next) || (occ.length === 0 && !row.start_raw);
                if (filter === 'past') return !next && occ.length > 0 && occ[occ.length - 1].start.slice(0, 10) < today;
                if (filter === 'drafts') return row.status === 'draft';
                if (filter === 'mine') return row.ownerId === myId || row.updatedBy === myId;
                if (filter === 'todo') return Boolean(next) && checklistInfo(row) && !checklistInfo(row).complete;
                return true;
            })
            .sort((a, b) => (filter === 'past' || filter === 'all' ? b.sortKey.localeCompare(a.sortKey) : a.sortKey.localeCompare(b.sortKey)))
            .slice(0, 400);
    }

    function badges(row) {
        const out = [];
        if (row.status === 'draft') out.push(`<span class="${chip} bg-slate-500/20 text-slate-300">${row.publishAt ? `Publication ${escapeHtml(fmtWhen(row.publishAt))}` : 'Brouillon'}</span>`);
        const cl = checklistInfo(row);
        if (cl) out.push(`<span class="${chip} ${cl.complete ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}" title="Checklist">✓ ${cl.done}/${cl.total}</span>`);
        if (row.ownerId) out.push(`<span class="${chip} bg-indigo-500/15 text-indigo-200" title="Responsable">🎙️ ${escapeHtml(personName(row.ownerId))}</span>`);
        const editors = presence.filter(p => p.rowId === row.id && p.userId !== me()?.id);
        if (editors.length) out.push(`<span class="${chip} bg-fuchsia-500/20 text-fuchsia-200 animate-pulse">✏️ ${escapeHtml(editors.map(p => p.name).join(', '))}</span>`);
        return out.join('');
    }

    function renderList() {
        const items = filteredItems();
        $('[data-ee-list]').innerHTML = items.length === 0
            ? '<div class="text-xs text-slate-500 italic py-6 text-center">Aucun événement.</div>'
            : items.map(({ row, next, first, status }) => {
                const theme = CONFIG.THEMES[row.type] || CONFIG.THEMES.default;
                const when = next || first;
                return `
                    <div class="flex items-center gap-2 bg-white/5 hover:bg-white/10 rounded-xl pl-2.5 pr-3 py-2 transition-all ${selected.has(row.id) ? 'ring-1 ring-indigo-400/60' : ''}">
                        <input type="checkbox" data-ee-select="${row.id}" ${selected.has(row.id) ? 'checked' : ''} class="accent-indigo-500 shrink-0" aria-label="Sélectionner ${escapeHtml(row.name)}">
                        <button data-ee-edit="${row.id}" class="flex items-center gap-3 text-left min-w-0 flex-1">
                            <span class="w-1.5 h-8 rounded-full shrink-0" style="background:${escapeHtml(theme.col)}"></span>
                            <span class="min-w-0 flex-1">
                                <span class="block text-xs font-bold truncate ${isCanceledText(row) ? 'line-through text-slate-400' : 'text-slate-100'}">${escapeHtml(row.name)}</span>
                                <span class="block text-3xs text-slate-500 truncate">${escapeHtml(row.type || 'Sans type')}${when ? ` · ${escapeHtml(formatOccurrence(when))}` : ''}</span>
                            </span>
                            <span class="hidden sm:flex items-center gap-1 flex-wrap justify-end">${badges(row)}</span>
                            <span class="text-3xs font-bold shrink-0">${status}</span>
                        </button>
                    </div>`;
            }).join('');
    }

    function renderWeek() {
        const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
        const startIso = isoDay(days[0]);
        const endIso = isoDay(days[6]);
        const q = query.trim().toLowerCase();
        const byDay = new Map(days.map(d => [isoDay(d), []]));
        for (const row of rows) {
            if (q && !`${row.name} ${row.type} ${row.tags}`.toLowerCase().includes(q)) continue;
            for (const e of occurrences(row)) {
                const day = e.start.slice(0, 10);
                if (day < startIso || day > endIso) continue;
                byDay.get(day)?.push({ e, row });
            }
        }
        const today = isoDay(new Date());
        const fmt = (d) => d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
        $('[data-ee-list]').innerHTML = `
            <div class="flex items-center gap-2 mb-2 flex-wrap">
                <button data-ee-week="-1" class="${btn} !px-2 text-slate-300 bg-white/5 hover:bg-white/10" aria-label="Semaine précédente">${Icons.chevronLeft('w-4 h-4')}</button>
                <button data-ee-week="0" class="${btn} text-slate-300 bg-white/5 hover:bg-white/10">Aujourd'hui</button>
                <button data-ee-week="1" class="${btn} !px-2 text-slate-300 bg-white/5 hover:bg-white/10" aria-label="Semaine suivante">${Icons.chevronRight('w-4 h-4')}</button>
                <span class="text-xs font-bold text-slate-300">Semaine du ${fmt(days[0])} au ${fmt(days[6])}</span>
                <button data-ee-copy-week class="${btn} text-slate-300 bg-white/5 hover:bg-white/10 ml-auto" title="Copie les événements ponctuels de cette semaine sur la suivante (en brouillon)">Copier vers la semaine suivante</button>
            </div>
            <p class="text-3xs text-slate-500 mb-2">Glissez une session sur un autre jour pour la déplacer (pour une série, seule cette date est déplacée).</p>
            <div class="grid grid-cols-1 sm:grid-cols-7 gap-1.5">
                ${days.map((d, i) => {
                    const iso = isoDay(d);
                    const items = byDay.get(iso).sort((a, b) => a.e.start.localeCompare(b.e.start));
                    return `
                        <div data-ee-day="${iso}" class="min-h-[140px] rounded-xl p-1.5 border ${iso === today ? 'border-indigo-500/50 bg-indigo-500/5' : 'border-white/5 bg-black/20'} transition-colors">
                            <div class="text-3xs font-bold uppercase ${iso === today ? 'text-indigo-300' : 'text-slate-500'} mb-1 px-1">${DAY_NAMES[i]} ${d.getDate()}</div>
                            <div class="space-y-1">
                                ${items.map(({ e, row }) => {
                                    const ghost = e.exception?.kind === 'reporté';
                                    const draggable = !ghost && !e.isPlanned;
                                    return `
                                        <div ${draggable ? `draggable="true" data-ee-drag="${row.id}|${occKey(e)}|${e.heure || ''}"` : ''} data-ee-edit="${row.id}"
                                            class="cursor-pointer rounded-lg px-1.5 py-1 text-3xs leading-tight border-l-2 ${e.isCanceled ? 'opacity-50 line-through' : ''} ${row.status === 'draft' ? 'border-dashed' : ''} bg-white/5 hover:bg-white/10"
                                            style="border-color:${escapeHtml(e.col || '#6366f1')}" title="${escapeHtml(e.title)}${e.sub ? ` — ${escapeHtml(e.sub)}` : ''}">
                                            <span class="font-bold text-slate-200 block truncate">${escapeHtml(e.allDay || !e.heure ? 'Journée' : e.heure.replace(':', 'h'))} ${escapeHtml(e.title)}</span>
                                            ${row.status === 'draft' ? '<span class="text-slate-500">brouillon</span>' : ''}
                                            ${e.exception?.kind === 'déplacé' ? '<span class="text-amber-300">déplacé</span>' : ''}
                                        </div>`;
                                }).join('')}
                            </div>
                        </div>`;
                }).join('')}
            </div>`;
    }

    function renderBulk() {
        const bar = $('[data-ee-bulk]');
        if (selected.size === 0) { bar.className = 'hidden'; bar.innerHTML = ''; return; }
        bar.className = 'flex items-center gap-2 flex-wrap bg-indigo-500/10 border border-indigo-500/30 rounded-xl px-3 py-2 sticky top-0 z-10 backdrop-blur';
        bar.innerHTML = `
            <span class="text-xs font-bold text-indigo-200">${selected.size} sélectionné(s)</span>
            <button data-ee-bulk-action="cancel" class="${btn} !py-1 text-rose-200 bg-rose-500/15 hover:bg-rose-500/25">Annuler</button>
            <button data-ee-bulk-action="restore" class="${btn} !py-1 text-emerald-200 bg-emerald-500/15 hover:bg-emerald-500/25">Rétablir</button>
            <button data-ee-bulk-action="shift" class="${btn} !py-1 text-slate-200 bg-white/10 hover:bg-white/15">Décaler…</button>
            <button data-ee-bulk-action="type" class="${btn} !py-1 text-slate-200 bg-white/10 hover:bg-white/15">Type…</button>
            <button data-ee-bulk-action="addTag" class="${btn} !py-1 text-slate-200 bg-white/10 hover:bg-white/15">+ Tag…</button>
            <button data-ee-bulk-action="publish" class="${btn} !py-1 text-slate-200 bg-white/10 hover:bg-white/15">Publier</button>
            <button data-ee-bulk-action="draft" class="${btn} !py-1 text-slate-200 bg-white/10 hover:bg-white/15">Brouillon</button>
            <button data-ee-bulk-action="delete" class="${btn} !py-1 text-slate-400 hover:text-rose-300 hover:bg-rose-500/10">${Icons.trash('w-3.5 h-3.5')}</button>
            <label class="flex items-center gap-1 text-3xs text-slate-400 ml-auto"><input type="checkbox" data-ee-bulk-announce checked class="accent-indigo-500">Annoncer sur Discord</label>
            <button data-ee-bulk-clear class="text-3xs text-slate-400 hover:text-white">Tout désélectionner</button>`;
    }

    function renderPresence() {
        const others = presence.filter(p => p.userId !== me()?.id);
        const box = $('[data-ee-presence]');
        if (!others.length) { box.className = 'hidden'; return; }
        box.className = 'flex items-center gap-2 text-3xs text-fuchsia-200 bg-fuchsia-500/10 border border-fuchsia-500/20 rounded-lg px-3 py-1.5';
        box.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-fuchsia-400 animate-pulse"></span>${others.map(p => {
            const row = rows.find(r => r.id === p.rowId);
            return `<span><b>${escapeHtml(p.name)}</b> modifie « ${escapeHtml(row?.name || '…')} »</span>`;
        }).join(' · ')}`;
        if (editing?.id && others.some(p => p.rowId === editing.id)) {
            const warn = $('[data-ee-collab]');
            if (warn) {
                warn.className = 'text-3xs text-fuchsia-200 bg-fuchsia-500/10 border border-fuchsia-500/20 rounded-lg px-2.5 py-1.5';
                warn.textContent = `⚠️ ${others.filter(p => p.rowId === editing.id).map(p => p.name).join(', ')} modifie aussi cet événement en ce moment.`;
            }
        }
    }

    function render() {
        setActive($$('[data-ee-filter]'), b => b.dataset.eeFilter === filter);
        setActive($$('[data-ee-view]'), b => b.dataset.eeView === view);
        $('[data-ee-filters]').classList.toggle('hidden', view === 'week');
        if (view === 'week') renderWeek(); else renderList();
        renderBulk();
        renderPresence();
    }

    // ------------------------------------------------------------------ panneaux : corbeille, historique
    async function openTrash() {
        panel = 'trash';
        const box = $('[data-ee-panel]');
        box.className = 'glass-panel rounded-2xl p-4 border border-white/10 space-y-2';
        box.innerHTML = '<div class="text-xs text-slate-500">Chargement de la corbeille…</div>';
        try {
            const trash = await api('/api/v1/editor/trash');
            box.innerHTML = `
                <div class="flex items-center justify-between"><h3 class="text-sm font-black text-white">Corbeille <span class="text-3xs font-medium text-slate-500">(vidée automatiquement après 30 jours)</span></h3>
                <button data-ee-panel-close class="text-slate-400 hover:text-white text-xs font-bold px-2 py-1 rounded hover:bg-white/10">Fermer</button></div>
                ${trash.length === 0 ? '<div class="text-xs text-slate-500 italic">La corbeille est vide.</div>' : trash.map(r => `
                    <div class="flex items-center gap-2 bg-white/5 rounded-lg px-3 py-2">
                        <span class="min-w-0 flex-1"><span class="block text-xs font-bold text-slate-200 truncate">${escapeHtml(r.name)}</span>
                        <span class="block text-3xs text-slate-500">${escapeHtml(r.start_raw || '')} · supprimé ${escapeHtml(fmtWhen(r.deletedAt))}${r.deletedBy ? ` par ${escapeHtml(personName(r.deletedBy))}` : ''}</span></span>
                        <button data-ee-untrash="${r.id}" class="${btn} !py-1 text-emerald-200 bg-emerald-500/15 hover:bg-emerald-500/25">Restaurer</button>
                        ${isAdmin() ? `<button data-ee-purge="${r.id}" class="${btn} !py-1 text-slate-400 hover:text-rose-300 hover:bg-rose-500/10" title="Supprimer définitivement">${Icons.trash('w-3.5 h-3.5')}</button>` : ''}
                    </div>`).join('')}`;
        } catch (err) {
            box.innerHTML = `<div class="text-xs text-rose-300">${escapeHtml(err.message)}</div>`;
        }
    }

    async function openHistory(row) {
        panel = 'history';
        const box = $('[data-ee-history]');
        if (!box) return;
        box.className = 'bg-black/20 rounded-xl p-3 border border-white/5 space-y-1.5 max-h-80 overflow-y-auto custom-scroll';
        box.innerHTML = '<div class="text-xs text-slate-500">Chargement…</div>';
        const ACTIONS = { 'row.create': 'Création', 'row.update': 'Modification', 'row.delete': 'Mise à la corbeille', 'row.undelete': 'Restauration', 'row.restore-version': 'Retour à une version', 'row.checklist': 'Checklist', 'row.publish': 'Publication' };
        try {
            const history = await api(`/api/v1/editor/rows/${row.id}/history`);
            box.innerHTML = `<div class="text-2xs text-slate-500 uppercase font-bold">Historique</div>${history.map((h, i) => `
                <div class="flex items-center gap-2 text-3xs">
                    <span class="min-w-0 flex-1 text-slate-400"><b class="text-slate-200">${escapeHtml(ACTIONS[h.action] || h.action)}</b> · ${escapeHtml(h.who || '?')} · ${escapeHtml(fmtWhen(h.at))}
                    ${h.snapshot ? `<span class="block text-slate-500 truncate">${escapeHtml(h.snapshot.name)} — ${escapeHtml(h.snapshot.start_raw || '')}</span>` : ''}</span>
                    ${h.snapshot && i > 0 && h.action !== 'row.delete' ? `<button data-ee-restore-version="${escapeHtml(h.id)}" class="text-indigo-300 hover:text-indigo-200 font-semibold shrink-0">Restaurer</button>` : ''}
                </div>`).join('') || '<div class="text-xs text-slate-500 italic">Aucun historique.</div>'}`;
        } catch (err) {
            box.innerHTML = `<div class="text-xs text-rose-300">${escapeHtml(err.message)}</div>`;
        }
    }

    // ------------------------------------------------------------------ formulaire
    function draftFromForm() {
        const f = (name) => root.querySelector(`[data-ee-field="${name}"]`)?.value ?? '';
        const status = f('status') || 'published';
        const publishAt = f('publish_at');
        return {
            ...editing,
            name: f('name').trim(),
            type: f('type'),
            start_raw: joinRaw(f('start_date'), f('start_time')),
            end_raw: joinRaw(f('end_date'), f('end_time')),
            duration_raw: f('duration_raw').trim(),
            tags: f('tags'),
            notes: f('notes'),
            status,
            publishAt: status === 'draft' && publishAt ? new Date(publishAt).toISOString() : null,
            ownerId: f('owner') || null,
            checklist: editing?.checklist || []
        };
    }

    function setTags(value) {
        const area = root.querySelector('[data-ee-field="tags"]');
        area.value = value;
        renderPreview();
    }

    function renderPreview() {
        const draft = draftFromForm();
        const occ = occurrences(draft);
        const anomalies = draft.name ? validateRows([toSheet(draft)]) : [];
        const box = $('[data-ee-preview]');
        if (!box) return;
        const series = occ.length > 1 || /@(sauf|d[ée]plac[ée])\s*:/i.test(draft.tags);
        const list = occ.slice(0, 16).map(e => {
            const key = occKey(e);
            const exc = e.exception?.kind;
            const actions = !series || e.isPlanned ? '' : (exc
                ? `<button data-ee-occ-restore="${key}" class="text-emerald-300 hover:text-emerald-200 font-semibold">Rétablir</button>`
                : (!e.isCanceled ? `<button data-ee-occ-skip="${key}" class="text-rose-300 hover:text-rose-200 font-semibold">Annuler</button>
                   <button data-ee-occ-move="${key}" class="text-amber-300 hover:text-amber-200 font-semibold">Déplacer</button>` : ''));
            return `
                <li class="flex items-center gap-2">
                    <span class="w-1.5 h-1.5 rounded-full shrink-0" style="background:${escapeHtml(e.col || '#6366f1')}"></span>
                    <span class="min-w-0 flex-1 ${e.isCanceled ? 'text-rose-300 line-through' : 'text-slate-300'}">${escapeHtml(formatOccurrence(e))}${e.episode || e.sub ? ` — ${escapeHtml(e.episode || e.sub)}` : ''}${e.isPlanned ? ' (Prévu)' : ''}</span>
                    <span class="flex gap-2 text-3xs shrink-0">${actions}</span>
                </li>`;
        }).join('');
        box.innerHTML = `
            <div class="text-2xs text-slate-500 uppercase font-bold mb-1">Aperçu : ${occ.length} occurrence${occ.length > 1 ? 's' : ''} au calendrier</div>
            ${occ.length ? `<ul class="space-y-1 text-xs">${list}${occ.length > 16 ? `<li class="text-slate-500">… et ${occ.length - 16} autre(s)</li>` : ''}</ul>`
                : '<div class="text-xs text-amber-300">Aucune occurrence : ajoutez une date de début (ou une date JJ/MM/AAAA dans les Tags pour un événement « Prévu »).</div>'}
            ${anomalies.map(a => `<div class="mt-1 text-xs ${a.severity === 'error' ? 'text-rose-300' : 'text-amber-300'}">${escapeHtml(a.message)}</div>`).join('')}
            ${draft.status === 'draft' ? '<div class="mt-2 text-3xs text-slate-400">📝 Brouillon : invisible sur le site tant qu’il n’est pas publié.</div>' : ''}
        `;
        const hint = $('[data-ee-when-hint]');
        if (hint) {
            const next = occ.find(o => !o.isCanceled && new Date(o.start) >= new Date(Date.now() - 6 * 3600000)) || occ[0];
            const hm = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
            hint.innerHTML = !next ? '' : `📅 ${escapeHtml(new Date(next.start).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }))}${next.allDay ? ' (toute la journée)' : ` · ${hm(next.start)}`}${next.end && next.end.includes('T') ? ` → ${hm(next.end)}${next.endIsEstimate ? ' <span class="text-slate-500">(estimée)</span>' : ''}` : ''}${occ.length > 1 ? ` · <span class="text-indigo-300">${occ.length} dates</span>` : ''}`;
        }
        const sel = $('[data-ee-report-from]');
        if (sel) {
            const current = sel.value;
            sel.innerHTML = occ.filter(e => !e.isCanceled && !e.isPlanned).map(e => `<option value="${occKey(e)}" ${occKey(e) === current ? 'selected' : ''}>${escapeHtml(formatOccurrence(e))}</option>`).join('');
        }
        syncTypeChips();
        updateDirty();
    }

    function renderChecklist() {
        const box = $('[data-ee-checklist]');
        if (!box || !editing) return;
        const list = editing.checklist || [];
        box.innerHTML = `
            <div class="text-2xs text-slate-500 uppercase font-bold mb-1">Checklist ${list.length ? `(${list.filter(i => i.done).length}/${list.length})` : ''}</div>
            <div class="space-y-1">
                ${list.map((item, i) => `
                    <label class="flex items-center gap-2 text-xs text-slate-300 group">
                        <input type="checkbox" data-ee-check="${i}" ${item.done ? 'checked' : ''} class="accent-emerald-500">
                        <span class="flex-1 ${item.done ? 'line-through text-slate-500' : ''}">${escapeHtml(item.label)}</span>
                        <button data-ee-check-remove="${i}" class="hidden group-hover:inline text-3xs text-slate-500 hover:text-rose-300" aria-label="Retirer">✕</button>
                    </label>`).join('')}
            </div>
            <div class="flex gap-1.5 mt-1.5">
                <input data-ee-check-new placeholder="Ajouter une étape…" class="${input} !py-1">
                ${!list.length && editorSettings.checklistDefault?.length ? `<button data-ee-check-default class="text-3xs text-indigo-300 hover:text-indigo-200 font-semibold shrink-0">Liste type</button>` : ''}
            </div>`;
    }

    async function persistChecklist() {
        renderChecklist();
        if (!editing?.id) return;
        try {
            const saved = await api(`/api/v1/editor/rows/${editing.id}/checklist`, { method: 'PATCH', json: { checklist: editing.checklist } });
            editing.checklist = saved.checklist;
            const idx = rows.findIndex(r => r.id === saved.id);
            if (idx >= 0) rows[idx] = { ...rows[idx], checklist: saved.checklist };
            if (view === 'list') renderList();
        } catch (err) {
            toast(err.message, 'err');
        }
    }

    // ------------------------------------------------------------------ aides du formulaire
    let formSnapshot = null;
    const section = (n, title, body, hint = '') => `
        <section class="bg-black/20 rounded-xl border border-white/5 p-4 space-y-3">
            <div class="flex items-center gap-2.5">
                <span class="w-6 h-6 rounded-full bg-indigo-500/20 text-indigo-200 text-2xs font-black flex items-center justify-center shrink-0">${n}</span>
                <h4 class="text-xs font-black text-white uppercase tracking-wider">${title}</h4>
            </div>
            ${hint ? `<p class="text-3xs text-slate-500 -mt-1">${hint}</p>` : ''}
            ${body}
        </section>`;

    function syncTypeChips() {
        const current = $('[data-ee-field="type"]')?.value || '';
        $$('[data-ee-type-chip]').forEach(b => {
            const active = b.dataset.eeTypeChip === current;
            b.classList.toggle('bg-white/15', active);
            b.classList.toggle('border-white/40', active);
            b.classList.toggle('text-white', active);
            b.classList.toggle('bg-white/5', !active);
            b.classList.toggle('border-white/5', !active);
            b.classList.toggle('text-slate-300', !active);
            b.setAttribute('aria-pressed', String(active));
        });
        const dot = $('[data-ee-type-dot]');
        if (dot) dot.style.background = (CONFIG.THEMES[current] || CONFIG.THEMES.default || {}).col || '#6366f1';
    }

    const isDirty = () => Boolean(editing && formSnapshot !== null && JSON.stringify(draftFromForm()) !== formSnapshot);
    function updateDirty() {
        const el = $('[data-ee-dirty]');
        if (!el) return;
        const dirty = isDirty();
        el.classList.toggle('hidden', !dirty);
        el.classList.toggle('inline-flex', dirty);
    }

    /** Fermeture demandée par l'utilisateur (✕, Échap) : confirme si des modifications seraient perdues. */
    function requestClose() {
        if (isDirty() && !window.confirm('Fermer sans enregistrer ? Les modifications seront perdues.')) return;
        closeForm();
    }

    /** Raccourcis « Ce soir », « Vendredi »… : date (et 21h si aucune heure). */
    function applyWhen(key) {
        const today = new Date();
        let d = new Date(today.getFullYear(), today.getMonth(), today.getDate());
        if (key === 'tomorrow') d = addDays(d, 1);
        else if (key === 'week') {
            const cur = $('[data-ee-field="start_date"]').value;
            d = addDays(cur ? new Date(`${cur}T12:00:00`) : d, 7);
        } else if (/^\d$/.test(key)) d = addDays(d, (Number(key) - d.getDay() + 7) % 7);
        $('[data-ee-field="start_date"]').value = isoDay(d);
        const time = $('[data-ee-field="start_time"]');
        if (!time.value) time.value = '21:00';
        renderPreview();
        updateDirty();
    }

    function openForm(row) {
        editing = { checklist: [], ...row, checklist: [...(row.checklist || [])] };
        const s = splitRaw(row.start_raw);
        const e = splitRaw(row.end_raw);
        const allowed = allowedTypes();
        const types = row.type && !allowed.includes(row.type) ? [row.type, ...allowed] : allowed;
        const isNew = !row.id;
        const canceled = !isNew && isCanceledText(row);
        const localPublish = row.publishAt ? (() => { const d = new Date(row.publishAt); return `${isoDay(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; })() : '';
        const ownOnly = me()?.permissions?.ownOnly && !isAdmin();
        const form = $('[data-ee-form]');
        const typeColor = (t) => (CONFIG.THEMES[t] || CONFIG.THEMES.default || {}).col || '#6366f1';
        form.className = 'glass-panel rounded-2xl border border-indigo-500/30 shadow-[0_20px_60px_-20px_rgba(99,102,241,0.35)] overflow-hidden';
        form.innerHTML = `
            <div class="flex items-center justify-between gap-3 px-5 py-3.5 bg-gradient-to-r from-indigo-600/25 via-violet-600/10 to-transparent border-b border-white/5">
                <div class="flex items-center gap-3 min-w-0">
                    <span data-ee-type-dot class="w-3 h-3 rounded-full shrink-0 ring-4 ring-white/5" style="background:${typeColor(row.type)}"></span>
                    <div class="min-w-0">
                        <h3 class="text-base font-black text-white leading-tight">${isNew ? 'Nouvel événement' : 'Modifier l’événement'}</h3>
                        <div class="flex items-center gap-2 text-3xs text-slate-400 mt-0.5">
                            <span data-ee-dirty class="hidden items-center gap-1 text-amber-300 font-bold"><span class="w-1.5 h-1.5 rounded-full bg-amber-400"></span>Modifications non enregistrées</span>
                            <span class="hidden sm:inline">Ctrl + S pour enregistrer · Échap pour fermer</span>
                        </div>
                    </div>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                    ${isNew ? '' : `<button data-ee-history-toggle class="text-slate-300 hover:text-white text-xs font-bold px-2.5 py-1.5 rounded-lg hover:bg-white/10">${Icons.clock('w-3.5 h-3.5 inline -mt-0.5 mr-1')}Historique</button>`}
                    <button data-ee-close class="text-slate-400 hover:text-white text-base font-bold w-8 h-8 rounded-lg hover:bg-white/10" title="Fermer (Échap)" aria-label="Fermer">✕</button>
                </div>
            </div>
            <div class="p-5 space-y-4">
            <div data-ee-collab class="hidden"></div>
            <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)] gap-5">
                <div class="space-y-4">
                    ${section(1, 'L’essentiel', `
                        <label class="block"><span class="${label}">Titre *</span><input data-ee-field="name" maxlength="200" class="${input} !text-base !font-bold !py-2.5" placeholder="ex : Interstellar, Soirée Among Us, AHS S13…" value="${escapeHtml(row.name || '')}" required></label>
                        <div>
                            <span class="${label}">Type</span>
                            <div class="flex flex-wrap gap-1.5" role="group" aria-label="Type d’événement">
                                ${types.map(t => `<button type="button" data-ee-type-chip="${escapeHtml(t)}" class="inline-flex items-center gap-1.5 text-2xs font-bold px-2.5 py-1.5 rounded-full border transition-all"><span class="w-2 h-2 rounded-full" style="background:${typeColor(t)}"></span>${escapeHtml(t)}</button>`).join('')}
                            </div>
                            <select data-ee-field="type" class="sr-only" tabindex="-1" aria-hidden="true">
                                <option value="">—</option>
                                ${types.map(t => `<option value="${escapeHtml(t)}" ${t === row.type ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
                            </select>
                        </div>`)}

                    ${section(2, 'Quand', `
                        <div class="flex flex-wrap gap-1.5">
                            ${[['tonight', 'Ce soir'], ['tomorrow', 'Demain'], ['5', 'Vendredi'], ['6', 'Samedi'], ['0', 'Dimanche'], ['week', '+ 7 jours']].map(([k, l]) => `<button type="button" data-ee-when="${k}" class="text-2xs font-bold px-2.5 py-1 rounded-full bg-white/5 hover:bg-indigo-500/20 hover:text-indigo-100 text-slate-300 border border-white/5">${l}</button>`).join('')}
                        </div>
                        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                            <label><span class="${label}">Début</span><input type="date" data-ee-field="start_date" class="${input}" value="${s.date}"></label>
                            <label><span class="${label}">Heure</span><input type="time" data-ee-field="start_time" class="${input}" value="${s.time}"></label>
                            <label><span class="${label}">Fin (option.)</span><input type="date" data-ee-field="end_date" class="${input}" value="${e.date}"></label>
                            <label><span class="${label}">Heure de fin</span><input type="time" data-ee-field="end_time" class="${input}" value="${e.time}"></label>
                        </div>
                        <div>
                            <span class="${label}">Durée réelle (HH:MM)</span>
                            <div class="flex flex-wrap items-center gap-1.5">
                                <input data-ee-field="duration_raw" placeholder="02:30" pattern="\\d{1,3}:\\d{2}" class="${input} !w-24" value="${escapeHtml(normalizeDuration(row.duration_raw))}">
                                ${['01:00', '01:30', '02:00', '02:30', '03:00'].map(d => `<button type="button" data-ee-dur="${d}" class="text-2xs font-bold px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300">${d.replace(/^0/, '').replace(':', 'h')}</button>`).join('')}
                                <button type="button" data-ee-tmdb-runtime title="Remplir avec la durée TMDB (film, ou somme des épisodes de la ligne)" class="${btn} !py-1 text-sky-100 bg-sky-500/15 hover:bg-sky-500/25">⏱ TMDB</button>
                            </div>
                        </div>
                        <p data-ee-when-hint class="text-3xs text-slate-400"></p>`)}

                    ${section(3, 'Fiche film / série & visuel', `
                        <div class="flex gap-1.5">
                            <input data-ee-tmdb-q placeholder="Rechercher sur TMDB (vide = le titre)…" class="${input}">
                            <button data-ee-tmdb-go class="${btn} text-slate-200 bg-white/10 hover:bg-white/15 shrink-0" title="Rechercher">${Icons.search('w-4 h-4')}</button>
                            <label class="${btn} text-slate-200 bg-white/10 hover:bg-white/15 shrink-0 cursor-pointer" title="Envoyer une image (ajoute @image:)">${Icons.image('w-4 h-4')}<span class="hidden sm:inline">Image</span><input type="file" data-ee-image-upload accept="image/png,image/jpeg,image/webp" class="hidden"></label>
                        </div>
                        <div data-ee-tmdb-results class="grid grid-cols-2 sm:grid-cols-4 gap-1.5"></div>`, 'Affiche, synopsis et durée viennent de TMDB : choisir la bonne fiche ajoute @tmdb.')}

                    ${section(4, 'Détails', `
                        <div class="flex gap-1.5">
                            <select data-ee-meta-key class="${input} !w-auto">${META_KEYS.map(m => `<option value="${m.key}" data-list="${m.list}">${m.label}</option>`).join('')}</select>
                            <input data-ee-meta-value list="ee-dl-hosts" placeholder="ex: Helldwin" class="${input}">
                            <button data-ee-meta-add class="${btn} text-slate-200 bg-white/10 hover:bg-white/15 shrink-0">Ajouter</button>
                        </div>
                        <label class="block">
                            <span class="${label}">Tags & métadonnées</span>
                            <textarea data-ee-field="tags" rows="5" class="${input} font-mono resize-y" placeholder="@host:Helldwin&#10;#tag&#10;24/12/2026 : Episode 3">${escapeHtml(row.tags || '')}</textarea>
                            <span class="flex flex-wrap gap-1 mt-1">${TAG_SNIPPETS.map(t => `<button type="button" data-ee-snippet="${escapeHtml(t)}" class="text-3xs font-mono font-bold text-slate-300 bg-white/5 hover:bg-white/15 rounded px-1.5 py-0.5">${escapeHtml(t)}</button>`).join('')}
                                <a href="https://github.com/2gether-asso/2GELOGView/blob/main/GUIDE_METADONNEES.md" target="_blank" rel="noopener" class="text-3xs text-indigo-300 hover:text-indigo-200 underline ml-1 self-center">Guide des métadonnées</a></span>
                        </label>
                        <label class="block"><span class="${label}">Notes (commentaire libre, affiché sur la fiche)</span><textarea data-ee-field="notes" rows="3" class="${input} resize-y">${escapeHtml(row.notes || '')}</textarea></label>`)}

                    ${section(5, 'Organisation', `
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <label><span class="${label}">Responsable</span>
                                <select data-ee-field="owner" class="${input}" ${ownOnly ? 'disabled' : ''}>
                                    <option value="">—</option>
                                    ${people.map(p => `<option value="${escapeHtml(p.id)}" ${p.id === row.ownerId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
                                </select>
                            </label>
                            <label><span class="${label}">Visibilité</span>
                                <select data-ee-field="status" class="${input}">
                                    <option value="published" ${row.status !== 'draft' ? 'selected' : ''}>🌍 Publié (visible sur le site)</option>
                                    <option value="draft" ${row.status === 'draft' ? 'selected' : ''}>📝 Brouillon (rédaction seulement)</option>
                                </select>
                            </label>
                        </div>
                        <label data-ee-publish-at class="${row.status === 'draft' ? 'block' : 'hidden'} max-w-[260px]"><span class="${label}">Publier automatiquement le (option.)</span><input type="datetime-local" data-ee-field="publish_at" class="${input}" value="${localPublish}"></label>`)}
                </div>
                <div class="space-y-3 lg:sticky lg:top-4 lg:self-start">
                    ${canceled ? '' : livePanel(row, input, btn)}
                    <div data-ee-preview class="bg-black/20 rounded-xl p-3 border border-white/5"></div>
                    <div data-ee-report class="hidden bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 space-y-2">
                        <div class="text-xs font-bold text-amber-200">Reporter / déplacer une date</div>
                        <label class="block text-3xs text-amber-200/80">Date concernée<select data-ee-report-from class="${input} mt-0.5"></select></label>
                        <div class="grid grid-cols-2 gap-2">
                            <input type="date" data-ee-report-date class="${input}" aria-label="Nouvelle date">
                            <input type="time" data-ee-report-time class="${input}" value="${s.time}" aria-label="Nouvelle heure">
                        </div>
                        <input data-ee-report-reason maxlength="100" placeholder="Motif (facultatif)" class="${input}">
                        <p class="text-3xs text-amber-200/80">La date d’origine reste visible « Reporté au … » (comptée dans les reports) et la session apparaît à la nouvelle date.</p>
                        <button data-ee-report-confirm class="${btn} w-full text-white bg-amber-600 hover:bg-amber-500">Confirmer le report</button>
                    </div>
                    <div data-ee-checklist class="bg-black/20 rounded-xl p-3 border border-white/5"></div>
                    <div data-ee-history class="hidden"></div>
                    ${row.updatedAt ? `<p class="text-3xs text-slate-500">Dernière modification : ${escapeHtml(new Date(row.updatedAt).toLocaleString('fr-FR'))}${row.updatedBy ? ` par ${escapeHtml(personName(row.updatedBy))}` : ''}</p>` : ''}
                </div>
            </div>
            </div>
            <div class="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 px-5 py-3 bg-[var(--surface-2,#1e1b2e)]/95 backdrop-blur border-t border-white/10">
                <button data-ee-save class="${btn} !px-5 !py-2.5 !text-sm text-white bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 shadow-lg shadow-indigo-900/40">${Icons.checkCircle('w-4 h-4 shrink-0')}${isNew ? 'Créer l’événement' : 'Enregistrer'}</button>
                ${isNew ? '' : `
                    ${canceled
                        ? `<button data-ee-restore class="${btn} text-emerald-200 bg-emerald-500/15 hover:bg-emerald-500/25">Rétablir</button>`
                        : `<button data-ee-cancel-event class="${btn} text-rose-200 bg-rose-500/15 hover:bg-rose-500/25">${Icons.xCircle('w-4 h-4 shrink-0')}Annuler l’événement</button>
                           <button data-ee-report-toggle class="${btn} text-amber-200 bg-amber-500/15 hover:bg-amber-500/25">${Icons.clock('w-4 h-4 shrink-0')}Reporter…</button>`}
                    <button data-ee-duplicate class="${btn} text-slate-200 bg-white/10 hover:bg-white/15">Dupliquer</button>`}
                <button data-ee-save-template class="${btn} text-slate-300 bg-white/5 hover:bg-white/10" title="Réutiliser type, heure, durée, tags et notes pour de prochains événements">Enregistrer comme modèle</button>
                <label class="flex items-center gap-1.5 text-3xs text-slate-400 ${isNew ? 'hidden' : ''}" title="Publie un message dans le salon d'annonces (et mentionne les membres qui suivent cet événement) si une date est annulée, reportée ou rétablie.">
                    <input type="checkbox" data-ee-announce ${editorSettings.announceConfigured === false ? '' : 'checked'} class="accent-indigo-500">Annoncer les changements sur Discord
                </label>
                ${isNew ? '' : `<button data-ee-delete class="${btn} text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 ml-auto">${Icons.trash('w-4 h-4 shrink-0')}Corbeille</button>`}
            </div>
        `;
        form.querySelector('[data-ee-field="type"]').value = row.type || '';
        syncTypeChips();
        renderPreview();
        renderChecklist();
        renderPresence();
        sendPresence();
        formSnapshot = JSON.stringify(draftFromForm());
        updateDirty();
        form.scrollIntoView({ behavior: 'smooth', block: 'start' });
        form.querySelector('[data-ee-field="name"]').focus();
    }

    function closeForm() {
        editing = null;
        formSnapshot = null;
        const form = $('[data-ee-form]');
        form.className = 'hidden';
        form.innerHTML = '';
        sendPresence();
    }

    function blankRow(extra = {}) {
        return { id: null, name: '', type: '', start_raw: '', end_raw: '', duration_raw: '', tags: '', notes: '', status: 'published', ownerId: null, checklist: [], ...extra };
    }

    async function save(row, { quiet = false, announce } = {}) {
        const payload = {
            name: row.name, type: row.type, start_raw: row.start_raw, end_raw: row.end_raw, duration_raw: row.duration_raw,
            tags: row.tags, notes: row.notes, status: row.status || 'published', publishAt: row.publishAt || null,
            ownerId: row.ownerId || null, checklist: row.checklist || []
        };
        if (row.id) {
            payload.expectedUpdatedAt = row.updatedAt;
            payload.announce = announce ?? Boolean(root.querySelector('[data-ee-announce]')?.checked);
        }
        const saved = row.id
            ? await api(`/api/v1/editor/rows/${row.id}`, { method: 'PUT', json: payload })
            : await api('/api/v1/editor/rows', { method: 'POST', json: payload });
        if (saved?.pending) {
            toast('Modification envoyée : elle sera appliquée après validation par un admin.');
            return saved;
        }
        if (!quiet) toast(row.id ? 'Événement enregistré' : 'Événement créé');
        return saved;
    }

    async function run(action) {
        if (busy) return;
        busy = true;
        $$('[data-ee-form] button, [data-ee-bulk] button').forEach(b => { b.disabled = true; });
        try {
            await action();
            await load();
            onPlanningChanged();
        } catch (err) {
            toast(err instanceof ApiError ? err.message : 'Erreur inattendue.', 'err');
        } finally {
            busy = false;
            $$('[data-ee-form] button, [data-ee-bulk] button').forEach(b => { b.disabled = false; });
        }
    }

    // ------------------------------------------------------------------ TMDB, image, métadonnées
    /** « Durée réelle » pré-remplie depuis TMDB (durée du film, ou somme des épisodes de la ligne). */
    async function fillTmdbRuntime(button) {
        const draft = draftFromForm();
        if (!draft.name) { toast('Renseignez d’abord le titre.', 'err'); return; }
        button.disabled = true;
        try {
            const r = await api('/api/v1/editor/tmdb/runtime', { method: 'POST', json: draft });
            if (!r.found) { toast(r.reason || 'Durée introuvable sur TMDB.', 'err'); return; }
            const hhmm = `${String(Math.floor(r.minutes / 60)).padStart(2, '0')}:${String(r.minutes % 60).padStart(2, '0')}`;
            $('[data-ee-field="duration_raw"]').value = hhmm;
            renderPreview();
            toast(`Durée TMDB : ${hhmm} (${r.title}${r.occurrences > 1 ? `, ${r.occurrences} séances` : ''}), à ajuster si la séance a duré plus longtemps`);
        } catch (err) {
            toast(err.message, 'err');
        } finally {
            button.disabled = false;
        }
    }

    async function searchTmdb() {
        const q = $('[data-ee-tmdb-q]').value.trim() || $('[data-ee-field="name"]').value.trim();
        const box = $('[data-ee-tmdb-results]');
        if (!q) return;
        box.innerHTML = '<div class="text-3xs text-slate-500 col-span-full">Recherche…</div>';
        try {
            const results = await api(`/api/v1/editor/tmdb/search?q=${encodeURIComponent(q)}`);
            box.innerHTML = results.length === 0 ? '<div class="text-3xs text-slate-500 col-span-full">Aucun résultat.</div>' : results.map(r => `
                <button data-ee-tmdb-pick="${escapeHtml(`${r.mediaType}:${r.id}`)}" data-title="${escapeHtml(r.title)}" class="text-left bg-white/5 hover:bg-white/10 rounded-lg overflow-hidden" title="${escapeHtml(r.overview || '')}">
                    ${r.posterUrl ? `<img src="${escapeHtml(r.posterUrl)}" alt="" loading="lazy" class="w-full aspect-[2/3] object-cover">` : '<div class="w-full aspect-[2/3] bg-black/40"></div>'}
                    <div class="px-1.5 py-1 text-3xs"><b class="text-slate-200 block truncate">${escapeHtml(r.title)}</b><span class="text-slate-500">${r.mediaType === 'tv' ? 'Série' : 'Film'}${r.year ? ` · ${r.year}` : ''}</span></div>
                </button>`).join('');
        } catch (err) {
            box.innerHTML = `<div class="text-3xs text-rose-300 col-span-full">${escapeHtml(err.message)}</div>`;
        }
    }

    function upsertMetaLine(key, value) {
        const area = root.querySelector('[data-ee-field="tags"]');
        const re = new RegExp(`^@${key}\\s*:.*$`, 'im');
        const line = `@${key}:${value}`;
        area.value = re.test(area.value) ? area.value.replace(re, line) : `${area.value.replace(/\s+$/, '')}${area.value.trim() ? '\n' : ''}${line}`;
        renderPreview();
    }

    async function uploadImage(inputEl) {
        const file = inputEl.files?.[0];
        inputEl.value = '';
        if (!file) return;
        if (file.size > 5 * 1024 * 1024) { toast('Image trop lourde (5 Mo max).', 'err'); return; }
        const form = new FormData();
        form.append('kind', 'event');
        form.append('name', file.name.slice(0, 60));
        form.append('file', file, file.name);
        try {
            const asset = await api('/api/v1/editor/assets', { method: 'POST', form, timeout: 60000 });
            upsertMetaLine('image', asset.url || apiUrl(`/api/v1/assets/${asset.id}`));
            toast('Image envoyée et ajoutée (@image)');
        } catch (err) {
            toast(err.message, 'err');
        }
    }

    // ------------------------------------------------------------------ temps réel
    function sendPresence() {
        if (document.hidden) return;
        api('/api/v1/editor/presence', { method: 'POST', json: { rowId: editing?.id || null } })
            .then(res => { presence = res.editors || []; renderPresence(); })
            .catch(() => {});
    }

    function connectStream() {
        if (stream || typeof EventSource === 'undefined' || !root.isConnected) return;
        try {
            stream = new EventSource(apiUrl('/api/v1/editor/stream'), { withCredentials: true });
        } catch { return; }
        stream.onmessage = (ev) => {
            let msg;
            try { msg = JSON.parse(ev.data); } catch { return; }
            if (msg.type === 'presence') {
                presence = msg.editors || [];
                if (view === 'list') renderList();
                renderPresence();
            } else if (msg.type === 'rows' && msg.by !== me()?.id) {
                clearTimeout(reloadTimer);
                reloadTimer = setTimeout(async () => {
                    await load();
                    onPlanningChanged();
                    if (editing?.id && msg.ids?.includes(editing.id)) {
                        const fresh = rows.find(r => r.id === editing.id);
                        if (fresh && fresh.updatedAt !== editing.updatedAt) {
                            toast(`« ${fresh.name} » vient d’être modifié par ${personName(msg.by) || 'un autre rédacteur'} : rechargez-le avant d’enregistrer.`, 'err');
                        }
                    }
                }, 400);
            }
        };
        stream.onerror = () => {
            // Le navigateur se reconnecte seul (retry: 5000) ; on ferme si l'éditeur n'est plus affiché.
            if (!root.isConnected) { stream.close(); stream = null; }
        };
    }

    presenceTimer = setInterval(() => {
        if (!root.isConnected) {
            clearInterval(presenceTimer);
            stream?.close();
            stream = null;
            return;
        }
        if (editing?.id) sendPresence();
    }, 20000);

    // ------------------------------------------------------------------ événements DOM
    root.addEventListener('input', (e) => {
        if (e.target.matches('[data-ee-search]')) { query = e.target.value; render(); return; }
        if (e.target.matches('[data-ee-check-new], [data-ee-meta-value], [data-ee-tmdb-q], [data-ee-quick], [data-ee-report-reason]')) return;
        if (e.target.closest('[data-ee-form]')) { renderPreview(); updateDirty(); }
    });

    root.addEventListener('keydown', (e) => {
        if (editing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            $('[data-ee-save]')?.click();
            return;
        }
        if (editing && e.key === 'Escape' && e.target.closest('[data-ee-form]')) {
            e.preventDefault();
            e.stopPropagation(); // sinon Échap fermerait aussi tout l'Espace Admin
            requestClose();
            return;
        }
        if (e.key !== 'Enter') return;
        if (e.target.matches('[data-ee-quick]')) { e.preventDefault(); $('[data-ee-quick-go]').click(); }
        else if (e.target.matches('[data-ee-tmdb-q]')) { e.preventDefault(); searchTmdb(); }
        else if (e.target.matches('[data-ee-meta-value]')) { e.preventDefault(); $('[data-ee-meta-add]').click(); }
        else if (e.target.matches('[data-ee-check-new]') && e.target.value.trim()) {
            e.preventDefault();
            editing.checklist = [...(editing.checklist || []), { label: e.target.value.trim().slice(0, 80), done: false }];
            persistChecklist();
        }
    });

    root.addEventListener('change', (e) => {
        const t = e.target;
        if (t.matches('[data-ee-select]')) {
            const id = Number(t.dataset.eeSelect);
            if (t.checked) selected.add(id); else selected.delete(id);
            renderBulk();
            t.closest('div')?.classList.toggle('ring-1', t.checked);
            return;
        }
        if (t.matches('[data-ee-template-pick]')) {
            const tpl = templates.find(x => x.id === t.value);
            t.value = '';
            if (!tpl) return;
            const date = isoDay(addDays(new Date(), 1));
            openForm(blankRow({ name: '', type: tpl.type, start_raw: joinRaw(date, tpl.time), duration_raw: tpl.duration_raw, tags: tpl.tags, notes: tpl.notes, checklist: (editorSettings.checklistDefault || []).map(label => ({ label, done: false })) }));
            return;
        }
        if (t.matches('[data-ee-check]')) {
            editing.checklist[Number(t.dataset.eeCheck)].done = t.checked;
            persistChecklist();
            return;
        }
        if (t.matches('[data-ee-image-upload]')) { uploadImage(t); return; }
        if (t.matches('[data-ee-meta-key]')) {
            const list = t.selectedOptions[0]?.dataset.list;
            $('[data-ee-meta-value]').setAttribute('list', `ee-dl-${list}`);
            return;
        }
        if (t.matches('[data-ee-field="status"]')) {
            $('[data-ee-publish-at]').classList.toggle('hidden', t.value !== 'draft');
            $('[data-ee-publish-at]').classList.toggle('block', t.value === 'draft');
        }
        if (t.closest('[data-ee-form]')) renderPreview();
    });

    // Glisser-déposer (vue Semaine)
    root.addEventListener('dragstart', (e) => {
        const item = e.target.closest?.('[data-ee-drag]');
        if (!item) return;
        e.dataTransfer.setData('text/plain', item.dataset.eeDrag);
        e.dataTransfer.effectAllowed = 'move';
    });
    root.addEventListener('dragover', (e) => {
        const day = e.target.closest?.('[data-ee-day]');
        if (!day) return;
        e.preventDefault();
        $$('[data-ee-day]').forEach(d => d.classList.toggle('ring-2', d === day));
    });
    root.addEventListener('dragleave', (e) => {
        if (!e.relatedTarget || !root.contains(e.relatedTarget)) $$('[data-ee-day]').forEach(d => d.classList.remove('ring-2'));
    });
    root.addEventListener('drop', (e) => {
        const day = e.target.closest?.('[data-ee-day]');
        $$('[data-ee-day]').forEach(d => d.classList.remove('ring-2'));
        if (!day) return;
        e.preventDefault();
        const [rowId, fromIso, time] = (e.dataTransfer.getData('text/plain') || '').split('|');
        const toIso = day.dataset.eeDay;
        const row = rows.find(r => r.id === Number(rowId));
        if (!row || !fromIso || fromIso === toIso) return;
        const occ = occurrences(row);
        const single = occ.length === 1 && !/@(sauf|d[ée]plac[ée])\s*:/i.test(row.tags);
        run(async () => {
            if (single) {
                const [y1, m1, d1] = fromIso.split('-').map(Number);
                const [y2, m2, d2] = toIso.split('-').map(Number);
                const days = Math.round((new Date(y2, m2 - 1, d2) - new Date(y1, m1 - 1, d1)) / 86400000);
                await save({ ...row, start_raw: shiftRawDays(row.start_raw, days), end_raw: shiftRawDays(row.end_raw, days) }, { quiet: true, announce: true });
            } else {
                await save({ ...row, tags: addMove(row.tags, fromIso, toIso, time || null) }, { quiet: true, announce: true });
            }
            toast(`« ${row.name} » déplacé au ${frDay(toIso)}`);
        });
    });

    root.addEventListener('click', async (e) => {
        const t = e.target;
        const filterBtn = t.closest('[data-ee-filter]');
        if (filterBtn) { filter = filterBtn.dataset.eeFilter; render(); return; }
        const viewBtn = t.closest('[data-ee-view]');
        if (viewBtn) { view = viewBtn.dataset.eeView; render(); return; }
        const weekBtn = t.closest('[data-ee-week]');
        if (weekBtn) {
            const n = Number(weekBtn.dataset.eeWeek);
            weekStart = n === 0 ? mondayOf(new Date()) : addDays(weekStart, 7 * n);
            render();
            return;
        }
        if (t.closest('[data-ee-copy-week]')) {
            const to = addDays(weekStart, 7);
            if (!window.confirm(`Copier les événements ponctuels de cette semaine vers la semaine du ${to.toLocaleDateString('fr-FR')} ? Les copies seront créées en brouillon.`)) return;
            run(async () => {
                const res = await api('/api/v1/editor/rows/copy-week', { method: 'POST', json: { from: isoDay(weekStart), to: isoDay(to), asDraft: true } });
                toast(`${res.copied} événement(s) copié(s) en brouillon`);
                weekStart = to;
            });
            return;
        }
        if (t.closest('[data-ee-new]')) {
            openForm(blankRow({ checklist: (editorSettings.checklistDefault || []).map(label => ({ label, done: false })) }));
            return;
        }
        if (t.closest('[data-ee-quick-go]')) {
            const text = $('[data-ee-quick]').value.trim();
            if (!text) return;
            const q = parseQuickAdd(text, new Date());
            if (!q.name) { toast('Je n’ai pas trouvé de titre dans la saisie.', 'err'); return; }
            $('[data-ee-quick]').value = '';
            openForm(blankRow({ name: q.name, type: q.type, start_raw: joinRaw(q.date || '', q.time || ''), duration_raw: q.duration_raw, tags: q.tags, checklist: (editorSettings.checklistDefault || []).map(label => ({ label, done: false })) }));
            if (!q.date) toast('Date non reconnue : complétez-la dans le formulaire.', 'err');
            return;
        }
        if (t.closest('[data-ee-trash]')) { if (panel === 'trash') { panel = null; $('[data-ee-panel]').className = 'hidden'; } else openTrash(); return; }
        if (t.closest('[data-ee-panel-close]')) { panel = null; $('[data-ee-panel]').className = 'hidden'; return; }
        const untrash = t.closest('[data-ee-untrash]');
        if (untrash) { run(async () => { await api(`/api/v1/editor/trash/${untrash.dataset.eeUntrash}/restore`, { method: 'POST', json: {} }); toast('Événement restauré'); await openTrash(); }); return; }
        const purge = t.closest('[data-ee-purge]');
        if (purge) {
            if (!window.confirm('Supprimer définitivement cet événement ? (irréversible)')) return;
            run(async () => { await api(`/api/v1/editor/trash/${purge.dataset.eePurge}`, { method: 'DELETE' }); toast('Supprimé définitivement'); await openTrash(); });
            return;
        }

        // Actions groupées
        if (t.closest('[data-ee-bulk-clear]')) { selected.clear(); render(); return; }
        const bulkBtn = t.closest('[data-ee-bulk-action]');
        if (bulkBtn) {
            const action = bulkBtn.dataset.eeBulkAction;
            let value;
            if (action === 'shift') {
                const raw = window.prompt('Décaler de combien de jours ? (ex: 7, -1)', '7');
                if (raw === null) return;
                value = parseInt(raw, 10);
                if (!Number.isInteger(value) || value === 0) { toast('Nombre de jours invalide.', 'err'); return; }
            } else if (action === 'type') {
                value = window.prompt(`Nouveau type :\n${allowedTypes().join(', ')}`, '');
                if (value === null) return;
            } else if (action === 'addTag') {
                value = window.prompt('Ligne à ajouter aux tags (ex: #highlight, @host:Sky) :', '');
                if (!value) return;
            } else if (action === 'delete' && !window.confirm(`Mettre ${selected.size} événement(s) à la corbeille ?`)) {
                return;
            }
            const announce = Boolean($('[data-ee-bulk-announce]')?.checked);
            run(async () => {
                const res = await api('/api/v1/editor/rows/bulk', { method: 'POST', json: { ids: [...selected], action, value, announce } });
                toast(`${res.done} événement(s) modifié(s)${res.skipped?.length ? ` · ${res.skipped.length} ignoré(s) (permissions)` : ''}`);
                if (action === 'delete') selected.clear();
            });
            return;
        }

        const editBtn = t.closest('[data-ee-edit]');
        if (editBtn && !t.closest('[data-ee-select]')) { openForm(rows.find(r => r.id === Number(editBtn.dataset.eeEdit))); return; }
        if (t.closest('[data-ee-close]')) { requestClose(); return; }
        const typeChip = t.closest('[data-ee-type-chip]');
        if (typeChip) {
            const sel = $('[data-ee-field="type"]');
            sel.value = sel.value === typeChip.dataset.eeTypeChip ? '' : typeChip.dataset.eeTypeChip;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            syncTypeChips();
            renderPreview();
            updateDirty();
            return;
        }
        const when = t.closest('[data-ee-when]');
        if (when) { applyWhen(when.dataset.eeWhen); return; }
        const dur = t.closest('[data-ee-dur]');
        if (dur) { $('[data-ee-field="duration_raw"]').value = dur.dataset.eeDur; renderPreview(); updateDirty(); return; }
        if (t.closest('[data-ee-history-toggle]')) {
            const box = $('[data-ee-history]');
            if (box && !box.classList.contains('hidden')) { box.className = 'hidden'; return; }
            openHistory(editing);
            return;
        }
        const restoreVersion = t.closest('[data-ee-restore-version]');
        if (restoreVersion) {
            if (!window.confirm('Revenir à cette version ? (la version actuelle reste dans l’historique)')) return;
            run(async () => {
                const restored = await api(`/api/v1/editor/rows/${editing.id}/restore-version`, { method: 'POST', json: { auditId: restoreVersion.dataset.eeRestoreVersion } });
                toast('Version restaurée');
                openForm(restored);
            });
            return;
        }

        const snippet = t.closest('[data-ee-snippet]');
        if (snippet) {
            const area = root.querySelector('[data-ee-field="tags"]');
            area.value = `${area.value.replace(/\s+$/, '')}${area.value.trim() ? '\n' : ''}${snippet.dataset.eeSnippet}`;
            area.focus();
            renderPreview();
            return;
        }
        if (t.closest('[data-ee-meta-add]')) {
            const key = $('[data-ee-meta-key]').value;
            const value = $('[data-ee-meta-value]').value.trim();
            if (!value) return;
            if (key === '#') {
                const area = root.querySelector('[data-ee-field="tags"]');
                const tag = `#${value.replace(/^#/, '').replace(/\s+/g, '-')}`;
                area.value = `${area.value.replace(/\s+$/, '')}${area.value.trim() ? '\n' : ''}${tag}`;
                renderPreview();
            } else {
                upsertMetaLine(key, value);
            }
            $('[data-ee-meta-value]').value = '';
            return;
        }
        if (t.closest('[data-ee-tmdb-go]')) { searchTmdb(); return; }
        const runtimeBtn = t.closest('[data-ee-tmdb-runtime]');
        if (runtimeBtn) { e.preventDefault(); fillTmdbRuntime(runtimeBtn); return; }
        const pick = t.closest('[data-ee-tmdb-pick]');
        if (pick) {
            upsertMetaLine('tmdb', pick.dataset.eeTmdbPick);
            const nameEl = $('[data-ee-field="name"]');
            if (!nameEl.value.trim()) nameEl.value = pick.dataset.title;
            const typeEl = $('[data-ee-field="type"]');
            if (!typeEl.value) {
                const wanted = pick.dataset.eeTmdbPick.startsWith('tv') ? 'Soirée Série' : 'Soirée Film';
                if ([...typeEl.options].some(o => o.value === wanted)) typeEl.value = wanted;
            }
            $('[data-ee-tmdb-results]').innerHTML = '';
            renderPreview();
            toast('Fiche TMDB associée (@tmdb)');
            return;
        }

        // Checklist
        const removeCheck = t.closest('[data-ee-check-remove]');
        if (removeCheck) { e.preventDefault(); editing.checklist.splice(Number(removeCheck.dataset.eeCheckRemove), 1); persistChecklist(); return; }
        if (t.closest('[data-ee-check-default]')) { editing.checklist = editorSettings.checklistDefault.map(l => ({ label: l, done: false })); persistChecklist(); return; }

        // Exceptions d'occurrence (série)
        const occSkip = t.closest('[data-ee-occ-skip]');
        if (occSkip) {
            const reason = window.prompt(`Annuler uniquement la date du ${frDay(occSkip.dataset.eeOccSkip)} ? Motif (facultatif) :`, '');
            if (reason === null) return;
            setTags(addSkip(root.querySelector('[data-ee-field="tags"]').value, occSkip.dataset.eeOccSkip, reason));
            toast('Date annulée dans le formulaire : enregistrez pour appliquer.');
            return;
        }
        const occMove = t.closest('[data-ee-occ-move]');
        if (occMove) {
            $('[data-ee-report]').classList.remove('hidden');
            renderPreview();
            $('[data-ee-report-from]').value = occMove.dataset.eeOccMove;
            $('[data-ee-report-date]').focus();
            return;
        }
        const occRestore = t.closest('[data-ee-occ-restore]');
        if (occRestore) {
            setTags(removeException(root.querySelector('[data-ee-field="tags"]').value, occRestore.dataset.eeOccRestore));
            toast('Date rétablie dans le formulaire : enregistrez pour appliquer.');
            return;
        }

        if (t.closest('[data-ee-save]')) {
            const draft = draftFromForm();
            if (!draft.name) { toast('Le titre est obligatoire.', 'err'); return; }
            run(async () => { await save(draft); closeForm(); });
            return;
        }
        if (t.closest('[data-ee-save-template]')) {
            const draft = draftFromForm();
            const name = (window.prompt('Nom du modèle :', draft.type || draft.name) || '').trim();
            if (!name) return;
            try {
                await api('/api/v1/editor/templates', { method: 'POST', json: { name, type: draft.type, time: splitRaw(draft.start_raw).time, duration_raw: draft.duration_raw, tags: stripStatusLines(draft.tags).replace(/^@(sauf|d[ée]plac[ée])\s*:.*$/gim, '').trim(), notes: draft.notes } });
                templates = await api('/api/v1/editor/templates');
                renderTemplatePicker();
                toast(`Modèle « ${name} » enregistré`);
            } catch (err) { toast(err.message, 'err'); }
            return;
        }
        const liveBtn = t.closest('[data-ee-live]');
        if (liveBtn && editing?.id) {
            const action = liveBtn.dataset.eeLive;
            if (action === 'cancel' && !window.confirm('Annuler le démarrage ? (aucune durée ne sera enregistrée)')) return;
            if (action === 'end' && !window.confirm('Terminer la séance maintenant ? La durée réelle sera enregistrée.')) return;
            const body = { action };
            if (action === 'start') {
                body.message = root.querySelector('[data-ee-live-message]')?.value || '';
                body.announce = Boolean(root.querySelector('[data-ee-live-announce]')?.checked);
                body.pingRole = Boolean(root.querySelector('[data-ee-live-role]')?.checked);
            }
            run(async () => {
                const r = await api(`/api/v1/editor/rows/${editing.id}/live`, { method: 'POST', json: body });
                if (action === 'start') {
                    const parts = ['Séance démarrée'];
                    if (r.announced?.sent) parts.push('annonce postée sur Discord');
                    else if (r.announced?.error) parts.push(`annonce non postée (${r.announced.error})`);
                    if (r.discordEvent?.ok) parts.push('événement Discord en cours');
                    toast(parts.join(' · '), r.announced?.error ? 'err' : undefined);
                } else if (action === 'end') {
                    toast(`Séance terminée : ${Math.floor(r.minutes / 60)}h${String(r.minutes % 60).padStart(2, '0')} enregistrées`);
                } else toast('Démarrage annulé');
                openForm(r.row);
            });
            return;
        }
        if (t.closest('[data-ee-cancel-event]')) {
            const reason = window.prompt("Annuler cet événement (toutes ses dates) ? Motif (facultatif, affiché dans la modale) :", '');
            if (reason === null) return;
            const draft = draftFromForm();
            draft.tags = `${stripStatusLines(draft.tags)}\nannulé`.trim();
            if (reason.trim()) draft.notes = `${draft.notes.trim()}\n${reason.trim()}`.trim();
            run(async () => { await save(draft, { quiet: true }); toast('Événement annulé'); closeForm(); });
            return;
        }
        if (t.closest('[data-ee-restore]')) {
            const draft = draftFromForm();
            draft.tags = stripStatusLines(draft.tags);
            draft.notes = stripStatusLines(draft.notes);
            if (draft.type === 'Annulé / Reporté') draft.type = '';
            if (isCanceledText(draft)) {
                toast('Le mot « annulé » ou « reporté » apparaît encore dans les Tags/Notes : retirez-le à la main.', 'err');
                return;
            }
            run(async () => { await save(draft, { quiet: true }); toast('Événement rétabli'); closeForm(); });
            return;
        }
        if (t.closest('[data-ee-report-toggle]')) { root.querySelector('[data-ee-report]').classList.toggle('hidden'); renderPreview(); return; }
        if (t.closest('[data-ee-report-confirm]')) {
            const from = $('[data-ee-report-from]').value;
            const date = $('[data-ee-report-date]').value;
            const time = $('[data-ee-report-time]').value;
            const reason = $('[data-ee-report-reason]').value;
            if (!from) { toast('Aucune date à reporter.', 'err'); return; }
            if (!date) { toast('Choisissez la nouvelle date.', 'err'); return; }
            const draft = draftFromForm();
            draft.tags = addMove(draft.tags, from, date, time || null, reason);
            run(async () => { await save(draft, { quiet: true }); toast(`Session du ${frDay(from)} reportée au ${frDay(date)}`); closeForm(); });
            return;
        }
        if (t.closest('[data-ee-duplicate]')) {
            const draft = draftFromForm();
            openForm({ ...draft, id: null, updatedBy: null, updatedAt: null, name: `${draft.name} (copie)`, tags: stripStatusLines(draft.tags), checklist: draft.checklist.map(i => ({ ...i, done: false })) });
            return;
        }
        if (t.closest('[data-ee-delete]')) {
            if (!window.confirm(`Mettre « ${editing.name} » à la corbeille ? (restaurable pendant 30 jours ; pour garder une trace dans les statistiques, préférez « Annuler l’événement ».)`)) return;
            run(async () => {
                const res = await api(`/api/v1/editor/rows/${editing.id}`, { method: 'DELETE' });
                toast(res?.pending ? 'Suppression envoyée pour validation' : 'Événement mis à la corbeille');
                closeForm();
            });
        }
    });

    document.addEventListener('visibilitychange', () => { if (!document.hidden && root.isConnected && editing?.id) sendPresence(); });

    load();
    loadSide();
    connectStream();
    return {
        /** Résolue après le premier chargement des lignes. */
        ready,
        refresh() { load(); connectStream(); },

        /** Ouvre le formulaire d'une ligne (depuis le calendrier ou une fiche). */
        async openRow(id) {
            await ready;
            let row = rows.find(r => r.id === id);
            if (!row) { await load(); row = rows.find(r => r.id === id); }
            if (!row) { toast('Événement introuvable (supprimé entre-temps ?).', 'err'); return; }
            if (editing && editing.id !== id && isDirty() && !window.confirm('Abandonner les modifications en cours ?')) return;
            openForm(row);
        },

        /** Formulaire de création prérempli (date du créneau cliqué, copie d'un événement...). */
        openNew(extra = {}) {
            if (editing && isDirty() && !window.confirm('Abandonner les modifications en cours ?')) return;
            openForm(blankRow({ checklist: defaultChecklist(), ...extra }));
        }
    };
}
