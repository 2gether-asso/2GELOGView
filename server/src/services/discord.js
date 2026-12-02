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

    async function bot(method, pathname, body) {
        const res = await fetchImpl(`${API}${pathname}`, {
            method,
            headers: { Authorization: `Bot ${env.discordBotToken}`, 'Content-Type': 'application/json', 'X-Audit-Log-Reason': 'Planning 2GETHER' },
            body: body ? JSON.stringify(body) : undefined
        });
        if (res.status === 404 && method === 'DELETE') return null;
        return check(res, `API Discord ${method} ${pathname}`);
    }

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
        deleteScheduledEvent: (id) => bot('DELETE', `/guilds/${env.discordGuildId}/scheduled-events/${id}`)
    };
}
