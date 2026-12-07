// Onglets d'administration (V3.2, réservés aux admins) : sondages, anniversaires, membres & rôles
// (dont "Rédacteur de la prog"), imports depuis les anciens Google Sheets et journal des actions.
// Toutes les vérifications de droits sont faites par l'API ; ces vues ne font qu'afficher.
import { CONFIG } from '../config.js';
import { api, ApiError } from '../services/ApiClient.js';
import { ROLE_LABELS, getCurrentUser } from '../services/DiscordAuth.js';
import { escapeHtml } from '../utils/Html.js';
import { showToast } from './Toast.js';
import { Icons } from './Icons.js';

const input = 'bg-black/40 border border-white/10 rounded-lg px-3 py-2 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-indigo-500';
const btn = 'inline-flex items-center justify-center gap-1.5 text-xs font-bold px-3 py-2 rounded-lg transition-all disabled:opacity-50';
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

function fail(err) {
    showToast(escapeHtml(err instanceof ApiError ? err.message : 'Erreur inattendue.'), { icon: Icons.alertTriangle('w-3.5 h-3.5 shrink-0 text-rose-300'), duration: 5000 });
}

function panel(title, body) {
    return `<div class="glass-panel rounded-2xl p-5 space-y-3"><h3 class="text-sm font-black text-white">${title}</h3>${body}</div>`;
}

// --------------------------------------------------------------------------------- Sondages
export function mountPollsAdmin(root, { onChanged } = {}) {
    async function draw() {
        let polls = [];
        try { polls = await api('/api/v1/admin/polls'); } catch (err) { fail(err); }
        root.innerHTML = `
            <div class="space-y-4">
                ${panel('Nouveau sondage', `
                    <form data-poll-form class="space-y-2">
                        <input name="question" required maxlength="300" placeholder="Question (ex : Quel film vendredi ?)" class="${input} w-full">
                        <textarea name="options" rows="4" required placeholder="Une option par ligne (2 à 12)" class="${input} w-full resize-y"></textarea>
                        <label class="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" name="open" checked class="accent-indigo-500"> Ouvrir tout de suite (ferme le sondage en cours)</label>
                        <button class="${btn} text-white bg-indigo-600 hover:bg-indigo-500">Créer le sondage</button>
                    </form>
                    <p class="text-3xs text-slate-500">Le vote se fait avec son compte Discord : une voix par membre, modifiable.</p>
                `)}
                ${panel('Sondages', polls.length === 0 ? '<div class="text-xs text-slate-500 italic">Aucun sondage.</div>' : polls.map(p => `
                    <div class="bg-white/5 rounded-xl p-3 space-y-2">
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="text-xs font-bold text-slate-100 flex-1 min-w-0">${escapeHtml(p.question)}</span>
                            <span class="text-3xs font-bold px-2 py-0.5 rounded-full ${p.status === 'open' ? 'bg-emerald-500/20 text-emerald-300' : p.status === 'draft' ? 'bg-sky-500/20 text-sky-300' : 'bg-white/10 text-slate-400'}">${p.status === 'open' ? 'En cours' : p.status === 'draft' ? 'Brouillon' : 'Clos'}</span>
                        </div>
                        <div class="text-3xs text-slate-400">${p.options.map(o => `${escapeHtml(o.label)} : <b class="text-slate-200">${o.count}</b>`).join(' · ')} — ${p.total} vote(s)</div>
                        <div class="flex gap-1.5">
                            ${p.status !== 'open' ? `<button data-poll-status="open" data-id="${p.id}" class="${btn} !py-1 text-emerald-200 bg-emerald-500/15 hover:bg-emerald-500/25">Ouvrir</button>` : `<button data-poll-status="closed" data-id="${p.id}" class="${btn} !py-1 text-slate-200 bg-white/10 hover:bg-white/15">Clore</button>`}
                            <button data-poll-delete data-id="${p.id}" class="${btn} !py-1 text-slate-400 hover:text-rose-300 hover:bg-rose-500/10">Supprimer</button>
                        </div>
                    </div>
                `).join(''))}
            </div>
        `;
    }

    root.addEventListener('submit', async (e) => {
        if (!e.target.matches('[data-poll-form]')) return;
        e.preventDefault();
        const f = new FormData(e.target);
        try {
            await api('/api/v1/admin/polls', { method: 'POST', json: { question: f.get('question'), options: String(f.get('options')).split('\n'), open: f.get('open') === 'on' } });
            showToast('Sondage créé');
            onChanged?.();
            draw();
        } catch (err) { fail(err); }
    });
    root.addEventListener('click', async (e) => {
        const statusBtn = e.target.closest('[data-poll-status]');
        const delBtn = e.target.closest('[data-poll-delete]');
        try {
            if (statusBtn) {
                await api(`/api/v1/admin/polls/${statusBtn.dataset.id}`, { method: 'PUT', json: { status: statusBtn.dataset.pollStatus } });
            } else if (delBtn) {
                if (!window.confirm('Supprimer ce sondage et tous ses votes ?')) return;
                await api(`/api/v1/admin/polls/${delBtn.dataset.id}`, { method: 'DELETE' });
            } else return;
            onChanged?.();
            draw();
        } catch (err) { fail(err); }
    });
    draw();
    return { refresh: draw };
}

// --------------------------------------------------------------------------------- Anniversaires
function birthdayFields(b = {}) {
    return `
        <input name="name" required maxlength="80" placeholder="Nom affiché" value="${escapeHtml(b.name || '')}" class="${input} flex-1 min-w-[140px]">
        <input name="day" type="number" min="1" max="31" required placeholder="Jour" value="${b.day || ''}" class="${input} w-20">
        <select name="month" required class="${input}">${MONTHS.map((m, i) => `<option value="${i + 1}" ${b.month === i + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select>
        <input name="discordId" inputmode="numeric" placeholder="ID Discord (option.)" value="${escapeHtml(b.discordId || '')}" class="${input} w-44">
        <label class="flex items-center gap-1.5 text-xs text-slate-300"><input type="checkbox" name="visible" ${b.visible === false ? '' : 'checked'} class="accent-indigo-500"> Affiché</label>
    `;
}

export function mountBirthdaysAdmin(root, { onChanged } = {}) {
    async function draw() {
        let list = [];
        try { list = await api('/api/v1/admin/birthdays'); } catch (err) { fail(err); }
        root.innerHTML = `
            <div class="space-y-4">
                ${panel('Ajouter un anniversaire', `
                    <form data-bd-form class="flex flex-wrap items-center gap-2">${birthdayFields()}<button class="${btn} text-white bg-indigo-600 hover:bg-indigo-500">Ajouter</button></form>
                    <p class="text-3xs text-slate-500">Les membres connectés peuvent aussi saisir le leur eux-mêmes (menu du compte → Mon anniversaire). Lier un ID Discord leur permet de le modifier ensuite.</p>
                `)}
                ${panel(`Anniversaires (${list.length})`, list.length === 0 ? '<div class="text-xs text-slate-500 italic">Aucun anniversaire.</div>' : list.map(b => `
                    <form data-bd-row="${b.id}" class="flex flex-wrap items-center gap-2 bg-white/5 rounded-xl p-2">
                        ${birthdayFields(b)}
                        ${b.username ? `<span class="text-3xs text-slate-500">@${escapeHtml(b.username)}</span>` : ''}
                        <button class="${btn} !py-1 text-slate-200 bg-white/10 hover:bg-white/15">Enregistrer</button>
                        <button type="button" data-bd-delete="${b.id}" class="${btn} !py-1 text-slate-400 hover:text-rose-300 hover:bg-rose-500/10">${Icons.trash('w-3.5 h-3.5')}</button>
                    </form>
                `).join(''))}
            </div>
        `;
    }

    function payload(form) {
        const f = new FormData(form);
        return { name: f.get('name'), day: Number(f.get('day')), month: Number(f.get('month')), discordId: f.get('discordId') || null, visible: f.get('visible') === 'on' };
    }

    root.addEventListener('submit', async (e) => {
        const form = e.target;
        if (!form.matches('[data-bd-form], [data-bd-row]')) return;
        e.preventDefault();
        try {
            if (form.matches('[data-bd-form]')) await api('/api/v1/admin/birthdays', { method: 'POST', json: payload(form) });
            else await api(`/api/v1/admin/birthdays/${form.dataset.bdRow}`, { method: 'PUT', json: payload(form) });
            showToast('Anniversaire enregistré');
            onChanged?.();
            draw();
        } catch (err) { fail(err); }
    });
    root.addEventListener('click', async (e) => {
        const del = e.target.closest('[data-bd-delete]');
        if (!del || !window.confirm('Supprimer cet anniversaire ?')) return;
        try {
            await api(`/api/v1/admin/birthdays/${del.dataset.bdDelete}`, { method: 'DELETE' });
            onChanged?.();
            draw();
        } catch (err) { fail(err); }
    });
    draw();
    return { refresh: draw };
}

// --------------------------------------------------------------------------------- Membres & rôles
export function mountMembersAdmin(root, { onPlanningChanged, onSelfChanged } = {}) {
    async function draw() {
        let users = [];
        let audit = [];
        let settings = null;
        try { [users, audit] = await Promise.all([api('/api/v1/admin/users'), api('/api/v1/admin/audit')]); } catch (err) { fail(err); }
        try { settings = await api('/api/v1/editor/settings'); } catch { /* API ancienne */ }
        const me = getCurrentUser();
        const types = Object.keys(CONFIG.THEMES).filter(t => t !== 'default');
        const permsEditor = (u) => {
            if (u.role !== 'editor') return '';
            const p = u.permissions || {};
            const summary = [p.types?.length ? `${p.types.length} type(s)` : 'tous les types', p.ownOnly ? 'ses événements uniquement' : ''].filter(Boolean).join(' · ');
            return `
                <details class="w-full mt-1">
                    <summary class="text-3xs text-indigo-300 cursor-pointer hover:text-indigo-200">Permissions : ${escapeHtml(summary)}</summary>
                    <div data-perms-for="${escapeHtml(u.id)}" class="mt-2 space-y-2 bg-black/20 rounded-lg p-2.5">
                        <div class="text-3xs text-slate-500">Types d’événements autorisés (aucun coché = tous) :</div>
                        <div class="grid grid-cols-2 sm:grid-cols-3 gap-1">${types.map(t => `
                            <label class="flex items-center gap-1.5 text-3xs text-slate-300"><input type="checkbox" data-perm-type value="${escapeHtml(t)}" ${p.types?.includes(t) ? 'checked' : ''} class="accent-indigo-500">${escapeHtml(t)}</label>`).join('')}
                        </div>
                        <label class="flex items-center gap-1.5 text-3xs text-slate-300"><input type="checkbox" data-perm-own ${p.ownOnly ? 'checked' : ''} class="accent-indigo-500">Uniquement les événements dont il/elle est responsable (devient responsable de ce qu’il/elle crée)</label>
                        <button data-perms-save="${escapeHtml(u.id)}" class="${btn} !py-1 text-white bg-indigo-600 hover:bg-indigo-500">Enregistrer les permissions</button>
                    </div>
                </details>`;
        };
        const de = settings?.discordEvents;
        const settingsPanel = !settings ? '' : panel('Réglages de la rédaction', `
            <label class="flex items-start gap-2 text-xs text-slate-300"><input type="checkbox" data-setting="requireReview" ${settings.requireReview ? 'checked' : ''} class="accent-indigo-500 mt-0.5">
                <span><b>Validation des modifications</b> : les créations / modifications / suppressions des rédacteurs attendent l’accord d’un admin (onglet Tableau de bord).</span></label>
            <label class="block text-xs text-slate-300"><span class="block text-3xs text-slate-500 uppercase font-bold mb-1">Checklist type (une étape par ligne)</span>
                <textarea data-setting-checklist rows="3" class="${input} w-full resize-y">${escapeHtml((settings.checklistDefault || []).join('\n'))}</textarea></label>
            <button data-setting-checklist-save class="${btn} !py-1 text-slate-200 bg-white/10 hover:bg-white/15">Enregistrer la checklist type</button>
            <div class="border-t border-white/5 pt-3 space-y-2">
                <div class="text-xs font-bold text-slate-200">Événements Discord (onglet « Événements » du serveur)</div>
                ${de?.configured ? `
                    <label class="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" data-setting="discordEventsEnabled" ${de.enabled ? 'checked' : ''} class="accent-indigo-500">
                        Créer et tenir à jour les événements Discord des ${de.days} prochains jours</label>
                    <div class="flex items-center gap-2 flex-wrap">
                        <button data-discord-sync class="${btn} !py-1 text-slate-200 bg-white/10 hover:bg-white/15">Synchroniser maintenant</button>
                        <span class="text-3xs text-slate-500">${de.synced} événement(s) synchronisé(s)${de.lastRun ? ` · dernière synchro ${new Date(de.lastRun.at).toLocaleString('fr-FR')}${de.lastRun.errors ? ` · ⚠️ ${de.lastRun.errors} erreur(s)` : ''}` : ''}</span>
                    </div>
                    ${de.lastRun?.lastError ? `<p class="text-3xs text-rose-300 break-words">Dernière erreur : ${escapeHtml(de.lastRun.lastError)}</p>` : ''}` : '<p class="text-3xs text-slate-500">Bot non configuré sur le serveur (DISCORD_BOT_TOKEN et DISCORD_GUILD_ID, permissions « Créer des événements » et « Gérer les événements »).</p>'}
                <button data-discord-diagnose class="${btn} !py-1 text-slate-200 bg-white/10 hover:bg-white/15">Tester la configuration du bot</button>
                <div data-discord-diagnose-out class="space-y-1"></div>
                <p class="text-3xs text-slate-500">${settings.announceConfigured ? '📣 Annonces automatiques des changements : actives.' : '📣 Annonces automatiques : aucun webhook configuré (DISCORD_ANNOUNCE_WEBHOOK_URL).'}</p>
            </div>
        `);
        const roleSelect = (u) => `
            <select data-role-for="${escapeHtml(u.id)}" ${u.id === me?.id ? 'disabled title="Vous ne pouvez pas modifier votre propre rôle."' : ''} class="${input} !py-1">
                ${Object.entries(ROLE_LABELS).map(([value, text]) => `<option value="${value}" ${u.role === value ? 'selected' : ''}>${text}</option>`).join('')}
            </select>`;
        root.innerHTML = `
            <div class="space-y-4">
                ${settingsPanel}
                ${panel('Donner un rôle', `
                    <form data-role-form class="flex flex-wrap items-center gap-2">
                        <input name="id" required inputmode="numeric" placeholder="ID Discord du compte" class="${input} w-56">
                        <select name="role" class="${input}">${Object.entries(ROLE_LABELS).map(([v, t]) => `<option value="${v}" ${v === 'editor' ? 'selected' : ''}>${t}</option>`).join('')}</select>
                        <button class="${btn} text-white bg-indigo-600 hover:bg-indigo-500">Appliquer</button>
                    </form>
                    <p class="text-3xs text-slate-500 leading-relaxed">
                        <b>Rédacteur de la prog</b> : éditeur d’événements (créer, modifier, reporter, annuler) et Prog Builder.
                        <b>Admin</b> : tout, dont les rôles, sondages et anniversaires. Le compte n’a pas besoin de s’être déjà connecté ;
                        un membre non autorisé voit son ID dans le menu de son compte.
                    </p>
                `)}
                ${panel(`Comptes (${users.length})`, `<div class="space-y-1">${users.map(u => `
                    <div class="flex items-center gap-2 flex-wrap bg-white/5 rounded-lg px-2 py-1.5">
                        <span class="min-w-0 flex-1">
                            <span class="block text-xs font-bold text-slate-200 truncate">${escapeHtml(u.globalName || u.username)}</span>
                            <span class="block text-3xs text-slate-500">${escapeHtml(u.id)}${u.lastLoginAt ? ` · dernière connexion ${new Date(u.lastLoginAt).toLocaleDateString('fr-FR')}` : ' · jamais connecté'}</span>
                        </span>
                        ${roleSelect(u)}
                        ${permsEditor(u)}
                    </div>`).join('')}</div>`)}
                ${panel('Imports depuis les anciens Google Sheets', `
                    <div class="flex flex-wrap gap-2">
                        <button data-import="planning" class="${btn} text-amber-200 bg-amber-500/15 hover:bg-amber-500/25">Importer le planning</button>
                        <button data-import="birthdays" class="${btn} text-slate-200 bg-white/10 hover:bg-white/15">Importer les anniversaires</button>
                        <button data-import="cine" class="${btn} text-slate-200 bg-white/10 hover:bg-white/15">Importer les Ciné-choix</button>
                        <button data-import="ideas" class="${btn} text-slate-200 bg-white/10 hover:bg-white/15">Importer la Boîte à idées</button>
                    </div>
                    <p class="text-3xs text-slate-500">⚠️ Importer le planning <b>remplace tous les événements</b> de la base par le contenu actuel du Google Sheet. À faire une fois, au moment de la bascule.</p>
                    <p class="text-3xs text-slate-500">Ciné-choix : les semaines du tableur (onglets « S.Ciné Choix 2024 → 2027 ») remplacent celles de mêmes dates. Boîte à idées : seules les idées absentes sont ajoutées (statuts et votes conservés).</p>
                `)}
                ${panel('Journal des dernières actions', audit.length === 0 ? '<div class="text-xs text-slate-500 italic">Rien pour l’instant.</div>' : `
                    <div class="space-y-0.5 max-h-72 overflow-y-auto custom-scroll text-3xs">${audit.map(a => `
                        <div class="flex gap-2 text-slate-400"><span class="shrink-0 text-slate-500">${new Date(a.at).toLocaleString('fr-FR')}</span><span class="text-slate-300 font-bold">${escapeHtml(a.who || a.discord_id || '?')}</span><span>${escapeHtml(a.action)}${a.target ? ` #${escapeHtml(a.target)}` : ''}</span></div>`).join('')}
                    </div>`)}
            </div>
        `;
    }

    async function setRole(id, role) {
        try {
            await api(`/api/v1/admin/users/${encodeURIComponent(id)}`, { method: 'PUT', json: { role } });
            showToast(`Rôle « ${ROLE_LABELS[role]} » attribué`);
            onSelfChanged?.();
            draw();
        } catch (err) { fail(err); draw(); }
    }

    root.addEventListener('submit', (e) => {
        if (!e.target.matches('[data-role-form]')) return;
        e.preventDefault();
        const f = new FormData(e.target);
        setRole(String(f.get('id')).trim(), f.get('role'));
    });
    async function saveSettings(body, message) {
        try {
            await api('/api/v1/admin/settings', { method: 'PUT', json: body });
            showToast(message, { icon: Icons.checkCircle('w-3.5 h-3.5 shrink-0 text-emerald-300') });
            draw();
        } catch (err) { fail(err); draw(); }
    }

    root.addEventListener('change', (e) => {
        const sel = e.target.closest('[data-role-for]');
        if (sel) { setRole(sel.dataset.roleFor, sel.value); return; }
        const setting = e.target.closest('[data-setting]');
        if (setting) saveSettings({ [setting.dataset.setting]: setting.checked }, 'Réglage enregistré');
    });
    root.addEventListener('click', async (e) => {
        const permsBtn = e.target.closest('[data-perms-save]');
        if (permsBtn) {
            const box = root.querySelector(`[data-perms-for="${permsBtn.dataset.permsSave}"]`);
            const types = [...box.querySelectorAll('[data-perm-type]:checked')].map(c => c.value);
            const ownOnly = box.querySelector('[data-perm-own]').checked;
            try {
                await api(`/api/v1/admin/users/${encodeURIComponent(permsBtn.dataset.permsSave)}/permissions`, { method: 'PUT', json: { types, ownOnly } });
                showToast('Permissions enregistrées', { icon: Icons.checkCircle('w-3.5 h-3.5 shrink-0 text-emerald-300') });
                draw();
            } catch (err) { fail(err); }
            return;
        }
        if (e.target.closest('[data-setting-checklist-save]')) {
            const lines = root.querySelector('[data-setting-checklist]').value.split('\n').map(l => l.trim()).filter(Boolean);
            saveSettings({ checklistDefault: lines }, 'Checklist type enregistrée');
            return;
        }
        const diagBtn = e.target.closest('[data-discord-diagnose]');
        if (diagBtn) {
            diagBtn.disabled = true;
            const out = root.querySelector('[data-discord-diagnose-out]');
            out.innerHTML = '<p class="text-3xs text-slate-500">Test en cours…</p>';
            try {
                const d = await api('/api/v1/admin/discord-events/diagnose', { timeout: 60000 });
                out.innerHTML = d.steps.map(st => `<p class="text-3xs ${st.ok ? 'text-emerald-300' : 'text-rose-300'} break-words">${st.ok ? '✅' : '❌'} <b>${escapeHtml(st.label)}</b>${st.detail ? ` : ${escapeHtml(st.detail)}` : ''}</p>`).join('')
                    + (d.ok ? '<p class="text-3xs text-emerald-300">Tout est prêt : cochez l’option puis « Synchroniser maintenant ».</p>' : '');
            } catch (err) { out.innerHTML = ''; fail(err); }
            diagBtn.disabled = false;
            return;
        }
        const syncBtn = e.target.closest('[data-discord-sync]');
        if (syncBtn) {
            syncBtn.disabled = true;
            try {
                const r = await api('/api/v1/admin/discord-events/sync', { method: 'POST', json: {}, timeout: 60000 });
                if (r.skipped) showToast(`Synchro ignorée : ${escapeHtml(r.reason || 'option désactivée ou bot non configuré')}`);
                else if (r.errors) fail(new ApiError(500, `${r.errors} erreur(s) : ${r.lastError || 'voir les logs'}`));
                else showToast(`Discord : ${r.created} créé(s), ${r.updated} mis à jour, ${r.deleted} supprimé(s)${r.pending ? ' · la suite au prochain passage (10 min)' : ''}`);
                draw();
            } catch (err) { fail(err); syncBtn.disabled = false; }
            return;
        }
        const imp = e.target.closest('[data-import]');
        if (!imp) return;
        const isPlanning = imp.dataset.import === 'planning';
        if (isPlanning && !window.confirm('Remplacer TOUS les événements de la base par le contenu du Google Sheet ?')) return;
        imp.disabled = true;
        try {
            const res = await api(`/api/v1/admin/import/${imp.dataset.import}`, { method: 'POST', timeout: 60000 });
            showToast(res.added !== undefined ? `${res.added} idée(s) ajoutée(s) sur ${res.read} lue(s)` : `${res.imported} ligne(s) importée(s)`, { icon: Icons.checkCircle('w-3.5 h-3.5 shrink-0 text-emerald-300') });
            if (isPlanning) onPlanningChanged?.();
            if (!isPlanning && imp.dataset.import !== 'birthdays') window.dispatchEvent(new CustomEvent('community:changed'));
            draw();
        } catch (err) { fail(err); imp.disabled = false; }
    });
    draw();
    return { refresh: draw };
}
