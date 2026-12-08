// Actions rapides de la rédaction directement sur le calendrier et la fiche d'un événement :
// modifier, démarrer / terminer la séance, annuler ou reporter UNE date (@sauf / @déplacé),
// rétablir, dupliquer, mettre à la corbeille, et créer un événement sur un créneau vide.
// Visible seulement des rédacteurs / admins connectés (et avec l'API : rien en mode tableur).
//
// Les modifications passent par les mêmes routes que l'éditeur (validation par un admin,
// annonce Discord des changements, contrôle d'édition concurrente compris).
import { EventGenerator } from '../services/EventGenerator.js';
import { addSkip, addMove, removeException } from '../services/OccurrenceExceptions.js';
import { api, isApiEnabled } from '../services/ApiClient.js';
import { hasRole } from '../services/DiscordAuth.js';
import { escapeHtml } from '../utils/Html.js';
import { showToast } from './Toast.js';
import { Icons } from './Icons.js';

const COL = {
    name: "Nom de l'event", type: "Type d'event", start_raw: 'Date de début', end_raw: 'Date de fin',
    duration_raw: 'Durée Réelle', tags: 'Tags', notes: 'Notes'
};
const LIVE_WINDOW_MS = 12 * 3600000;
const ROWS_TTL_MS = 20000;

const pad = (n) => String(n).padStart(2, '0');
const frLong = (iso, withTime = true) => new Date(iso).toLocaleString('fr-FR', {
    weekday: 'long', day: 'numeric', month: 'long', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {})
});
const toast = (text, kind = 'ok') => showToast(escapeHtml(text), {
    icon: kind === 'ok' ? Icons.checkCircle('w-3.5 h-3.5 shrink-0 text-emerald-300') : Icons.alertTriangle('w-3.5 h-3.5 shrink-0 text-rose-300'),
    duration: kind === 'ok' ? 3200 : 5500
});

const inputCls = 'w-full bg-black/40 border border-white/10 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-indigo-500';
const TONES = {
    indigo: 'bg-indigo-600 hover:bg-indigo-500',
    rose: 'bg-rose-600 hover:bg-rose-500',
    amber: 'bg-amber-600 hover:bg-amber-500',
    emerald: 'bg-emerald-600 hover:bg-emerald-500'
};

/**
 * Petite boîte de dialogue (au-dessus de la fiche et de l'Espace Admin).
 * @returns {Promise<Object|null>} valeurs des champs [name], ou null si annulé
 */
function askDialog({ title, intro = '', fields = '', confirmLabel = 'Confirmer', tone = 'indigo' }) {
    return new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.className = 'fixed inset-0 z-[90] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4';
        overlay.innerHTML = `
            <form class="w-full max-w-md bg-[var(--surface-2,#1e1b2e)] border border-white/10 rounded-2xl shadow-2xl p-5 space-y-4" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
                <div>
                    <h3 class="text-base font-black text-white">${escapeHtml(title)}</h3>
                    ${intro ? `<p class="text-xs text-slate-400 mt-1 leading-relaxed">${intro}</p>` : ''}
                </div>
                ${fields ? `<div class="space-y-3">${fields}</div>` : ''}
                <div class="flex justify-end gap-2 pt-1">
                    <button type="button" data-cancel class="text-xs font-bold px-4 py-2 rounded-lg text-slate-300 bg-white/5 hover:bg-white/10">Annuler</button>
                    <button type="submit" class="text-xs font-bold px-4 py-2 rounded-lg text-white ${TONES[tone] || TONES.indigo}">${escapeHtml(confirmLabel)}</button>
                </div>
            </form>`;
        const form = overlay.querySelector('form');
        const close = (value) => {
            document.removeEventListener('keydown', onKey, true);
            overlay.remove();
            resolve(value);
        };
        const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
        document.addEventListener('keydown', onKey, true);
        overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(null); });
        overlay.querySelector('[data-cancel]').addEventListener('click', () => close(null));
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            const values = {};
            for (const el of form.querySelectorAll('[name]')) values[el.name] = el.type === 'checkbox' ? el.checked : el.value;
            close(values);
        });
        document.body.appendChild(overlay);
        (form.querySelector('input:not([type=checkbox]), textarea') || form.querySelector('[type=submit]')).focus();
    });
}

let openMenu = null;
function closeMenu() {
    openMenu?.remove();
    openMenu = null;
}

/** Menu flottant d'actions, positionné près du point cliqué. */
function showMenu({ x, y }, { title, subtitle = '', items }) {
    closeMenu();
    const menu = document.createElement('div');
    menu.className = 'fixed z-[85] w-64 bg-[var(--surface-2,#1e1b2e)]/95 backdrop-blur border border-white/10 rounded-xl shadow-2xl p-1.5 text-left';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = `
        <div class="px-2.5 pt-1.5 pb-2 border-b border-white/5 mb-1">
            <div class="text-2xs font-black uppercase tracking-wider text-indigo-300">Rédaction</div>
            <div class="text-xs font-bold text-white truncate">${escapeHtml(title)}</div>
            ${subtitle ? `<div class="text-3xs text-slate-500 truncate">${escapeHtml(subtitle)}</div>` : ''}
        </div>
        ${items.map((it, i) => it.separator
            ? '<div class="h-px bg-white/5 my-1"></div>'
            : `<button role="menuitem" data-i="${i}" class="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-semibold ${it.danger ? 'text-rose-300 hover:bg-rose-500/15' : 'text-slate-200 hover:bg-white/10'} focus:outline-none focus:bg-white/10">
                <span class="w-4 text-center shrink-0">${it.icon}</span><span class="flex-1">${escapeHtml(it.label)}</span>${it.hint ? `<span class="text-3xs text-slate-500">${escapeHtml(it.hint)}</span>` : ''}
            </button>`).join('')}`;
    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
    menu.addEventListener('click', (e) => {
        const b = e.target.closest('[data-i]');
        if (!b) return;
        const item = items[Number(b.dataset.i)];
        closeMenu();
        item.run();
    });
    menu.addEventListener('keydown', (e) => {
        const buttons = [...menu.querySelectorAll('[data-i]')];
        const idx = buttons.indexOf(document.activeElement);
        if (e.key === 'ArrowDown') { e.preventDefault(); buttons[(idx + 1) % buttons.length]?.focus(); }
        if (e.key === 'ArrowUp') { e.preventDefault(); buttons[(idx - 1 + buttons.length) % buttons.length]?.focus(); }
    });
    openMenu = menu;
    menu.querySelector('[data-i]')?.focus({ preventScroll: true });
}

document.addEventListener('mousedown', (e) => { if (openMenu && !openMenu.contains(e.target)) closeMenu(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openMenu) { e.stopPropagation(); closeMenu(); } }, true);
window.addEventListener('scroll', closeMenu, true);
window.addEventListener('resize', closeMenu);

/**
 * @param {{openEditorRow: (id: number) => void, openEditorNew: (row: Object) => void, onChanged: () => void}} deps
 */
export function createEditorQuickActions({ openEditorRow, openEditorNew, onChanged }) {
    let rowsCache = null; // { at, rows }

    const canEdit = () => isApiEnabled() && hasRole('editor');

    async function editorRows(force = false) {
        if (!force && rowsCache && Date.now() - rowsCache.at < ROWS_TTL_MS) return rowsCache.rows;
        rowsCache = { at: Date.now(), rows: await api('/api/v1/editor/rows') };
        return rowsCache.rows;
    }

    /** Ligne de l'éditeur correspondant à une occurrence affichée sur le site. */
    async function rowFor(ev, force = false) {
        const rows = await editorRows(force);
        if (ev.rowId) return rows.find(r => r.id === ev.rowId) || null;
        // Repli (données chargées sans `_rowId`) : on retrouve la ligne qui génère cette occurrence.
        return rows.find(r => {
            try {
                return EventGenerator.generate(Object.fromEntries(Object.entries(COL).map(([k, h]) => [h, r[k] || ''])))
                    .some(o => o.id === ev.id || (o.title === ev.title && o.start === ev.start));
            } catch { return false; }
        }) || null;
    }

    async function withRow(ev, fn) {
        try {
            const row = await rowFor(ev, true);
            if (!row) { toast('Ligne introuvable dans l’éditeur (planning pas encore rechargé ?).', 'err'); return; }
            await fn(row);
        } catch (err) {
            toast(err.message || 'Action impossible', 'err');
        }
    }

    function payloadOf(row, changes, announce = true) {
        const r = { ...row, ...changes };
        return {
            name: r.name, type: r.type, start_raw: r.start_raw, end_raw: r.end_raw, duration_raw: r.duration_raw,
            tags: r.tags, notes: r.notes, status: r.status || 'published', publishAt: r.publishAt || null,
            ownerId: r.ownerId || null, checklist: r.checklist || [], expectedUpdatedAt: row.updatedAt, announce
        };
    }

    async function saveTags(row, tags, success) {
        const res = await api(`/api/v1/editor/rows/${row.id}`, { method: 'PUT', json: payloadOf(row, { tags }) });
        rowsCache = null;
        toast(res?.pending ? 'Modification envoyée : elle sera appliquée après validation par un admin.' : success);
        onChanged?.();
    }

    const dayOf = (ev) => (ev.originalStart || ev.start).slice(0, 10);

    // ------------------------------------------------------------------ actions
    const actions = {
        edit: (ev) => withRow(ev, async (row) => openEditorRow(row.id)),

        duplicate: (ev) => withRow(ev, async (row) => openEditorNew({
            name: row.name, type: row.type, start_raw: row.start_raw, end_raw: row.end_raw, duration_raw: '',
            tags: row.tags, notes: row.notes, status: 'draft'
        })),

        cancelDate: (ev) => withRow(ev, async (row) => {
            const v = await askDialog({
                title: 'Annuler cette date',
                intro: `<b class="text-slate-200">${escapeHtml(ev.title)}</b> du ${escapeHtml(frLong(ev.start, !ev.allDay))}. Les autres dates de la série ne bougent pas.`,
                fields: `<input name="reason" maxlength="100" placeholder="Motif affiché (facultatif) : « imprévu », « jour férié »…" class="${inputCls}">`,
                confirmLabel: 'Annuler la séance', tone: 'rose'
            });
            if (!v) return;
            await saveTags(row, addSkip(row.tags, dayOf(ev), v.reason), 'Séance annulée. L’annonce part sur Discord si activée.');
        }),

        move: (ev) => withRow(ev, async (row) => {
            const v = await askDialog({
                title: 'Reporter cette date',
                intro: `<b class="text-slate-200">${escapeHtml(ev.title)}</b> du ${escapeHtml(frLong(ev.originalStart || ev.start, !ev.allDay))}. L’ancienne date restera visible « Reporté au … ».`,
                fields: `
                    <div class="grid grid-cols-2 gap-2">
                        <label class="text-2xs text-slate-500 font-bold uppercase">Nouvelle date<input type="date" name="date" required value="${dayOf(ev)}" class="${inputCls} mt-1"></label>
                        <label class="text-2xs text-slate-500 font-bold uppercase">Heure<input type="time" name="time" value="${escapeHtml(ev.heure || '')}" class="${inputCls} mt-1"></label>
                    </div>
                    <input name="reason" maxlength="100" placeholder="Motif (facultatif)" class="${inputCls}">`,
                confirmLabel: 'Reporter', tone: 'amber'
            });
            if (!v?.date) return;
            if (v.date === dayOf(ev) && (!v.time || v.time === ev.heure)) { toast('Choisissez une autre date ou une autre heure.', 'err'); return; }
            await saveTags(row, addMove(row.tags, dayOf(ev), v.date, v.time || null, v.reason), 'Séance reportée.');
        }),

        restore: (ev) => withRow(ev, async (row) => {
            await saveTags(row, removeException(row.tags, dayOf(ev)), 'Date rétablie comme prévu à l’origine.');
        }),

        liveStart: (ev) => withRow(ev, async (row) => {
            const v = await askDialog({
                title: '🔴 La séance commence',
                intro: `Passe <b class="text-slate-200">${escapeHtml(ev.title)}</b> « En cours » sur le site et dans les événements Discord.`,
                fields: `
                    <textarea name="message" rows="2" maxlength="600" placeholder="Message en plus (facultatif) : « On lance dans 2 min, venez ! »" class="${inputCls} resize-y"></textarea>
                    <label class="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" name="announce" checked class="accent-rose-500">Annoncer « C’est parti ! » sur Discord</label>
                    <label class="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" name="pingRole" class="accent-rose-500">Mentionner aussi le rôle des membres</label>`,
                confirmLabel: 'Démarrer', tone: 'rose'
            });
            if (!v) return;
            await api(`/api/v1/editor/rows/${row.id}/live`, { method: 'POST', json: { action: 'start', message: v.message, announce: v.announce, pingRole: v.pingRole } });
            rowsCache = null;
            toast('C’est parti ! Séance en direct.');
            onChanged?.();
        }),

        liveEnd: (ev) => withRow(ev, async (row) => {
            const r = await api(`/api/v1/editor/rows/${row.id}/live`, { method: 'POST', json: { action: 'end' } });
            rowsCache = null;
            toast(`Séance terminée : ${Math.floor(r.minutes / 60)}h${pad(r.minutes % 60)} inscrites en durée réelle.`);
            onChanged?.();
        }),

        trash: (ev) => withRow(ev, async (row) => {
            const v = await askDialog({
                title: 'Mettre à la corbeille',
                intro: `Supprime <b class="text-slate-200">${escapeHtml(row.name)}</b> <u>et toutes ses dates</u>. Restaurable 30 jours depuis la corbeille de l’éditeur. Pour une seule date, préférez « Annuler cette date ».`,
                confirmLabel: 'Mettre à la corbeille', tone: 'rose'
            });
            if (!v) return;
            const res = await api(`/api/v1/editor/rows/${row.id}`, { method: 'DELETE' });
            rowsCache = null;
            toast(res?.pending ? 'Suppression envoyée pour validation par un admin.' : 'Événement mis à la corbeille.');
            onChanged?.();
        })
    };

    /** Actions possibles pour une occurrence, dans l'ordre d'affichage. */
    function itemsFor(ev) {
        const items = [{ icon: '✏️', label: 'Modifier l’événement', run: () => actions.edit(ev) }];
        const t = new Date(ev.start).getTime();
        if (ev.isLive) items.push({ icon: '⏹', label: 'Terminer la séance', run: () => actions.liveEnd(ev) });
        else if (!ev.isCanceled && !ev.isPlanned && Math.abs(t - Date.now()) <= LIVE_WINDOW_MS) items.push({ icon: '▶️', label: 'Démarrer la séance', run: () => actions.liveStart(ev) });
        if (ev.exception && ev.exception.kind !== 'déplacé' && ev.isCanceled) {
            items.push({ icon: '↩️', label: 'Rétablir cette date', run: () => actions.restore(ev) });
        } else if (!ev.isCanceled && !ev.isPlanned) {
            items.push({ icon: '🚫', label: 'Annuler cette date', run: () => actions.cancelDate(ev) });
            items.push({ icon: '📆', label: 'Reporter…', run: () => actions.move(ev) });
            if (ev.exception?.kind === 'déplacé') items.push({ icon: '↩️', label: 'Annuler le report', run: () => actions.restore(ev) });
        }
        items.push({ icon: '⧉', label: 'Dupliquer', hint: 'brouillon', run: () => actions.duplicate(ev) });
        items.push({ separator: true });
        items.push({ icon: '🗑', label: 'Mettre à la corbeille', danger: true, run: () => actions.trash(ev) });
        return items;
    }

    return {
        canEdit,
        actions,

        /** Menu d'actions d'une occurrence (clic droit, bouton ✎ sur le calendrier). */
        menuFor(ev, point) {
            if (!canEdit() || !ev) return;
            showMenu(point, { title: ev.title, subtitle: frLong(ev.start, !ev.allDay), items: itemsFor(ev) });
        },

        /** Menu de création sur un créneau vide du calendrier. */
        createMenu(date, time, point) {
            if (!canEdit()) return;
            const [y, m, d] = date.split('-');
            const start = `${d}/${m}/${y}${time ? ` ${time}` : ''}`;
            const label = new Date(`${date}T${time || '12:00'}:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
            showMenu(point, {
                title: `${label.charAt(0).toUpperCase()}${label.slice(1)}${time ? ` à ${time.replace(':', 'h')}` : ''}`,
                items: [
                    { icon: '＋', label: 'Nouvel événement ici', run: () => openEditorNew({ start_raw: start }) },
                    ...(time ? [] : [{ icon: '🌙', label: 'Nouvel événement à 21h', run: () => openEditorNew({ start_raw: `${start} 21:00` }) }])
                ]
            });
        },

        /** Barre d'actions de la rédaction dans la fiche d'un événement. */
        renderModalBar(ev, container, { beforeAction } = {}) {
            if (!container) return;
            if (!canEdit() || !ev) { container.classList.add('hidden'); container.innerHTML = ''; return; }
            const items = itemsFor(ev).filter(i => !i.separator);
            container.className = 'flex items-center gap-1.5 flex-wrap bg-indigo-500/5 border border-indigo-500/20 rounded-xl p-2';
            container.innerHTML = `
                <span class="text-3xs font-black uppercase tracking-wider text-indigo-300 px-1">Rédaction</span>
                ${items.map((it, i) => `<button data-qa="${i}" class="inline-flex items-center gap-1 text-2xs font-bold px-2 py-1 rounded-lg ${it.danger ? 'text-rose-300 hover:bg-rose-500/15' : 'text-slate-200 bg-white/5 hover:bg-white/10'}" title="${escapeHtml(it.label)}">${it.icon}<span class="${i === 0 ? '' : 'hidden sm:inline'}">${escapeHtml(it.label.replace(' l’événement', '').replace('Mettre à la corbeille', 'Corbeille'))}</span></button>`).join('')}`;
            container.onclick = (e) => {
                const b = e.target.closest('[data-qa]');
                if (!b) return;
                beforeAction?.();
                items[Number(b.dataset.qa)].run();
            };
        }
    };
}
