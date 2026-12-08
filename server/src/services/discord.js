// Appels sortants vers Discord : OAuth2 (échange de code, profil), webhooks de salon (envoi,
// modification, suppression de message) et, si un bot est configuré, les "Événements" natifs du
// serveur Discord (guild scheduled events).
const API = 'https://discord.com/api/v10';

/** URL d'un message d'un webhook, en conservant un éventuel ?thread_id=. */
function messageUrl(webhookUrl, messageId, extra = {}) {
    const url = new URL(webhookUrl);
    url.pathname = `${url.pathname.replace(/\/$/, '')}/messages/${messageId}`;
    for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, v);
    return url.toString();
}

function multipart(payload, file) {
    const form = new FormData();
    form.append('payload_json', JSON.stringify(payload));
    if (file) {
        const blob = file.data instanceof Blob ? file.data : new Blob([file.data], { type: file.type || 'application/octet-stream' });
        form.append('files[0]', blob, file.name);
    }
    return form;
}

export function createDiscordClient({ env, fetchImpl = fetch }) {
    async function check(res, what) {
        if (!res.ok) throw new Error(`${what} : HTTP ${res.status} ${await res.text().catch(() => '')}`.trim());
        return res.status === 204 ? null : res.json().catch(() => null);
    }

    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    /**
     * Appel REST du bot. Respecte la limite de débit de Discord (HTTP 429 : on attend le
     * `retry_after` indiqué puis on réessaie, 3 fois au plus) : la création de nombreux
     * événements d'affilée la déclenche systématiquement, et chaque 429 était compté comme une
     * erreur silencieuse. Les erreurs portent `status` pour que l'appelant distingue un 404.
     */
    async function bot(method, pathname, body, { attempt = 0 } = {}) {
        const res = await fetchImpl(`${API}${pathname}`, {
            method,
            headers: { Authorization: `Bot ${env.discordBotToken}`, 'Content-Type': 'application/json', 'X-Audit-Log-Reason': 'Planning 2GETHER' },
            body: body ? JSON.stringify(body) : undefined
        });
        if (res.status === 429 && attempt < 3) {
            const data = await res.json().catch(() => ({}));
            const wait = Math.min(30, Number(data.retry_after) || Number(res.headers.get('retry-after')) || 1);
            await sleep(Math.ceil(wait * 1000) + 100);
            return bot(method, pathname, body, { attempt: attempt + 1 });
        }
        if (res.status === 404 && method === 'DELETE') return null;
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            const err = new Error(`API Discord ${method} ${pathname.replace(/\/\d{15,}/g, '/…')} : HTTP ${res.status} ${text.slice(0, 300)}`.trim());
            err.status = res.status;
            throw err;
        }
        return res.status === 204 ? null : res.json().catch(() => null);
    }

    // Permissions Discord utiles (bitfield, voir la doc "Permissions").
    const PERM = { ADMINISTRATOR: 1n << 3n, VIEW_CHANNEL: 1n << 10n, MANAGE_EVENTS: 1n << 33n, CREATE_EVENTS: 1n << 44n };

    return {
        authorizeUrl(state) {
            const params = new URLSearchParams({
                client_id: env.discordClientId,
                response_type: 'code',
                redirect_uri: `${env.publicUrl}/auth/callback`,
                scope: 'identify',
                state,
                prompt: 'none'
            });
            return `https://discord.com/oauth2/authorize?${params}`;
        },

        async exchangeCode(code) {
            const res = await fetchImpl(`${API}/oauth2/token`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    client_id: env.discordClientId,
                    client_secret: env.discordClientSecret,
                    grant_type: 'authorization_code',
                    code,
                    redirect_uri: `${env.publicUrl}/auth/callback`
                })
            });
            if (!res.ok) throw new Error(`Échange du code Discord refusé (HTTP ${res.status})`);
            return (await res.json()).access_token;
        },

        async fetchUser(accessToken) {
            const res = await fetchImpl(`${API}/users/@me`, { headers: { Authorization: `Bearer ${accessToken}` } });
            if (!res.ok) throw new Error(`Profil Discord illisible (HTTP ${res.status})`);
            return res.json();
        },

        /**
         * Poste un message (et éventuellement un fichier) sur un webhook de salon.
         * @param {{wait?: boolean}} [opts] - wait : renvoie le message créé (avec son id)
         * @returns {Promise<Object|null>}
         */
        async postWebhook(url, payload, file, { wait = false } = {}) {
            if (!url) throw new Error('Webhook Discord non configuré');
            const target = new URL(url);
            if (wait) target.searchParams.set('wait', 'true');
            const res = await fetchImpl(target.toString(), { method: 'POST', body: multipart(payload, file) });
            return check(res, 'Webhook Discord');
        },

        /** Modifie un message envoyé par ce webhook (texte et/ou image jointe remplacée). */
        async editWebhookMessage(url, messageId, payload, file) {
            const res = await fetchImpl(messageUrl(url, messageId), { method: 'PATCH', body: multipart(payload, file) });
            return check(res, 'Modification du message Discord');
        },

        async deleteWebhookMessage(url, messageId) {
            const res = await fetchImpl(messageUrl(url, messageId), { method: 'DELETE' });
            if (res.status === 404) return null;
            return check(res, 'Suppression du message Discord');
        },

        // ------------------------------------------------------------------ événements du serveur
        get botConfigured() { return Boolean(env.discordBotToken && env.discordGuildId); },
        createScheduledEvent: (payload) => bot('POST', `/guilds/${env.discordGuildId}/scheduled-events`, payload),
        updateScheduledEvent: (id, payload) => bot('PATCH', `/guilds/${env.discordGuildId}/scheduled-events/${id}`, payload),
        deleteScheduledEvent: (id) => bot('DELETE', `/guilds/${env.discordGuildId}/scheduled-events/${id}`),

        // ------------------------------------------------------------------ commandes slash
        get applicationId() { return env.discordApplicationId || env.discordClientId; },
        /** Remplace les commandes slash du serveur (PUT = liste complète, idempotent). */
        registerGuildCommands(commands) {
            return bot('PUT', `/applications/${env.discordApplicationId || env.discordClientId}/guilds/${env.discordGuildId}/commands`, commands);
        },
        /** Remplit la réponse différée d'une commande (jeton d'interaction valable 15 min). */
        async editInteractionResponse(token, payload, file) {
            const url = `${API}/webhooks/${env.discordApplicationId || env.discordClientId}/${token}`;
            const res = await fetchImpl(messageUrl(url, '@original'), { method: 'PATCH', body: multipart(payload, file) });
            return check(res, 'Réponse à la commande Discord');
        },

        /**
         * Diagnostic pas à pas de la configuration du bot, pour dire précisément ce qui manque
         * (jeton, présence sur le serveur, permissions) au lieu d'un simple compteur d'erreurs.
         * @returns {Promise<{ok: boolean, steps: Array<{label: string, ok: boolean, detail?: string}>}>}
         */
        async diagnoseBot() {
            const steps = [];
            const step = (label, ok, detail) => { steps.push({ label, ok, ...(detail ? { detail } : {}) }); return ok; };
            if (!step('Variables DISCORD_BOT_TOKEN et DISCORD_GUILD_ID', Boolean(env.discordBotToken && env.discordGuildId),
                !env.discordBotToken ? 'DISCORD_BOT_TOKEN est vide dans server/.env.' : (!env.discordGuildId ? 'DISCORD_GUILD_ID est vide dans server/.env.' : ''))) {
                return { ok: false, steps };
            }
            if (!/^\d{15,25}$/.test(env.discordGuildId)) {
                step('Identifiant du serveur', false, `DISCORD_GUILD_ID doit être un nombre (clic droit sur le serveur → Copier l'identifiant), reçu « ${env.discordGuildId.slice(0, 40)} ».`);
                return { ok: false, steps };
            }
            let me;
            try {
                me = await bot('GET', '/users/@me');
                step('Jeton du bot', true, `Connecté en tant que ${me.username}.`);
            } catch (err) {
                step('Jeton du bot', false, err.status === 401 ? 'Jeton refusé par Discord : régénérez-le (Developer Portal → Bot → Reset Token) et mettez à jour DISCORD_BOT_TOKEN.' : err.message);
                return { ok: false, steps };
            }
            let guild;
            let member;
            try {
                guild = await bot('GET', `/guilds/${env.discordGuildId}`);
                member = await bot('GET', `/guilds/${env.discordGuildId}/members/${me.id}`);
                step('Bot présent sur le serveur', true, guild.name);
            } catch (err) {
                const invite = `https://discord.com/oauth2/authorize?client_id=${me.id}&scope=bot&permissions=${(PERM.MANAGE_EVENTS | PERM.CREATE_EVENTS | PERM.VIEW_CHANNEL).toString()}`;
                step('Bot présent sur le serveur', false, [403, 404].includes(err.status)
                    ? `Le bot n'est pas sur ce serveur, ou DISCORD_GUILD_ID est faux. Lien d'invitation : ${invite}`
                    : err.message);
                return { ok: false, steps };
            }
            const roles = new Map((guild.roles || []).map(r => [r.id, BigInt(r.permissions || '0')]));
            let perms = roles.get(guild.id) || 0n; // rôle @everyone
            for (const id of member.roles || []) perms |= roles.get(id) || 0n;
            const isOwner = guild.owner_id === me.id;
            const has = (p) => isOwner || (perms & PERM.ADMINISTRATOR) === PERM.ADMINISTRATOR || (perms & p) === p;
            const canEvents = has(PERM.MANAGE_EVENTS) || has(PERM.CREATE_EVENTS);
            step('Permission « Créer des événements » / « Gérer les événements »', canEvents,
                canEvents ? '' : 'Dans Discord : Paramètres du serveur → Rôles → rôle du bot → activer « Créer des événements » et « Gérer les événements ».');
            if (!canEvents) return { ok: false, steps };
            try {
                const list = await bot('GET', `/guilds/${env.discordGuildId}/scheduled-events`);
                step('Lecture des événements du serveur', true, `${Array.isArray(list) ? list.length : 0} événement(s) visibles.`);
            } catch (err) {
                step('Lecture des événements du serveur', false, err.message);
                return { ok: false, steps };
            }
            return { ok: true, steps };
        }
    };
}
