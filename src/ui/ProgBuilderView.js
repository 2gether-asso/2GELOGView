// Prog Builder (V3.1) - onglet de l'Espace Admin qui compose l'image "Programme de la semaine"
// à partir des sessions du planning et d'assets locaux (fonds, icônes de type, bannières), puis
// l'envoie sur Discord via le proxy n8n (CONFIG.PROG_WEBHOOK_PROXY_URL) ou la télécharge/copie.
//
// Le dessin lui-même est dans services/ProgRenderer.js, partagé avec le post automatique du lundi
// (scripts/post-discord-digest.js) : "Copier comme réglages par défaut" produit le bloc à coller
// dans CONFIG.PROG_BUILDER.DEFAULTS pour que le post automatique reprenne ce style.
import { CONFIG } from '../config.js';
import {
    PROG_BACKGROUNDS, PROG_ACCENTS, getWeekRange, bucketWeekEvents, listWeekEvents, progEventKey, renderProgImage
} from '../services/ProgRenderer.js';
import { getDiscordSession } from '../services/DiscordAuth.js';
import { escapeHtml } from '../utils/Html.js';
import { showToast } from './Toast.js';
import { Icons } from './Icons.js';

const OPTIONS_KEY = 'progBuilder:options';
const WORKFLOW_URL = 'https://github.com/2gether-asso/2GELOGView/actions/workflows/weekly-prog.yml';
const FONT = "'Plus Jakarta Sans', sans-serif";

const imageCache = new Map();
const browserEnv = {
    createCanvas(w, h) {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        return c;
    },
    loadImage(src) {
        if (!imageCache.has(src)) {
            imageCache.set(src, new Promise(resolve => {
                const img = new Image();
                img.onload = () => resolve(img);
                img.onerror = () => resolve(null);
                img.src = src;
            }));
        }
        return imageCache.get(src);
    },
    font: FONT
};

function loadStoredOptions() {
    try {
        return { ...CONFIG.PROG_BUILDER.DEFAULTS, ...JSON.parse(localStorage.getItem(OPTIONS_KEY) || '{}') };
    } catch {
        return { ...CONFIG.PROG_BUILDER.DEFAULTS };
    }
}

function defaultMessage(weekNumber) {
    const role = CONFIG.PROG_BUILDER.MEMBER_ROLE_ID ? `<@&${CONFIG.PROG_BUILDER.MEMBER_ROLE_ID}>\n` : '';
    return `${role}📅 **Programme de la semaine ${weekNumber}** — le planning complet en temps réel sur ${CONFIG.SITE_URL.replace(/\/$/, '')}`;
}

function canvasToBlob(canvas) {
    return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Export PNG impossible'))), 'image/png'));
}

function sessionLabel(e) {
    const d = new Date(e.start);
    const day = d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric' });
    const time = e.allDay || !e.heure ? 'Journée' : e.heure.replace(':', 'h');
    return `${day} · ${time}`;
}

const btnBase = 'inline-flex items-center justify-center gap-1.5 text-xs font-bold px-3 py-2 rounded-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed';
const sectionTitle = (text) => `<div class="text-2xs text-slate-500 uppercase font-bold mb-1.5">${text}</div>`;

/**
 * @param {HTMLElement} root
 * @param {() => Array<Object>} getEvents - tous les événements du dépôt
 */
export function mountProgBuilder(root, getEvents) {
    let weekOffset = 0;
    let options = loadStoredOptions();
    let excluded = new Set();
    let message = '';
    let messageEdited = false;
    let lastCanvas = null;
    let renderToken = 0;
    let renderTimer = null;
    let sending = false;

    const week = () => getWeekRange(new Date(), weekOffset);

    root.innerHTML = `
        <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)] gap-6">
            <div class="space-y-5" data-pb-controls>
                <div>
                    ${sectionTitle('Semaine')}
                    <div class="grid grid-cols-2 gap-1 bg-black/20 p-1 rounded-xl border border-white/5" role="group" aria-label="Semaine">
                        <button data-pb-week="0" class="text-xs font-bold px-3 py-1.5 rounded-lg transition-all">Cette semaine</button>
                        <button data-pb-week="1" class="text-xs font-bold px-3 py-1.5 rounded-lg transition-all">Semaine prochaine</button>
                    </div>
                    <div data-pb-week-label class="text-xxs text-slate-500 mt-1"></div>
                </div>

                <div>
                    ${sectionTitle('Fond')}
                    <div class="grid grid-cols-4 gap-1.5">
                        ${Object.entries(PROG_BACKGROUNDS).map(([key, bg]) => `
                            <button data-pb-bg="${key}" title="${escapeHtml(bg.label)}" aria-label="Fond ${escapeHtml(bg.label)}" class="relative h-12 rounded-lg overflow-hidden border-2 transition-all bg-gradient-to-b from-slate-800 to-slate-950">
                                ${bg.image ? `<img src="${escapeHtml(bg.image)}" alt="" class="absolute inset-0 w-full h-full object-cover opacity-80">` : ''}
                                <span class="absolute bottom-0 inset-x-0 text-3xs font-bold text-white bg-black/60 truncate px-1">${escapeHtml(bg.label)}</span>
                            </button>
                        `).join('')}
                    </div>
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

                <div class="space-y-3">
                    <label class="block">
                        ${sectionTitle('Accroche (optionnel)')}
                        <input data-pb-field="headline" maxlength="60" placeholder="ex: Semaine spéciale Halloween !" class="w-full bg-black/40 border border-white/5 rounded-lg px-3 py-2 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-indigo-500">
                    </label>
                    <label class="block">
                        ${sectionTitle("Note en bas de l'image (optionnel)")}
                        <textarea data-pb-field="note" rows="2" maxlength="280" placeholder="ex: Le film de vendredi sera choisi par sondage !" class="w-full bg-black/40 border border-white/5 rounded-lg px-3 py-2 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-indigo-500 resize-y"></textarea>
                    </label>
                    <div class="flex flex-col gap-1.5">
                        <label class="flex items-center gap-2 text-xs text-slate-300 cursor-pointer"><input type="checkbox" data-pb-toggle="showEmptyDays" class="accent-indigo-500"> Afficher les jours sans session</label>
                        <label class="flex items-center gap-2 text-xs text-slate-300 cursor-pointer"><input type="checkbox" data-pb-toggle="showBanners" class="accent-indigo-500"> Bannières de type dans les cartes</label>
                    </div>
                </div>

                <div>
                    ${sectionTitle('Sessions incluses')}
                    <div data-pb-sessions class="space-y-1 max-h-56 overflow-y-auto custom-scroll pr-1"></div>
                </div>

                <label class="block">
                    ${sectionTitle('Message Discord')}
                    <textarea data-pb-message rows="3" maxlength="1800" class="w-full bg-black/40 border border-white/5 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-indigo-500 resize-y font-mono"></textarea>
                </label>

                <div class="space-y-2">
                    <button data-pb-send class="${btnBase} w-full text-white bg-[#5865f2] hover:bg-[#4752c4] ${CONFIG.PROG_WEBHOOK_PROXY_URL ? '' : 'hidden'}">
                        ${Icons.messageCircle('w-4 h-4 shrink-0')}<span data-pb-send-label>Envoyer sur Discord</span>
                    </button>
                    <div class="grid grid-cols-2 gap-2">
                        <button data-pb-download class="${btnBase} text-slate-200 bg-white/10 hover:bg-white/15">Télécharger PNG</button>
                        <button data-pb-copy class="${btnBase} text-slate-200 bg-white/10 hover:bg-white/15">Copier l'image</button>
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                        <button data-pb-reset class="${btnBase} text-slate-400 hover:text-white hover:bg-white/10">Réinitialiser</button>
                        <button data-pb-copy-defaults class="${btnBase} text-slate-400 hover:text-white hover:bg-white/10" title="Copie un bloc à coller dans CONFIG.PROG_BUILDER.DEFAULTS (src/config.js) : le post automatique du lundi utilisera ce style.">Copier comme défaut</button>
                    </div>
                    <p class="text-3xs text-slate-500 leading-relaxed">
                        Post automatique chaque lundi matin avec les réglages par défaut de <code>src/config.js</code>.
                        <a href="${WORKFLOW_URL}" target="_blank" rel="noopener" class="text-amber-400 hover:text-amber-300 underline">Lancer le post auto (GitHub Actions)</a>
                    </p>
                </div>
            </div>

            <div class="min-w-0">
                <div class="sticky top-0">
                    <div class="flex items-center justify-between mb-2">
                        ${sectionTitle('Aperçu')}
                        <span data-pb-status class="text-3xs text-slate-500"></span>
                    </div>
                    <div data-pb-preview class="rounded-xl overflow-hidden border border-white/10 bg-black/30 min-h-[200px] flex items-start justify-center"></div>
                </div>
            </div>
        </div>
    `;

    const $ = (sel) => root.querySelector(sel);
    const $$ = (sel) => [...root.querySelectorAll(sel)];

    function persistOptions() {
        localStorage.setItem(OPTIONS_KEY, JSON.stringify(options));
    }

    function syncControls() {
        const { monday, sunday, weekNumber } = week();
        $$('[data-pb-week]').forEach(b => {
            const active = Number(b.dataset.pbWeek) === weekOffset;
            b.classList.toggle('bg-indigo-600', active);
            b.classList.toggle('text-white', active);
            b.classList.toggle('text-slate-400', !active);
            b.setAttribute('aria-pressed', String(active));
        });
        const fmt = (d) => d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
        $('[data-pb-week-label]').textContent = `Semaine ${weekNumber} · du ${fmt(monday)} au ${fmt(sunday)}`;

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
        $('[data-pb-accent-custom]').value = options.accent;
        $$('[data-pb-field]').forEach(el => { if (document.activeElement !== el) el.value = options[el.dataset.pbField] || ''; });
        $$('[data-pb-toggle]').forEach(el => { el.checked = Boolean(options[el.dataset.pbToggle]); });

        if (!messageEdited) message = defaultMessage(weekNumber);
        const msgEl = $('[data-pb-message]');
        if (document.activeElement !== msgEl) msgEl.value = message;
    }

    function renderSessionList() {
        const { monday } = week();
        const sessions = listWeekEvents(getEvents(), monday);
        $('[data-pb-sessions]').innerHTML = sessions.length === 0
            ? `<div class="text-xs text-slate-600 italic">Aucune session cette semaine.</div>`
            : sessions.map(e => {
                const key = progEventKey(e);
                return `
                    <label class="flex items-center gap-2 bg-white/5 hover:bg-white/10 rounded-lg px-2 py-1.5 cursor-pointer transition-all">
                        <input type="checkbox" data-pb-session="${escapeHtml(key)}" ${excluded.has(key) ? '' : 'checked'} class="accent-indigo-500 shrink-0">
                        <span class="w-1.5 h-6 rounded-full shrink-0" style="background:${escapeHtml(e.col || '#6366f1')}"></span>
                        <span class="min-w-0">
                            <span class="block text-xs font-bold text-slate-200 truncate">${escapeHtml(e.title)}</span>
                            <span class="block text-3xs text-slate-500">${escapeHtml(sessionLabel(e))} · ${escapeHtml(e.type || '')}</span>
                        </span>
                    </label>
                `;
            }).join('');
    }

    async function renderPreview() {
        const token = ++renderToken;
        $('[data-pb-status]').textContent = 'Rendu…';
        try {
            // La police du site doit être chargée AVANT de dessiner (sinon le canvas utilise la
            // police de repli pour ce rendu-ci, sans jamais se redessiner tout seul ensuite).
            if (document.fonts?.load) {
                await Promise.all([500, 600, 700, 800].map(w => document.fonts.load(`${w} 30px 'Plus Jakarta Sans'`))).catch(() => {});
            }
            const { monday, sunday, weekNumber } = week();
            const eventsByDay = bucketWeekEvents(getEvents(), monday, [...excluded]);
            const canvas = await renderProgImage(browserEnv, { monday, sunday, weekNumber, eventsByDay, options });
            if (token !== renderToken) return; // un rendu plus récent a été demandé entre-temps
            canvas.className = 'w-full h-auto block';
            canvas.setAttribute('role', 'img');
            canvas.setAttribute('aria-label', `Aperçu du programme de la semaine ${weekNumber}`);
            $('[data-pb-preview]').replaceChildren(canvas);
            lastCanvas = canvas;
            $('[data-pb-status]').textContent = `${canvas.width}×${canvas.height}px`;
        } catch (err) {
            if (token !== renderToken) return;
            $('[data-pb-status]').textContent = 'Erreur de rendu';
            console.error('[ProgBuilder]', err);
        }
    }

    function scheduleRender() {
        clearTimeout(renderTimer);
        renderTimer = setTimeout(renderPreview, 120);
    }

    function update({ sessions = false } = {}) {
        persistOptions();
        syncControls();
        if (sessions) renderSessionList();
        scheduleRender();
    }

    async function sendToDiscord() {
        const session = getDiscordSession();
        if (!session) { showToast('Session Discord expirée : reconnectez-vous.'); return; }
        if (!lastCanvas || sending) return;
        const { weekNumber } = week();
        if (!window.confirm(`Poster le programme de la semaine ${weekNumber} sur le Discord maintenant ?`)) return;

        sending = true;
        const btn = $('[data-pb-send]');
        btn.disabled = true;
        $('[data-pb-send-label]').textContent = 'Envoi…';
        try {
            const blob = await canvasToBlob(lastCanvas);
            const form = new FormData();
            form.append('file', blob, `programme-semaine-${weekNumber}.png`);
            form.append('content', message);
            // Jeton dans le corps (pas en en-tête Authorization) : une requête multipart sans
            // en-tête personnalisé reste une requête CORS "simple", sans pré-vol OPTIONS à gérer
            // côté n8n. Le proxy le vérifie auprès de Discord (voir GUIDE_ADMIN.md).
            form.append('access_token', session.token);
            const res = await fetch(CONFIG.PROG_WEBHOOK_PROXY_URL, { method: 'POST', body: form });
            if (res.status === 401 || res.status === 403) throw new Error("accès refusé par le proxy (compte non autorisé ?)");
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            showToast('Programme posté sur Discord !', { icon: Icons.checkCircle('w-4 h-4 text-emerald-400 shrink-0'), duration: 3500 });
        } catch (err) {
            showToast(`Échec de l'envoi : ${escapeHtml(err.message)}`, { icon: Icons.alertTriangle('w-4 h-4 text-rose-400 shrink-0'), duration: 5000 });
        } finally {
            sending = false;
            btn.disabled = false;
            $('[data-pb-send-label]').textContent = 'Envoyer sur Discord';
        }
    }

    root.addEventListener('click', async (e) => {
        const weekBtn = e.target.closest('[data-pb-week]');
        if (weekBtn) {
            weekOffset = Number(weekBtn.dataset.pbWeek);
            excluded = new Set();
            update({ sessions: true });
            return;
        }
        const bgBtn = e.target.closest('[data-pb-bg]');
        if (bgBtn) { options.background = bgBtn.dataset.pbBg; update(); return; }
        const accentBtn = e.target.closest('[data-pb-accent]');
        if (accentBtn) { options.accent = accentBtn.dataset.pbAccent; update(); return; }

        if (e.target.closest('[data-pb-send]')) { sendToDiscord(); return; }
        if (e.target.closest('[data-pb-download]')) {
            if (!lastCanvas) return;
            const blob = await canvasToBlob(lastCanvas);
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `programme-semaine-${week().weekNumber}.png`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            return;
        }
        if (e.target.closest('[data-pb-copy]')) {
            if (!lastCanvas) return;
            try {
                // Promesse passée directement à ClipboardItem (Safari exige que l'écriture soit
                // amorcée dans le geste utilisateur, avant tout await).
                await navigator.clipboard.write([new ClipboardItem({ 'image/png': canvasToBlob(lastCanvas) })]);
                showToast('Image copiée dans le presse-papiers');
            } catch {
                showToast("Copie d'image non supportée par ce navigateur : utilisez Télécharger.");
            }
            return;
        }
        if (e.target.closest('[data-pb-reset]')) {
            options = { ...CONFIG.PROG_BUILDER.DEFAULTS };
            excluded = new Set();
            messageEdited = false;
            update({ sessions: true });
            return;
        }
        if (e.target.closest('[data-pb-copy-defaults]')) {
            const snippet = `DEFAULTS: ${JSON.stringify(options, null, 4).replace(/"(\w+)":/g, '$1:')}`;
            try {
                await navigator.clipboard.writeText(snippet);
                showToast('Réglages copiés : collez-les dans CONFIG.PROG_BUILDER (src/config.js)', { duration: 4000 });
            } catch {
                window.prompt('Copiez ce bloc dans CONFIG.PROG_BUILDER (src/config.js) :', snippet);
            }
        }
    });

    root.addEventListener('input', (e) => {
        const el = e.target;
        if (el.matches('[data-pb-field]')) { options[el.dataset.pbField] = el.value; update(); return; }
        if (el.matches('[data-pb-accent-custom]')) { options.accent = el.value; update(); return; }
        if (el.matches('[data-pb-message]')) { message = el.value; messageEdited = true; }
    });

    root.addEventListener('change', (e) => {
        const el = e.target;
        if (el.matches('[data-pb-toggle]')) { options[el.dataset.pbToggle] = el.checked; update(); return; }
        if (el.matches('[data-pb-session]')) {
            if (el.checked) excluded.delete(el.dataset.pbSession); else excluded.add(el.dataset.pbSession);
            scheduleRender();
        }
    });

    syncControls();
    renderSessionList();
    renderPreview();

    return {
        /** À appeler quand le planning est rechargé (nouvelles données). */
        refresh() { renderSessionList(); scheduleRender(); }
    };
}
