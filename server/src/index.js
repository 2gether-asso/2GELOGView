import { loadEnv } from './config.js';
import { createPgDb, migrate } from './db.js';
import { buildApp } from './app.js';
import { startJobs } from './jobs.js';

const env = loadEnv();
if (!env.databaseUrl) {
    console.error('DATABASE_URL manquant.');
    process.exit(1);
}
if (!process.env.COOKIE_SECRET) {
    console.error('COOKIE_SECRET manquant (chaîne aléatoire longue, voir .env.example).');
    process.exit(1);
}

const db = await createPgDb(env.databaseUrl);
await migrate(db);

const app = await buildApp({ db, env, logger: { level: process.env.LOG_LEVEL || 'info' } });
const stopJobs = startJobs(app, env);

const shutdown = async () => {
    stopJobs();
    await app.close();
    await db.close();
    process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ port: env.port, host: '0.0.0.0' });
