// Tâches planifiées, exécutées dans le conteneur de l'API (fuseau : TZ, Europe/Paris par défaut).
import cron from 'node-cron';

export function startJobs(app, env) {
    const { planning, reminders, prog, discordEvents } = app.services;
    const tasks = [];
    const guard = (name, fn) => async () => {
        try {
            await fn();
        } catch (err) {
            app.log.error({ err }, `Tâche "${name}" en échec`);
        }
    };
    const every = (expr, name, fn) => tasks.push(cron.schedule(expr, guard(name, fn), { timezone: env.timezone }));

    if (env.remindersEnabled) every('* * * * *', 'rappels', () => reminders.tick());
    if (env.progWeeklyEnabled) every(env.progWeeklyCron, 'programme hebdo', () => prog.postWeekly());
    every('* * * * *', 'posts programmés', () => prog.runScheduled());
    every('* * * * *', 'publications programmées', () => planning.publishDue());
    every('*/10 * * * *', 'événements Discord', () => discordEvents.sync());
    every('17 4 * * *', 'corbeille', () => planning.purgeTrash(30));
    if (env.sheetSyncMinutes > 0) {
        every(`*/${Math.min(59, env.sheetSyncMinutes)} * * * *`, 'synchro Google Sheet', () => planning.importFromSheet());
    }
    return () => tasks.forEach(t => t.stop());
}
