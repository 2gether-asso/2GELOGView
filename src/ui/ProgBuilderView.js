// Prog Builder (V3.3) - onglet de l'Espace Admin (rédacteurs de la prog et admins).
//
// Compose l'image du programme à partir des sessions du planning (période libre : semaine,
// week-end, 2 semaines, mois, dates libres ; formats portrait / carré / story / bannière), puis la
// poste sur Discord VIA L'API : c'est le serveur qui redessine l'image à partir de la "spec"
// (période + options + sélection), ce qui permet de la mettre à jour plus tard (bouton ou
// automatiquement quand le planning change), de programmer un envoi et de garder un historique.
//
// Le dessin est dans services/ProgRenderer.js, partagé avec l'API (server/src/services/prog.js) :
// l'aperçu local et l'image postée sont donc identiques.
import { CONFIG } from '../config.js';
import {
    PROG_BACKGROUNDS, PROG_ACCENTS, PROG_FORMATS, PROG_RANGES, PROG_DENSITIES, PROG_DEFAULT_OPTIONS,
    resolveRange, bucketRangeEvents, listRangeEvents, progEventKey, renderProgImage, buildProgMessage, checkProgWarnings
} from '../services/ProgRenderer.js';
import { fetchTmdbInfo } from '../services/TMDBService.js';
import { getActiveSeason } from '../services/SeasonalTheme.js';
import { api, apiBlob, apiUrl, ApiError } from '../services/ApiClient.js';
import { escapeHtml } from '../utils/Html.js';
import { showToast } from './Toast.js';
import { Icons } from './Icons.js';

const FONT = "'Plus Jakarta Sans', sans-serif";
const ok = (text) => showToast(text, { icon: Icons.checkCircle('w-4 h-4 text-emerald-400 shrink-0'), duration: 3500 });
const fail = (text, err) => showToast(`${text} : ${escapeHtml(err instanceof ApiError || err?.message ? err.message : 'erreur inattendue')}`, { icon: Icons.alertTriangle('w-4 h-4 text-rose-400 shrink-0'), duration: 5500 });

// ------------------------------------------------------------------ environnement de dessin navigateur
const imageCache = new Map();
function loadBrowserImage(src) {
    let url = src;
    let cors = false;
    const asset = /^asset:(\d+)$/.exec(src);
    if (asset) { url = apiUrl(`/api/v1/assets/${asset[1]}`); cors = true; }
    // Les images TMDB passent par le proxy de l'API : sans CORS, le canvas serait "taint" et
    // l'export PNG / la copie deviendraient impossibles.
    else if (/^https:\/\/image\.tmdb\.org\//.test(src)) { url = apiUrl(`/api/v1/img?u=${encodeURIComponent(src)}`); cors = true; }
    if (!imageCache.has(url)) {
        imageCache.set(url, new Promise(resolve => {
            const img = new Image();
            if (cors) img.crossOrigin = 'anonymous';
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = url;
        }));
    }
    return imageCache.get(url);
}

// L'aperçu doit tenir dans l'écran : la colonne de droite est collante et défile séparément.
// Avant, seul l'aperçu était "sticky" alors qu'il est souvent plus haut que l'écran : la liste
// des posts envoyés passait dessous pendant le défilement.
const PREVIEW_IMAGE_CLASS = 'block max-w-full w-auto h-auto mx-auto xl:max-h-[calc(100vh-9rem)]';

// La matrice QR arrive de l'API sous forme de chaîne "0101..." : la convertir en nombres, sinon
// chaque "0" (chaîne non vide, donc vraie) était dessiné en noir et l'aperçu montrait un carré
// plein au lieu du QR code.
function qrFromApi(q) {
    if (!q || !Number.isInteger(q.size) || typeof q.data !== 'string' || q.data.length !== q.size * q.size) return null;
    return { size: q.size, data: Uint8Array.from(q.data, ch => (ch === '1' ? 1 : 0)) };
}

const qrCache = new Map();
const browserEnv = {
    createCanvas(w, h) {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        return c;
    },
    loadImage: loadBrowserImage,
    font: FONT,
    async resolvePoster(event) {
        const info = await fetchTmdbInfo(event).catch(() => null);
        return info?.imageUrl || null;
    },
    qrMatrix(text) {
        if (!qrCache.has(text)) {
            const p = api(`/api/v1/qr?text=${encodeURIComponent(text)}`).then(qrFromApi);
            // Un échec (API momentanément injoignable) n'est pas mis en cache : réessayé au prochain rendu.
            p.catch(() => qrCache.delete(text));
            qrCache.set(text, p);
        }
        return qrCache.get(text).catch(() => null);
    }
};

function canvasToBlob(canvas) {
    return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Export PNG impossible'))), 'image/png'));
}

function sessionLabel(e) {
    const d = new Date(e.start);
    const day = d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
    const time = e.allDay || !e.heure ? 'Journée' : e.heure.replace(':', 'h');
    return `${day} · ${time}`;
}

const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

/** Rendu minimal du Markdown Discord pour la maquette d'aperçu. */
function discordMarkdown(text, roleLabel) {
    return escapeHtml(text)
        .replace(/\*\*(.+?)\*\*/g, '<strong class="font-bold text-white">$1</strong>')
        .replace(/__(.+?)__/g, '<u>$1</u>')
        .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
        .replace(/&lt;@&amp;\d+&gt;/g, `<span class="bg-[#5865f2]/30 text-[#c9cdfb] rounded px-0.5 font-medium">@${escapeHtml(roleLabel)}</span>`)
        .replace(/(https?:\/\/[^\s<]+)/g, '<span class="text-[#00a8fc] hover:underline break-all">$1</span>')
        .replace(/\n/g, '<br>');
}

const btnBase = 'inline-flex items-center justify-center gap-1.5 text-xs font-bold px-3 py-2 rounded-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed';
const btnGhost = `${btnBase} text-slate-300 bg-white/5 hover:bg-white/10`;
const inputCls = 'w-full bg-black/40 border border-white/5 rounded-lg px-3 py-2 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-indigo-500';
const sectionTitle = (text, extra = '') => `<div class="flex items-center justify-between text-2xs text-slate-500 uppercase font-bold mb-1.5"><span>${text}</span>${extra}</div>`;
const segBtn = (attr, value, label) => `<button ${attr}="${escapeHtml(value)}" class="text-xs font-bold px-2.5 py-1.5 rounded-lg transition-all">${escapeHtml(label)}</button>`;
/** Bloc repliable numéroté du Builder ; l'état ouvert/fermé est mémorisé par bloc. */
const card = (n, icon, title, key, body, { open = true } = {}) => {
    let isOpen = open;
    try { const saved = localStorage.getItem(`pb:card:${key}`); if (saved !== null) isOpen = saved === '1'; } catch { /* stockage indisponible */ }
    return `
        <details data-pb-card="${key}" class="group/card rounded-2xl border border-white/5 bg-black/20 open:bg-black/25 open:border-white/10 transition-colors" ${isOpen ? 'open' : ''}>
            <summary class="flex items-center gap-2.5 px-3.5 py-3 cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden">
                <span class="w-6 h-6 rounded-full bg-indigo-500/20 text-indigo-200 text-2xs font-black flex items-center justify-center shrink-0">${n}</span>
                <span class="text-sm" aria-hidden="true">${icon}</span>
                <span class="text-xs font-black text-white uppercase tracking-wider">${title}</span>
                <span data-pb-sum="${key}" class="ml-auto text-3xs text-slate-400 font-semibold truncate max-w-[55%] text-right"></span>
                <span class="text-slate-500 transition-transform group-open/card:rotate-180 shrink-0" aria-hidden="true">▾</span>
            </summary>
            <div class="px-3.5 pb-3.5 space-y-3">${body}</div>
        </details>`;
};
const STATUS_LABEL = { posted: '✅ Posté', scheduled: '⏰ Programmé', failed: '⚠️ Échec', deleted: '🗑️ Supprimé' };

/**
 * @param {HTMLElement} root
 * @param {() => Array<Object>} getEvents - tous les événements du dépôt
 */
export function mountProgBuilder(root, getEvents) {
    let range = { kind: 'week', offset: 0, start: '', end: '' };
    let options = { ...PROG_DEFAULT_OPTIONS };
    let excluded = new Set();
    let featuredKey = null;
    let overrides = {};
    let editingKey = null;
    let target = 'prog';
    let presetsData = { presets: {}, defaultName: 'Par défaut', seasonMap: {}, seasons: [] };
    let presetName = 'Par défaut';
    let assets = { background: [], logo: [] };
    let targets = [];
    let posts = [];
    let previewMode = 'image';
    let lastCanvas = null;
    let renderToken = 0;
    let renderTimer = null;
    let sending = false;
    let message = '';
    const thumbs = new Map();

    root.innerHTML = `
        <div class="grid grid-cols-1 xl:grid-cols-[minmax(0,400px)_minmax(0,1fr)] gap-6">
            <div class="space-y-3" data-pb-controls>
                ${card(1, '📅', 'Période', 'period', `
                    <div class="grid grid-cols-5 gap-1 bg-black/30 p-1 rounded-xl border border-white/5" role="group" aria-label="Période">
                        ${Object.entries(PROG_RANGES).map(([k, l]) => segBtn('data-pb-range', k, l)).join('')}
                    </div>
                    <div data-pb-range-nav class="flex items-center gap-2">
                        <button data-pb-offset="-1" class="${btnGhost} !px-2.5" aria-label="Période précédente">${Icons.chevronLeft('w-4 h-4')}</button>
                        <div data-pb-range-label class="flex-1 text-center text-sm text-white font-bold"></div>
                        <button data-pb-offset="1" class="${btnGhost} !px-2.5" aria-label="Période suivante">${Icons.chevronRight('w-4 h-4')}</button>
                    </div>
                    <div data-pb-custom class="hidden grid grid-cols-2 gap-2">
                        <label class="text-3xs text-slate-500">Du<input type="date" data-pb-custom-start class="${inputCls} mt-0.5"></label>
                        <label class="text-3xs text-slate-500">Au<input type="date" data-pb-custom-end class="${inputCls} mt-0.5"></label>
                    </div>`)}

                ${card(2, '🎞️', 'Séances', 'sessions', `
                    <div class="flex items-center justify-between text-3xs text-slate-500">
                        <span>☑ inclure · ★ à la une · ✏️ texte de l'image</span>
                        <span class="flex gap-2">
                            <button data-pb-sessions-all="1" class="font-semibold hover:text-slate-200">Tout</button>
                            <button data-pb-sessions-all="0" class="font-semibold hover:text-slate-200">Aucune</button>
                        </span>
                    </div>
                    <div data-pb-sessions class="space-y-1 max-h-80 overflow-y-auto custom-scroll pr-1"></div>`)}

                ${card(3, '🎨', 'Apparence', 'style', `
                    <div>
                        ${sectionTitle('Préréglage', '<span data-pb-preset-hint class="normal-case font-medium text-slate-600"></span>')}
                        <div class="flex gap-1.5">
                            <select data-pb-preset class="${inputCls} flex-1"></select>
                            <button data-pb-preset-save class="${btnGhost}" title="Enregistrer les réglages actuels dans ce préréglage">Enregistrer</button>
                            <button data-pb-preset-new class="${btnGhost}" title="Nouveau préréglage à partir des réglages actuels">+</button>
                        </div>
                        <details class="mt-2">
                            <summary class="text-3xs text-slate-500 cursor-pointer hover:text-slate-300">Préréglage par défaut, saisons, suppression…</summary>
                            <div class="mt-2 space-y-2 bg-black/20 rounded-lg p-2.5 border border-white/5">
                                <div class="flex gap-1.5">
                                    <button data-pb-preset-default class="${btnGhost} flex-1">Définir comme défaut</button>
                                    <button data-pb-preset-delete class="${btnBase} text-rose-300 hover:bg-rose-500/10">Supprimer</button>
                                </div>
                                <p class="text-3xs text-slate-500 leading-relaxed">Pendant une saison, le post automatique (et l'ouverture du Builder) utilise le préréglage associé :</p>
                                <div data-pb-season-map class="grid grid-cols-2 gap-1.5"></div>
                            </div>
                        </details>
                    </div>
                    <div class="grid grid-cols-2 gap-3">
                        <label class="block">${sectionTitle('Format')}
                            <select data-pb-opt="format" class="${inputCls}">${Object.entries(PROG_FORMATS).map(([k, f]) => `<option value="${k}">${escapeHtml(f.label)}</option>`).join('')}</select>
                        </label>
                        <label class="block">${sectionTitle('Densité')}
                            <select data-pb-opt="density" class="${inputCls}">${Object.entries(PROG_DENSITIES).map(([k, l]) => `<option value="${k}">${escapeHtml(l)}</option>`).join('')}</select>
                        </label>
                    </div>
                    <div>
                        ${sectionTitle('Fond', `<label class="normal-case font-semibold text-indigo-300 hover:text-indigo-200 cursor-pointer">+ Importer<input type="file" accept="image/png,image/jpeg,image/webp" data-pb-upload="background" class="hidden"></label>`)}
                        <div data-pb-backgrounds class="grid grid-cols-4 gap-1.5"></div>
                    </div>
                    <div>
                        ${sectionTitle("Couleur d'accent")}
                        <div class="flex items-center gap-1.5 flex-wrap">
                            ${PROG_ACCENTS.map(c => `<button data-pb-accent="${c}" aria-label="Accent ${c}" class="w-7 h-7 rounded-full border-2 transition-all" style="background:${c}"></button>`).join('')}
                            <label class="relative w-7 h-7 rounded-full border-2 border-white/20 overflow-hidden cursor-pointer" title="Couleur personnalisée">
                                <input type="color" data-pb-accent-custom class="absolute inset-0 w-[200%] h-[200%] -translate-x-1/4 -translate-y-1/4 cursor-pointer">
                            </label>
                        </div>
                    </div>
                    <div class="grid grid-cols-1 gap-1">
                        ${[
                            ['showEmptyDays', 'Afficher les jours sans session'],
                            ['showBanners', 'Visuels dans les cartes'],
                            ['showCanceled', 'Afficher les sessions annulées / reportées (tampon)'],
                            ['showQr', 'QR code vers le planning'],
                            ['appendLinks', 'Ajouter le lien de chaque session au message'],
                            ['autoUpdate', 'Mettre à jour le post si le planning change']
                        ].map(([k, l]) => `<label class="flex items-center justify-between gap-2 text-xs text-slate-300 cursor-pointer rounded-lg px-2 py-1.5 hover:bg-white/5"><span>${l}</span><input type="checkbox" data-pb-toggle="${k}" class="accent-indigo-500 w-4 h-4"></label>`).join('')}
                        <label class="flex items-center justify-between gap-2 text-xs text-slate-300 cursor-pointer rounded-lg px-2 py-1.5 hover:bg-white/5"><span>Affiches TMDB pour les films / séries</span><input type="checkbox" data-pb-posters class="accent-indigo-500 w-4 h-4"></label>
                    </div>
                    <div>
                        ${sectionTitle('Logos partenaires', `<label class="normal-case font-semibold text-indigo-300 hover:text-indigo-200 cursor-pointer">+ Importer<input type="file" accept="image/png,image/jpeg,image/webp" data-pb-upload="logo" class="hidden"></label>`)}
                        <div data-pb-logos class="flex flex-wrap gap-1.5"></div>
                    </div>`, { open: false })}

                ${card(4, '✍️', 'Textes & message', 'texts', `
                    <label class="block">${sectionTitle('Titre (optionnel)')}
                        <input data-pb-field="title" maxlength="40" placeholder="ex: Programme spécial vacances" class="${inputCls}">
                    </label>
                    <label class="block">${sectionTitle('Accroche (optionnel)')}
                        <input data-pb-field="headline" maxlength="60" placeholder="ex: Semaine spéciale Halloween !" class="${inputCls}">
                    </label>
                    <label class="block">${sectionTitle("Note en bas de l'image (optionnel)")}
                        <textarea data-pb-field="note" rows="2" maxlength="280" placeholder="ex: Le film de vendredi sera choisi par sondage !" class="${inputCls} resize-y"></textarea>
                    </label>
                    <div>
                        ${sectionTitle('Message Discord', '<button data-pb-template-reset class="normal-case font-semibold text-slate-500 hover:text-slate-300">Modèle par défaut</button>')}
                        <textarea data-pb-template rows="3" maxlength="1800" class="${inputCls} resize-y font-mono"></textarea>
                        <div class="flex flex-wrap gap-1 mt-1.5">
                            ${['role', 'titre', 'semaine', 'periode', 'debut', 'fin', 'nb_sessions', 'lien', 'liste'].map(v => `<button data-pb-var="${v}" class="text-3xs font-mono px-1.5 py-0.5 rounded bg-white/5 text-slate-400 hover:bg-white/10 hover:text-slate-200">{${v}}</button>`).join('')}
                        </div>
                    </div>`, { open: false })}

                <div data-pb-warnings class="space-y-1"></div>

                <div class="xl:sticky xl:bottom-0 z-10 space-y-2 rounded-2xl p-3 border border-[#5865f2]/30 bg-[var(--surface-2,#1e1b2e)]/95 backdrop-blur shadow-[0_-10px_30px_-15px_rgba(0,0,0,0.6)]">
                    <div class="flex items-center gap-2 text-2xs font-black uppercase tracking-wider text-[#aab2ff]"><span class="w-6 h-6 rounded-full bg-[#5865f2]/25 flex items-center justify-center">5</span>Publier <span data-pb-sum="publish" class="ml-auto normal-case tracking-normal font-semibold text-slate-400"></span></div>
                    <div class="grid grid-cols-2 gap-2">
                        <label class="block text-3xs text-slate-500">Salon<select data-pb-target class="${inputCls} mt-0.5"></select></label>
                        <label class="block text-3xs text-slate-500">Programmer (optionnel)<input type="datetime-local" data-pb-schedule class="${inputCls} mt-0.5"></label>
                    </div>
                    <button data-pb-send class="${btnBase} w-full !py-2.5 !text-sm text-white bg-[#5865f2] hover:bg-[#4752c4] shadow-lg shadow-[#5865f2]/30">
                        ${Icons.messageCircle('w-4 h-4 shrink-0')}<span data-pb-send-label>Envoyer sur Discord</span>
                    </button>
                    <div class="grid grid-cols-3 gap-2">
                        <button data-pb-download class="${btnGhost}">⬇ PNG</button>
                        <button data-pb-copy class="${btnGhost}">⧉ Copier</button>
                        <button data-pb-reset class="${btnGhost}" title="Revenir au préréglage sélectionné">↺ Réinitialiser</button>
                    </div>
                    <p data-pb-weekly class="text-3xs text-slate-500 leading-relaxed"></p>
                </div>
            </div>

            <div class="min-w-0 space-y-6 xl:sticky xl:top-4 xl:self-start xl:max-h-[calc(100vh-2rem)] xl:overflow-y-auto custom-scroll xl:pr-1">
                <div>
                    <div class="flex items-center justify-between mb-2 gap-2 flex-wrap">
                        <div class="flex gap-1 bg-black/20 p-1 rounded-xl border border-white/5" role="group" aria-label="Mode d'aperçu">
                            ${segBtn('data-pb-mode', 'image', 'Image')}${segBtn('data-pb-mode', 'pc', 'Discord PC')}${segBtn('data-pb-mode', 'mobile', 'Discord mobile')}
                        </div>
                        <div class="flex items-center gap-2">
                            <button data-pb-server-preview class="text-3xs font-semibold text-slate-500 hover:text-slate-200" title="Rendu exact effectué par le serveur (celui qui sera posté)">Aperçu serveur</button>
                            <span data-pb-status class="text-3xs text-slate-500"></span>
                        </div>
                    </div>
                    <div data-pb-preview class="rounded-xl overflow-hidden border border-white/10 bg-black/30 min-h-[200px] flex items-start justify-center"></div>
                </div>

                <div>
                    ${sectionTitle('Posts envoyés', '<button data-pb-posts-reload class="normal-case font-semibold text-slate-500 hover:text-slate-300">Actualiser</button>')}
                    <div data-pb-posts class="space-y-2"></div>
                </div>
            </div>
        </div>
    `;

    const $ = (sel) => root.querySelector(sel);
    const $$ = (sel) => [...root.querySelectorAll(sel)];

    const currentRange = () => resolveRange(range, new Date());
    const currentBuckets = () => {
        const r = currentRange();
        return { r, eventsByDay: bucketRangeEvents(getEvents(), r.start, r.days, { excludedKeys: [...excluded], showCanceled: options.showCanceled }) };
    };
    const spec = () => ({
        range: { ...range, start: range.kind === 'custom' ? range.start : undefined, end: range.kind === 'custom' ? range.end : undefined },
        options: { ...options },
        excluded: [...excluded],
        featuredKey,
        overrides,
        target
    });

    function setActive(buttons, isActive) {
        buttons.forEach(b => {
            const active = isActive(b);
            b.classList.toggle('bg-indigo-600', active);
            b.classList.toggle('text-white', active);
            b.classList.toggle('text-slate-400', !active);
            b.setAttribute('aria-pressed', String(active));
        });
    }

    function renderBackgrounds() {
        const builtIn = Object.entries(PROG_BACKGROUNDS).map(([key, bg]) => ({ key, label: bg.label, src: bg.image }));
        const uploaded = assets.background.map(a => ({ key: `asset:${a.id}`, label: a.name || `Fond ${a.id}`, src: apiUrl(`/api/v1/assets/${a.id}`), id: a.id }));
        $('[data-pb-backgrounds]').innerHTML = [...builtIn, ...uploaded].map(bg => `
            <button data-pb-bg="${escapeHtml(bg.key)}" title="${escapeHtml(bg.label)}" aria-label="Fond ${escapeHtml(bg.label)}" class="group relative h-12 rounded-lg overflow-hidden border-2 transition-all bg-gradient-to-b from-slate-800 to-slate-950">
                ${bg.src ? `<img src="${escapeHtml(bg.src)}" alt="" loading="lazy" class="absolute inset-0 w-full h-full object-cover opacity-80">` : ''}
                <span class="absolute bottom-0 inset-x-0 text-3xs font-bold text-white bg-black/60 truncate px-1">${escapeHtml(bg.label)}</span>
                ${bg.id ? `<span data-pb-asset-delete="${bg.id}" role="button" aria-label="Supprimer ce fond" class="absolute top-0 right-0 hidden group-hover:block bg-black/70 text-rose-300 text-3xs px-1 rounded-bl">✕</span>` : ''}
            </button>`).join('');
    }

    function renderLogos() {
        const selected = new Set(options.partnerLogos || []);
        $('[data-pb-logos]').innerHTML = assets.logo.length === 0
            ? '<div class="text-3xs text-slate-600 italic">Aucun logo importé.</div>'
            : assets.logo.map(a => `
                <label class="group relative flex items-center gap-1.5 bg-white/5 rounded-lg pl-1.5 pr-2 py-1 cursor-pointer border ${selected.has(a.id) ? 'border-indigo-400' : 'border-transparent'}">
                    <input type="checkbox" data-pb-logo="${a.id}" ${selected.has(a.id) ? 'checked' : ''} class="accent-indigo-500">
                    <img src="${escapeHtml(apiUrl(`/api/v1/assets/${a.id}`))}" alt="" class="h-6 w-auto max-w-[60px] object-contain">
                    <span class="text-3xs text-slate-400 max-w-[80px] truncate">${escapeHtml(a.name || '')}</span>
                    <span data-pb-asset-delete="${a.id}" role="button" aria-label="Supprimer ce logo" class="hidden group-hover:inline text-rose-300 text-3xs">✕</span>
                </label>`).join('');
    }

    function renderPresetControls() {
        const names = Object.keys(presetsData.presets);
        $('[data-pb-preset]').innerHTML = names.map(n => `<option value="${escapeHtml(n)}" ${n === presetName ? 'selected' : ''}>${escapeHtml(n)}${n === presetsData.defaultName ? ' (défaut)' : ''}</option>`).join('');
        $('[data-pb-preset-hint]').textContent = presetName === presetsData.defaultName ? '' : `défaut : ${presetsData.defaultName}`;
        $('[data-pb-season-map]').innerHTML = presetsData.seasons.map(s => `
            <label class="text-3xs text-slate-400 flex flex-col gap-0.5">${escapeHtml(s.label)}
                <select data-pb-season="${escapeHtml(s.key)}" class="bg-black/40 border border-white/5 rounded px-1.5 py-1 text-3xs text-slate-200">
                    <option value="">— (défaut)</option>
                    ${names.map(n => `<option value="${escapeHtml(n)}" ${presetsData.seasonMap[s.key] === n ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('')}
                </select>
            </label>`).join('');
    }

    function syncControls() {
        setActive($$('[data-pb-range]'), b => b.dataset.pbRange === range.kind);
        setActive($$('[data-pb-mode]'), b => b.dataset.pbMode === previewMode);
        const r = currentRange();
        $('[data-pb-range-label]').textContent = `${r.title} · ${r.period}`;
        $('[data-pb-custom]').classList.toggle('hidden', range.kind !== 'custom');
        $('[data-pb-custom]').classList.toggle('grid', range.kind === 'custom');
        $$('[data-pb-offset]').forEach(b => { b.disabled = range.kind === 'custom'; });
        if (range.kind === 'custom') {
            $('[data-pb-custom-start]').value = range.start || r.startStr;
            $('[data-pb-custom-end]').value = range.end || r.endStr;
        }

        $$('[data-pb-bg]').forEach(b => {
            const active = b.dataset.pbBg === options.background;
            b.classList.toggle('border-indigo-400', active);
            b.classList.toggle('border-transparent', !active);
            b.setAttribute('aria-pressed', String(active));
        });
        $$('[data-pb-accent]').forEach(b => {
            const active = b.dataset.pbAccent.toLowerCase() === String(options.accent).toLowerCase();
            b.classList.toggle('border-white', active);
            b.classList.toggle('scale-110', active);
            b.classList.toggle('border-transparent', !active);
        });
        $('[data-pb-accent-custom]').value = options.accent || '#6366f1';
        $$('[data-pb-field]').forEach(el => { if (document.activeElement !== el) el.value = options[el.dataset.pbField] || ''; });
        $$('[data-pb-opt]').forEach(el => { el.value = options[el.dataset.pbOpt] || el.options[0].value; });
        $$('[data-pb-toggle]').forEach(el => { el.checked = Boolean(options[el.dataset.pbToggle]); });
        $('[data-pb-posters]').checked = options.posterSource === 'tmdb';
        const tpl = $('[data-pb-template]');
        if (document.activeElement !== tpl) tpl.value = options.messageTemplate || '';
        $('[data-pb-target]').innerHTML = targets.length === 0
            ? '<option value="">Aucun salon configuré</option>'
            : targets.map(t => `<option value="${escapeHtml(t.key)}" ${t.key === target ? 'selected' : ''}>${escapeHtml(t.label)}</option>`).join('');
        const scheduled = Boolean($('[data-pb-schedule]').value);
        $('[data-pb-send-label]').textContent = scheduled ? 'Programmer l’envoi' : (target === 'staff' ? 'Envoyer un test au staff' : 'Envoyer sur Discord');
        renderSummaries();
    }

    /** Résumé de chaque bloc, visible même replié. */
    function renderSummaries() {
        const r = currentRange();
        const sum = (key, text) => { const el = $(`[data-pb-sum="${key}"]`); if (el) el.textContent = text; };
        sum('period', r.period);
        const sessions = listRangeEvents(getEvents(), r.start, r.days).filter(e => options.showCanceled || !e.isCanceled);
        const included = sessions.filter(e => !excluded.has(progEventKey(e))).length;
        sum('sessions', sessions.length ? `${included}/${sessions.length} incluse${included > 1 ? 's' : ''}${featuredKey ? ' · ★' : ''}` : 'aucune');
        sum('style', [presetName, PROG_FORMATS[options.format]?.label].filter(Boolean).join(' · '));
        sum('texts', options.headline || options.title || 'par défaut');
        const t = targets.find(x => x.key === target);
        const when = $('[data-pb-schedule]').value;
        sum('publish', `${t ? t.label : 'aucun salon'}${when ? ` · ${fmtDateTime(new Date(when).toISOString())}` : ''}`);
    }

    function renderSessionList() {
        const r = currentRange();
        const sessions = listRangeEvents(getEvents(), r.start, r.days).filter(e => options.showCanceled || !e.isCanceled);
        $('[data-pb-sessions]').innerHTML = sessions.length === 0
            ? `<div class="text-xs text-slate-600 italic">Aucune session sur cette période.</div>`
            : sessions.map(e => {
                const key = progEventKey(e);
                const ov = overrides[key] || {};
                const isFeatured = featuredKey === key;
                return `
                    <div class="bg-white/5 rounded-lg ${isFeatured ? 'ring-1 ring-amber-400/60' : ''}">
                        <div class="flex items-center gap-2 px-2 py-1.5">
                            <input type="checkbox" data-pb-session="${escapeHtml(key)}" ${excluded.has(key) ? '' : 'checked'} class="accent-indigo-500 shrink-0" aria-label="Inclure ${escapeHtml(e.title)}">
                            <span class="w-1.5 h-6 rounded-full shrink-0" style="background:${escapeHtml(e.col || '#6366f1')}"></span>
                            <span class="min-w-0 flex-1">
                                <span class="block text-xs font-bold truncate ${e.isCanceled ? 'line-through text-slate-500' : 'text-slate-200'}">${escapeHtml(ov.title || e.title)}${ov.title ? ' <span class="text-3xs text-indigo-300">(modifié)</span>' : ''}</span>
                                <span class="block text-3xs text-slate-500 truncate">${escapeHtml(sessionLabel(e))} · ${escapeHtml(e.type || '')}${e.isCanceled ? ' · annulé' : ''}</span>
                            </span>
                            <button data-pb-feature="${escapeHtml(key)}" class="shrink-0 text-sm ${isFeatured ? 'text-amber-300' : 'text-slate-600 hover:text-amber-200'}" title="Mettre à la une" aria-pressed="${isFeatured}">★</button>
                            <button data-pb-edit="${escapeHtml(key)}" class="shrink-0 text-xs ${ov.title || ov.sub !== undefined ? 'text-indigo-300' : 'text-slate-600 hover:text-slate-300'}" title="Modifier le texte sur l'image">✏️</button>
                        </div>
                        ${editingKey === key ? `
                            <div class="grid grid-cols-1 gap-1.5 px-2 pb-2">
                                <input data-pb-ov-title="${escapeHtml(key)}" maxlength="80" value="${escapeHtml(ov.title || '')}" placeholder="Titre sur l'image (vide = ${escapeHtml(e.title)})" class="${inputCls} !py-1">
                                <input data-pb-ov-sub="${escapeHtml(key)}" maxlength="120" value="${escapeHtml(ov.sub ?? '')}" placeholder="Sous-titre (vide = automatique)" class="${inputCls} !py-1">
                                <button data-pb-ov-clear="${escapeHtml(key)}" class="text-3xs text-slate-500 hover:text-slate-300 text-left">Revenir au texte du planning</button>
                            </div>` : ''}
                    </div>`;
            }).join('');
    }

    function renderWarnings(eventsByDay) {
        const warnings = checkProgWarnings({ eventsByDay, options, featuredKey, overrides, message });
        if (!targets.some(t => t.key === target)) warnings.unshift({ level: 'warn', text: 'Aucun salon Discord configuré sur le serveur pour ce choix.' });
        $('[data-pb-warnings]').innerHTML = warnings.map(w => `
            <div class="text-3xs leading-relaxed rounded-lg px-2.5 py-1.5 border ${w.level === 'warn' ? 'bg-amber-500/10 border-amber-500/30 text-amber-200' : 'bg-white/5 border-white/5 text-slate-400'}">${w.level === 'warn' ? '⚠️' : 'ℹ️'} ${escapeHtml(w.text)}</div>`).join('');
    }

    function showPreview(node) {
        const box = $('[data-pb-preview]');
        if (previewMode === 'image') {
            box.className = 'rounded-xl overflow-hidden border border-white/10 bg-black/30 min-h-[200px] flex items-start justify-center';
            box.replaceChildren(node);
            return;
        }
        const mobile = previewMode === 'mobile';
        box.className = 'rounded-xl overflow-hidden border border-white/10 bg-black/40 min-h-[200px] flex items-start justify-center p-3';
        const wrapper = document.createElement('div');
        wrapper.className = `bg-[#313338] rounded-lg ${mobile ? 'w-[360px] max-w-full' : 'w-full'} p-4 text-[#dbdee1] text-sm`;
        const now = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
        wrapper.innerHTML = `
            <div class="flex gap-3">
                <img src="./assets/img/icon.png" alt="" class="w-10 h-10 rounded-full shrink-0 bg-[#5865f2]" onerror="this.style.visibility='hidden'">
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5"><span class="font-semibold text-white">2GELOG Prog</span><span class="text-3xs bg-[#5865f2] text-white px-1 rounded font-bold">APP</span><span class="text-3xs text-[#949ba4]">Aujourd'hui à ${now}</span></div>
                    <div class="leading-snug break-words" data-msg>${discordMarkdown(message, 'Membres')}</div>
                    <div data-img class="mt-2 ${mobile ? 'max-w-full' : 'max-w-[520px]'} rounded-lg overflow-hidden"></div>
                </div>
            </div>`;
        node.className = 'w-full h-auto block';
        wrapper.querySelector('[data-img]').appendChild(node);
        box.replaceChildren(wrapper);
    }

    async function renderPreview() {
        const token = ++renderToken;
        $('[data-pb-status]').textContent = 'Rendu…';
        try {
            // La police du site doit être chargée AVANT de dessiner (sinon repli sans redessin).
            if (document.fonts?.load) {
                await Promise.all([500, 600, 700, 800].map(w => document.fonts.load(`${w} 30px 'Plus Jakarta Sans'`))).catch(() => {});
            }
            const { r, eventsByDay } = currentBuckets();
            message = buildProgMessage({ template: options.messageTemplate, range: r, eventsByDay, roleId: CONFIG.PROG_BUILDER.MEMBER_ROLE_ID, appendLinks: options.appendLinks });
            renderWarnings(eventsByDay);
            const canvas = await renderProgImage(browserEnv, { range: r, eventsByDay, options, featuredKey, overrides });
            if (token !== renderToken) return;
            canvas.className = PREVIEW_IMAGE_CLASS;
            canvas.setAttribute('role', 'img');
            canvas.setAttribute('aria-label', `Aperçu : ${r.title}`);
            lastCanvas = canvas;
            showPreview(canvas);
            $('[data-pb-status]').textContent = `${canvas.width}×${canvas.height}px`;
        } catch (err) {
            if (token !== renderToken) return;
            $('[data-pb-status]').textContent = 'Erreur de rendu';
            console.error('[ProgBuilder]', err);
        }
    }

    function scheduleRender() {
        clearTimeout(renderTimer);
        renderTimer = setTimeout(renderPreview, 150);
    }

    function update({ sessions = false } = {}) {
        syncControls();
        if (sessions) renderSessionList();
        scheduleRender();
    }

    function applyPreset(name) {
        const p = presetsData.presets[name];
        if (!p) return;
        presetName = name;
        options = { ...PROG_DEFAULT_OPTIONS, ...p };
        renderPresetControls();
        renderLogos();
        update({ sessions: true });
    }

    // ------------------------------------------------------------------ posts
    async function loadThumb(post) {
        if (!post.hasImage) return null;
        const key = `${post.id}:${post.updatedAt}`;
        if (!thumbs.has(key)) {
            thumbs.set(key, apiBlob(`/api/v1/editor/prog/posts/${post.id}/image`).then(({ blob }) => URL.createObjectURL(blob)).catch(() => null));
        }
        return thumbs.get(key);
    }

    async function renderPosts() {
        const box = $('[data-pb-posts]');
        if (posts.length === 0) {
            box.innerHTML = '<div class="text-xs text-slate-600 italic">Aucun post pour l’instant.</div>';
            return;
        }
        box.innerHTML = posts.slice(0, 20).map(p => {
            const r = p.spec?.range || {};
            const when = p.status === 'scheduled' ? `prévu ${fmtDateTime(p.scheduledAt)}` : (p.postedAt ? `posté ${fmtDateTime(p.postedAt)}` : fmtDateTime(p.createdAt));
            const edited = p.updatedAt && p.postedAt && new Date(p.updatedAt) - new Date(p.postedAt) > 60000 ? ` · modifié ${fmtDateTime(p.updatedAt)}` : '';
            const live = p.status === 'posted';
            return `
                <div class="flex gap-3 bg-white/5 rounded-xl p-2.5 border border-white/5">
                    <div class="w-16 h-20 shrink-0 rounded-md overflow-hidden bg-black/40"><img data-pb-thumb="${p.id}" alt="" class="w-full h-full object-cover object-top hidden"></div>
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-2 flex-wrap text-xs">
                            <span class="font-bold text-slate-200">${STATUS_LABEL[p.status] || escapeHtml(p.status)}</span>
                            <span class="text-slate-500">· ${escapeHtml(p.targetLabel)}</span>
                        </div>
                        <div class="text-3xs text-slate-500 mt-0.5">${escapeHtml(r.start ? `${r.start.split('-').reverse().join('/')} → ${(r.end || '').split('-').reverse().join('/')}` : PROG_RANGES[r.kind] || '')} · ${escapeHtml(when)}${escapeHtml(edited)}</div>
                        ${p.error ? `<div class="text-3xs text-rose-300 mt-0.5 truncate" title="${escapeHtml(p.error)}">${escapeHtml(p.error)}</div>` : ''}
                        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-3xs font-semibold">
                            ${live ? `<button data-pb-post-refresh="${p.id}" class="text-indigo-300 hover:text-indigo-200" title="Redessiner avec le planning actuel (même réglages)">Mettre à jour</button>` : ''}
                            ${live ? `<button data-pb-post-replace="${p.id}" class="text-indigo-300 hover:text-indigo-200" title="Remplacer l'image par l'aperçu actuel du Builder">Remplacer par l'aperçu</button>` : ''}
                            <button data-pb-post-load="${p.id}" class="text-slate-400 hover:text-slate-200">Charger</button>
                            ${p.status !== 'scheduled' ? `<button data-pb-post-repost="${p.id}" class="text-slate-400 hover:text-slate-200">Reposter</button>` : ''}
                            ${live ? `<label class="flex items-center gap-1 text-slate-400 cursor-pointer"><input type="checkbox" data-pb-post-auto="${p.id}" ${p.autoUpdate ? 'checked' : ''} class="accent-indigo-500"> auto</label>` : ''}
                            ${p.status !== 'deleted' ? `<button data-pb-post-delete="${p.id}" class="text-rose-300 hover:text-rose-200">${p.status === 'scheduled' ? 'Annuler' : 'Supprimer'}</button>` : ''}
                        </div>
                    </div>
                </div>`;
        }).join('');
        for (const p of posts.slice(0, 20)) {
            loadThumb(p).then(url => {
                const img = box.querySelector(`[data-pb-thumb="${p.id}"]`);
                if (url && img) { img.src = url; img.classList.remove('hidden'); }
            });
        }
    }

    async function loadPosts() {
        try {
            posts = await api('/api/v1/editor/prog/posts');
            renderPosts();
        } catch { /* rôle insuffisant ou API absente */ }
    }

    async function loadAssets() {
        try {
            const [background, logo] = await Promise.all([api('/api/v1/assets?kind=background'), api('/api/v1/assets?kind=logo')]);
            assets = { background, logo };
            renderBackgrounds();
            renderLogos();
            syncControls();
        } catch { /* API absente */ }
    }

    async function send() {
        if (sending) return;
        const scheduledRaw = $('[data-pb-schedule]').value;
        const scheduledAt = scheduledRaw ? new Date(scheduledRaw) : null;
        if (scheduledAt && scheduledAt <= new Date()) { fail('Programmation impossible', new Error('la date est passée')); return; }
        const label = targets.find(t => t.key === target)?.label || target;
        const what = currentRange().title;
        const question = scheduledAt
            ? `Programmer « ${what} » dans ${label} pour le ${fmtDateTime(scheduledAt)} ?`
            : `Poster « ${what} » maintenant dans ${label} ?`;
        if (!window.confirm(question)) return;

        sending = true;
        const btn = $('[data-pb-send]');
        btn.disabled = true;
        $('[data-pb-send-label]').textContent = 'Envoi…';
        try {
            const post = await api('/api/v1/editor/prog/posts', { method: 'POST', json: { spec: spec(), scheduledAt: scheduledAt ? scheduledAt.toISOString() : null }, timeout: 60000 });
            ok(post.status === 'scheduled' ? 'Envoi programmé' : `Programme posté dans ${escapeHtml(label)} !`);
            $('[data-pb-schedule]').value = '';
            await loadPosts();
        } catch (err) {
            fail("Échec de l'envoi", err);
        } finally {
            sending = false;
            btn.disabled = false;
            syncControls();
        }
    }

    async function postAction(fn, success) {
        try {
            const res = await fn();
            if (success) ok(typeof success === 'function' ? success(res) : success);
            await loadPosts();
        } catch (err) {
            fail('Action impossible', err);
        }
    }

    async function serverPreview() {
        $('[data-pb-status]').textContent = 'Rendu serveur…';
        try {
            const { blob, headers } = await apiBlob('/api/v1/editor/prog/render', { method: 'POST', json: { spec: spec() }, timeout: 60000 });
            const img = new Image();
            img.src = URL.createObjectURL(blob);
            img.alt = 'Rendu serveur';
            const serverMsg = headers.get('X-Prog-Message');
            if (serverMsg) message = decodeURIComponent(serverMsg);
            await img.decode().catch(() => {});
            showPreview(img);
            $('[data-pb-status]').textContent = `Rendu serveur · ${img.naturalWidth}×${img.naturalHeight}px`;
        } catch (err) {
            $('[data-pb-status]').textContent = '';
            fail('Aperçu serveur impossible', err);
        }
    }

    async function uploadAsset(input) {
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        if (file.size > 5 * 1024 * 1024) { fail('Image refusée', new Error('5 Mo maximum')); return; }
        const form = new FormData();
        form.append('kind', input.dataset.pbUpload);
        form.append('name', file.name.replace(/\.[a-z]+$/i, '').slice(0, 60));
        form.append('file', file, file.name);
        try {
            const asset = await api('/api/v1/editor/assets', { method: 'POST', form, timeout: 60000 });
            if (input.dataset.pbUpload === 'background') options.background = `asset:${asset.id}`;
            else options.partnerLogos = [...(options.partnerLogos || []), asset.id].slice(0, 6);
            await loadAssets();
            update();
            ok('Image importée');
        } catch (err) {
            fail('Import impossible', err);
        }
    }

    // ------------------------------------------------------------------ événements
    // Blocs repliables : état mémorisé (l'événement toggle ne remonte pas, d'où la capture).
    root.addEventListener('toggle', (e) => {
        const key = e.target?.dataset?.pbCard;
        if (key) try { localStorage.setItem(`pb:card:${key}`, e.target.open ? '1' : '0'); } catch { /* stockage indisponible */ }
    }, true);

    root.addEventListener('click', async (e) => {
        const t = e.target;
        const all = t.closest('[data-pb-sessions-all]');
        if (all) {
            const r = currentRange();
            const keys = listRangeEvents(getEvents(), r.start, r.days).map(progEventKey);
            if (all.dataset.pbSessionsAll === '1') keys.forEach(k => excluded.delete(k));
            else keys.forEach(k => excluded.add(k));
            update({ sessions: true });
            return;
        }
        const assetDel = t.closest('[data-pb-asset-delete]');
        if (assetDel) {
            e.preventDefault();
            e.stopPropagation();
            if (!window.confirm('Supprimer cette image pour tous les rédacteurs ?')) return;
            const id = Number(assetDel.dataset.pbAssetDelete);
            try {
                await api(`/api/v1/editor/assets/${id}`, { method: 'DELETE' });
                if (options.background === `asset:${id}`) options.background = 'gradient';
                options.partnerLogos = (options.partnerLogos || []).filter(x => x !== id);
                await loadAssets();
                update();
            } catch (err) { fail('Suppression impossible', err); }
            return;
        }
        const rangeBtn = t.closest('[data-pb-range]');
        if (rangeBtn) {
            range = { kind: rangeBtn.dataset.pbRange, offset: 0, start: '', end: '' };
            if (range.kind === 'custom') {
                const r = resolveRange({ kind: 'week' });
                range.start = r.startStr;
                range.end = r.endStr;
            }
            excluded = new Set();
            update({ sessions: true });
            return;
        }
        const offsetBtn = t.closest('[data-pb-offset]');
        if (offsetBtn) {
            range.offset = Math.max(-4, Math.min(12, range.offset + Number(offsetBtn.dataset.pbOffset)));
            excluded = new Set();
            update({ sessions: true });
            return;
        }
        const modeBtn = t.closest('[data-pb-mode]');
        if (modeBtn) { previewMode = modeBtn.dataset.pbMode; syncControls(); if (lastCanvas) showPreview(lastCanvas); return; }
        const bgBtn = t.closest('[data-pb-bg]');
        if (bgBtn) { options.background = bgBtn.dataset.pbBg; update(); return; }
        const accentBtn = t.closest('[data-pb-accent]');
        if (accentBtn) { options.accent = accentBtn.dataset.pbAccent; update(); return; }
        const varBtn = t.closest('[data-pb-var]');
        if (varBtn) {
            const ta = $('[data-pb-template]');
            const pos = ta.selectionStart ?? ta.value.length;
            ta.value = `${ta.value.slice(0, pos)}{${varBtn.dataset.pbVar}}${ta.value.slice(ta.selectionEnd ?? pos)}`;
            options.messageTemplate = ta.value;
            scheduleRender();
            return;
        }
        if (t.closest('[data-pb-template-reset]')) { options.messageTemplate = PROG_DEFAULT_OPTIONS.messageTemplate; update(); return; }
        const feat = t.closest('[data-pb-feature]');
        if (feat) { featuredKey = featuredKey === feat.dataset.pbFeature ? null : feat.dataset.pbFeature; renderSessionList(); scheduleRender(); return; }
        const edit = t.closest('[data-pb-edit]');
        if (edit) { editingKey = editingKey === edit.dataset.pbEdit ? null : edit.dataset.pbEdit; renderSessionList(); return; }
        const clear = t.closest('[data-pb-ov-clear]');
        if (clear) { delete overrides[clear.dataset.pbOvClear]; editingKey = null; renderSessionList(); scheduleRender(); return; }

        if (t.closest('[data-pb-send]')) { send(); return; }
        if (t.closest('[data-pb-server-preview]')) { serverPreview(); return; }
        if (t.closest('[data-pb-download]')) {
            if (!lastCanvas) return;
            const blob = await canvasToBlob(lastCanvas);
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `programme-${currentRange().startStr}.png`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            return;
        }
        if (t.closest('[data-pb-copy]')) {
            if (!lastCanvas) return;
            try {
                // Promesse passée directement à ClipboardItem (Safari : écriture amorcée dans le geste).
                await navigator.clipboard.write([new ClipboardItem({ 'image/png': canvasToBlob(lastCanvas) })]);
                showToast('Image copiée dans le presse-papiers');
            } catch {
                showToast("Copie d'image non supportée par ce navigateur : utilisez PNG.");
            }
            return;
        }
        if (t.closest('[data-pb-reset]')) {
            excluded = new Set();
            featuredKey = null;
            overrides = {};
            editingKey = null;
            applyPreset(presetName);
            return;
        }
        if (t.closest('[data-pb-preset-save]')) {
            try {
                presetsData.presets[presetName] = await api(`/api/v1/editor/prog/presets/${encodeURIComponent(presetName)}`, { method: 'PUT', json: options });
                ok(`Préréglage « ${escapeHtml(presetName)} » enregistré`);
            } catch (err) { fail('Enregistrement impossible', err); }
            return;
        }
        if (t.closest('[data-pb-preset-new]')) {
            const name = (window.prompt('Nom du nouveau préréglage (ex: Halloween, Vacances) :') || '').trim().slice(0, 40);
            if (!name) return;
            try {
                presetsData.presets[name] = await api(`/api/v1/editor/prog/presets/${encodeURIComponent(name)}`, { method: 'PUT', json: options });
                presetName = name;
                renderPresetControls();
                ok(`Préréglage « ${escapeHtml(name)} » créé`);
            } catch (err) { fail('Création impossible', err); }
            return;
        }
        if (t.closest('[data-pb-preset-default]')) {
            try {
                presetsData = await api('/api/v1/editor/prog/presets-config', { method: 'PUT', json: { defaultName: presetName } });
                renderPresetControls();
                ok(`« ${escapeHtml(presetName)} » est le préréglage par défaut (post automatique)`);
            } catch (err) { fail('Modification impossible', err); }
            return;
        }
        if (t.closest('[data-pb-preset-delete]')) {
            if (!window.confirm(`Supprimer le préréglage « ${presetName} » ?`)) return;
            try {
                await api(`/api/v1/editor/prog/presets/${encodeURIComponent(presetName)}`, { method: 'DELETE' });
                presetsData = await api('/api/v1/editor/prog/presets');
                applyPreset(presetsData.defaultName);
            } catch (err) { fail('Suppression impossible', err); }
            return;
        }
        if (t.closest('[data-pb-posts-reload]')) { loadPosts(); return; }

        const pid = (attr) => Number(t.closest(`[${attr}]`)?.getAttribute(attr));
        if (t.closest('[data-pb-post-refresh]')) {
            const id = pid('data-pb-post-refresh');
            postAction(() => api(`/api/v1/editor/prog/posts/${id}/refresh`, { method: 'POST', json: {}, timeout: 60000 }), r => (r.changed ? 'Post mis à jour sur Discord' : 'Rien n’a changé : post laissé tel quel'));
            return;
        }
        if (t.closest('[data-pb-post-replace]')) {
            const id = pid('data-pb-post-replace');
            if (!window.confirm('Remplacer l’image et le message de ce post par l’aperçu actuel ?')) return;
            postAction(() => api(`/api/v1/editor/prog/posts/${id}/refresh`, { method: 'POST', json: { spec: spec() }, timeout: 60000 }), 'Post remplacé');
            return;
        }
        if (t.closest('[data-pb-post-load]')) {
            const p = posts.find(x => x.id === pid('data-pb-post-load'));
            if (!p?.spec) return;
            const s = p.spec;
            range = { kind: s.range.start ? 'custom' : s.range.kind, offset: s.range.offset || 0, start: s.range.start || '', end: s.range.end || '' };
            options = { ...PROG_DEFAULT_OPTIONS, ...s.options };
            excluded = new Set(s.excluded || []);
            featuredKey = s.featuredKey || null;
            overrides = { ...(s.overrides || {}) };
            target = s.target || 'prog';
            renderLogos();
            update({ sessions: true });
            ok('Réglages du post chargés dans le Builder');
            return;
        }
        if (t.closest('[data-pb-post-repost]')) {
            const id = pid('data-pb-post-repost');
            if (!window.confirm('Reposter ce programme (nouveau message, planning actuel) ?')) return;
            postAction(() => api(`/api/v1/editor/prog/posts/${id}/repost`, { method: 'POST', json: {}, timeout: 60000 }), 'Programme reposté');
            return;
        }
        if (t.closest('[data-pb-post-delete]')) {
            const id = pid('data-pb-post-delete');
            const p = posts.find(x => x.id === id);
            if (!window.confirm(p?.status === 'scheduled' ? 'Annuler cet envoi programmé ?' : 'Supprimer ce message du Discord ?')) return;
            postAction(() => api(`/api/v1/editor/prog/posts/${id}`, { method: 'DELETE' }), p?.status === 'scheduled' ? 'Envoi annulé' : 'Message supprimé du Discord');
        }
    });

    root.addEventListener('input', (e) => {
        const el = e.target;
        if (el.matches('[data-pb-field]')) { options[el.dataset.pbField] = el.value; scheduleRender(); return; }
        if (el.matches('[data-pb-accent-custom]')) { options.accent = el.value; update(); return; }
        if (el.matches('[data-pb-template]')) { options.messageTemplate = el.value; scheduleRender(); return; }
        if (el.matches('[data-pb-ov-title]') || el.matches('[data-pb-ov-sub]')) {
            const key = el.dataset.pbOvTitle || el.dataset.pbOvSub;
            const ov = { ...(overrides[key] || {}) };
            if (el.matches('[data-pb-ov-title]')) { if (el.value.trim()) ov.title = el.value; else delete ov.title; }
            else if (el.value.trim()) ov.sub = el.value; else delete ov.sub;
            if (Object.keys(ov).length) overrides[key] = ov; else delete overrides[key];
            scheduleRender();
        }
    });

    root.addEventListener('change', async (e) => {
        const el = e.target;
        if (el.matches('[data-pb-toggle]')) {
            options[el.dataset.pbToggle] = el.checked;
            update({ sessions: el.dataset.pbToggle === 'showCanceled' });
            return;
        }
        if (el.matches('[data-pb-posters]')) { options.posterSource = el.checked ? 'tmdb' : 'local'; update(); return; }
        if (el.matches('[data-pb-opt]')) { options[el.dataset.pbOpt] = el.value; update(); return; }
        if (el.matches('[data-pb-session]')) {
            if (el.checked) excluded.delete(el.dataset.pbSession); else excluded.add(el.dataset.pbSession);
            renderSummaries();
            scheduleRender();
            return;
        }
        if (el.matches('[data-pb-logo]')) {
            const id = Number(el.dataset.pbLogo);
            const set = new Set(options.partnerLogos || []);
            if (el.checked) set.add(id); else set.delete(id);
            options.partnerLogos = [...set].slice(0, 6);
            renderLogos();
            scheduleRender();
            return;
        }
        if (el.matches('[data-pb-upload]')) { uploadAsset(el); return; }
        if (el.matches('[data-pb-custom-start]') || el.matches('[data-pb-custom-end]')) {
            range.start = $('[data-pb-custom-start]').value;
            range.end = $('[data-pb-custom-end]').value;
            if (range.end && range.start && range.end < range.start) range.end = range.start;
            excluded = new Set();
            update({ sessions: true });
            return;
        }
        if (el.matches('[data-pb-preset]')) { applyPreset(el.value); return; }
        if (el.matches('[data-pb-season]')) {
            const seasonMap = { ...presetsData.seasonMap };
            if (el.value) seasonMap[el.dataset.pbSeason] = el.value; else delete seasonMap[el.dataset.pbSeason];
            try {
                presetsData = await api('/api/v1/editor/prog/presets-config', { method: 'PUT', json: { seasonMap } });
            } catch (err) { fail('Modification impossible', err); }
            return;
        }
        if (el.matches('[data-pb-target]')) { target = el.value; update(); return; }
        if (el.matches('[data-pb-schedule]')) { syncControls(); return; }
        if (el.matches('[data-pb-post-auto]')) {
            const id = Number(el.dataset.pbPostAuto);
            postAction(() => api(`/api/v1/editor/prog/posts/${id}`, { method: 'PUT', json: { autoUpdate: el.checked } }), el.checked ? 'Mise à jour automatique activée' : 'Mise à jour automatique désactivée');
        }
    });

    renderBackgrounds();
    renderLogos();
    syncControls();
    renderSessionList();
    renderPreview();

    // Préréglages (avec choix saisonnier) + salons + historique + état du post automatique.
    api('/api/v1/editor/prog/presets').then(data => {
        presetsData = data;
        // Même logique que le post automatique (server: prog.resolvePreset) : saison d'après la date.
        const seasonPreset = data.seasonMap?.[getActiveSeason(new Date())];
        applyPreset(seasonPreset && data.presets[seasonPreset] ? seasonPreset : data.defaultName);
    }).catch(() => {});
    loadAssets();
    loadPosts();
    api('/api/v1/editor/status').then(status => {
        targets = status.targets || [];
        if (!targets.some(t => t.key === target)) target = targets[0]?.key || 'prog';
        syncControls();
        const el = $('[data-pb-weekly]');
        if (!status.progWebhook) {
            el.textContent = "⚠️ Webhook du programme non configuré sur le serveur : le post du lundi est désactivé.";
            if (targets.length === 0) $('[data-pb-send]').disabled = true;
            return;
        }
        const last = status.lastWeekly ? ` Dernier post automatique : ${new Date(status.lastWeekly.at).toLocaleString('fr-FR')}${status.lastWeekly.preset ? ` (${status.lastWeekly.preset})` : ''}.` : '';
        el.textContent = status.weeklyEnabled
            ? `Post automatique chaque lundi matin avec le préréglage par défaut (ou celui de la saison).${last}`
            : `Post automatique désactivé sur le serveur.${last}`;
    }).catch(() => {});

    return {
        /** À appeler quand le planning est rechargé (nouvelles données). */
        refresh() { renderSessionList(); scheduleRender(); loadPosts(); }
    };
}
