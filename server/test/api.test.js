import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDb, migrate } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/config.js';
import { diffOccurrences } from '../src/services/announcements.js';
import { parseQuickAdd } from '../../src/services/QuickAddParser.js';
import { EventGenerator } from '../../src/services/EventGenerator.js';
import { addSkip, addMove, removeException } from '../../src/services/OccurrenceExceptions.js';

const SITE = 'https://planning.example.test';
const webhookCalls = [];
const botCalls = [];
let messageSeq = 0;

function pad(n) { return String(n).padStart(2, '0'); }
function frDate(d) { return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`; }
function frDateTime(d) { return `${frDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function isoDay(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function inDays(n, h = 21, m = 0) { const d = new Date(); d.setDate(d.getDate() + n); d.setHours(h, m, 0, 0); return d; }

const sheetCsv = [
    "Nom de l'event,Type d'event,Date de début,Date de fin,Durée Réelle,Tags,Notes,Colonne perso",
    'Interstellar,Soirée Film,10/01/2026 21:00,,02:49,@host:Sky,Super film,abc',
    'Vieux truc annulé,Soirée Jeux,11/01/2026 21:00,,,annulé,,'
].join('\n');

const birthdaysCsv = [
    'ANNIVERSAIRES,,,,,',
    'x,Nom,x,Date,x,Affiché sur le log',
    ',Alice,,18 janvier,,Oui',
    ',Bob,,3 mars,,Non'
].join('\n');

const PNG_1PX = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a1c50000000049454e44ae426082', 'hex');

async function fakeFetch(url, opts = {}) {
    const u = String(url);
    const method = opts.method || 'GET';
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    if (u.includes('discord.com/api/v10/oauth2/token')) return json({ access_token: 'tok' });
    if (u.includes('discord.com/api/v10/users/@me')) return json({ id: '111', username: 'helldwin', global_name: 'Helldwin', avatar: null });
    if (u.includes('discord.com/api/v10/guilds/')) {
        botCalls.push({ method, url: u, body: opts.body ? JSON.parse(opts.body) : null });
        if (method === 'POST') return json({ id: `ev-${botCalls.length}` });
        if (method === 'DELETE') return new Response(null, { status: 204 });
        return json({ id: 'x' });
    }
    if (u.startsWith('https://webhook.test/')) {
        const body = opts.body;
        webhookCalls.push({ url: u, method, payload: body ? JSON.parse(body.get('payload_json')) : null, hasFile: Boolean(body?.get('files[0]')) });
        if (method === 'DELETE') return new Response(null, { status: 204 });
        if (method === 'PATCH') return json({ id: u.split('/messages/')[1] });
        if (u.includes('wait=true')) return json({ id: `msg-${++messageSeq}` });
        return new Response(null, { status: 204 });
    }
    if (u.startsWith('https://image.tmdb.org/')) return new Response(PNG_1PX, { headers: { 'Content-Type': 'image/png' } });
    if (u.includes('output=csv') && u.includes('RiRmLQ')) return new Response(birthdaysCsv);
    if (u.includes('output=csv')) return new Response(sheetCsv);
    if (u.includes('/search/multi')) return json({ results: [{ id: 157336, media_type: 'movie', title: 'Interstellar', release_date: '2014-11-05', poster_path: '/p.jpg' }] });
    if (u.includes('/movie/157336')) {
        return json({
            id: 157336, title: 'Interstellar', release_date: '2014-11-05', backdrop_path: '/b.jpg', overview: 'Espace', vote_average: 8.46, runtime: 169,
            genres: [{ name: 'Science-Fiction' }], credits: { cast: [{ name: 'Matthew McConaughey', character: 'Cooper', profile_path: '/m.jpg' }] },
            videos: { results: [{ site: 'YouTube', type: 'Trailer', key: 'abc', iso_639_1: 'fr' }] },
            'watch/providers': { results: { FR: { flatrate: [{ provider_name: 'Netflix', logo_path: '/n.jpg' }] } } },
            release_dates: { results: [{ iso_3166_1: 'FR', release_dates: [{ certification: 'TP' }] }] }
        });
    }
    if (u.includes('/tv/1399/season/1')) return json({ episodes: [{ episode_number: 1, name: "L'hiver vient", still_path: '/s.jpg', runtime: 62 }, { episode_number: 2, name: 'La route royale', runtime: 56 }, { episode_number: 3, name: 'Lord Snow', runtime: 58 }] });
    if (u.includes('/tv/1399')) {
        return json({ id: 1399, name: 'Game of Thrones', first_air_date: '2011-04-17', backdrop_path: '/got.jpg', overview: 'Sept familles nobles…', vote_average: 8.4, episode_run_time: [60], number_of_seasons: 8, genres: [{ name: 'Drame' }] });
    }
    return new Response('not found', { status: 404 });
}

let app;
let db;
const cookies = {};

async function login(discordId, role) {
    await db.query(`INSERT INTO users (discord_id, username, role) VALUES ($1, $1, $2) ON CONFLICT (discord_id) DO UPDATE SET role = $2`, [discordId, role]);
    return `sid=${await app.createSessionFor(discordId)}`;
}
const as = (who, method, url, payload) => app.inject({ method, url, headers: { cookie: cookies[who] }, payload });
const createRow = async (who, payload) => (await as(who, 'POST', '/api/v1/editor/rows', payload)).json();

before(async () => {
    db = await createMemoryDb();
    await migrate(db, { info() {} });
    const env = loadEnv({
        SITE_URL: SITE, PUBLIC_URL: 'https://api.example.test', COOKIE_SECURE: 'false',
        DISCORD_CLIENT_ID: 'cid', DISCORD_CLIENT_SECRET: 'secret', ADMIN_DISCORD_IDS: '111',
        DISCORD_PROG_WEBHOOK_URL: 'https://webhook.test/prog', DISCORD_REMINDER_WEBHOOK_URL: 'https://webhook.test/reminders',
        DISCORD_STAFF_WEBHOOK_URL: 'https://webhook.test/staff', DISCORD_ANNOUNCE_WEBHOOK_URL: 'https://webhook.test/announce',
        DISCORD_EXTRA_PROG_WEBHOOKS: 'Partenaires|https://webhook.test/partners',
        DISCORD_BOT_TOKEN: 'bot', DISCORD_GUILD_ID: '999',
        PROG_AUTO_UPDATE_DELAY_SECONDS: '3600',
        TMDB_API_KEY: 'k'
    });
    app = await buildApp({ db, env, fetchImpl: fakeFetch, logger: false, cookieSecret: 'test-secret' });
    cookies.member = await login('222', 'member');
    cookies.editor = await login('333', 'editor');
    cookies.admin = await login('444', 'admin');
    cookies.restricted = await login('666', 'editor');
});

after(async () => {
    await app.close();
    await db.close();
});

const flush = () => new Promise(r => setTimeout(r, 30));

// ============================================================================ V3.2

test('healthz', async () => {
    const res = await app.inject('/healthz');
    assert.equal(res.statusCode, 200);
});

test('connexion Discord complète : state, échange de code, session, admin d\'amorçage', async () => {
    const start = await app.inject({ url: '/auth/discord?return=' + encodeURIComponent(SITE + '/?x=1') });
    assert.equal(start.statusCode, 302);
    assert.match(start.headers.location, /discord\.com\/oauth2\/authorize/);
    const state = new URL(start.headers.location).searchParams.get('state');
    const stateCookie = start.cookies.find(c => c.name === 'oauth_state');

    const cb = await app.inject({ url: `/auth/callback?code=abc&state=${state}`, cookies: { oauth_state: stateCookie.value } });
    assert.equal(cb.statusCode, 302);
    assert.equal(cb.headers.location, SITE + '/?x=1#login=ok');
    const sid = cb.cookies.find(c => c.name === 'sid');
    assert.ok(sid.httpOnly);

    const me = await app.inject({ url: '/api/v1/me', cookies: { sid: sid.value } });
    assert.equal(me.json().user.id, '111');
    assert.equal(me.json().user.role, 'admin');

    const bad = await app.inject({ url: `/auth/callback?code=abc&state=wrong`, cookies: { oauth_state: stateCookie.value } });
    assert.match(bad.headers.location, /#login=error/);
});

test('retour de connexion vers une origine non autorisée : renvoyé vers le site', async () => {
    const res = await app.inject({ url: '/auth/discord?return=' + encodeURIComponent('https://evil.test/') });
    const stateCookie = res.cookies.find(c => c.name === 'oauth_state');
    const state = new URL(res.headers.location).searchParams.get('state');
    const cb = await app.inject({ url: `/auth/callback?code=abc&state=${state}`, cookies: { oauth_state: stateCookie.value } });
    assert.ok(cb.headers.location.startsWith(SITE + '/'));
});

test('import du Google Sheet puis lecture au format tableur, CSV et occurrences', async () => {
    const denied = await as('editor', 'POST', '/api/v1/admin/import/planning');
    assert.equal(denied.statusCode, 403);

    const res = await as('admin', 'POST', '/api/v1/admin/import/planning');
    assert.equal(res.json().imported, 2);

    const rows = (await app.inject('/api/v1/rows')).json();
    assert.equal(rows[0]["Nom de l'event"], 'Interstellar');
    assert.equal(rows[0]['Colonne perso'], 'abc');

    const csv = (await app.inject('/api/v1/export.csv')).body;
    assert.match(csv, /^Nom de l'event,Type d'event/);

    const events = (await app.inject('/api/v1/events')).json();
    assert.equal(events.length, 2);
    assert.equal(events.find(e => e.title === 'Vieux truc annulé').isCanceled, true);
});

test('éditeur : rôles, validation, création, modification, conflit, corbeille', async () => {
    assert.equal((await as('member', 'POST', '/api/v1/editor/rows', { name: 'X' })).statusCode, 403);
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/editor/rows', payload: { name: 'X' } })).statusCode, 401);
    assert.equal((await as('editor', 'POST', '/api/v1/editor/rows', { name: 'X', start_raw: '2026-01-01' })).statusCode, 400);

    const created = await as('editor', 'POST', '/api/v1/editor/rows', { name: 'Soirée test', type: 'Soirée Jeux', start_raw: '20/01/2026 21:00', tags: '#test' });
    assert.equal(created.statusCode, 201);
    const row = created.json();

    const updated = await as('editor', 'PUT', `/api/v1/editor/rows/${row.id}`, { ...row, tags: '#test\nannulé', expectedUpdatedAt: row.updatedAt });
    assert.equal(updated.statusCode, 200);
    const conflict = await as('editor', 'PUT', `/api/v1/editor/rows/${row.id}`, { ...row, expectedUpdatedAt: row.updatedAt });
    assert.equal(conflict.statusCode, 409);

    const events = (await app.inject('/api/v1/events')).json();
    assert.equal(events.find(e => e.title === 'Soirée test').isCanceled, true);

    // Suppression = corbeille, restaurable ; purge définitive réservée aux admins.
    assert.equal((await as('editor', 'DELETE', `/api/v1/editor/rows/${row.id}`)).statusCode, 200);
    assert.ok(!(await app.inject('/api/v1/events')).json().some(e => e.title === 'Soirée test'));
    const trash = (await as('editor', 'GET', '/api/v1/editor/trash')).json();
    assert.ok(trash.some(r => r.id === row.id && r.deletedBy === '333'));
    assert.equal((await as('editor', 'POST', `/api/v1/editor/trash/${row.id}/restore`)).statusCode, 200);
    assert.ok((await as('editor', 'GET', '/api/v1/editor/rows')).json().some(r => r.id === row.id));
    await as('editor', 'DELETE', `/api/v1/editor/rows/${row.id}`);
    assert.equal((await as('editor', 'DELETE', `/api/v1/editor/trash/${row.id}`)).statusCode, 403);
    assert.equal((await as('admin', 'DELETE', `/api/v1/editor/trash/${row.id}`)).statusCode, 200);

    const audit = (await as('admin', 'GET', '/api/v1/admin/audit')).json();
    assert.ok(audit.some(a => a.action === 'row.delete') && audit.some(a => a.action === 'row.purge'));
});

test('écriture depuis une origine étrangère refusée', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/editor/rows', headers: { cookie: cookies.editor, origin: 'https://evil.test' }, payload: { name: 'X' } });
    assert.equal(res.statusCode, 403);
});

test('rôles : un admin nomme un rédacteur, même avant sa première connexion', async () => {
    const res = await as('admin', 'PUT', '/api/v1/admin/users/555', { role: 'editor' });
    assert.equal(res.json().role, 'editor');
    assert.equal((await as('admin', 'PUT', '/api/v1/admin/users/444', { role: 'member' })).statusCode, 400);
    assert.equal((await as('editor', 'PUT', '/api/v1/admin/users/222', { role: 'admin' })).statusCode, 403);
});

test('sondages : création admin, vote connecté obligatoire, un vote par compte', async () => {
    const created = await as('admin', 'POST', '/api/v1/admin/polls', { question: 'Film ?', options: ['A', 'B'] });
    assert.equal(created.statusCode, 201);
    const pollId = created.json().id;
    assert.equal((await app.inject({ method: 'POST', url: `/api/v1/polls/${pollId}/vote`, payload: { option: 'A' } })).statusCode, 401);
    await as('member', 'POST', `/api/v1/polls/${pollId}/vote`, { option: 'A' });
    const changed = await as('member', 'POST', `/api/v1/polls/${pollId}/vote`, { option: 'B' });
    assert.equal(changed.json().total, 1);
    assert.equal(changed.json().myVote, 'B');
    const current = (await app.inject('/api/v1/polls/current')).json();
    assert.equal(current.id, pollId);
    assert.equal(current.myVote, null);
});

test('anniversaires : saisie par le membre et par un admin, import du tableur', async () => {
    assert.equal((await as('member', 'PUT', '/api/v1/me/birthday', { day: 31, month: 2 })).statusCode, 400);
    await as('member', 'PUT', '/api/v1/me/birthday', { day: 14, month: 7, name: 'Membre' });
    await as('admin', 'POST', '/api/v1/admin/birthdays', { name: 'Caché', day: 1, month: 1, visible: false });
    assert.equal((await as('admin', 'POST', '/api/v1/admin/import/birthdays')).json().imported, 2);
    const list = (await app.inject('/api/v1/birthdays')).json();
    assert.deepEqual(list.map(b => b.name).sort(), ['Alice', 'Membre']);
    assert.deepEqual(list.find(b => b.name === 'Membre'), { name: 'Membre', day: 14, month: 6 });
});

test('TMDB : recherche enrichie, mise en cache, saison, liste pour l’éditeur', async () => {
    const first = (await app.inject({ method: 'POST', url: '/api/v1/tmdb', payload: { action: 'search', title: 'Interstellar' } })).json();
    assert.equal(first.found, true);
    assert.equal(first._source, 'tmdb');
    assert.equal(first.cast[0].photoUrl, 'https://image.tmdb.org/t/p/w185/m.jpg');
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/tmdb', payload: { action: 'search', title: 'interstellar' } })).json()._source, 'cache');
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/tmdb', payload: { action: 'search', title: 'Interstellar', force: true } })).json()._source, 'cache');
    const season = (await app.inject({ method: 'POST', url: '/api/v1/tmdb', payload: { action: 'season', tmdbId: '1399', season: 1 } })).json();
    assert.equal(season.episodes[0].stillUrl, 'https://image.tmdb.org/t/p/w300/s.jpg');

    const list = (await as('editor', 'GET', '/api/v1/editor/tmdb/search?q=Interstellar')).json();
    assert.equal(list[0].posterUrl, 'https://image.tmdb.org/t/p/w185/p.jpg');
});

test('rappels : synchro des abonnements puis ping Discord une seule fois', async () => {
    const start = new Date(Date.now() + 10 * 60000);
    start.setSeconds(0, 0);
    await createRow('editor', { name: 'Session rappel', type: 'Soirée Jeux', start_raw: frDateTime(start) });
    const put = await as('member', 'PUT', '/api/v1/me/reminders', { titles: ['Session rappel'], leadMinutes: 15 });
    assert.deepEqual(put.json().titles, ['Session rappel']);

    webhookCalls.length = 0;
    assert.equal((await app.services.reminders.tick(new Date())).sent, 1);
    assert.equal(webhookCalls[0].url, 'https://webhook.test/reminders');
    assert.match(webhookCalls[0].payload.content, /<@222>/);
    assert.equal((await app.services.reminders.tick(new Date())).sent, 0);
});

// ============================================================================ V3.3 : administration de la prog

test('exceptions d’occurrence : annuler et déplacer une seule date d’une série', () => {
    let tags = 'hebdo';
    tags = addSkip(tags, '2026-01-12', 'annulé car malade');
    assert.match(tags, /^@sauf:12\/01\/2026 car malade$/m, 'les mots-clés réservés sont retirés du motif');
    tags = addMove(tags, '2026-01-19', '2026-01-21', '22:30');
    const occ = EventGenerator.generate({ "Nom de l'event": 'Série', "Type d'event": 'Soirée Série', 'Date de début': '05/01/2026 21:00', 'Date de fin': '02/02/2026', Tags: tags });
    assert.deepEqual(occ.map(e => [e.start.slice(0, 16), e.isCanceled, e.episode]), [
        ['2026-01-05T21:00', false, 'Épisode 1'],
        ['2026-01-12T21:00', true, null],
        ['2026-01-19T21:00', true, null],
        ['2026-01-21T22:30', false, 'Épisode 2'],
        ['2026-01-26T21:00', false, 'Épisode 3'],
        ['2026-02-02T21:00', false, 'Épisode 4']
    ]);
    assert.equal(removeException(tags, '2026-01-12').includes('@sauf'), false);
});

test('annonce automatique : date annulée ou déplacée, avec ping des abonnés', async () => {
    const d1 = inDays(3);
    const d2 = inDays(10);
    const row = await createRow('editor', { name: 'Série annonce', type: 'Soirée Série', start_raw: frDateTime(d1), end_raw: frDate(d2), tags: 'hebdo' });
    await as('member', 'PUT', '/api/v1/me/reminders', { titles: ['Session rappel', 'Série annonce'], leadMinutes: 15 });

    webhookCalls.length = 0;
    const canceled = { ...row, tags: addSkip(row.tags, isoDay(d1), 'imprévu'), expectedUpdatedAt: row.updatedAt };
    const res = await as('editor', 'PUT', `/api/v1/editor/rows/${row.id}`, canceled);
    assert.equal(res.statusCode, 200);
    await flush();
    const msg = webhookCalls.find(c => c.url === 'https://webhook.test/announce');
    assert.ok(msg, 'annonce envoyée');
    assert.match(msg.payload.content, /annulé.*imprévu/);
    assert.match(msg.payload.content, /<@222>/);
    assert.deepEqual(msg.payload.allowed_mentions.users, ['222']);

    // announce: false -> silence
    webhookCalls.length = 0;
    const after1 = res.json();
    await as('editor', 'PUT', `/api/v1/editor/rows/${row.id}`, { ...after1, tags: addMove(after1.tags, isoDay(d2), isoDay(inDays(11)), '22:00'), expectedUpdatedAt: after1.updatedAt, announce: false });
    await flush();
    assert.equal(webhookCalls.filter(c => c.url === 'https://webhook.test/announce').length, 0);

    const changes = diffOccurrences(
        { ...row, deleted_at: null, status: 'published', tags: 'hebdo' },
        { ...row, deleted_at: null, status: 'published', tags: addMove('hebdo', isoDay(d2), isoDay(inDays(11)), '22:00') }
    );
    assert.equal(changes[0].kind, 'moved');
});

test('brouillons : invisibles du public, publication programmée', async () => {
    const draft = await createRow('editor', { name: 'Brouillon secret', type: 'Soirée Jeux', start_raw: frDateTime(inDays(5)), status: 'draft', publishAt: new Date(Date.now() + 3600000).toISOString() });
    assert.equal(draft.status, 'draft');
    assert.ok(!(await app.inject('/api/v1/rows')).json().some(r => r["Nom de l'event"] === 'Brouillon secret'));
    assert.ok((await as('editor', 'GET', '/api/v1/editor/rows')).json().some(r => r.name === 'Brouillon secret'));
    assert.equal(await app.services.planning.publishDue(new Date()), 0);
    assert.equal(await app.services.planning.publishDue(new Date(Date.now() + 2 * 3600000)), 1);
    assert.ok((await app.inject('/api/v1/rows')).json().some(r => r["Nom de l'event"] === 'Brouillon secret'));
});

test('historique et restauration d’une version', async () => {
    const row = await createRow('editor', { name: 'Version 1', type: 'Soirée Jeux', start_raw: frDateTime(inDays(6)) });
    const v2 = (await as('editor', 'PUT', `/api/v1/editor/rows/${row.id}`, { ...row, name: 'Version 2', expectedUpdatedAt: row.updatedAt })).json();
    const history = (await as('editor', 'GET', `/api/v1/editor/rows/${row.id}/history`)).json();
    assert.equal(history.length, 2);
    const creation = history.find(h => h.action === 'row.create');
    assert.equal(creation.snapshot.name, 'Version 1');
    const restored = (await as('editor', 'POST', `/api/v1/editor/rows/${row.id}/restore-version`, { auditId: creation.id })).json();
    assert.equal(restored.name, 'Version 1');
    assert.notEqual(restored.updatedAt, v2.updatedAt);
});

test('actions groupées, copie de semaine, checklist, modèles, suggestions', async () => {
    const monday = new Date(); monday.setDate(monday.getDate() + ((8 - monday.getDay()) % 7 || 7) + 70); monday.setHours(21, 0, 0, 0);
    const a = await createRow('editor', { name: 'Bulk A', type: 'Soirée Jeux', start_raw: frDateTime(monday), tags: '@host:Sky\n#chill' });
    const b = await createRow('editor', { name: 'Bulk B', type: 'Soirée Jeux', start_raw: frDateTime(new Date(monday.getTime() + 86400000)) });

    const bulk = (await as('editor', 'POST', '/api/v1/editor/rows/bulk', { ids: [a.id, b.id], action: 'cancel', announce: false })).json();
    assert.equal(bulk.done, 2);
    let rows = (await as('editor', 'GET', '/api/v1/editor/rows')).json();
    assert.match(rows.find(r => r.id === a.id).tags, /annulé/);
    await as('editor', 'POST', '/api/v1/editor/rows/bulk', { ids: [a.id, b.id], action: 'restore' });
    await as('editor', 'POST', '/api/v1/editor/rows/bulk', { ids: [b.id], action: 'shift', value: 1 });
    rows = (await as('editor', 'GET', '/api/v1/editor/rows')).json();
    assert.equal(rows.find(r => r.id === b.id).start_raw, frDateTime(new Date(monday.getTime() + 2 * 86400000)));

    const next = new Date(monday.getTime() + 7 * 86400000);
    const copy = (await as('editor', 'POST', '/api/v1/editor/rows/copy-week', { from: isoDay(monday), to: isoDay(next) })).json();
    assert.equal(copy.copied, 2);
    rows = (await as('editor', 'GET', '/api/v1/editor/rows')).json();
    const copied = rows.filter(r => r.name === 'Bulk A' && r.status === 'draft');
    assert.equal(copied.length, 1);
    assert.equal(copied[0].start_raw, frDateTime(next));

    const checked = (await as('editor', 'PATCH', `/api/v1/editor/rows/${a.id}/checklist`, { checklist: [{ label: 'Visuel prêt', done: true }, { label: '', done: false }] })).json();
    assert.deepEqual(checked.checklist, [{ label: 'Visuel prêt', done: true }]);

    const tpl = (await as('editor', 'POST', '/api/v1/editor/templates', { name: 'Soirée film', type: 'Soirée Film', time: '21:00', tags: '#film' })).json();
    assert.equal((await as('editor', 'GET', '/api/v1/editor/templates')).json()[0].name, 'Soirée film');
    await as('editor', 'DELETE', `/api/v1/editor/templates/${tpl.id}`);
    assert.equal((await as('editor', 'GET', '/api/v1/editor/templates')).json().length, 0);

    const sugg = (await as('editor', 'GET', '/api/v1/editor/suggestions')).json();
    assert.ok(sugg.hosts.includes('Sky') && sugg.tags.includes('chill'));
    const people = (await as('editor', 'GET', '/api/v1/editor/people')).json();
    assert.ok(people.some(p => p.id === '333') && !people.some(p => p.id === '222'));
});

test('permissions fines : types autorisés et « seulement ses événements »', async () => {
    await as('admin', 'PUT', '/api/v1/admin/users/666/permissions', { types: ['Soirée Film'], ownOnly: true });
    assert.equal((await as('restricted', 'POST', '/api/v1/editor/rows', { name: 'Jeux interdit', type: 'Soirée Jeux', start_raw: frDateTime(inDays(4)) })).statusCode, 403);
    const own = await as('restricted', 'POST', '/api/v1/editor/rows', { name: 'Mon film', type: 'Soirée Film', start_raw: frDateTime(inDays(4)) });
    assert.equal(own.statusCode, 201);
    assert.equal(own.json().ownerId, '666');
    const other = await createRow('editor', { name: 'Film des autres', type: 'Soirée Film', start_raw: frDateTime(inDays(4)) });
    assert.equal((await as('restricted', 'PUT', `/api/v1/editor/rows/${other.id}`, { ...other, name: 'Piraté' })).statusCode, 403);
    assert.deepEqual((await app.inject({ url: '/api/v1/me', headers: { cookie: cookies.restricted } })).json().user.permissions, { types: ['Soirée Film'], ownOnly: true });
});

test('validation des modifications par un admin', async () => {
    await as('admin', 'PUT', '/api/v1/admin/settings', { requireReview: true, checklistDefault: ['Visuel', 'Annonce'] });
    const res = await as('editor', 'POST', '/api/v1/editor/rows', { name: 'À valider', type: 'Soirée Jeux', start_raw: frDateTime(inDays(8)) });
    assert.equal(res.statusCode, 202);
    assert.ok(!(await as('editor', 'GET', '/api/v1/editor/rows')).json().some(r => r.name === 'À valider'));
    const reviews = (await as('admin', 'GET', '/api/v1/editor/reviews')).json();
    assert.equal(reviews.length, 1);
    assert.equal((await as('editor', 'POST', `/api/v1/admin/reviews/${reviews[0].id}/approve`)).statusCode, 403);
    assert.equal((await as('admin', 'POST', `/api/v1/admin/reviews/${reviews[0].id}/approve`)).statusCode, 200);
    const created = (await as('editor', 'GET', '/api/v1/editor/rows')).json().find(r => r.name === 'À valider');
    assert.equal(created.updatedBy, '333');
    // Les admins ne passent pas par la validation.
    assert.equal((await as('admin', 'POST', '/api/v1/editor/rows', { name: 'Direct admin', start_raw: frDateTime(inDays(8)) })).statusCode, 201);
    const settings = (await as('editor', 'GET', '/api/v1/editor/settings')).json();
    assert.deepEqual(settings.checklistDefault, ['Visuel', 'Annonce']);
    await as('admin', 'PUT', '/api/v1/admin/settings', { requireReview: false });
});

test('responsable : rappel personnel avec l’état de la checklist', async () => {
    const start = new Date(Date.now() + 20 * 60000);
    start.setSeconds(0, 0);
    await createRow('editor', { name: 'Soirée responsable', type: 'Soirée Jeux', start_raw: frDateTime(start), ownerId: '333', checklist: [{ label: 'Visuel prêt', done: true }, { label: 'Annonce faite', done: false }] });
    webhookCalls.length = 0;
    await app.services.reminders.tick(new Date());
    const ping = webhookCalls.find(c => /<@333>/.test(c.payload?.content || ''));
    assert.ok(ping);
    assert.match(ping.payload.content, /1\/2.*Annonce faite/);
});

test('temps réel : présence diffusée aux éditeurs connectés', async () => {
    const received = [];
    const remove = app.services.live.add({ userId: 'x', send: (m) => received.push(m), ping() {} });
    const res = (await as('editor', 'POST', '/api/v1/editor/presence', { rowId: 42 })).json();
    assert.deepEqual(res.editors.map(e => [e.userId, e.rowId]), [['333', 42]]);
    await createRow('editor', { name: 'Diffusé', start_raw: frDateTime(inDays(9)) });
    await flush();
    assert.ok(received.some(m => m.type === 'presence' && m.editors.length === 1));
    assert.ok(received.some(m => m.type === 'rows' && m.kind === 'create'));
    remove();
    await as('editor', 'POST', '/api/v1/editor/presence', { rowId: null });
});

test('images : envoi d’un asset, lecture publique, proxy TMDB restreint, QR', async () => {
    const boundary = '----a';
    const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="kind"\r\n\r\nlogo\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="logo.png"\r\nContent-Type: image/png\r\n\r\n`),
        PNG_1PX, Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);
    const up = await app.inject({ method: 'POST', url: '/api/v1/editor/assets', headers: { cookie: cookies.editor, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: body });
    assert.equal(up.statusCode, 201);
    assert.equal(up.json().url, `https://api.example.test/api/v1/assets/${up.json().id}`);
    const img = await app.inject(`/api/v1/assets/${up.json().id}`);
    assert.equal(img.headers['content-type'], 'image/png');
    assert.equal((await app.inject('/api/v1/assets?kind=logo')).json().length, 1);

    assert.equal((await app.inject('/api/v1/img?u=' + encodeURIComponent('https://evil.test/a.png'))).statusCode, 400);
    assert.equal((await app.inject('/api/v1/img?u=' + encodeURIComponent('https://image.tmdb.org/t/p/w780/b.jpg'))).statusCode, 200);
    const qr = (await app.inject('/api/v1/qr?text=https://planning.example.test')).json();
    assert.equal(qr.data.length, qr.size * qr.size);
});

test('ajout rapide en langage naturel', () => {
    const now = new Date(2026, 1, 2, 10); // lundi 2 février 2026
    assert.deepEqual(parseQuickAdd('ven 21h film Dune 2h30', now), { name: 'Dune', type: 'Soirée Film', date: '2026-02-06', time: '21:00', duration_raw: '02:30', tags: '' });
    assert.deepEqual(parseQuickAdd('demain à 20h30 jdr La Tour #oneshot @host:Sky', now), { name: 'La Tour', type: 'JDR', date: '2026-02-03', time: '20:30', duration_raw: '', tags: '#oneshot\n@host:Sky' });
    assert.equal(parseQuickAdd('12/03 21h série Silo S2', now).date, '2026-03-12');
    assert.equal(parseQuickAdd('01/01 21h Nouvel an', now).date, '2027-01-01');
});

// ============================================================================ V3.3 : Prog Builder

test('préréglages nommés et préréglage de saison', async () => {
    await as('editor', 'PUT', '/api/v1/editor/prog/presets/Halloween', { accent: '#f97316', background: 'mystery', evil: 1, format: 'story' });
    const all = (await as('editor', 'GET', '/api/v1/editor/prog/presets')).json();
    assert.equal(all.presets.Halloween.accent, '#f97316');
    assert.equal(all.presets.Halloween.evil, undefined);
    assert.ok(all.presets['Par défaut']);
    await as('editor', 'PUT', '/api/v1/editor/prog/presets-config', { seasonMap: { halloween: 'Halloween', nope: 'Halloween' } });
    const resolved = await app.services.prog.resolvePreset(new Date(2026, 9, 20));
    assert.equal(resolved.presetName, 'Halloween');
    assert.equal((await app.services.prog.resolvePreset(new Date(2026, 5, 1))).presetName, 'Par défaut');
    assert.equal((await as('editor', 'DELETE', '/api/v1/editor/prog/presets/Par%20d%C3%A9faut')).statusCode, 400);
});

test('rendu serveur : formats, période, tampons, mise en avant, message', async () => {
    const { prog } = app.services;
    for (const format of ['portrait', 'square', 'story', 'banner']) {
        const r = await prog.renderSpec(prog.sanitizeSpec({ range: { kind: 'twoWeeks' }, options: { format, showCanceled: true, showQr: true, partnerLogos: [1], posterSource: 'tmdb', appendLinks: true } }));
        assert.equal(r.png.subarray(0, 4).toString('hex'), '89504e47', format);
    }
    const res = await as('editor', 'POST', '/api/v1/editor/prog/render', { spec: { range: { kind: 'week' }, options: { messageTemplate: 'Semaine {semaine} : {nb_sessions} sessions' } } });
    assert.equal(res.headers['content-type'], 'image/png');
    assert.match(decodeURIComponent(res.headers['x-prog-message']), /^Semaine \d+ : \d+ sessions$/);
});

test('posts : envoi, mise à jour, mise à jour auto, programmation, suppression, post du lundi', async () => {
    const { prog } = app.services;
    const targets = (await as('editor', 'GET', '/api/v1/editor/status')).json().targets.map(t => t.key);
    assert.deepEqual(targets.sort(), ['partenaires', 'prog', 'staff']);

    webhookCalls.length = 0;
    const post = (await as('editor', 'POST', '/api/v1/editor/prog/posts', { spec: { range: { kind: 'week', offset: 0 }, target: 'staff', options: { autoUpdate: true } } })).json();
    assert.equal(post.status, 'posted');
    assert.equal(post.target, 'staff');
    assert.match(webhookCalls[0].url, /^https:\/\/webhook\.test\/staff\?wait=true$/);
    assert.ok(webhookCalls[0].hasFile);
    assert.match(post.spec.range.start, /^\d{4}-\d{2}-\d{2}$/, 'période figée en dates absolues');
    assert.equal((await as('editor', 'GET', `/api/v1/editor/prog/posts/${post.id}/image`)).headers['content-type'], 'image/png');

    webhookCalls.length = 0;
    const refreshed = (await as('editor', 'POST', `/api/v1/editor/prog/posts/${post.id}/refresh`, { spec: { ...post.spec, options: { headline: 'Changement' } } })).json();
    assert.equal(refreshed.changed, true);
    assert.equal(webhookCalls[0].method, 'PATCH');
    assert.match(webhookCalls[0].url, /\/staff\/messages\/msg-\d+$/);

    // Rien n'a changé -> pas de nouvelle édition ; une nouvelle session -> édition.
    webhookCalls.length = 0;
    assert.equal((await prog.refreshAutoPosts()).updated, 0);
    const start = new Date(post.spec.range.start + 'T20:30:00');
    if (start < new Date()) start.setTime(Date.now() + 3600000);
    if (start.toISOString().slice(0, 10) <= post.spec.range.end) {
        await createRow('editor', { name: 'Ajout de dernière minute', type: 'Soirée Jeux', start_raw: frDateTime(start) });
        assert.equal((await prog.refreshAutoPosts()).updated, 1);
    }

    const scheduled = (await as('editor', 'POST', '/api/v1/editor/prog/posts', { spec: { range: { kind: 'weekend' }, target: 'prog' }, scheduledAt: new Date(Date.now() + 3600000).toISOString() })).json();
    assert.equal(scheduled.status, 'scheduled');
    assert.equal((await prog.runScheduled(new Date())).sent, 0);
    assert.equal((await prog.runScheduled(new Date(Date.now() + 2 * 3600000))).sent, 1);
    const list = (await as('editor', 'GET', '/api/v1/editor/prog/posts')).json();
    assert.equal(list.find(p => p.id === scheduled.id).status, 'posted');

    webhookCalls.length = 0;
    const deleted = (await as('editor', 'DELETE', `/api/v1/editor/prog/posts/${post.id}`)).json();
    assert.equal(deleted.status, 'deleted');
    assert.equal(webhookCalls[0].method, 'DELETE');

    const repost = (await as('editor', 'POST', `/api/v1/editor/prog/posts/${post.id}/repost`)).json();
    assert.equal(repost.status, 'posted');

    const w1 = await prog.postWeekly();
    assert.ok(w1.posted);
    assert.equal((await prog.postWeekly()).skipped, 'déjà posté cette semaine');
});

test('synchro des événements Discord (bot) : création, mise à jour, suppression', async () => {
    const { discordEvents } = app.services;
    const row = await createRow('editor', { name: 'Event Discord', type: 'Soirée Jeux', start_raw: frDateTime(inDays(2)), duration_raw: '02:00', tags: '@host:Sky' });
    botCalls.length = 0;
    const r1 = await discordEvents.sync();
    assert.ok(r1.created >= 1);
    const created = botCalls.find(c => c.method === 'POST' && c.body.name === 'Event Discord');
    assert.equal(created.body.entity_type, 3);
    assert.match(created.body.description, /Animé par Sky/);

    botCalls.length = 0;
    assert.equal((await discordEvents.sync()).created, 0, 'rien à refaire');
    await as('editor', 'PUT', `/api/v1/editor/rows/${row.id}`, { ...row, name: 'Event Discord renommé', announce: false });
    await discordEvents.sync();
    assert.ok(botCalls.some(c => c.method === 'POST' && c.body.name === 'Event Discord renommé') || botCalls.some(c => c.method === 'PATCH'));

    botCalls.length = 0;
    await as('editor', 'DELETE', `/api/v1/editor/rows/${row.id}`);
    const r3 = await discordEvents.sync();
    assert.ok(r3.deleted >= 1);
    assert.ok(botCalls.some(c => c.method === 'DELETE'));
    assert.equal((await as('editor', 'GET', '/api/v1/editor/settings')).json().discordEvents.configured, true);
});

test('événements Discord enrichis : synopsis, note, image et fin calée sur la durée TMDB', async () => {
    const { discordEvents } = app.services;
    const start = inDays(3, 21, 0);
    const row = await createRow('editor', { name: 'Interstellar', type: 'Soirée Film', start_raw: frDateTime(start), tags: '@host:Sky' });
    botCalls.length = 0;
    await discordEvents.sync();
    const created = botCalls.find(c => c.method === 'POST' && c.body.name === 'Interstellar');
    assert.ok(created, 'événement créé');
    assert.equal(new Date(created.body.scheduled_end_time) - new Date(created.body.scheduled_start_time), 169 * 60000, 'fin = durée TMDB du film');
    assert.match(created.body.description, /Animé par Sky/);
    assert.match(created.body.description, /Espace/, 'synopsis TMDB');
    assert.match(created.body.description, /⭐ 8,5\/10/);
    assert.match(created.body.description, /2 h 49/);
    assert.ok(created.body.description.length <= 1000);
    assert.match(created.body.image, /^data:image\/jpeg;base64,/, 'image de couverture encodée');

    botCalls.length = 0;
    assert.equal((await discordEvents.sync()).updated, 0, "pas de renvoi de l'image à chaque passage");
    await as('editor', 'DELETE', `/api/v1/editor/rows/${row.id}`);
    await discordEvents.sync();
});

test('durée TMDB : film, épisodes précis d’une série, et route de l’éditeur', async () => {
    const day = frDate(inDays(5));
    const film = (await as('editor', 'POST', '/api/v1/editor/tmdb/runtime', { name: 'Interstellar', type: 'Soirée Film', start_raw: `${day} 21:00` })).json();
    assert.deepEqual([film.found, film.minutes], [true, 169]);

    const serie = (await as('editor', 'POST', '/api/v1/editor/tmdb/runtime', {
        name: 'Game of Thrones', type: 'Soirée Série', start_raw: `${day} 21:00`,
        tags: `@tmdb: tv:1399\n${day} : S1 Ep 1 à 3`
    })).json();
    assert.equal(serie.found, true);
    assert.equal(serie.minutes, 62 + 56 + 58, 'somme des épisodes 1 à 3 de la saison 1');

    const jeux = (await as('editor', 'POST', '/api/v1/editor/tmdb/runtime', { name: 'Among Us', type: 'Soirée Jeux', start_raw: `${day} 21:00` })).json();
    assert.equal(jeux.found, false, 'pas de recherche TMDB hors visionnage');
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/editor/tmdb/runtime', payload: { name: 'x' } })).statusCode, 401, 'réservé à la rédaction');
});
