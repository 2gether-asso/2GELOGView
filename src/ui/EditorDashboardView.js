// Tableau de bord de la rédaction (V3.3) - premier onglet de l'Espace Admin pour les rédacteurs de
// la prog et les admins : la semaine en un coup d'œil, charge des animateurs, checklists
// incomplètes, brouillons et publications programmées, demandes à valider (validation par un
// admin), anomalies du planning, posts Discord et dernière activité.
import { EventGenerator } from '../services/EventGenerator.js';
import { eventHost } from '../services/ProgRenderer.js';
import { api, ApiError } from '../services/ApiClient.js';
import { hasRole } from '../services/DiscordAuth.js';
import { escapeHtml } from '../utils/Html.js';
import { showToast } from './Toast.js';
import { Icons } from './Icons.js';

const COL = {
    name: "Nom de l'event", type: "Type d'event", start_raw: 'Date de début', end_raw: 'Date de fin',
    duration_raw: 'Durée Réelle', tags: 'Tags', notes: 'Notes'
};
const ACTIONS = {
    'row.create': 'a créé', 'row.update': 'a modifié', 'row.delete': 'a mis à la corbeille', 'row.undelete': 'a restauré',
    'row.purge': 'a supprimé définitivement', 'row.bulk': 'a fait une action groupée', 'row.copy-week': 'a copié une semaine',
    'row.restore-version': 'est revenu à une version de', 'prog.post': 'a posté le programme', 'prog.schedule': 'a programmé un post',
    'prog.update': 'a mis à jour un post', 'prog.delete': 'a supprimé un post', 'review.submit': 'a proposé une modification',
    'review.approve': 'a validé une modification', 'review.reject': 'a refusé une modification'
};
const REVIEW_LABEL = { create: 'Création', update: 'Modification', delete: 'Suppression' };
const DAY_NAMES = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];

const card = (title, body, extra = '') => `<section class="glass-panel rounded-2xl p-4 space-y-2 min-w-0"><div class="flex items-center justify-between gap-2"><h3 class="text-xs font-black text-white uppercase tracking-wide">${title}</h3>${extra}</div>${body}</section>`;
const empty = (text) => `<div class="text-xs text-slate-500 italic">${text}</div>`;
const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtWhen = (iso) => new Date(iso).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const btn = 'inline-flex items-center justify-center gap-1 text-3xs font-bold px-2 py-1 rounded-md transition-all disabled:opacity-50';

function occurrences(row) {
    try {
        return EventGenerator.generate(Object.fromEntries(Object.entries(COL).map(([k, h]) => [h, row[k] || ''])))
            .map(e => ({ ...e, row }));
    } catch { return []; }
}

/**
 * @param {HTMLElement} root
 * @param {{ getAnomalies: () => Array, openTab: (id: string) => void, onPlanningChanged: () => void }} options
 */
export function mountEditorDashboard(root, { getAnomalies, openTab, onPlanningChanged }) {
    async function draw() {
        root.innerHTML = '<div class="text-xs text-slate-500">Chargement du tableau de bord…</div>';
        const [rowsR, reviewsR, activityR, settingsR, postsR, peopleR] = await Promise.allSettled([
            api('/api/v1/editor/rows'), api('/api/v1/editor/reviews'), api('/api/v1/editor/activity'),
            api('/api/v1/editor/settings'), api('/api/v1/editor/prog/posts'), api('/api/v1/editor/people')
        ]);
        if (rowsR.status === 'rejected') {
            root.innerHTML = `<div class="text-xs text-rose-300">Impossible de charger le tableau de bord : ${escapeHtml(rowsR.reason?.message || '')}</div>`;
            return;
        }
        const rows = rowsR.value;
        const reviews = reviewsR.value || [];
        const activity = activityR.value || [];
        const settings = settingsR.value || {};
        const posts = postsR.value || [];
        const people = peopleR.value || [];
        const personName = (id) => people.find(p => p.id === id)?.name || id;
        const isAdmin = hasRole('admin');

        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
        const in7 = new Date(today.getTime() + 8 * 86400000);
        const in28 = new Date(today.getTime() + 28 * 86400000);
        const published = rows.filter(r => r.status !== 'draft');
        const allOcc = published.flatMap(occurrences).filter(e => !e.isPlanned);
        const active = allOcc.filter(e => !e.isCanceled);

        // Semaine en cours
        const week = Array.from({ length: 7 }, (_, i) => {
            const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
            const iso = isoDay(d);
            return { d, iso, items: allOcc.filter(e => e.start.slice(0, 10) === iso).sort((a, b) => a.start.localeCompare(b.start)) };
        });
        const weekHtml = `<div class="grid grid-cols-7 gap-1">${week.map(({ d, iso, items }, i) => `
            <div class="rounded-lg p-1.5 min-h-[70px] ${iso === isoDay(today) ? 'bg-indigo-500/10 border border-indigo-500/40' : 'bg-black/20 border border-white/5'}">
                <div class="text-3xs font-bold text-slate-500 uppercase">${DAY_NAMES[i]} ${d.getDate()}</div>
                ${items.length === 0 ? '<div class="text-3xs text-slate-600 mt-1">—</div>' : items.map(e => `
                    <div class="text-3xs leading-tight mt-1 truncate ${e.isCanceled ? 'line-through text-slate-500' : 'text-slate-300'}" title="${escapeHtml(e.title)}">
                        <span class="inline-block w-1.5 h-1.5 rounded-full mr-0.5 align-middle" style="background:${escapeHtml(e.col || '#6366f1')}"></span>${escapeHtml(e.heure ? e.heure.replace(':', 'h') : '')} ${escapeHtml(e.title)}
                    </div>`).join('')}
            </div>`).join('')}</div>
            <div class="text-3xs text-slate-500">${week.reduce((n, d) => n + d.items.filter(e => !e.isCanceled).length, 0)} session(s) cette semaine · ${week.reduce((n, d) => n + d.items.filter(e => e.isCanceled).length, 0)} annulée(s)/reportée(s)</div>`;

        // Charge des animateurs (4 semaines)
        const hostCount = new Map();
        active.filter(e => new Date(e.start) >= today && new Date(e.start) < in28).forEach(e => {
            const host = eventHost(e) || '(sans animateur)';
            hostCount.set(host, (hostCount.get(host) || 0) + 1);
        });
        const hosts = [...hostCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
        const maxHost = hosts[0]?.[1] || 1;
        const hostsHtml = hosts.length === 0 ? empty('Aucune session dans les 4 prochaines semaines.') : hosts.map(([name, n]) => `
            <div class="flex items-center gap-2 text-xs">
                <span class="w-28 truncate text-slate-300" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
                <span class="flex-1 h-2 rounded-full bg-white/5 overflow-hidden"><span class="block h-full rounded-full ${n >= 6 ? 'bg-amber-400' : 'bg-indigo-400'}" style="width:${Math.round((n / maxHost) * 100)}%"></span></span>
                <span class="w-6 text-right text-slate-400 font-bold">${n}</span>
            </div>`).join('');

        // Checklists incomplètes (7 prochains jours) + sessions sans responsable
        const soonRows = new Map();
        active.filter(e => new Date(e.start) >= now && new Date(e.start) < in7).forEach(e => { if (!soonRows.has(e.row.id)) soonRows.set(e.row.id, e); });
        const incomplete = [...soonRows.values()].filter(e => (e.row.checklist || []).some(i => !i.done));
        const noOwner = [...soonRows.values()].filter(e => !e.row.ownerId);
        const checklistHtml = (incomplete.length === 0 ? empty('Toutes les checklists de la semaine sont complètes 🎉') : incomplete.map(e => {
            const list = e.row.checklist;
            const todo = list.filter(i => !i.done).map(i => i.label);
            return `<button data-db-open="events" class="w-full text-left bg-white/5 hover:bg-white/10 rounded-lg px-2.5 py-1.5">
                <span class="block text-xs font-bold text-slate-200 truncate">${escapeHtml(e.title)} <span class="text-3xs font-medium text-slate-500">· ${escapeHtml(fmtWhen(e.start))}</span></span>
                <span class="block text-3xs text-amber-300 truncate">${list.length - todo.length}/${list.length} · reste : ${escapeHtml(todo.join(', '))}</span>
                ${e.row.ownerId ? `<span class="block text-3xs text-slate-500">🎙️ ${escapeHtml(personName(e.row.ownerId))}</span>` : ''}
            </button>`;
        }).join('')) + (noOwner.length ? `<div class="text-3xs text-slate-500 pt-1">Sans responsable cette semaine : ${noOwner.slice(0, 6).map(e => escapeHtml(e.title)).join(', ')}${noOwner.length > 6 ? '…' : ''}</div>` : '');

        // Brouillons & publications programmées
        const drafts = rows.filter(r => r.status === 'draft').sort((a, b) => String(a.publishAt || '9').localeCompare(String(b.publishAt || '9')));
        const draftsHtml = drafts.length === 0 ? empty('Aucun brouillon.') : drafts.slice(0, 8).map(r => `
            <div class="flex items-center gap-2 text-xs"><span class="flex-1 truncate text-slate-300">${escapeHtml(r.name)}</span>
            <span class="text-3xs ${r.publishAt ? 'text-sky-300' : 'text-slate-500'}">${r.publishAt ? `publication ${escapeHtml(fmtWhen(r.publishAt))}` : 'brouillon'}</span></div>`).join('')
            + (drafts.length > 8 ? `<div class="text-3xs text-slate-500">… et ${drafts.length - 8} autre(s)</div>` : '');

        // Demandes à valider
        const reviewsHtml = reviews.length === 0 ? empty(settings.requireReview ? 'Aucune demande en attente.' : 'Validation des modifications désactivée (Membres & rôles).') : reviews.map(p => `
            <div class="bg-white/5 rounded-lg px-2.5 py-2 space-y-1">
                <div class="text-xs text-slate-200"><b>${escapeHtml(REVIEW_LABEL[p.action] || p.action)}</b> · ${escapeHtml(p.payload?.name || p.currentName || `#${p.rowId}`)}</div>
                <div class="text-3xs text-slate-500">par ${escapeHtml(p.who || '?')} · ${escapeHtml(fmtWhen(p.createdAt))}${p.payload?.start_raw ? ` · ${escapeHtml(p.payload.start_raw)}` : ''}</div>
                ${p.payload?.tags ? `<pre class="text-3xs text-slate-400 bg-black/30 rounded p-1.5 whitespace-pre-wrap max-h-20 overflow-y-auto">${escapeHtml(p.payload.tags)}</pre>` : ''}
                ${isAdmin ? `<div class="flex gap-1.5">
                    <button data-db-review="${p.id}" data-decision="approve" class="${btn} text-emerald-200 bg-emerald-500/15 hover:bg-emerald-500/25">Valider</button>
                    <button data-db-review="${p.id}" data-decision="reject" class="${btn} text-rose-200 bg-rose-500/15 hover:bg-rose-500/25">Refuser</button>
                </div>` : '<div class="text-3xs text-slate-500">En attente de validation par un admin.</div>'}
            </div>`).join('');

        // Anomalies
        const anomalies = getAnomalies?.() || [];
        const errors = anomalies.filter(a => a.severity === 'error').length;
        const anomaliesHtml = anomalies.length === 0 ? empty('Aucune anomalie détectée dans le planning.') : `
            <div class="text-xs text-slate-300">${anomalies.length} anomalie(s)${errors ? `, dont <b class="text-rose-300">${errors} erreur(s)</b>` : ''}.</div>
            ${anomalies.slice(0, 4).map(a => `<div class="text-3xs ${a.severity === 'error' ? 'text-rose-300' : 'text-amber-300'} truncate">• ${escapeHtml(a.message)}</div>`).join('')}
            <button data-db-open="stats" class="text-3xs font-semibold text-indigo-300 hover:text-indigo-200">Tout voir →</button>`;

        // Posts Discord & synchro
        const scheduled = posts.filter(p => p.status === 'scheduled');
        const lastPosted = posts.find(p => p.status === 'posted');
        const failed = posts.filter(p => p.status === 'failed').slice(0, 3);
        const de = settings.discordEvents;
        const discordHtml = `
            <div class="text-xs text-slate-300">${lastPosted ? `Dernier programme posté ${escapeHtml(fmtWhen(lastPosted.postedAt))} (${escapeHtml(lastPosted.targetLabel)})${lastPosted.autoUpdate ? ' · mise à jour auto' : ''}` : 'Aucun programme posté.'}</div>
            ${scheduled.map(p => `<div class="text-3xs text-sky-300">⏰ Envoi programmé ${escapeHtml(fmtWhen(p.scheduledAt))} · ${escapeHtml(p.targetLabel)}</div>`).join('')}
            ${failed.map(p => `<div class="text-3xs text-rose-300 truncate" title="${escapeHtml(p.error || '')}">⚠️ Échec ${escapeHtml(fmtWhen(p.createdAt))} : ${escapeHtml(p.error || '')}</div>`).join('')}
            <div class="text-3xs text-slate-500">Événements Discord : ${de?.configured ? (de.enabled ? `${de.synced} synchronisé(s)${de.lastRun ? ` · ${escapeHtml(fmtWhen(de.lastRun.at))}` : ''}` : 'désactivés') : 'bot non configuré'} · Annonces : ${settings.announceConfigured ? 'actives' : 'non configurées'}</div>
            <button data-db-open="prog" class="text-3xs font-semibold text-indigo-300 hover:text-indigo-200">Prog Builder →</button>`;

        // Activité
        const activityHtml = activity.length === 0 ? empty('Rien pour l’instant.') : `<div class="space-y-1 max-h-64 overflow-y-auto custom-scroll">${activity.map(a => `
            <div class="text-3xs text-slate-400"><span class="text-slate-500">${escapeHtml(new Date(a.at).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</span>
            <b class="text-slate-200">${escapeHtml(a.who || a.discord_id || '?')}</b> ${escapeHtml(ACTIONS[a.action] || a.action)}${a.name ? ` « ${escapeHtml(a.name)} »` : ''}</div>`).join('')}</div>`;

        root.innerHTML = `
            <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div class="lg:col-span-2">${card('Cette semaine', weekHtml, '<button data-db-open="events" class="text-3xs font-semibold text-indigo-300 hover:text-indigo-200">Éditeur →</button>')}</div>
                ${card(`À valider${reviews.length ? ` <span class="ml-1 text-amber-300">(${reviews.length})</span>` : ''}`, reviewsHtml)}
                ${card('Checklists à finir (7 jours)', checklistHtml)}
                ${card('Charge des animateurs (4 semaines)', hostsHtml)}
                ${card('Brouillons & publications', draftsHtml)}
                ${card('Discord', discordHtml)}
                ${card('Anomalies du planning', anomaliesHtml)}
                ${card('Activité récente', activityHtml, '<button data-db-reload class="text-3xs font-semibold text-slate-500 hover:text-slate-300">Actualiser</button>')}
            </div>`;
    }

    root.addEventListener('click', async (e) => {
        const open = e.target.closest('[data-db-open]');
        if (open) { openTab?.(open.dataset.dbOpen); return; }
        if (e.target.closest('[data-db-reload]')) { draw(); return; }
        const review = e.target.closest('[data-db-review]');
        if (review) {
            const decision = review.dataset.decision;
            let note = '';
            if (decision === 'reject') {
                note = window.prompt('Refuser cette modification ? Motif (facultatif) :', '');
                if (note === null) return;
            }
            review.disabled = true;
            try {
                await api(`/api/v1/admin/reviews/${review.dataset.dbReview}/${decision}`, { method: 'POST', json: { note } });
                showToast(decision === 'approve' ? 'Modification validée et appliquée' : 'Modification refusée', { icon: Icons.checkCircle('w-3.5 h-3.5 shrink-0 text-emerald-300') });
                if (decision === 'approve') onPlanningChanged?.();
                draw();
            } catch (err) {
                showToast(escapeHtml(err instanceof ApiError ? err.message : 'Erreur inattendue.'), { icon: Icons.alertTriangle('w-3.5 h-3.5 shrink-0 text-rose-300'), duration: 5000 });
                review.disabled = false;
            }
        }
    });

    draw();
    return { refresh: draw };
}
