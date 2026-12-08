// Commandes slash Discord : signature, autocomplétion, réponses différées, droits.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createMemoryDb, migrate } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/config.js';

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUBLIC_HEX = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');

const calls = [];
const PNG_1PX = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a1c50000000049454e44ae426082', 'hex');

async function fakeFetch(url, opts = {}) {
    const u = String(url);
    const method = opts.method || 'GET';
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    if (u.startsWith('https://discord.com/api/v10/webhooks/app/')) {
        const payload = opts.body?.get ? JSON.parse(opts.body.get('payload_json')) : null;
        calls.push({ kind: 'followup', method, url: u, payload, hasFile: Boolean(opts.body?.get?.('files[0]')) });
        return json({ id: 'm1' });
    }
    if (u.startsWith('https://discord.com/api/v10/applications/')) {
        calls.push({ kind: 'register', method, url: u, body: JSON.parse(opts.body) });
        return json(JSON.parse(opts.body).map((c, i) => ({ id: String(i), name: c.name })));
    }
    if (u.startsWith('https://discord.com/api/v10/guilds/')) return method === 'POST' ? json({ id: 'ev1' }) : json({});
    if (u.startsWith('https://webhook.test/')) {
        calls.push({ kind: 'webhook', url: u, payload: JSON.parse(opts.body.get('payload_json')) });
        return u.includes('wait=true') ? json({ id: 'msg1' }) : new Response(null, { status: 204 });
    }
    if (u.startsWith('https://image.tmdb.org/')) return new Response(PNG_1PX, { headers: { 'Content-Type': 'image/png' } });
    return new Response('not found', { status: 404 });
}

let app;
let db;

function pad(n) { return String(n).padStart(2, '0'); }
function frDateTime(d) { return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function inHours(h) { const d = new Date(Date.now() + h * 3600000); d.setSeconds(0, 0); return d; }

function signed(body, { key = privateKey } = {}) {
    const raw = JSON.stringify(body);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.sign(null, Buffer.from(timestamp + raw), key).toString('hex');
    return app.inject({
        method: 'POST', url: '/discord/interactions', payload: raw,
        headers: { 'content-type': 'application/json', 'x-signature-ed25519': signature, 'x-signature-timestamp': timestamp }
    });
}

const command = (userId, name, options = [], extra = {}) => ({ type: 2, token: 'tok', member: { user: { id: userId } }, data: { name, options }, ...extra });
const sub = (name, options) => [{ type: 1, name, options }];

async function lastFollowup() {
    await app.services.bot.settle();
    return calls.filter(c => c.kind === 'followup').at(-1);
}

before(async () => {
    db = await createMemoryDb();
    await migrate(db, { info() {} });
    const env = loadEnv({
        SITE_URL: 'https://planning.example.test', PUBLIC_URL: 'https://api.example.test', COOKIE_SECURE: 'false',
        DISCORD_CLIENT_ID: 'app', DISCORD_CLIENT_SECRET: 's',
        DISCORD_BOT_TOKEN: 'bot', DISCORD_GUILD_ID: '999', DISCORD_PUBLIC_KEY: PUBLIC_HEX,
        DISCORD_PROG_WEBHOOK_URL: 'https://webhook.test/prog', DISCORD_ANNOUNCE_WEBHOOK_URL: 'https://webhook.test/announce',
        PROG_AUTO_UPDATE_DELAY_SECONDS: '3600'
    });
    app = await buildApp({ db, env, fetchImpl: fakeFetch, logger: false, cookieSecret: 'x' });
    await db.query("INSERT INTO users (discord_id, username, role) VALUES ('10', 'redac', 'editor'), ('20', 'membre', 'member')");
    await app.services.planning.createRow({ name: 'Interstellar', type: 'Soirée Film', start_raw: frDateTime(inHours(26)), end_raw: '', duration_raw: '', tags: '@host:Sky', notes: 'Pop-corn conseillé', status: 'published', checklist: [] }, 'test');
    await app.services.planning.createRow({ name: 'Among Us', type: 'Soirée Jeux', start_raw: frDateTime(inHours(1)), end_raw: '', duration_raw: '', tags: '', notes: '', status: 'published', checklist: [] }, 'test');
});

after(async () => {
    await app.close();
    await db.close();
});

test('signature : PING accepté, signature invalide refusée', async () => {
    assert.deepEqual((await signed({ type: 1 })).json(), { type: 1 });
    const other = crypto.generateKeyPairSync('ed25519').privateKey;
    assert.equal((await signed({ type: 1 }, { key: other })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/discord/interactions', payload: { type: 1 } })).statusCode, 401);
});

test('déclaration des commandes sur le serveur', async () => {
    const r = await app.services.bot.register();
    assert.deepEqual(r.registered, ['planning', 'fiche', 'live', 'event', 'prog']);
    assert.match(calls.find(c => c.kind === 'register').url, /\/applications\/app\/guilds\/999\/commands$/);
});

test('/planning : réponse différée privée puis liste des séances', async () => {
    const res = (await signed(command('20', 'planning'))).json();
    assert.deepEqual(res, { type: 5, data: { flags: 64 } });
    const f = await lastFollowup();
    assert.match(f.url, /\/webhooks\/app\/tok\/messages\/@original$/);
    assert.match(f.payload.embeds[0].description, /\*\*Interstellar\*\* — Sky/);
    assert.match(f.payload.embeds[0].description, /Among Us/);
});

test('autocomplétion puis /fiche publique', async () => {
    const ac = (await signed({ type: 4, member: { user: { id: '20' } }, data: { name: 'fiche', options: [{ type: 3, name: 'evenement', value: 'inter', focused: true }] } })).json();
    assert.equal(ac.type, 8);
    assert.equal(ac.data.choices.length, 1);
    assert.match(ac.data.choices[0].name, /^Interstellar — /);
    const res = (await signed(command('20', 'fiche', [{ type: 3, name: 'evenement', value: ac.data.choices[0].value }, { type: 5, name: 'public', value: true }]))).json();
    assert.equal(res.data.flags, 0, 'visible du salon');
    const embed = (await lastFollowup()).payload.embeds[0];
    assert.equal(embed.title, 'Interstellar');
    assert.ok(embed.fields.some(f => f.value === 'Sky'));
    assert.match(embed.description, /Pop-corn/);
});

test('/live et /event réservés à la rédaction', async () => {
    const ac = (await signed({ type: 4, member: { user: { id: '20' } }, data: { name: 'live', options: [{ type: 1, name: 'demarrer', options: [{ type: 3, name: 'evenement', value: '', focused: true }] }] } })).json();
    assert.deepEqual(ac.data.choices.map(c => c.name.split(' — ')[0]), ['Among Us'], 'seules les séances à ±12 h');
    await signed(command('20', 'live', sub('demarrer', [{ type: 3, name: 'evenement', value: ac.data.choices[0].value }])));
    assert.match((await lastFollowup()).payload.content, /Réservé à la rédaction/);
    await signed(command('99', 'event', sub('annuler', [{ type: 3, name: 'evenement', value: ac.data.choices[0].value }])));
    assert.match((await lastFollowup()).payload.content, /Réservé à la rédaction/, 'inconnu du site');
});

test('/live demarrer puis terminer (rédaction)', async () => {
    const amongUs = (await app.services.planning.instances()).find(i => i.title === 'Among Us');
    const value = `${amongUs.rowId}|${amongUs.start}`;
    await signed(command('10', 'live', sub('demarrer', [{ type: 3, name: 'evenement', value }, { type: 3, name: 'message', value: 'Venez !' }])));
    assert.match((await lastFollowup()).payload.content, /est lancé/);
    assert.ok(calls.some(c => c.kind === 'webhook' && /Venez/.test(JSON.stringify(c.payload))), 'annonce publiée');

    const ac = (await signed({ type: 4, member: { user: { id: '10' } }, data: { name: 'live', options: [{ type: 1, name: 'terminer', options: [{ type: 3, name: 'evenement', value: '', focused: true }] }] } })).json();
    assert.equal(ac.data.choices.length, 1, 'la séance démarrée est proposée');
    await signed(command('10', 'live', sub('terminer', [{ type: 3, name: 'evenement', value: ac.data.choices[0].value }])));
    assert.match((await lastFollowup()).payload.content, /terminé/);
});

test('/event reporter puis annuler (rédaction)', async () => {
    const film = (await app.services.planning.instances()).find(i => i.title === 'Interstellar' && !i.isCanceled);
    const target = new Date(Date.now() + 5 * 86400000);
    const date = `${pad(target.getDate())}/${pad(target.getMonth() + 1)}/${target.getFullYear()}`;
    await signed(command('10', 'event', sub('reporter', [{ type: 3, name: 'evenement', value: `${film.rowId}|${film.start}` }, { type: 3, name: 'date', value: date }, { type: 3, name: 'heure', value: '20:30' }])));
    assert.match((await lastFollowup()).payload.content, /reporté au/);
    const row = await app.services.planning.getRow(film.rowId);
    assert.match(row.tags, /@déplacé:/);

    const moved = (await app.services.planning.instances()).find(i => i.title === 'Interstellar' && !i.isCanceled);
    assert.ok(moved.start.endsWith('T20:30:00'));
    await signed(command('10', 'event', sub('annuler', [{ type: 3, name: 'evenement', value: `${moved.rowId}|${moved.start}` }, { type: 3, name: 'raison', value: 'Projo en panne' }])));
    assert.match((await lastFollowup()).payload.content, /annulé/);
    assert.match((await app.services.planning.getRow(film.rowId)).tags, /@sauf:.*Projo en panne/);
    assert.ok(!(await app.services.planning.instances()).some(i => i.title === 'Interstellar' && !i.isCanceled));
});

test('/prog apercu (image privée) et publier', async () => {
    await signed(command('10', 'prog', sub('apercu', [{ type: 3, name: 'periode', value: 'twoWeeks:0' }])));
    const preview = await lastFollowup();
    assert.ok(preview.hasFile, 'image jointe');
    await signed(command('10', 'prog', sub('publier', [])));
    assert.match((await lastFollowup()).payload.content, /Programme publié/);
    assert.ok(calls.some(c => c.kind === 'webhook' && c.url.startsWith('https://webhook.test/prog')));
});
