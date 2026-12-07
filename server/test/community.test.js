// V3.4 : onglets « S.Ciné Choix AAAA », « Boîte à idées » et lignes « à planifier » du Google
// Sheet, testés sur des COPIES RÉELLES des onglets publiés (test/fixtures/sheet-*.csv).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import Papa from 'papaparse';
import { createMemoryDb, migrate } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/config.js';
import { CONFIG } from '../../src/config.js';
import { parseCineRows, withCineWinners, parseIdeaRows, titleKey } from '../../src/parsers/CommunitySheets.js';
import { EventGenerator } from '../../src/services/EventGenerator.js';
import { loadSheetRows } from './support/snapshot.js';

const fixture = (name) => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const cells = async (name) => Papa.parse(await fixture(name), { header: false }).data;

const GID_FILES = {
    [CONFIG.CINE_CHOICE_GIDS[2024]]: 'sheet-cine-2024.csv',
    [CONFIG.CINE_CHOICE_GIDS[2025]]: 'sheet-cine-2025.csv',
    [CONFIG.CINE_CHOICE_GIDS[2026]]: 'sheet-cine-2026.csv',
    [CONFIG.CINE_CHOICE_GIDS[2027]]: 'sheet-cine-2027.csv',
    [CONFIG.IDEAS_GID]: 'sheet-ideas.csv'
};
const sheetState = { down: false, ideasCsv: null };

async function fakeFetch(url) {
    const u = String(url);
    const gid = u.match(/gid=(\d+)/)?.[1];
    if (u.includes('output=csv') && GID_FILES[gid]) {
        if (sheetState.down) return new Response('error', { status: 500 });
        if (gid === String(CONFIG.IDEAS_GID) && sheetState.ideasCsv !== null) return new Response(sheetState.ideasCsv);
        return new Response(await fixture(GID_FILES[gid]));
    }
    return new Response('not found', { status: 404 });
}

let app;
let db;
const cookies = {};

before(async () => {
    db = await createMemoryDb();
    await migrate(db, { info() {} });
    const env = loadEnv({
        SITE_URL: 'https://planning.example.test', PUBLIC_URL: 'https://api.example.test', COOKIE_SECURE: 'false',
        DISCORD_CLIENT_ID: 'cid', DISCORD_CLIENT_SECRET: 'secret', ADMIN_DISCORD_IDS: '111'
    });
    app = await buildApp({ db, env, fetchImpl: fakeFetch, logger: false, cookieSecret: 'test-secret' });
    for (const [id, role] of [['111', 'admin'], ['222', 'editor'], ['333', 'member'], ['444', 'member']]) {
        await db.query('INSERT INTO users (discord_id, username, role) VALUES ($1, $1, $2)', [id, role]);
        cookies[role === 'member' && cookies.member ? 'member2' : role] = `sid=${await app.createSessionFor(id)}`;
    }
});

const as = (who, method, url, payload) => app.inject({ method, url, payload, headers: who ? { cookie: cookies[who] } : {} });

// ================================================================== parseurs (données réelles)
test('ciné-choix : lecture des 4 onglets réels (votes, films, notes, cases « / », semaines vides)', async () => {
    const byYear = {};
    for (const y of [2024, 2025, 2026, 2027]) byYear[y] = parseCineRows(await cells(`sheet-cine-${y}.csv`));
    assert.deepEqual(Object.fromEntries(Object.entries(byYear).map(([y, w]) => [y, w.length])), { 2024: 36, 2025: 51, 2026: 50, 2027: 0 });

    const all = Object.values(byYear).flat();
    const at = (d) => all.find(w => w.date === d);
    assert.deepEqual(at('2026-01-07'), { date: '2026-01-07', kind: 'vote', items: ['Insaisissables 1', 'Sherlock Holmes (RDJ)', 'Ça: Chapitre 1', 'Merv'] });
    assert.deepEqual(at('2026-01-14'), { date: '2026-01-14', kind: 'film', items: ['Merv'] });
    assert.equal(at('2026-02-18').kind, 'note');
    assert.equal(at('2025-01-01').items[0], 'TREVE HIVERNALE');
    assert.equal(at('2026-04-01').items[0], 'Ça: Chapitre 1', 'espace de tête supprimé');
    // Ligne de 2024 remplie sur les 7 colonnes, sans aucun « / » : reste un vote.
    assert.equal(at('2024-05-08').kind, 'vote');
    assert.equal(at('2024-05-08').items.length, 7);
    // Cellule multi-ligne du tableur : une seule ligne propre.
    assert.ok(at('2024-06-12').items.includes('Contre-soirée autre film (Chicken Run)'));
    // Semaines encore vides (trêve, 2027 à venir) : ignorées.
    assert.equal(at('2026-08-12'), undefined);
    assert.equal(at('2026-12-30'), undefined);
    // Dates lues JJ/MM (aucune inversion jour/mois) : toutes des mercredis, sauf le jeudi
    // 18/06/2026 réellement saisi dans le tableur.
    const notWednesday = all.filter(w => new Date(`${w.date}T12:00:00`).getDay() !== 3).map(w => w.date);
    assert.deepEqual(notWednesday, ['2026-06-18']);
});

test('ciné-choix : film retenu déduit de la semaine suivante, vote unanime, ordre chronologique', async () => {
    const weeks = withCineWinners([
        ...parseCineRows(await cells('sheet-cine-2026.csv')),
        ...parseCineRows(await cells('sheet-cine-2024.csv'))
    ]);
    assert.ok(weeks.every((w, i) => i === 0 || weeks[i - 1].date < w.date));
    const at = (d) => weeks.find(w => w.date === d);
    assert.equal(at('2026-01-07').winner, 'Merv');
    assert.equal(at('2026-02-25').winner, 'Bruce Tout Puissant');
    assert.equal(at('2026-09-09').winner, 'Cruella');
    assert.equal(at('2026-08-26').winner, null, 'Prada 2 ne faisait pas partie des propositions');
    assert.equal(at('2024-07-24').winner, 'Deadpool', 'Deadpool ×4');
    assert.deepEqual(at('2024-07-24').items, ['Deadpool']);
    assert.equal(at('2026-01-14').winner, null, 'pas de gagnant pour un film seul');
    // Note « Titre - Reporté... » acceptée comme suite d'un vote.
    const synthetic = withCineWinners([
        { date: '2025-01-01', kind: 'vote', items: ['Pitch Perfect 1', 'Autre'] },
        { date: '2025-01-08', kind: 'note', items: ['Pitch Perfect 1 - Décalé à plus tard'] }
    ]);
    assert.equal(synthetic[0].winner, 'Pitch Perfect 1');
    assert.equal(titleKey('  Ça:  Chapitre 1 '), titleKey('ca: chapitre 1'));
});

test('boîte à idées : colonnes Films / Jeux / Séries + détails et durée des séries', async () => {
    const ideas = parseIdeaRows(await cells('sheet-ideas.csv'));
    const count = (c) => ideas.filter(i => i.category === c).length;
    assert.deepEqual([count('film'), count('jeu'), count('serie')], [14, 8, 12]);
    assert.deepEqual(ideas.find(i => i.title === 'Infinity Train'), { category: 'serie', title: 'Infinity Train', details: '4 saisons, 40 épisodes', duration: '07:20' });
    assert.equal(ideas.find(i => i.title === 'Supernatural').duration, '230:18');
    assert.equal(ideas.find(i => i.title === 'Heroes').details, '');
    assert.ok(ideas.some(i => i.category === 'film' && i.title === 'Saga Moi, Moche et Méchant (+ Les Minions)'));
    assert.ok(!ideas.some(i => /^(films?|jeux|séries|proposition)/i.test(i.title)), 'pas d’en-tête importé comme idée');
    assert.deepEqual(parseIdeaRows([['rien'], ['du tout']]), []);
});

// ================================================================== « à planifier » (feature 3)
test('à planifier : les 5 lignes orange sans date du vrai tableur, sans toucher à generate()', async () => {
    const rows = await loadSheetRows();
    const list = rows.map(r => EventGenerator.unscheduled(r)).filter(Boolean);
    assert.deepEqual(list.map(u => u.title), ['The Beauty', 'Carrie (2026)', 'Dexter Resurrection S2', 'Rings Of Powers S3', 'Blade Runner 2099']);
    const rop = list.find(u => u.title === 'Rings Of Powers S3');
    assert.equal(rop.type, 'Hors Prog');
    assert.equal(rop.tmdb, 'https://www.themoviedb.org/tv/84773-the-lord-of-the-rings-the-rings-of-power');
    assert.deepEqual(rop.tags, ['lotr'], '#prevu retiré (implicite ici)');
    // Comportement historique inchangé : aucune occurrence générée pour ces lignes...
    for (const r of rows.filter(r => EventGenerator.unscheduled(r))) assert.deepEqual(EventGenerator.generate(r), []);
    // ...et aucune ligne qui génère des occurrences n'est « à planifier ».
    for (const r of rows) if (EventGenerator.generate(r).length > 0) assert.equal(EventGenerator.unscheduled(r), null, r["Nom de l'event"]);
    // Cas limites : date dans les notes (déjà « [PRÉVU] »), annulée, sans titre.
    const base = { "Nom de l'event": 'X', "Type d'event": 'Soirée Film', 'Date de début': '', 'Date de fin': '', 'Durée Réelle': '', Notes: '', Tags: '' };
    assert.ok(EventGenerator.unscheduled(base));
    assert.equal(EventGenerator.unscheduled({ ...base, Notes: 'Prévu le 12/03/2027' }), null);
    assert.equal(EventGenerator.unscheduled({ ...base, Notes: 'Annulé' }), null);
    assert.equal(EventGenerator.unscheduled({ ...base, "Nom de l'event": '  ' }), null);
    assert.equal(EventGenerator.unscheduled({ ...base, 'Date de début': '12/03/2027 20:30' }), null);
});

// ================================================================== API ciné-choix
test('API ciné-choix : import admin, lecture publique, ré-import idempotent, droits', async () => {
    assert.equal((await as('editor', 'POST', '/api/v1/admin/import/cine')).statusCode, 403);
    assert.equal((await as(null, 'POST', '/api/v1/admin/import/cine')).statusCode, 401);

    const res = await as('admin', 'POST', '/api/v1/admin/import/cine');
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), { imported: 137 });
    const weeks = (await as(null, 'GET', '/api/v1/cine')).json();
    assert.equal(weeks.length, 137);
    assert.equal(weeks[0].date, '2024-04-03');
    assert.equal(weeks.find(w => w.date === '2026-01-07').winner, 'Merv');

    // Correction manuelle d'une semaine puis ré-import : la valeur du tableur reprend la main,
    // sans doublon.
    assert.equal((await as('editor', 'PUT', '/api/v1/editor/cine/2026-01-14', { items: ['Autre film'] })).statusCode, 200);
    assert.equal((await as('admin', 'POST', '/api/v1/admin/import/cine')).json().imported, 137);
    const again = (await as(null, 'GET', '/api/v1/cine')).json();
    assert.equal(again.length, 137);
    assert.deepEqual(again.find(w => w.date === '2026-01-14').items, ['Merv']);
    const { rows: [{ n }] } = await db.query("SELECT COUNT(*)::int AS n FROM audit_log WHERE action = 'import.cine'");
    assert.equal(n, 2);

    // Tableur en panne : erreur claire, base intacte.
    sheetState.down = true;
    const down = await as('admin', 'POST', '/api/v1/admin/import/cine');
    sheetState.down = false;
    assert.equal(down.statusCode, 502);
    assert.match(down.json().error, /injoignable/);
    assert.equal((await as(null, 'GET', '/api/v1/cine')).json().length, 137);
});

test('API ciné-choix : saisie d’une semaine par un rédacteur, validation, suppression admin', async () => {
    const put = (who, date, body) => as(who, 'PUT', `/api/v1/editor/cine/${date}`, body);
    assert.equal((await put('member', '2027-01-06', { items: ['A', 'B'] })).statusCode, 403);
    assert.equal((await put('editor', '06-01-2027', { items: ['A'] })).statusCode, 400);
    assert.equal((await put('editor', '2027-01-06', { items: [] })).statusCode, 400);
    assert.equal((await put('editor', '2027-01-06', { items: ['  '] })).statusCode, 400);
    assert.equal((await put('editor', '2027-01-06', { kind: 'film', items: ['A', 'B'] })).statusCode, 400);
    assert.equal((await put('editor', '2027-01-06', { items: ['x'.repeat(201)] })).statusCode, 400);

    const ok = await put('editor', '2027-01-06', { items: ['Dune', 'Arrival', 'Dune'] });
    assert.equal(ok.statusCode, 200, ok.body);
    let week = ok.json().find(w => w.date === '2027-01-06');
    assert.equal(week.kind, 'vote', 'deviné : plusieurs films = vote');
    await put('editor', '2027-01-13', { items: ['Arrival'] });
    week = (await as(null, 'GET', '/api/v1/cine')).json().find(w => w.date === '2027-01-06');
    assert.equal(week.winner, 'Arrival');
    await put('editor', '2027-01-20', { kind: 'note', items: ['Pas de Diffusion'] });
    assert.equal((await as(null, 'GET', '/api/v1/cine')).json().find(w => w.date === '2027-01-20').kind, 'note');

    assert.equal((await as('editor', 'DELETE', '/api/v1/admin/cine/2027-01-20')).statusCode, 403);
    assert.equal((await as('admin', 'DELETE', '/api/v1/admin/cine/2027-01-20')).statusCode, 200);
    assert.equal((await as('admin', 'DELETE', '/api/v1/admin/cine/2027-01-20')).statusCode, 404);
});

// ================================================================== API boîte à idées
test('API boîte à idées : import, proposition membre en attente, votes, modération', async () => {
    const imp = await as('admin', 'POST', '/api/v1/admin/import/ideas');
    assert.equal(imp.statusCode, 200, imp.body);
    assert.deepEqual(imp.json(), { read: 34, added: 34 });
    let pub = (await as(null, 'GET', '/api/v1/ideas')).json();
    assert.equal(pub.length, 34);
    assert.ok(pub.every(i => i.status === 'open' && i.votes === 0 && !i.myVote));
    assert.ok(!('proposedBy' in pub[0]), 'qui a proposé : réservé aux admins');

    // Proposition d'un membre : en attente, visible par lui seul.
    assert.equal((await as(null, 'POST', '/api/v1/ideas', { category: 'film', title: 'Dune' })).statusCode, 401);
    assert.equal((await as('member', 'POST', '/api/v1/ideas', { category: 'livre', title: 'Dune' })).statusCode, 400);
    assert.equal((await as('member', 'POST', '/api/v1/ideas', { category: 'film', title: '   ' })).statusCode, 400);
    const prop = await as('member', 'POST', '/api/v1/ideas', { category: 'film', title: 'Dune', details: 'Les deux parties', status: 'open' });
    assert.equal(prop.statusCode, 201, prop.body);
    assert.equal(prop.json().status, 'pending', 'un membre ne peut pas se valider lui-même');
    const duneId = prop.json().id;
    assert.ok((await as('member', 'GET', '/api/v1/ideas')).json().find(i => i.id === duneId).mine);
    assert.ok(!(await as('member2', 'GET', '/api/v1/ideas')).json().some(i => i.id === duneId));
    assert.ok(!(await as(null, 'GET', '/api/v1/ideas')).json().some(i => i.id === duneId));
    // Doublon (casse/espaces ignorés), y compris avec une idée importée.
    assert.equal((await as('member2', 'POST', '/api/v1/ideas', { category: 'film', title: 'dune' })).statusCode, 409);
    assert.equal((await as('member2', 'POST', '/api/v1/ideas', { category: 'serie', title: 'BLUEY' })).statusCode, 409);
    // Même titre dans une autre catégorie : accepté.
    assert.equal((await as('member2', 'POST', '/api/v1/ideas', { category: 'jeu', title: 'Dune' })).statusCode, 201);
    // Un rédacteur propose directement.
    assert.equal((await as('editor', 'POST', '/api/v1/ideas', { category: 'jeu', title: 'Lethal Company' })).json().status, 'open');

    // Votes : bascule oui/non, un vote par membre, pas de vote sur une idée en attente.
    const bluey = pub.find(i => i.title === 'Bluey');
    assert.equal((await as(null, 'POST', `/api/v1/ideas/${bluey.id}/vote`)).statusCode, 401);
    assert.deepEqual((await as('member', 'POST', `/api/v1/ideas/${bluey.id}/vote`)).json(), { voted: true });
    assert.deepEqual((await as('member2', 'POST', `/api/v1/ideas/${bluey.id}/vote`)).json(), { voted: true });
    pub = (await as('member', 'GET', '/api/v1/ideas')).json();
    assert.equal(pub.find(i => i.id === bluey.id).votes, 2);
    assert.equal(pub.find(i => i.id === bluey.id).myVote, true);
    assert.equal(pub.filter(i => i.category === 'serie')[0].id, bluey.id, 'les plus votées en tête');
    assert.deepEqual((await as('member2', 'POST', `/api/v1/ideas/${bluey.id}/vote`)).json(), { voted: false });
    assert.equal((await as(null, 'GET', '/api/v1/ideas')).json().find(i => i.id === bluey.id).votes, 1);
    assert.equal((await as('member', 'POST', `/api/v1/ideas/${duneId}/vote`)).statusCode, 404);
    assert.equal((await as('member', 'POST', '/api/v1/ideas/99999/vote')).statusCode, 404);

    // Modération.
    assert.equal((await as('member', 'GET', '/api/v1/admin/ideas')).statusCode, 403);
    const all = (await as('admin', 'GET', '/api/v1/admin/ideas')).json();
    assert.equal(all.find(i => i.id === duneId).proposedBy, '333');
    assert.equal((await as('admin', 'PUT', `/api/v1/admin/ideas/${duneId}`, { status: 'bidon' })).statusCode, 400);
    assert.equal((await as('admin', 'PUT', `/api/v1/admin/ideas/${duneId}`, {})).statusCode, 400);
    assert.equal((await as('admin', 'PUT', `/api/v1/admin/ideas/${duneId}`, { status: 'open' })).statusCode, 200);
    assert.ok((await as(null, 'GET', '/api/v1/ideas')).json().some(i => i.id === duneId));
    assert.equal((await as('admin', 'PUT', `/api/v1/admin/ideas/${duneId}`, { title: 'Chucky' })).statusCode, 409, 'renommage en doublon');
    assert.equal((await as('admin', 'PUT', '/api/v1/admin/ideas/99999', { status: 'done' })).statusCode, 404);
    // Idée réalisée : reste visible, n'accepte plus de votes.
    await as('admin', 'PUT', `/api/v1/admin/ideas/${bluey.id}`, { status: 'done' });
    assert.equal((await as(null, 'GET', '/api/v1/ideas')).json().find(i => i.id === bluey.id).status, 'done');
    assert.equal((await as('member', 'POST', `/api/v1/ideas/${bluey.id}/vote`)).statusCode, 404);
    // Écartée : masquée du public, et ne peut pas être reproposée.
    const chucky = pub.find(i => i.title === 'Chucky');
    await as('admin', 'PUT', `/api/v1/admin/ideas/${chucky.id}`, { status: 'rejected' });
    assert.ok(!(await as(null, 'GET', '/api/v1/ideas')).json().some(i => i.id === chucky.id));
    const re = await as('member', 'POST', '/api/v1/ideas', { category: 'film', title: 'Chucky' });
    assert.equal(re.statusCode, 409);
    assert.match(re.json().error, /écartée/);

    // Ré-import : n'ajoute que les nouvelles lignes, ne ressuscite pas une idée écartée, ne
    // remet pas à zéro statuts et votes.
    const ideasCsv = await fixture('sheet-ideas.csv');
    const eol = ideasCsv.includes('\r\n') ? '\r\n' : '\n'; // même fin de ligne que l'export
    sheetState.ideasCsv = `${ideasCsv}${eol},Nouveau Film,,,,,,,`;
    const imp2 = (await as('admin', 'POST', '/api/v1/admin/import/ideas')).json();
    sheetState.ideasCsv = null;
    assert.deepEqual(imp2, { read: 35, added: 1 });
    const after = (await as('admin', 'GET', '/api/v1/admin/ideas')).json();
    assert.equal(after.find(i => i.id === chucky.id).status, 'rejected');
    assert.equal(after.find(i => i.id === bluey.id).status, 'done');
    assert.equal(after.find(i => i.id === bluey.id).votes, 1);

    // Suppression : votes supprimés avec.
    assert.equal((await as('admin', 'DELETE', `/api/v1/admin/ideas/${bluey.id}`)).statusCode, 200);
    assert.equal((await as('admin', 'DELETE', `/api/v1/admin/ideas/${bluey.id}`)).statusCode, 404);
    const { rows: [{ n }] } = await db.query('SELECT COUNT(*)::int AS n FROM idea_votes WHERE idea_id = $1', [bluey.id]);
    assert.equal(n, 0);

    // Onglet vide/inattendu : import refusé.
    sheetState.ideasCsv = 'a,b,c\n1,2,3';
    const bad = await as('admin', 'POST', '/api/v1/admin/import/ideas');
    sheetState.ideasCsv = null;
    assert.equal(bad.statusCode, 502);
});

// ================================================================== vue du site (DOM simulé, vraie API)
test('vue « Ciné & idées » : rendu, échappement HTML, vote et proposition branchés sur la vraie API', async () => {
    let cookie = cookies.member;
    globalThis.window = { addEventListener() {}, confirm: () => true, location: { href: 'https://planning.example.test/' } };
    // Pas de conteneur de toasts : showToast() ne fait rien (testé ailleurs que dans ce module).
    globalThis.document = { getElementById: () => null };
    globalThis.fetch = async (url, opts = {}) => {
        const u = new URL(url);
        const res = await app.inject({
            method: opts.method || 'GET', url: u.pathname + u.search, payload: opts.body,
            headers: { cookie, ...(opts.headers || {}) }
        });
        return new Response(res.body || null, { status: res.statusCode });
    };
    const { refreshCurrentUser } = await import('../../src/services/DiscordAuth.js');
    const { createCommunityView } = await import('../../src/ui/CommunityView.js');
    await refreshCurrentUser();

    const handlers = {};
    const container = { innerHTML: '', addEventListener: (type, fn) => { handlers[type] = fn; }, querySelector: () => null };
    const unscheduled = [{ title: 'Dexter Resurrection S2', type: 'Hors Prog', col: '#888888', tags: ['<b>x</b>'], tmdb: null, notes: '' }];
    const searches = [];
    const view = createCommunityView(container, { getUnscheduled: () => unscheduled, onSearch: (q) => searches.push(q) });
    view.render();
    const settle = async () => { for (let i = 0; i < 50 && container.innerHTML.includes('Chargement'); i++) await new Promise(r => setTimeout(r, 10)); };
    await settle();

    const html = () => container.innerHTML;
    assert.match(html(), /À planifier <span class="text-slate-500">\(1\)/);
    assert.ok(html().includes('#&lt;b&gt;x&lt;/b&gt;') && !html().includes('<b>x</b>'), 'tags échappés');
    assert.match(html(), /🍿 Ciné-choix/);
    assert.match(html(), /data-cine-year="2024"/);
    assert.match(html(), /✓ Arrival/, 'semaine saisie plus haut, film retenu coché');
    assert.match(html(), /Infinity Train/);
    assert.ok(!html().includes('data-cine-edit'), 'un membre ne modifie pas les semaines');
    assert.ok(!html().includes('data-idea-delete'), 'ni ne modère');

    const target = (attrs) => ({ closest: (sel) => { const k = sel.match(/^\[([\w-]+)/)?.[1]; return k && k in attrs ? { dataset: attrs[k], disabled: false } : null; } });
    // Recherche des séances liées : saison retirée.
    await handlers.click({ target: target({ 'data-community-search': { communitySearch: 'Dexter Resurrection' } }) });
    assert.deepEqual(searches, ['Dexter Resurrection']);
    // Vote depuis la vue.
    const ideas = (await app.inject({ method: 'GET', url: '/api/v1/ideas' })).json();
    const steven = ideas.find(i => i.title === 'Steven Universe');
    await handlers.click({ target: target({ 'data-idea-vote': { ideaVote: String(steven.id) } }) });
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/ideas' })).json().find(i => i.id === steven.id).votes, 1);
    assert.match(html(), /♥ 1/);
    // Proposition depuis le formulaire.
    globalThis.FormData = class { constructor() { return [['category', 'jeu'], ['title', 'Peak'], ['details', '']]; } };
    await handlers.submit({ target: { matches: (s) => s === '[data-idea-form]', querySelector: () => ({ disabled: false }) }, preventDefault() {} });
    const { rows: [peak] } = await db.query("SELECT status, proposed_by FROM ideas WHERE title = 'Peak'");
    assert.deepEqual(peak, { status: 'pending', proposed_by: '333' });

    // Admin : boutons de modération et d'édition présents.
    cookie = cookies.admin;
    await refreshCurrentUser();
    view.render();
    await new Promise(r => setTimeout(r, 200));
    assert.match(html(), /data-idea-delete=/);
    assert.match(html(), /data-cine-edit="2027-01-13"/);
    assert.match(html(), /En attente de validation/, 'l’admin voit les propositions en attente');
    delete globalThis.window; delete globalThis.document; delete globalThis.FormData;
});

// ================================================================== conventions du tableur (syntaxes documentées)
test('conventions « Ft. », « € récoltés », « au profit de », « Remplacé par » : toutes les syntaxes du guide', async () => {
    const { MetadataParser } = await import('../../src/parsers/MetadataParser.js');
    const { parseRaisedLine, parseReplacement, formatEuros } = await import('../../src/parsers/SheetConventions.js');
    const p = (t) => MetadataParser.parse(t);
    assert.deepEqual(p('Ft. Helldwin, Sky et Clem').participants, ['Helldwin', 'Sky', 'Clem']);
    assert.deepEqual(p('Ft: A & B + C; D').participants, ['A', 'B', 'C', 'D']);
    assert.deepEqual(p('@participants: X, Y').participants, ['X', 'Y']);
    assert.deepEqual(p('@avec: Z').participants, ['Z']);
    assert.equal(p('Ft. Helldwin, Sky et Clem').content, '', 'ligne consommée');
    const extra = p('Ft. Sky et Clem ont joué à Phogs');
    assert.deepEqual(extra.participants, ['Sky', 'Clem']);
    assert.equal(extra.content, 'Ft. Sky et Clem ont joué à Phogs', 'texte libre conservé');
    // « Ft » au milieu d'un mot ou d'une phrase n'est pas une liste de participants.
    assert.deepEqual(p('Le loft est prêt').participants, []);

    const cases = {
        '100 685 € récoltés': 100685, '32 891 874€ récoltés': 32891874, '50€ récolté': 50, '50 € récoltées': 50,
        '20 € collectés': 20, '2 000 € de récoltés': 2000, '1.250,50 € récoltés': 1250.5, '10.064.480 € récoltés': 10064480,
        '100\u00a0685\u00a0€ récoltés': 100685, '100\u202f685 € récoltés': 100685,
        '€ récoltés': null, '100 € récoltésxyz': null, '0 € récoltés': null, '100 € donnés': null
    };
    for (const [t, n] of Object.entries(cases)) assert.equal(parseRaisedLine(t), n, t);
    const multi = p('50 € récoltés\n20 € collectés\nAu profit de l’Association X');
    assert.equal(multi.raised, 70);
    assert.equal(multi.beneficiary, 'Association X');
    assert.equal(multi.content, '');
    assert.equal(formatEuros(100685), '100 685 €');

    assert.equal(parseReplacement('Remplacé par PEAK'), 'PEAK');
    assert.equal(parseReplacement('remplacé par 2 épisodes de Fringe'), '2 épisodes de Fringe');
    assert.equal(parseReplacement('Rien à voir'), null);
});
