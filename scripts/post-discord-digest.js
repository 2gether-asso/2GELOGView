// Poste le programme de la semaine dans un salon Discord via webhook (V3.1) - lancé chaque lundi
// matin par .github/workflows/weekly-prog.yml (et manuellement depuis l'onglet Actions).
//
// L'image est dessinée par src/services/ProgRenderer.js, le MÊME moteur que le Prog Builder du
// site (Espace Admin) : l'aperçu du Builder avec les réglages CONFIG.PROG_BUILDER.DEFAULTS est
// donc exactement ce qui sera posté ici. Pour changer le style du post automatique, réglez le
// Builder puis "Copier comme réglages par défaut" et collez le bloc dans src/config.js.
//
// Secrets GitHub Actions (Settings → Secrets and variables → Actions) :
//  - DISCORD_WEBHOOK_URL (requis) : Discord → Paramètres du salon → Intégrations → Webhooks.
//    Absent : le script s'arrête proprement, le post est juste "pas encore activé".
//  - DISCORD_MEMBER_ROLE_ID (optionnel) : rôle mentionné ; à défaut CONFIG.PROG_BUILDER.MEMBER_ROLE_ID.
// Variable d'environnement optionnelle WEEK_OFFSET (0 = semaine en cours, 1 = suivante).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Papa from 'papaparse';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import { CONFIG } from '../src/config.js';
import { EventGenerator } from '../src/services/EventGenerator.js';
import { getWeekRange, bucketWeekEvents, renderProgImage } from '../src/services/ProgRenderer.js';

const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;
const MEMBER_ROLE_ID = process.env.DISCORD_MEMBER_ROLE_ID || CONFIG.PROG_BUILDER.MEMBER_ROLE_ID;
const WEEK_OFFSET = parseInt(process.env.WEEK_OFFSET || '0', 10) || 0;
const DRY_RUN_OUTPUT = process.env.DRY_RUN_OUTPUT; // chemin .png : génère sans poster (test local)
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Police de marque embarquée (assets/fonts, OFL) : sans elle, le runner retomberait sur une
// police système quelconque et le post ne ressemblerait pas à l'aperçu du Builder.
for (const weight of [500, 600, 700, 800]) {
    GlobalFonts.registerFromPath(path.join(REPO_ROOT, `assets/fonts/PlusJakartaSans-${weight}.ttf`), 'Plus Jakarta Sans');
}

const env = {
    createCanvas,
    // Les assets sont référencés "./assets/..." (relatifs à la racine du site = racine du dépôt).
    loadImage: (src) => loadImage(path.join(REPO_ROOT, src)),
    font: "'Plus Jakarta Sans', sans-serif"
};

async function main() {
    if (!WEBHOOK_URL && !DRY_RUN_OUTPUT) {
        console.log("DISCORD_WEBHOOK_URL non configuré (secret GitHub Actions absent) : post hebdomadaire ignoré.");
        return;
    }

    const res = await fetch(CONFIG.CSV_URL);
    if (!res.ok) throw new Error(`Échec du téléchargement du CSV : HTTP ${res.status}`);
    const { data: rows } = Papa.parse(await res.text(), { header: true, skipEmptyLines: true });

    const instances = [];
    rows.forEach(row => {
        if (!row["Nom de l'event"]?.trim()) return;
        try { instances.push(...EventGenerator.generate(row)); } catch { /* ligne invalide ignorée */ }
    });

    const { monday, sunday, weekNumber } = getWeekRange(new Date(), WEEK_OFFSET);
    const eventsByDay = bucketWeekEvents(instances, monday);
    const sessions = eventsByDay.flat().length;
    const canvas = await renderProgImage(env, { monday, sunday, weekNumber, eventsByDay, options: CONFIG.PROG_BUILDER.DEFAULTS });
    const pngBuffer = canvas.toBuffer('image/png');

    if (DRY_RUN_OUTPUT) {
        const { writeFile } = await import('node:fs/promises');
        await writeFile(DRY_RUN_OUTPUT, pngBuffer);
        console.log(`Image générée (semaine ${weekNumber}, ${sessions} session(s)) : ${DRY_RUN_OUTPUT}`);
        return;
    }

    const roleMention = MEMBER_ROLE_ID ? `<@&${MEMBER_ROLE_ID}>\n` : '';
    const siteUrl = CONFIG.SITE_URL.replace(/\/$/, '');
    const content = `${roleMention}📅 **Programme de la semaine ${weekNumber}** — le planning complet en temps réel sur ${siteUrl}`;

    const form = new FormData();
    form.append('payload_json', JSON.stringify({ content, allowed_mentions: { parse: ['roles'] } }));
    form.append('files[0]', new Blob([pngBuffer], { type: 'image/png' }), `programme-semaine-${weekNumber}.png`);

    const webhookRes = await fetch(WEBHOOK_URL, { method: 'POST', body: form });
    if (!webhookRes.ok) throw new Error(`Webhook Discord : HTTP ${webhookRes.status} — ${await webhookRes.text()}`);
    console.log(`Programme (semaine ${weekNumber}, ${sessions} session(s)) posté sur Discord.`);
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
