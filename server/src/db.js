// Accès base : une petite interface commune { query, tx, exec, close } au-dessus de
// node-postgres (production) ou de PGlite (PostgreSQL embarqué, utilisé par les tests pour ne
// pas dépendre d'un serveur Postgres / de Docker).
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');

export async function createPgDb(connectionString) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString, max: 10 });
    return {
        query: (text, params) => pool.query(text, params),
        exec: (sql) => pool.query(sql),
        async tx(fn) {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const result = await fn({ query: (t, p) => client.query(t, p) });
                await client.query('COMMIT');
                return result;
            } catch (err) {
                await client.query('ROLLBACK');
                throw err;
            } finally {
                client.release();
            }
        },
        close: () => pool.end()
    };
}

export async function createMemoryDb() {
    const { PGlite } = await import('@electric-sql/pglite');
    const db = new PGlite();
    return {
        query: (text, params) => db.query(text, params),
        exec: (sql) => db.exec(sql),
        tx: (fn) => db.transaction(t => fn({ query: (text, params) => t.query(text, params) })),
        close: () => db.close()
    };
}

/** Joue, dans l'ordre, les fichiers migrations/*.sql pas encore appliqués. */
export async function migrate(db, log = console) {
    await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = new Set((await db.query('SELECT name FROM schema_migrations')).rows.map(r => r.name));
    const files = (await readdir(MIGRATIONS_DIR)).filter(f => f.endsWith('.sql')).sort();
    for (const file of files) {
        if (applied.has(file)) continue;
        const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
        await db.exec(`BEGIN;\n${sql}\nINSERT INTO schema_migrations (name) VALUES ('${file.replace(/'/g, "''")}');\nCOMMIT;`);
        log.info?.(`Migration appliquée : ${file}`);
    }
}
