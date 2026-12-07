// Tests de fiabilité dans des conditions RÉELLES : données au format exact de l'export Google
// Sheets (secondes, durées "2:00:00", colonnes sans nom) et un Discord qui se comporte comme le
// vrai (limite de débit 429, événement supprimé à la main, jeton refusé, permissions manquantes).
// La suite api.test.js utilise des données "idéales", qui laissaient passer ces cas.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDb, migrate } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/config.js';
import { normalizeDateRaw, normalizeDurationRaw, validateRowInput, rowInstances } from '../src/services/planning.js';

function pad(n) { return String(n).padStart(2, '0'); }
function inDays(n, h = 21, m = 0) { const d = new Date(); d.setDate(d.getDate() + n); d.setHours(h, m, 0, 0); return d; }
// Format EXACT de l'export CSV de Google Sheets.
function sheetDateTime(d) { return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:00`; }

const soon = inDays(3, 22, 0);
const sheetCsv = [
    "Nom de l'event,Column 7,Type d'event,Date de début,Date de fin,Durée Réelle,Notes,Tags,,,,",
    `La Nonne : La Malédiction de Sainte-Lucie (2023),,Soirée Film,${sheetDateTime(soon)},,,,"#ConjuringVerse\n#prevu\n@tmdb : https://www.themoviedb.org/movie/968051-the-nun-ii",,,,`,
    'Soirée Minecraft - Survie,,Soirée Minecraft,04/12/2026 22:00:00,05/12/2026 00:00:00,2:00:00,"Ft. Helldwin, Sky et Clem",#Minecraft,,,Légende,Soirée Jeux',
    'Mini-Soirée Golf,,Hors Prog,04/10/2026 14:00:00,04/10/2026 15:30:00,01:30:00.000,,#highlight,,,,',
    'Marathon,,Meet Up,24/04/2026 19:00:00,26/04/2026 23:59:00,48:00:00,"Partenaire\n100 685 € récoltés",@host : Fluffy,,,,'
].join('\n');

// ------------------------------------------------------------------ faux Discord paramétrable
const webhookPosts = [];
const discordState = { events: new Map(), seq: 0, rateLimitNext: 0, calls: [], tokenOk: true, perms: String((1n << 33n) | (1n << 44n)), inGuild: true };

async function fakeFetch(url, opts = {}) {
    const u = String(url);
    const method = opts.method || 'GET';
    const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });
    if (u.includes('output=csv')) return new Response(sheetCsv);
    if (u.startsWith('https://webhook.test/')) {
        webhookPosts.push({ url: u, payload: JSON.parse(opts.body.get('payload_json')) });
        return new Response(null, { status: 204 });
    }
    if (u.startsWith('https://discord.com/api/v10/')) {
        const path = u.slice('https://discord.com/api/v10'.length);
        discordState.calls.push({ method, path, body: opts.body ? JSON.parse(opts.body) : null });
        if (!discordState.tokenOk) return json({ message: '401: Unauthorized', code: 0 }, 401);
        if (discordState.rateLimitNext > 0) {
            discordState.rateLimitNext--;
            return json({ message: 'You are being rate limited.', retry_after: 0.01, global: false }, 429);
        }
        if (path === '/users/@me') return json({ id: '42', username: 'planning-bot' });
        if (path === '/guilds/123456789012345678') {
            return discordState.inGuild ? json({ id: '123456789012345678', name: '2GETHER', owner_id: '1', roles: [{ id: '123456789012345678', permissions: '0' }, { id: 'r-bot', permissions: discordState.perms }] }) : json({ message: 'Unknown Guild' }, 404);
        }
        if (path === '/guilds/123456789012345678/members/42') return discordState.inGuild ? json({ roles: ['r-bot'] }) : json({ message: 'Unknown Member' }, 404);
        const m = /^\/guilds\/123456789012345678\/scheduled-events(?:\/(\w+))?$/.exec(path);
        if (m) {
            const id = m[1];
            if (method === 'GET' && !id) return json([...discordState.events.values()]);
            if (method === 'POST') {
                const body = JSON.parse(opts.body);
                for (const k of ['name', 'scheduled_start_time', 'scheduled_end_time', 'privacy_level', 'entity_type']) {
                    if (body[k] === undefined) return json({ message: `Invalid Form Body: ${k}` }, 400);
                }
                if (!body.entity_metadata?.location) return json({ message: 'Invalid Form Body: location' }, 400);
                if (new Date(body.scheduled_start_time) <= new Date()) return json({ message: 'Cannot schedule event in the past' }, 400);
                if (body.description && body.description.length > 1000) return json({ message: 'description too long' }, 400);
                const ev = { id: `ev${++discordState.seq}`, ...body };
                discordState.events.set(ev.id, ev);
                return json(ev);
            }
            if (!discordState.events.has(id)) return json({ message: 'Unknown Guild Scheduled Event', code: 10070 }, 404);
            if (method === 'PATCH') { Object.assign(discordState.events.get(id), JSON.parse(opts.body)); return json(discordState.events.get(id)); }
            if (method === 'DELETE') { discordState.events.delete(id); return new Response(null, { status: 204 }); }
        }
        return json({ message: 'Not found' }, 404);
    }
    return new Response('not found', { status: 404 });
}

let app;
let db;
let adminCookie;

before(async () => {
    db = await createMemoryDb();
    await migrate(db, { info() {} });
    const env = loadEnv({
        SITE_URL: 'https://planning.example.test', PUBLIC_URL: 'https://api.example.test', COOKIE_SECURE: 'false',
        DISCORD_CLIENT_ID: 'cid', DISCORD_CLIENT_SECRET: 'secret', ADMIN_DISCORD_IDS: '111',
        DISCORD_BOT_TOKEN: 'bot', DISCORD_GUILD_ID: '123456789012345678', PROG_AUTO_UPDATE_DELAY_SECONDS: '3600',
        DISCORD_ANNOUNCE_WEBHOOK_URL: 'https://webhook.test/announce', DISCORD_MEMBER_ROLE_ID: '777'
    });
    app = await buildApp({ db, env, fetchImpl: fakeFetch, logger: false, cookieSecret: 'test-secret' });
    await db.query("INSERT INTO users (discord_id, username, role) VALUES ('111', 'admin', 'admin')");
    adminCookie = `sid=${await app.createSessionFor('111')}`;
});

const as = (method, url, payload) => app.inject({ method, url, headers: { cookie: adminCookie }, payload });

test('formats de l’export Google Sheets normalisés (secondes, durées, jours sur 1 chiffre)', () => {
    assert.equal(normalizeDateRaw('09/12/2026 22:00:00'), '09/12/2026 22:00');
    assert.equal(normalizeDateRaw('9/1/2026 8:05:00'), '09/01/2026 08:05');
    assert.equal(normalizeDateRaw('27/12/2026'), '27/12/2026');
    assert.equal(normalizeDateRaw(''), '');
    assert.equal(normalizeDurationRaw('2:00:00'), '02:00');
    assert.equal(normalizeDurationRaw('01:30:00.000'), '01:30');
    assert.equal(normalizeDurationRaw('48:00:00'), '48:00');
    assert.equal(normalizeDurationRaw('100:15:00'), '100:15');
    // L'éditeur peut renvoyer une ligne restée au format d'export : acceptée et normalisée.
    const { row, error } = validateRowInput({ name: 'X', start_raw: '09/12/2026 22:00:00', duration_raw: '2:00:00' });
    assert.equal(error, undefined);
    assert.equal(row.start_raw, '09/12/2026 22:00');
    assert.equal(row.duration_raw, '02:00');
});

test('import du vrai format de Sheet : lignes normalisées, modifiables telles quelles, occurrences identiques', async () => {
    const res = await as('POST', '/api/v1/admin/import/planning');
    assert.equal(res.statusCode, 200, res.body);
    const rows = (await as('GET', '/api/v1/editor/rows')).json();
    const nonne = rows.find(r => r.name.startsWith('La Nonne'));
    assert.match(nonne.start_raw, /^\d{2}\/\d{2}\/\d{4} 22:00$/, 'plus de secondes');
    const mc = rows.find(r => r.name.startsWith('Soirée Minecraft'));
    assert.equal(mc.duration_raw, '02:00');
    assert.equal(mc.end_raw, '05/12/2026 00:00');
    // Les colonnes sans nom (légende du tableur) ne sont plus recopiées.
    const { rows: raw } = await db.query('SELECT extra FROM event_rows');
    for (const r of raw) assert.deepEqual(Object.keys(r.extra).filter(k => /^_\d+$|^Column/i.test(k)), []);

    // Enregistrer une ligne importée sans rien changer (cas de la capture : dates vides) : acceptée,
    // et les occurrences générées sont les mêmes qu'avant.
    for (const r of rows) {
        const before = rowInstances({ ...r, id: r.id }).map(i => [i.start, i.end, i.title]);
        const put = await as('PUT', `/api/v1/editor/rows/${r.id}`, { ...r, announce: false });
        assert.equal(put.statusCode, 200, `${r.name} : ${put.body}`);
        const after = rowInstances({ ...put.json(), id: r.id }).map(i => [i.start, i.end, i.title]);
        assert.deepEqual(after, before, r.name);
    }
});

test('migration 003 : corrige les lignes déjà importées avec l’ancien format', async () => {
    const legacy = await createMemoryDb();
    await legacy.exec('CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    // Base dans l'état "avant correctif" : migrations 001 et 002 seulement, puis données brutes.
    const { readFile } = await import('node:fs/promises');
    for (const f of ['001_init.sql', '002_prog_tools.sql']) {
        await legacy.exec(await readFile(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
        await legacy.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
    }
    await legacy.query(`INSERT INTO event_rows (name, start_raw, end_raw, duration_raw, extra) VALUES
        ('A', '09/12/2026 22:00:00', '10/12/2026 00:10:00', '2:10:00', '{"_1":"Légende","Colonne perso":"x"}'),
        ('B', '09/12/2026', '', '01:30:00.000', '{}'),
        ('C', '09/12/2026 21:00', '', '02:00', '{}')`);
    await migrate(legacy, { info() {} });
    const { rows } = await legacy.query('SELECT name, start_raw, end_raw, duration_raw, extra FROM event_rows ORDER BY name');
    assert.deepEqual(rows.map(r => [r.start_raw, r.end_raw, r.duration_raw]), [
        ['09/12/2026 22:00', '10/12/2026 00:10', '02:10'],
        ['09/12/2026', '', '01:30'],
        ['09/12/2026 21:00', '', '02:00']
    ]);
    assert.deepEqual(rows[0].extra, { 'Colonne perso': 'x' });
    await legacy.close();
});

test('événements Discord : limite de débit (429) puis création réussie', async () => {
    const { discordEvents } = app.services;
    discordState.rateLimitNext = 2;
    const r = await discordEvents.sync();
    assert.equal(r.errors, 0, r.lastError);
    assert.ok(r.created >= 1);
    const ev = [...discordState.events.values()].find(e => e.name.startsWith('La Nonne'));
    assert.ok(ev, 'événement créé malgré le 429');
    assert.equal(new Date(ev.scheduled_start_time).getTime(), soon.getTime(), 'heure de Paris respectée');
    assert.ok(ev.description.length <= 1000);
});

test('événements Discord : un événement supprimé à la main dans Discord est recréé', async () => {
    const { discordEvents } = app.services;
    const ev = [...discordState.events.values()].find(e => e.name.startsWith('La Nonne'));
    discordState.events.delete(ev.id); // un modérateur le supprime dans Discord
    const rows = (await as('GET', '/api/v1/editor/rows')).json();
    const nonne = rows.find(r => r.name.startsWith('La Nonne'));
    await as('PUT', `/api/v1/editor/rows/${nonne.id}`, { ...nonne, notes: 'Nouvelle note', announce: false });
    const r = await discordEvents.sync();
    assert.equal(r.errors, 0, r.lastError);
    assert.ok([...discordState.events.values()].some(e => e.name.startsWith('La Nonne') && /Nouvelle note/.test(e.description)), 'recréé avec le nouveau contenu');
    assert.equal((await discordEvents.sync()).errors, 0, 'pas d’échec répété aux passages suivants');
});

test('événements Discord : l’erreur réelle est remontée à l’Espace Admin', async () => {
    const { discordEvents } = app.services;
    await db.query('DELETE FROM discord_scheduled_events');
    discordState.events.clear();
    discordState.tokenOk = false;
    const r = await discordEvents.sync();
    assert.ok(r.errors >= 1);
    assert.match(r.lastError, /401/);
    const settings = (await as('GET', '/api/v1/editor/settings')).json();
    assert.match(settings.discordEvents.lastRun.lastError, /401/);
    discordState.tokenOk = true;
});

test('diagnostic du bot : jeton, présence sur le serveur, permissions', async () => {
    const diag = async () => (await as('GET', '/api/v1/admin/discord-events/diagnose')).json();

    let d = await diag();
    assert.equal(d.ok, true, JSON.stringify(d));

    discordState.tokenOk = false;
    d = await diag();
    assert.equal(d.ok, false);
    assert.match(d.steps.at(-1).detail, /Reset Token/);
    discordState.tokenOk = true;

    discordState.inGuild = false;
    d = await diag();
    assert.equal(d.ok, false);
    assert.match(d.steps.at(-1).detail, /oauth2\/authorize/);
    discordState.inGuild = true;

    discordState.perms = '0';
    d = await diag();
    assert.equal(d.ok, false);
    assert.match(d.steps.at(-1).label, /événements/);
    discordState.perms = String(1n << 3n); // administrateur
    assert.equal((await diag()).ok, true);
});

test('séance en direct : Démarrer (annonce + événement Discord en cours), puis Terminer (durée réelle remplie)', async () => {
    const { discordEvents, planning } = app.services;
    const start = new Date(Date.now() + 10 * 60000); // séance prévue dans 10 min
    const startRaw = `${pad(start.getDate())}/${pad(start.getMonth() + 1)}/${start.getFullYear()} ${pad(start.getHours())}:${pad(start.getMinutes())}`;
    const created = (await as('POST', '/api/v1/editor/rows', { name: 'Soirée Live Test', type: 'Soirée Jeux', start_raw: startRaw, duration_raw: '03:30', tags: '@salon:https://discord.com/channels/1/2' })).json();
    await db.query("INSERT INTO users (discord_id, username) VALUES ('555', 'fan') ON CONFLICT DO NOTHING");
    await db.query("INSERT INTO reminder_subscriptions (discord_id, title) VALUES ('555', 'Soirée Live Test')");
    await discordEvents.sync();
    const dEv = [...discordState.events.values()].find(e => e.name === 'Soirée Live Test');
    assert.ok(dEv, 'événement Discord créé avant la séance');

    webhookPosts.length = 0;
    const r = await as('POST', `/api/v1/editor/rows/${created.id}/live`, { action: 'start', message: 'Venez nombreux !', pingRole: true });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().announced.sent, 1);
    const post = webhookPosts[0].payload;
    assert.match(post.content, /C'est parti !.*Soirée Live Test/);
    assert.match(post.content, /Venez nombreux/);
    assert.match(post.content, /<@555>/);
    assert.match(post.content, /<@&777>/);
    assert.match(post.content, /discord\.com\/channels/);
    assert.deepEqual(post.allowed_mentions, { users: ['555'], roles: ['777'] });
    assert.equal(discordState.events.get(dEv.id).status, 2, 'événement Discord passé « en cours »');

    planning.invalidate();
    const inst = (await planning.instances()).find(i => i.title === 'Soirée Live Test');
    assert.equal(inst.progressStatus, 'En Cours', 'en cours même avant l’heure prévue');
    assert.equal(inst.isLive, true);
    // Le site voit le même état (il génère depuis /api/v1/rows).
    const siteRow = (await app.inject({ method: 'GET', url: '/api/v1/rows' })).json().find(x => x["Nom de l'event"] === 'Soirée Live Test');
    assert.match(siteRow.Tags, /^@live:/m);
    // La synchro ne supprime pas l'événement Discord d'une séance en cours.
    await discordEvents.sync();
    assert.ok(discordState.events.has(dEv.id));
    assert.equal((await as('POST', `/api/v1/editor/rows/${created.id}/live`, { action: 'start' })).statusCode, 409, 'pas de double démarrage');

    // 1h35 plus tard...
    const past = new Date(Date.now() - 95 * 60000);
    await db.query("UPDATE event_rows SET tags = regexp_replace(tags, '@live:.*$', $2, 'n') WHERE id = $1",
        [created.id, `@live:${pad(past.getDate())}/${pad(past.getMonth() + 1)}/${past.getFullYear()} ${pad(past.getHours())}:${pad(past.getMinutes())}`]);
    const end = await as('POST', `/api/v1/editor/rows/${created.id}/live`, { action: 'end' });
    assert.equal(end.statusCode, 200, end.body);
    assert.equal(end.json().row.duration_raw, '01:35', 'durée réelle inscrite');
    assert.doesNotMatch(end.json().row.tags, /@live/);
    assert.equal(discordState.events.get(dEv.id).status, 3, 'événement Discord terminé');
    planning.invalidate();
    const done = (await planning.instances()).find(i => i.title === 'Soirée Live Test');
    assert.equal(done.isLive, undefined);
});

test('séance en direct : refusée sans séance proche, et série = durée cumulée', async () => {
    const far = (await as('POST', '/api/v1/editor/rows', { name: 'Loin', type: 'Soirée Film', start_raw: '01/01/2030 21:00' })).json();
    assert.equal((await as('POST', `/api/v1/editor/rows/${far.id}/live`, { action: 'start' })).statusCode, 400);

    const d = new Date(); const prev = new Date(Date.now() - 7 * 86400000);
    const raw = (x) => `${pad(x.getDate())}/${pad(x.getMonth() + 1)}/${x.getFullYear()}`;
    const serie = (await as('POST', '/api/v1/editor/rows', {
        name: 'Série Live', type: 'Soirée Série', start_raw: `${raw(prev)} ${pad(d.getHours())}:${pad(d.getMinutes())}`, duration_raw: '01:00',
        tags: `${raw(prev)}: Episode 1\n${raw(d)}: Episode 2`
    })).json();
    assert.equal((await as('POST', `/api/v1/editor/rows/${serie.id}/live`, { action: 'start', announce: false })).statusCode, 200);
    const end = (await as('POST', `/api/v1/editor/rows/${serie.id}/live`, { action: 'end' })).json();
    assert.equal(end.row.duration_raw, '01:01', 'ajoutée au cumul de la ligne (1 min minimum)');
});

test('statuts : une séance passée sans durée ne reste pas « En cours » indéfiniment', async () => {
    const { EventGenerator } = await import('../../src/services/EventGenerator.js');
    const old = new Date(Date.now() - 3 * 86400000);
    const occ = EventGenerator.generate({ "Nom de l'event": 'Oubli', "Type d'event": 'Soirée Film', 'Date de début': `${pad(old.getDate())}/${pad(old.getMonth() + 1)}/${old.getFullYear()} 21:00` });
    assert.equal(occ[0].progressStatus, 'Terminé');
    const now = new Date(Date.now() - 30 * 60000);
    const cur = EventGenerator.generate({ "Nom de l'event": 'Maintenant', "Type d'event": 'Soirée Film', 'Date de début': `${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()} ${pad(now.getHours())}:${pad(now.getMinutes())}` });
    assert.equal(cur[0].progressStatus, 'En Cours');
    const fut = EventGenerator.generate({ "Nom de l'event": 'Plus tard', "Type d'event": 'Soirée Film', 'Date de début': '01/01/2030 21:00' });
    assert.equal(fut[0].progressStatus, 'Prévu');
    const canc = EventGenerator.generate({ "Nom de l'event": 'X', "Type d'event": 'Soirée Jeux', 'Date de début': '01/01/2030 21:00', Notes: 'Annulée faute de monde' });
    assert.equal(canc[0].isCanceled, true);
    const rep = EventGenerator.generate({ "Nom de l'event": 'Y', "Type d'event": 'Soirée Film', 'Date de début': '01/01/2030 21:00', Notes: 'Reporté au lendemain' });
    assert.equal(rep[0].isCanceled, true);
    assert.equal(rep[0].type, 'Annulé / Reporté');
});
