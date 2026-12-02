// Temps réel entre rédacteurs (V3.3) : flux Server-Sent Events (GET /api/v1/editor/stream) qui
// prévient chaque éditeur ouvert quand le planning change (qui, quelles lignes) et qui affiche
// qui est en train de modifier quel événement (présence, rafraîchie toutes les ~20 s par le site).
const PRESENCE_TTL_MS = 45000;

export function createLiveService({ log = console } = {}) {
    const clients = new Set(); // { send(obj), userId }
    const presence = new Map(); // userId -> { rowId, name, at }

    function prune(now = Date.now()) {
        let changed = false;
        for (const [id, p] of presence) {
            if (now - p.at > PRESENCE_TTL_MS) { presence.delete(id); changed = true; }
        }
        return changed;
    }

    function snapshot() {
        return [...presence.entries()].map(([userId, p]) => ({ userId, rowId: p.rowId, name: p.name }));
    }

    function broadcast(message) {
        for (const client of clients) {
            try { client.send(message); } catch (err) { log.debug?.({ err }, 'Client SSE perdu'); }
        }
    }

    const timer = setInterval(() => {
        if (prune()) broadcast({ type: 'presence', editors: snapshot() });
        for (const client of clients) {
            try { client.ping(); } catch { /* fermé */ }
        }
    }, 20000);
    timer.unref?.();

    return {
        clientCount: () => clients.size,
        /** @param {{send: Function, ping: Function, userId: string}} client */
        add(client) {
            clients.add(client);
            client.send({ type: 'presence', editors: snapshot() });
            return () => clients.delete(client);
        },
        broadcast,
        setPresence(userId, name, rowId) {
            if (rowId) presence.set(userId, { rowId: Number(rowId), name, at: Date.now() });
            else presence.delete(userId);
            prune();
            broadcast({ type: 'presence', editors: snapshot() });
            return snapshot();
        },
        presence: snapshot,
        close() { clearInterval(timer); clients.clear(); }
    };
}
