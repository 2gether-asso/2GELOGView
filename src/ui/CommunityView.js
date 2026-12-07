// Vue « Ciné & idées » (V3.4) : ce que le Google Sheet avait et que le site n'affichait pas.
//  - À planifier : lignes sans date (#prevu orange en tête du tableur), via EventGenerator.unscheduled.
//  - Ciné-choix : historique hebdo des votes (onglets « S.Ciné Choix AAAA »), API /api/v1/cine.
//  - Boîte à idées : films / jeux / séries proposés et votés par les membres, API /api/v1/ideas.
import { api, isApiEnabled } from '../services/ApiClient.js';
import { getCurrentUser, hasRole, onAuthChange, startDiscordLogin } from '../services/DiscordAuth.js';
import { escapeHtml, sanitizeUrl } from '../utils/Html.js';
import { showToast } from './Toast.js';

const CATEGORIES = [
    { key: 'film', label: 'Films', icon: '🎬' },
    { key: 'jeu', label: 'Jeux', icon: '🎮' },
    { key: 'serie', label: 'Séries', icon: '📺' }
];
const STATUS_LABELS = { pending: 'En attente de validation', open: 'Ouverte aux votes', done: 'Réalisée', rejected: 'Écartée' };
const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

const btn = 'text-xxs font-bold px-2.5 py-1 rounded-lg border transition-colors disabled:opacity-50';
const input = 'bg-black/30 border border-white/10 rounded-lg px-2 py-1 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-400/50';

/** « Dexter Resurrection S2 » → « Dexter Resurrection », « Carrie (2026) » → « Carrie » : séances liées. */
function searchKey(title) {
    return title.replace(/\s*\(\d{4}\)\s*$/, '').replace(/\s+(?:S|Saison\s*)\d+\s*$/i, '').trim() || title;
}

function frDate(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return `${d} ${MONTHS[m - 1]} ${y}`;
}

function section(id, title, subtitle, body) {
    return `<section id="${id}" class="glass-card rounded-2xl p-4 space-y-3">
        <div>
            <h2 class="text-sm font-black text-slate-100 tracking-tight">${title}</h2>
            ${subtitle ? `<p class="text-3xs text-slate-500 mt-0.5">${subtitle}</p>` : ''}
        </div>
        ${body}
    </section>`;
}

/**
 * @param {HTMLElement} container
 * @param {{getUnscheduled: () => Object[], onSearch?: (q: string) => void}} options
 */
export function createCommunityView(container, { getUnscheduled, onSearch }) {
    const state = { cine: null, ideas: null, cineError: '', ideasError: '', cineYear: null, loading: false, loaded: false, editWeek: null };

    async function load() {
        if (!isApiEnabled() || state.loading) return;
        state.loading = true;
        const admin = hasRole('admin');
        const [cine, ideas] = await Promise.allSettled([
            api('/api/v1/cine'),
            api(admin ? '/api/v1/admin/ideas' : '/api/v1/ideas')
        ]);
        state.cine = cine.status === 'fulfilled' ? cine.value : null;
        state.cineError = cine.status === 'rejected' ? cine.reason.message : '';
        state.ideas = ideas.status === 'fulfilled' ? ideas.value : null;
        state.ideasError = ideas.status === 'rejected' ? ideas.reason.message : '';
        state.loading = false;
        state.loaded = true;
        if (state.cine?.length && !state.cine.some(w => w.date.startsWith(String(state.cineYear)))) {
            state.cineYear = Number(state.cine.at(-1).date.slice(0, 4));
        }
        draw();
    }

    // ------------------------------------------------------------------ À planifier
    function unscheduledHtml() {
        const list = getUnscheduled() || [];
        if (list.length === 0) return '<div class="text-xs text-slate-500 italic">Rien en attente de date pour l’instant.</div>';
        return `<div class="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">${list.map(u => {
            const tmdb = u.tmdb ? sanitizeUrl(u.tmdb) : '';
            return `<div class="rounded-xl border border-white/10 bg-white/5 p-3 flex flex-col gap-1.5" style="border-left:3px solid ${u.col}">
                <button type="button" data-community-search="${escapeHtml(searchKey(u.title))}" class="text-left text-sm font-bold text-slate-100 hover:text-indigo-300 truncate" title="Voir les séances liées (« ${escapeHtml(searchKey(u.title))} »)">${escapeHtml(u.title)}</button>
                <div class="flex flex-wrap items-center gap-1.5">
                    <span class="text-xxs px-1.5 py-0.5 rounded-md border" style="color:${u.col};border-color:${u.col}40;background:${u.col}14">${escapeHtml(u.type)}</span>
                    <span class="text-xxs font-semibold text-amber-300 bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20">📌 Date à venir</span>
                    ${u.tags.map(t => `<span class="text-xxs text-slate-400 bg-black/30 px-1.5 py-0.5 rounded border border-white/5">#${escapeHtml(t)}</span>`).join('')}
                    ${tmdb ? `<a href="${tmdb}" target="_blank" rel="noopener" class="text-xxs text-sky-300 hover:underline">Fiche TMDB ↗</a>` : ''}
                </div>
                ${u.notes ? `<p class="text-3xs text-slate-400 whitespace-pre-line">${escapeHtml(u.notes)}</p>` : ''}
            </div>`;
        }).join('')}</div>`;
    }

    // ------------------------------------------------------------------ Ciné-choix
    function cineWeekHtml(w, canEdit, canDelete) {
        let body;
        if (w.kind === 'vote') {
            body = `<div class="flex flex-wrap gap-1">${w.items.map(t => {
                const win = w.winner === t;
                return `<span class="text-xxs px-1.5 py-0.5 rounded border ${win ? 'text-emerald-200 bg-emerald-500/15 border-emerald-500/30 font-bold' : 'text-slate-300 bg-white/5 border-white/10'}">${win ? '✓ ' : ''}${escapeHtml(t)}</span>`;
            }).join('')}</div>`;
        } else if (w.kind === 'film') {
            body = `<span class="text-xs font-bold text-slate-100">🎬 ${escapeHtml(w.items[0])}</span>`;
        } else {
            body = `<span class="text-xs italic text-slate-400">${escapeHtml(w.items[0])}</span>`;
        }
        const kindLabel = w.kind === 'vote' ? '<span class="text-3xs font-bold uppercase tracking-wide text-indigo-300">Vote</span>' : '';
        return `<li class="flex items-start gap-3 py-2 border-b border-white/5 last:border-0">
            <div class="w-20 shrink-0 text-xxs font-bold text-slate-400 pt-0.5">${frDate(w.date)}<br>${kindLabel}</div>
            <div class="flex-1 min-w-0">${body}</div>
            ${canEdit ? `<button type="button" data-cine-edit="${w.date}" class="${btn} text-slate-300 border-white/10 hover:bg-white/10" title="Modifier">✎</button>` : ''}
            ${canDelete ? `<button type="button" data-cine-delete="${w.date}" class="${btn} text-rose-300 border-rose-500/20 hover:bg-rose-500/10" title="Supprimer">✕</button>` : ''}
        </li>`;
    }

    function cineFormHtml() {
        const w = state.editWeek || { date: '', kind: '', items: [] };
        return `<form data-cine-form class="rounded-xl border border-white/10 bg-black/20 p-3 space-y-2">
            <div class="text-xxs font-bold text-slate-300">${state.editWeek ? 'Modifier la semaine' : 'Ajouter une semaine'}</div>
            <div class="flex flex-wrap gap-2">
                <input type="date" name="date" required value="${escapeHtml(w.date)}" class="${input}">
                <select name="kind" class="${input}">
                    <option value="" ${!w.kind ? 'selected' : ''}>Type : automatique</option>
                    <option value="vote" ${w.kind === 'vote' ? 'selected' : ''}>Vote (plusieurs films)</option>
                    <option value="film" ${w.kind === 'film' ? 'selected' : ''}>Film diffusé</option>
                    <option value="note" ${w.kind === 'note' ? 'selected' : ''}>Note (pas de diffusion, trêve…)</option>
                </select>
            </div>
            <textarea name="items" rows="3" required placeholder="Un film par ligne" class="${input} w-full">${escapeHtml(w.items.join('\n'))}</textarea>
            <div class="flex gap-2">
                <button type="submit" class="${btn} text-indigo-200 bg-indigo-500/20 border-indigo-500/30 hover:bg-indigo-500/30">Enregistrer</button>
                ${state.editWeek ? `<button type="button" data-cine-cancel class="${btn} text-slate-300 border-white/10 hover:bg-white/10">Annuler</button>` : ''}
            </div>
        </form>`;
    }

    function cineHtml() {
        if (!isApiEnabled()) return '<div class="text-xs text-slate-500 italic">Disponible avec l’API du planning.</div>';
        if (!state.loaded) return '<div class="text-xs text-slate-500">Chargement…</div>';
        if (state.cineError) return `<div class="text-xs text-rose-300">${escapeHtml(state.cineError)}</div>`;
        const weeks = state.cine || [];
        const canEdit = hasRole('editor');
        const canDelete = hasRole('admin');
        if (weeks.length === 0) {
            return `<div class="text-xs text-slate-500 italic">Aucun historique pour l’instant${canDelete ? ' : importez les onglets depuis le Mode Admin.' : '.'}</div>${canEdit ? cineFormHtml() : ''}`;
        }
        const years = [...new Set(weeks.map(w => Number(w.date.slice(0, 4))))].sort();
        const year = state.cineYear ?? years.at(-1);
        const ofYear = weeks.filter(w => w.date.startsWith(String(year)));
        const films = ofYear.filter(w => w.kind === 'film').length;
        const votes = ofYear.filter(w => w.kind === 'vote').length;
        return `<div class="flex flex-wrap items-center gap-1.5">
                ${years.map(y => `<button type="button" data-cine-year="${y}" class="${btn} ${y === year ? 'text-indigo-200 bg-indigo-500/20 border-indigo-500/30' : 'text-slate-400 border-white/10 hover:bg-white/10'}">${y}</button>`).join('')}
                <span class="text-3xs text-slate-500 ml-auto">${films} film${films > 1 ? 's' : ''} diffusé${films > 1 ? 's' : ''} · ${votes} vote${votes > 1 ? 's' : ''}</span>
            </div>
            <ul>${[...ofYear].reverse().map(w => cineWeekHtml(w, canEdit, canDelete)).join('')}</ul>
            ${canEdit ? cineFormHtml() : ''}`;
    }

    // ------------------------------------------------------------------ Boîte à idées
    function ideaHtml(i, { user, admin }) {
        const canVote = user && i.status === 'open';
        const statusChip = i.status === 'open' ? '' : `<span class="text-3xs font-bold px-1.5 py-0.5 rounded border ${i.status === 'done' ? 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10' : i.status === 'pending' ? 'text-amber-300 border-amber-500/30 bg-amber-500/10' : 'text-rose-300 border-rose-500/30 bg-rose-500/10'}">${STATUS_LABELS[i.status]}</span>`;
        return `<li class="flex items-start gap-2 py-1.5 border-b border-white/5 last:border-0 ${i.status === 'rejected' ? 'opacity-60' : ''}">
            <button type="button" ${canVote ? `data-idea-vote="${i.id}"` : 'disabled'} title="${canVote ? (i.myVote ? 'Retirer mon vote' : 'Voter') : (user ? 'Votes fermés' : 'Connectez-vous pour voter')}"
                class="shrink-0 w-10 text-center rounded-lg border py-0.5 text-xxs font-black ${i.myVote ? 'text-pink-200 bg-pink-500/20 border-pink-500/40' : 'text-slate-300 bg-white/5 border-white/10'} ${canVote ? 'hover:bg-pink-500/20' : 'cursor-default'}">
                ♥ ${i.votes}
            </button>
            <div class="flex-1 min-w-0">
                <div class="text-xs font-bold text-slate-100">${escapeHtml(i.title)} ${statusChip}</div>
                ${i.details || i.duration ? `<div class="text-3xs text-slate-400">${escapeHtml([i.details, i.duration ? `≈ ${i.duration.replace(':', 'h')}` : ''].filter(Boolean).join(' · '))}</div>` : ''}
            </div>
            ${admin ? `<select data-idea-status="${i.id}" class="${input} !text-3xs !py-0.5" aria-label="Statut">${Object.entries(STATUS_LABELS).map(([k, l]) => `<option value="${k}" ${k === i.status ? 'selected' : ''}>${l}</option>`).join('')}</select>
                <button type="button" data-idea-delete="${i.id}" class="${btn} text-rose-300 border-rose-500/20 hover:bg-rose-500/10" title="Supprimer">✕</button>` : ''}
        </li>`;
    }

    function ideasHtml() {
        if (!isApiEnabled()) return '<div class="text-xs text-slate-500 italic">Disponible avec l’API du planning.</div>';
        if (!state.loaded) return '<div class="text-xs text-slate-500">Chargement…</div>';
        if (state.ideasError) return `<div class="text-xs text-rose-300">${escapeHtml(state.ideasError)}</div>`;
        const user = getCurrentUser();
        const admin = hasRole('admin');
        const ideas = state.ideas || [];
        const columns = CATEGORIES.map(c => {
            const list = ideas.filter(i => i.category === c.key);
            return `<div class="rounded-xl border border-white/10 bg-white/5 p-3">
                <div class="text-xs font-black text-slate-200 mb-1">${c.icon} ${c.label} <span class="text-slate-500 font-bold">(${list.length})</span></div>
                ${list.length ? `<ul>${list.map(i => ideaHtml(i, { user, admin })).join('')}</ul>` : '<div class="text-3xs text-slate-500 italic">Aucune idée.</div>'}
            </div>`;
        }).join('');
        const form = user
            ? `<form data-idea-form class="flex flex-wrap items-center gap-2">
                <select name="category" class="${input}">${CATEGORIES.map(c => `<option value="${c.key}">${c.icon} ${c.label.slice(0, -1)}</option>`).join('')}</select>
                <input name="title" required maxlength="200" placeholder="Titre" class="${input} flex-1 min-w-[10rem]">
                <input name="details" maxlength="300" placeholder="Précisions (facultatif)" class="${input} flex-1 min-w-[10rem]">
                <button type="submit" class="${btn} text-indigo-200 bg-indigo-500/20 border-indigo-500/30 hover:bg-indigo-500/30">Proposer</button>
               </form>
               ${hasRole('editor') ? '' : '<p class="text-3xs text-slate-500">Votre proposition apparaîtra pour tous après validation par un admin.</p>'}`
            : `<button type="button" data-community-login class="${btn} text-indigo-200 bg-indigo-500/20 border-indigo-500/30 hover:bg-indigo-500/30">Se connecter avec Discord pour proposer et voter</button>`;
        return `<div class="grid gap-3 lg:grid-cols-3">${columns}</div>${form}`;
    }

    function draw() {
        const unscheduledCount = (getUnscheduled() || []).length;
        container.innerHTML = `<div class="space-y-4 pb-6">
            ${section('community-unscheduled', `📌 À planifier <span class="text-slate-500">(${unscheduledCount})</span>`, 'Annoncé dans le tableur, date pas encore calée.', unscheduledHtml())}
            ${section('community-cine', '🍿 Ciné-choix', 'Les votes du mercredi, semaine par semaine (le film retenu est coché).', cineHtml())}
            ${section('community-ideas', '💡 Boîte à idées', 'Films, jeux et séries proposés pour les prochaines soirées.', ideasHtml())}
        </div>`;
    }

    const toastError = (err) => showToast(err.message || 'Erreur', {});

    container.addEventListener('click', async (e) => {
        const t = e.target;
        const search = t.closest('[data-community-search]');
        if (search) { onSearch?.(search.dataset.communitySearch); return; }
        if (t.closest('[data-community-login]')) { startDiscordLogin(); return; }
        const year = t.closest('[data-cine-year]');
        if (year) { state.cineYear = Number(year.dataset.cineYear); draw(); return; }
        const edit = t.closest('[data-cine-edit]');
        if (edit) {
            state.editWeek = state.cine.find(w => w.date === edit.dataset.cineEdit) || null;
            draw();
            container.querySelector('[data-cine-form]')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
            return;
        }
        if (t.closest('[data-cine-cancel]')) { state.editWeek = null; draw(); return; }
        const delWeek = t.closest('[data-cine-delete]');
        if (delWeek) {
            if (!window.confirm(`Supprimer la semaine du ${frDate(delWeek.dataset.cineDelete)} ?`)) return;
            try { await api(`/api/v1/admin/cine/${delWeek.dataset.cineDelete}`, { method: 'DELETE' }); await load(); } catch (err) { toastError(err); }
            return;
        }
        const vote = t.closest('[data-idea-vote]');
        if (vote) {
            vote.disabled = true;
            try { await api(`/api/v1/ideas/${vote.dataset.ideaVote}/vote`, { method: 'POST' }); await load(); } catch (err) { toastError(err); vote.disabled = false; }
            return;
        }
        const delIdea = t.closest('[data-idea-delete]');
        if (delIdea) {
            if (!window.confirm('Supprimer cette idée (et ses votes) ?')) return;
            try { await api(`/api/v1/admin/ideas/${delIdea.dataset.ideaDelete}`, { method: 'DELETE' }); await load(); } catch (err) { toastError(err); }
        }
    });

    container.addEventListener('change', async (e) => {
        const sel = e.target.closest('[data-idea-status]');
        if (!sel) return;
        try { await api(`/api/v1/admin/ideas/${sel.dataset.ideaStatus}`, { method: 'PUT', json: { status: sel.value } }); await load(); } catch (err) { toastError(err); }
    });

    container.addEventListener('submit', async (e) => {
        const form = e.target;
        e.preventDefault();
        const data = Object.fromEntries(new FormData(form));
        const submit = form.querySelector('[type="submit"]');
        submit.disabled = true;
        try {
            if (form.matches('[data-cine-form]')) {
                const items = String(data.items || '').split('\n').map(s => s.trim()).filter(Boolean);
                await api(`/api/v1/editor/cine/${data.date}`, { method: 'PUT', json: { kind: data.kind || undefined, items } });
                state.editWeek = null;
                state.cineYear = Number(String(data.date).slice(0, 4));
                showToast('Semaine enregistrée');
            } else if (form.matches('[data-idea-form]')) {
                const res = await api('/api/v1/ideas', { method: 'POST', json: { category: data.category, title: data.title, details: data.details } });
                showToast(res.status === 'pending' ? 'Merci ! Idée envoyée pour validation' : 'Idée ajoutée');
            }
            await load();
        } catch (err) {
            toastError(err);
            submit.disabled = false;
        }
    });

    window.addEventListener('community:changed', () => { if (state.loaded) load(); });
    let firstAuth = true;
    onAuthChange(() => {
        if (firstAuth) { firstAuth = false; return; }
        if (state.loaded) load();
    });

    return {
        render() {
            draw();
            if (!state.loaded) load();
        }
    };
}
