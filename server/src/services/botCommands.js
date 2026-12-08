// Commandes slash du bot Discord, reçues par HTTP (« Interactions Endpoint URL » du Developer
// Portal) : pas de connexion permanente à Discord, l'API existante suffit.
//
//  - /planning [jours]                     prochaines séances (tout le monde)
//  - /fiche <événement> [public]           fiche d'une séance : TMDB, horaires, lien (tout le monde)
//  - /live demarrer|terminer <événement>   comme les boutons Démarrer / Terminer de l'éditeur
//  - /event annuler|reporter <événement>   @sauf / @déplacé, annonce Discord comprise
//  - /prog publier|apercu [période]        programme en image (salon du programme / aperçu privé)
//
// Les droits sont ceux du site : la personne doit s'y être connectée une fois avec Discord, et
// avoir le rôle rédaction (ou admin) pour les commandes /live, /event et /prog. Une modification
// faite par un rédacteur soumis à validation part en attente, comme depuis le site.
import crypto from 'node:crypto';
import { hasRole } from '../auth.js';
import { rowDto, validateRowInput } from './planning.js';
import { addSkip, addMove } from '../../../src/services/OccurrenceExceptions.js';
import { eventHost } from '../../../src/services/ProgRenderer.js';
import { formatMinutes } from './discordEvents.js';

const EPHEMERAL = 64;
const STRING = 3;
const INTEGER = 4;
const BOOLEAN = 5;
const SUB = 1;

const eventOption = (description) => ({ type: STRING, name: 'evenement', description, required: true, autocomplete: true });
const PERIOD_CHOICES = [
    { name: 'Cette semaine', value: 'week:0' },
    { name: 'Semaine prochaine', value: 'week:1' },
    { name: 'Ce week-end', value: 'weekend:0' },
    { name: '2 semaines', value: 'twoWeeks:0' }
];

export const COMMANDS = [
    {
        name: 'planning', description: 'Les prochaines séances du planning',
        options: [{ type: INTEGER, name: 'jours', description: 'Combien de jours à venir (7 par défaut)', min_value: 1, max_value: 21 }]
    },
    {
        name: 'fiche', description: "La fiche d'une séance (horaire, synopsis, durée, lien)",
        options: [eventOption('Séance à afficher'), { type: BOOLEAN, name: 'public', description: 'Afficher la fiche à tout le salon (sinon visible par vous seul)' }]
    },
    {
        name: 'live', description: 'Rédaction : démarrer ou terminer une séance en direct',
        options: [
            {
                type: SUB, name: 'demarrer', description: 'Annonce « C’est parti ! » et passe l’événement Discord en cours',
                options: [
                    eventOption('Séance qui commence (±12 h)'),
                    { type: STRING, name: 'message', description: 'Message ajouté à l’annonce', max_length: 300 },
                    { type: BOOLEAN, name: 'ping', description: 'Mentionner le rôle des membres' }
                ]
            },
            { type: SUB, name: 'terminer', description: 'Termine la séance et inscrit sa durée réelle', options: [eventOption('Séance en cours')] }
        ]
    },
    {
        name: 'event', description: 'Rédaction : annuler ou reporter une séance',
        options: [
            {
                type: SUB, name: 'annuler', description: 'Annule une date (annonce Discord comprise)',
                options: [eventOption('Séance à annuler'), { type: STRING, name: 'raison', description: 'Raison affichée', max_length: 120 }]
            },
            {
                type: SUB, name: 'reporter', description: 'Déplace une date (annonce Discord comprise)',
                options: [
                    eventOption('Séance à reporter'),
                    { type: STRING, name: 'date', description: 'Nouvelle date, JJ/MM/AAAA', required: true, min_length: 8, max_length: 10 },
                    { type: STRING, name: 'heure', description: 'Nouvelle heure, HH:MM (sinon la même)', max_length: 5 },
                    { type: STRING, name: 'raison', description: 'Raison affichée', max_length: 120 }
                ]
            }
        ]
    },
    {
        name: 'prog', description: 'Rédaction : programme en image',
        options: [
            { type: SUB, name: 'apercu', description: 'Aperçu privé de l’image du programme', options: [{ type: STRING, name: 'periode', description: 'Période', choices: PERIOD_CHOICES }] },
            { type: SUB, name: 'publier', description: 'Publie le programme dans le salon du programme', options: [{ type: STRING, name: 'periode', description: 'Période', choices: PERIOD_CHOICES }] }
        ]
    }
];

// Clé publique Ed25519 brute (64 caractères hexa) -> clé utilisable par node:crypto (SPKI DER).
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** Vérifie la signature d'une requête d'interaction Discord (obligatoire, sinon Discord refuse l'URL). */
export function verifyDiscordSignature(publicKeyHex, signatureHex, timestamp, rawBody) {
    try {
        if (!publicKeyHex || !signatureHex || !timestamp) return false;
        const key = crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(publicKeyHex, 'hex')]), format: 'der', type: 'spki' });
        return crypto.verify(null, Buffer.concat([Buffer.from(String(timestamp)), Buffer.from(rawBody)]), key, Buffer.from(String(signatureHex), 'hex'));
    } catch {
        return false;
    }
}

const normalize = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const unix = (inst) => Math.floor(new Date(inst.start).getTime() / 1000);
const pad = (n) => String(n).padStart(2, '0');

function shortWhen(inst) {
    const d = new Date(inst.start);
    const day = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'][d.getDay()];
    return `${day} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}${inst.allDay ? '' : ` ${pad(d.getHours())}h${pad(d.getMinutes())}`}`;
}

function choiceFor(inst) {
    const suffix = ` — ${shortWhen(inst)}`;
    const label = [inst.title, inst.episode].filter(Boolean).join(' · ');
    return { name: `${label.slice(0, 100 - suffix.length)}${suffix}`, value: `${inst.rowId}|${inst.start}`.slice(0, 100) };
}

function colorOf(inst) {
    const m = /^#([0-9a-f]{6})$/i.exec(inst?.col || '');
    return m ? parseInt(m[1], 16) : 0x704fe8;
}

const message = (content) => ({ content, embeds: [], allowed_mentions: { parse: [] } });

export function createBotCommands({ db, env, planning, tmdb, prog, discord, announcements, ops, log = console }) {
    const pending = new Set();

    async function userOf(interaction) {
        const id = interaction.member?.user?.id || interaction.user?.id;
        if (!id) return null;
        const { rows } = await db.query('SELECT * FROM users WHERE discord_id = $1', [id]);
        return rows[0] || { discord_id: id, role: 'guest', permissions: {} };
    }

    function requireEditor(user) {
        if (hasRole(user, 'editor')) return null;
        return `🔒 Réservé à la rédaction. Connectez-vous une fois sur ${env.siteUrl} avec Discord, puis demandez le rôle rédaction à un admin.`;
    }

    async function findOccurrence(value) {
        const [rowId, start] = String(value || '').split('|');
        const all = await planning.instances();
        return all.find(i => String(i.rowId) === rowId && i.start === start) || null;
    }

    // ------------------------------------------------------------------ autocomplétion
    async function autocomplete(interaction) {
        const { name } = interaction.data;
        const sub = interaction.data.options?.find(o => o.type === SUB);
        const focused = (sub?.options || interaction.data.options || []).find(o => o.focused);
        const query = normalize(focused?.value);
        const now = Date.now();
        const all = (await planning.instances()).filter(i => i.rowId && !i.isPlanned);
        let list;
        if (name === 'live' && sub?.name === 'terminer') {
            list = all.filter(i => i.liveStartedAt);
        } else if (name === 'live') {
            list = all.filter(i => !i.isCanceled && !i.isLive && Math.abs(new Date(i.start).getTime() - now) <= 12 * 3600000);
        } else {
            const from = now - (name === 'fiche' ? 6 : 12) * 3600000;
            list = all.filter(i => !i.isCanceled && new Date(i.start).getTime() >= from);
        }
        list = list.filter(i => !query || normalize(`${i.title} ${i.episode || ''} ${i.type}`).includes(query))
            .sort((a, b) => a.start.localeCompare(b.start))
            .slice(0, 25);
        return { type: 8, data: { choices: list.map(choiceFor) } };
    }

    // ------------------------------------------------------------------ commandes
    async function planningCmd(opts) {
        const days = Math.max(1, Math.min(21, opts.jours || 7));
        const now = Date.now();
        const limit = now + days * 86400000;
        const upcoming = (await planning.instances())
            .filter(i => !i.isPlanned && new Date(i.start).getTime() >= now - 3 * 3600000 && new Date(i.start).getTime() <= limit)
            .sort((a, b) => a.start.localeCompare(b.start));
        if (!upcoming.length) return { payload: message(`📭 Rien de prévu dans les ${days} prochains jours. Le planning complet : ${env.siteUrl}`) };
        const byDay = new Map();
        for (const i of upcoming) {
            const key = i.start.slice(0, 10);
            if (!byDay.has(key)) byDay.set(key, []);
            byDay.get(key).push(i);
        }
        const blocks = [];
        for (const list of byDay.values()) {
            const lines = list.map(i => {
                const time = i.allDay ? 'Toute la journée' : `<t:${unix(i)}:t>`;
                const extra = [i.episode, eventHost(i)].filter(Boolean).join(' · ');
                const title = i.isCanceled ? `~~${i.title}~~ (annulé)` : `**${i.title}**`;
                return `${time} · ${title}${extra ? ` — ${extra}` : ''}${i.isLive ? ' 🔴 en direct' : ''}`;
            });
            blocks.push(`__<t:${unix(list[0])}:D>__\n${lines.join('\n')}`);
        }
        let description = '';
        for (const b of blocks) {
            if (description.length + b.length + 2 > 3900) { description += '\n…'; break; }
            description += `${description ? '\n\n' : ''}${b}`;
        }
        return {
            payload: {
                embeds: [{
                    title: `📅 Les ${days} prochains jours`,
                    url: env.siteUrl,
                    description,
                    color: 0x704fe8,
                    footer: { text: `${upcoming.filter(i => !i.isCanceled).length} séance(s) · planning complet sur le site` }
                }],
                allowed_mentions: { parse: [] }
            }
        };
    }

    async function ficheCmd(opts) {
        const inst = await findOccurrence(opts.evenement);
        if (!inst) return { payload: message('❓ Séance introuvable : choisissez-la dans la liste proposée pendant la frappe.') };
        let t = null;
        if (tmdb?.configured) {
            try { t = await tmdb.forInstance(inst); } catch (err) { log.warn?.({ err }, 'TMDB indisponible pour /fiche'); }
        }
        const info = t?.info;
        const fields = [
            { name: '🗓️ Quand', value: inst.allDay ? `<t:${unix(inst)}:D>` : `<t:${unix(inst)}:F>\n<t:${unix(inst)}:R>`, inline: true },
            { name: '🏷️ Type', value: inst.type || '—', inline: true }
        ];
        const host = eventHost(inst);
        if (host) fields.push({ name: '🎙️ Animé par', value: host, inline: true });
        if (inst.episode || inst.sub) fields.push({ name: '📺 Au programme', value: [...new Set([inst.episode, inst.sub].filter(Boolean))].join(' · ').slice(0, 1000), inline: true });
        const minutes = t?.runtime?.minutes || (inst.dur > 0 ? inst.dur : null);
        if (minutes) fields.push({ name: '⏱️ Durée', value: formatMinutes(minutes), inline: true });
        if (info?.rating > 0) fields.push({ name: '⭐ TMDB', value: `${String(info.rating).replace('.', ',')}/10${info.genres?.length ? ` · ${info.genres.slice(0, 3).join(', ')}` : ''}`, inline: true });
        if (inst.isCanceled) fields.unshift({ name: '🚫 Annulé', value: inst.sub || 'Cette séance est annulée.', inline: false });

        const imageUrl = (inst.hasCustomImage && /^https:\/\//.test(inst.image) && inst.image)
            || info?.imageUrl
            || (inst.image && inst.image.startsWith('./') ? encodeURI(`${env.siteUrl}/${inst.image.slice(2)}`) : null);
        const description = [info?.overview, inst.notes].filter(Boolean).join('\n\n').slice(0, 1500);
        return {
            payload: {
                embeds: [{
                    title: `${inst.isLive ? '🔴 ' : ''}${inst.title}${info?.year ? ` (${info.year})` : ''}`.slice(0, 256),
                    url: `${env.siteUrl}/?event=${encodeURIComponent(inst.id)}`,
                    description: description || undefined,
                    color: colorOf(inst),
                    fields,
                    ...(imageUrl ? { image: { url: imageUrl } } : {}),
                    footer: { text: info ? 'Infos film/série : TMDB' : 'Planning 2GETHER' }
                }],
                allowed_mentions: { parse: [] }
            }
        };
    }

    async function liveCmd(sub, opts, user) {
        const denied = requireEditor(user);
        if (denied) return { payload: message(denied) };
        const inst = await findOccurrence(opts.evenement);
        if (!inst) return { payload: message('❓ Séance introuvable : choisissez-la dans la liste proposée pendant la frappe.') };
        const action = sub === 'demarrer' ? 'start' : 'end';
        const r = await ops.liveAction(inst.rowId, user, { action, message: opts.message || '', pingRole: Boolean(opts.ping) });
        if (r.status !== 200) return { payload: message(`❌ ${r.body.error}`) };
        if (action === 'start') {
            return { payload: message(`🔴 **${inst.title}** est lancé !${r.body.announced ? ' Annonce publiée.' : ''}${r.body.discordEvent?.ok ? ' Événement Discord passé « en cours ».' : ''}`) };
        }
        return { payload: message(`✅ **${inst.title}** terminé : ${formatMinutes(r.body.minutes)} inscrites en durée réelle.`) };
    }

    async function eventCmd(sub, opts, user) {
        const denied = requireEditor(user);
        if (denied) return { payload: message(denied) };
        const inst = await findOccurrence(opts.evenement);
        if (!inst) return { payload: message('❓ Séance introuvable : choisissez-la dans la liste proposée pendant la frappe.') };
        const before = await planning.getRow(inst.rowId);
        if (!before || before.deleted_at) return { payload: message('❓ Événement introuvable.') };
        if (!ops.rowAllowed(user, before)) return { payload: message('🔒 Cet événement est hors de vos permissions.') };
        const day = (inst.originalStart || inst.start).slice(0, 10);
        let tags;
        let done;
        if (sub === 'annuler') {
            tags = addSkip(before.tags, day, opts.raison || '');
            done = `🚫 **${inst.title}** du ${shortWhen(inst)} est annulé.`;
        } else {
            const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(opts.date || '').trim());
            if (!m) return { payload: message('❌ Date attendue au format JJ/MM/AAAA.') };
            const toIso = `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
            if (Number.isNaN(new Date(`${toIso}T12:00:00`).getTime())) return { payload: message('❌ Date invalide.') };
            const time = String(opts.heure || '').trim();
            if (time && !/^\d{1,2}:\d{2}$/.test(time)) return { payload: message('❌ Heure attendue au format HH:MM.') };
            tags = addMove(before.tags, day, toIso, time ? time.padStart(5, '0') : null, opts.raison || '');
            done = `📆 **${inst.title}** du ${shortWhen(inst)} est reporté au ${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3]}${time ? ` à ${time}` : ''}.`;
        }
        const { row, error } = validateRowInput({ ...rowDto(before), tags });
        if (error) return { payload: message(`❌ ${error}`) };
        if (await ops.needsReview(user)) {
            await ops.queuePending(user, 'update', before.id, row, true);
            return { payload: message('🕓 Modification envoyée pour validation par un admin.') };
        }
        await ops.applyChange('update', { rowId: before.id, row, actorId: user.discord_id, announce: true });
        return { payload: message(`${done} L’annonce part dans le salon habituel.`) };
    }

    async function progCmd(sub, opts, user) {
        const denied = requireEditor(user);
        if (denied) return { payload: message(denied) };
        const [kind, offset] = String(opts.periode || 'week:0').split(':');
        const options = await prog.resolvePreset();
        const spec = { range: { kind, offset: Number(offset) || 0 }, options, target: 'prog' };
        if (sub === 'apercu') {
            const r = await prog.renderSpec(prog.sanitizeSpec(spec));
            return {
                payload: { content: `Aperçu (${r.sessions} séance(s)) — publiez avec \`/prog publier\` ou ajustez dans le Prog Builder du site.`, attachments: [{ id: 0, filename: 'programme.png' }], allowed_mentions: { parse: [] } },
                file: { data: r.png, name: 'programme.png', type: 'image/png' }
            };
        }
        const post = await prog.createPost(spec, user.discord_id);
        await ops.audit(user.discord_id, 'prog.post', String(post.id), { target: post.target, via: 'discord' });
        return { payload: message(`📤 Programme publié dans « ${post.targetLabel} ».`) };
    }

    async function run(interaction) {
        const user = await userOf(interaction);
        const { name } = interaction.data;
        const sub = interaction.data.options?.find(o => o.type === SUB);
        const opts = Object.fromEntries((sub?.options || interaction.data.options || []).map(o => [o.name, o.value]));
        if (name === 'planning') return planningCmd(opts);
        if (name === 'fiche') return ficheCmd(opts);
        if (name === 'live') return liveCmd(sub?.name, opts, user);
        if (name === 'event') return eventCmd(sub?.name, opts, user);
        if (name === 'prog') return progCmd(sub?.name, opts, user);
        return { payload: message('Commande inconnue.') };
    }

    return {
        get configured() { return Boolean(env.discordPublicKey && discord.applicationId); },
        commands: COMMANDS,
        verify: (signature, timestamp, rawBody) => verifyDiscordSignature(env.discordPublicKey, signature, timestamp, rawBody),

        /** Déclare (ou met à jour) les commandes sur le serveur Discord. */
        async register() {
            if (!discord.botConfigured || !discord.applicationId) throw new Error('DISCORD_BOT_TOKEN, DISCORD_GUILD_ID et DISCORD_CLIENT_ID requis.');
            const list = await discord.registerGuildCommands(COMMANDS);
            return { registered: Array.isArray(list) ? list.map(c => c.name) : COMMANDS.map(c => c.name) };
        },

        /** Réponses encore en cours d'envoi (tests). */
        settle: () => Promise.allSettled([...pending]),

        /**
         * Traite une interaction. Les commandes répondent d'abord « en cours de réflexion » (Discord
         * exige une réponse sous 3 s), puis la réponse réelle remplace ce message.
         * @returns {Promise<Object>} réponse HTTP immédiate
         */
        async handle(interaction) {
            if (interaction.type === 1) return { type: 1 };
            if (interaction.type === 4) {
                try { return await autocomplete(interaction); } catch (err) {
                    log.warn?.({ err }, 'Autocomplétion Discord en échec');
                    return { type: 8, data: { choices: [] } };
                }
            }
            if (interaction.type !== 2) return { type: 4, data: { content: 'Interaction non prise en charge.', flags: EPHEMERAL } };
            const opts = Object.fromEntries((interaction.data.options || []).map(o => [o.name, o.value]));
            const isPublic = interaction.data.name === 'fiche' && opts.public === true;
            const job = (async () => {
                let result;
                try {
                    result = await run(interaction);
                } catch (err) {
                    log.warn?.({ err, command: interaction.data.name }, 'Commande Discord en échec');
                    result = { payload: message(`❌ ${err.statusCode && err.statusCode < 600 ? err.message : 'Erreur interne, réessayez plus tard.'}`) };
                }
                try {
                    await discord.editInteractionResponse(interaction.token, result.payload, result.file);
                } catch (err) {
                    log.warn?.({ err }, 'Réponse à la commande Discord non envoyée');
                }
            })();
            pending.add(job);
            job.finally(() => pending.delete(job));
            return { type: 5, data: { flags: isPublic ? 0 : EPHEMERAL } };
        }
    };
}

/** Route POST /discord/interactions : corps brut (signature), puis délégation au service. */
export async function registerInteractionRoute(app, bot) {
    await app.register(async (scope) => {
        scope.removeContentTypeParser('application/json');
        scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (request, body, done) => done(null, body));
        scope.post('/discord/interactions', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (request, reply) => {
            if (!bot.configured) return reply.code(503).send({ error: 'Commandes Discord non configurées (DISCORD_PUBLIC_KEY).' });
            const raw = Buffer.isBuffer(request.body) ? request.body : Buffer.from('');
            if (!bot.verify(request.headers['x-signature-ed25519'], request.headers['x-signature-timestamp'], raw)) {
                return reply.code(401).send({ error: 'Signature invalide.' });
            }
            let interaction;
            try { interaction = JSON.parse(raw.toString('utf8')); } catch { return reply.code(400).send({ error: 'JSON invalide.' }); }
            return bot.handle(interaction);
        });
    });
}
