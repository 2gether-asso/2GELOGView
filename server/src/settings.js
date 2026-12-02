// Petits réglages persistants (table settings, valeur JSON).
export function createSettings(db) {
    return {
        async get(key, fallback = null) {
            const { rows } = await db.query('SELECT value FROM settings WHERE key = $1', [key]);
            return rows[0] ? rows[0].value : fallback;
        },
        async set(key, value) {
            await db.query(
                `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
                 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
                [key, JSON.stringify(value)]
            );
        }
    };
}
