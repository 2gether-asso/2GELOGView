// Rendu de l'image "Programme de la semaine" (V3.1) - PARTAGÉ entre le Prog Builder du site
// (navigateur, <canvas>) et le post automatique hebdomadaire (CI, @napi-rs/canvas, voir
// scripts/post-discord-digest.js). Aucune dépendance au DOM ni à Node ici : tout ce qui diffère
// entre les deux environnements (création de canvas, chargement d'image, police) est injecté via
// `env`, pour garantir que l'aperçu du Builder et l'image postée le lundi soient identiques.
//
// Les images utilisées sont UNIQUEMENT des assets locaux du dépôt (assets/img/...) : une image
// distante (affiche TMDB, CDN Discord) "tainterait" le canvas côté navigateur (export PNG bloqué
// par CORS) et ne serait pas forcément joignable en CI.
import { CONFIG } from '../config.js';

export const PROG_BACKGROUNDS = {
    gradient:  { label: 'Dégradé',   image: null },
    gaming:    { label: 'Gaming',    image: './assets/img/default/Gaming Banner.png' },
    movie:     { label: 'Cinéma',    image: './assets/img/default/Movie Banner.png' },
    special:   { label: 'Spécial',   image: './assets/img/default/Spécial Banner.png' },
    mystery:   { label: 'Mystère',   image: './assets/img/default/Mystery Banner.png' },
    bravery:   { label: 'Bravery',   image: './assets/img/default/Bravery Banner.png' },
    valentine: { label: 'St Valentin', image: './assets/img/default/Valentine Banner.png' },
    gazette:   { label: 'Gazette',   image: './assets/img/default/Gazette Banner2026.png' }
};

export const PROG_ACCENTS = ['#6366f1', '#5865f2', '#4fc4e8', '#e84f4f', '#e8c44f', '#79bd57', '#e342de', '#f97316'];

const LOGO = './assets/img/icon.png';
const WIDTH = 1080;
const PAD = 56;
const DAY_LABELS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const HEADER_BASE = 300;
const HEADLINE_HEIGHT = 56;
const DAY_HEADER = 58;
const CARD_HEIGHT = 104;
const CARD_GAP = 12;
const EMPTY_DAY = 46;
const DAY_GAP = 22;
const FOOTER = 96;
const NOTE_LINE = 36;

// ---------------------------------------------------------------------------------------------
// Semaine & sélection des événements (utilisés tels quels par le Builder ET le script CI).
// ---------------------------------------------------------------------------------------------

export function isoWeekNumber(date) {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
}

/** Lundi -> dimanche de la semaine ISO contenant `date`, décalée de `offsetWeeks` semaines. */
export function getWeekRange(date = new Date(), offsetWeeks = 0) {
    const day = date.getDay();
    const diffToMonday = day === 0 ? -6 : 1 - day;
    const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate() + diffToMonday + offsetWeeks * 7);
    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
    return { monday, sunday, weekNumber: isoWeekNumber(monday) };
}

function localDayStr(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Clé stable d'une session dans une semaine (exclusions du Builder). */
export function progEventKey(e) {
    return `${e.start}|${e.title}`;
}

/**
 * Sessions réelles de la semaine (ni annulées ni "Prévu"), réparties lundi -> dimanche et triées
 * par heure. `excludedKeys` : sessions décochées dans le Builder.
 * @returns {Array<Array<Object>>} 7 tableaux (0 = lundi)
 */
export function bucketWeekEvents(events, monday, excludedKeys = []) {
    const excluded = new Set(excludedKeys);
    const dayStrs = Array.from({ length: 7 }, (_, i) => localDayStr(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i)));
    const buckets = dayStrs.map(() => []);
    events.forEach(e => {
        if (e.isCanceled || e.isPlanned || excluded.has(progEventKey(e))) return;
        const idx = dayStrs.indexOf(e.start.split('T')[0]);
        if (idx !== -1) buckets[idx].push(e);
    });
    buckets.forEach(b => b.sort((a, c) => a.start.localeCompare(c.start)));
    return buckets;
}

/** Toutes les sessions candidates de la semaine (y compris exclues), pour la liste du Builder. */
export function listWeekEvents(events, monday) {
    return bucketWeekEvents(events, monday).flat();
}

// ---------------------------------------------------------------------------------------------
// Dessin
// ---------------------------------------------------------------------------------------------

function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

function fitText(ctx, text, maxWidth) {
    if (ctx.measureText(text).width <= maxWidth) return text;
    let s = text;
    while (s.length > 1 && ctx.measureText(s + '…').width > maxWidth) s = s.slice(0, -1);
    return s.trimEnd() + '…';
}

function wrapText(ctx, text, maxWidth, maxLines) {
    const words = text.split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '';
    for (const word of words) {
        const test = line ? `${line} ${word}` : word;
        if (ctx.measureText(test).width > maxWidth && line) {
            lines.push(line);
            line = word;
            if (lines.length === maxLines) break;
        } else {
            line = test;
        }
    }
    if (lines.length < maxLines && line) lines.push(line);
    if (lines.length === maxLines && words.join(' ') !== lines.join(' ')) {
        lines[maxLines - 1] = fitText(ctx, lines[maxLines - 1] + ' …', maxWidth);
    }
    return lines;
}

function hexToRgba(hex, alpha) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return `rgba(99,102,241,${alpha})`;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

/** Image recadrée "cover" dans le rectangle (x, y, w, h). */
function drawCover(ctx, img, x, y, w, h) {
    const scale = Math.max(w / img.width, h / img.height);
    const sw = w / scale;
    const sh = h / scale;
    ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
}

/**
 * Flou "pauvre" mais universel : réduction très forte puis agrandissement lissé. ctx.filter
 * n'est pas supporté partout (Safari) - ce procédé donne le même rendu dans tous les navigateurs
 * et en CI.
 */
function drawBlurred(env, ctx, img, x, y, w, h) {
    const small = env.createCanvas(Math.max(8, Math.round(w / 24)), Math.max(8, Math.round(h / 24)));
    const sctx = small.getContext('2d');
    sctx.imageSmoothingEnabled = true;
    drawCover(sctx, img, 0, 0, small.width, small.height);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(small, x, y, w, h);
    ctx.restore();
}

/** Bannière fondue vers la gauche (côté droit d'une carte). */
function drawFadedBanner(env, ctx, img, x, y, w, h, radius) {
    const tmp = env.createCanvas(w, h);
    const tctx = tmp.getContext('2d');
    drawCover(tctx, img, 0, 0, w, h);
    tctx.globalCompositeOperation = 'destination-in';
    const grad = tctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.45, 'rgba(0,0,0,0.18)');
    grad.addColorStop(1, 'rgba(0,0,0,0.6)');
    tctx.fillStyle = grad;
    tctx.fillRect(0, 0, w, h);
    ctx.save();
    roundRect(ctx, x, y, w, h, radius);
    ctx.clip();
    ctx.drawImage(tmp, x, y);
    ctx.restore();
}

function formatHeaderDate(d) {
    return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
}

function computeHeight(eventsByDay, options, noteLines) {
    let h = HEADER_BASE + (options.headline ? HEADLINE_HEIGHT : 0);
    eventsByDay.forEach(day => {
        if (day.length === 0 && !options.showEmptyDays) return;
        h += DAY_HEADER;
        h += day.length > 0 ? day.length * CARD_HEIGHT + (day.length - 1) * CARD_GAP : EMPTY_DAY;
        h += DAY_GAP;
    });
    if (noteLines.length > 0) h += 40 + noteLines.length * NOTE_LINE + 16;
    return h + FOOTER;
}

/**
 * Dessine le programme de la semaine.
 * @param {Object} env
 * @param {(w:number,h:number)=>any} env.createCanvas
 * @param {(src:string)=>Promise<any|null>} env.loadImage - chemin "./assets/..." ; null si échec
 * @param {string} env.font - famille CSS (ex: "'Plus Jakarta Sans', sans-serif")
 * @param {Object} params
 * @param {Date} params.monday
 * @param {Date} params.sunday
 * @param {number} params.weekNumber
 * @param {Array<Array<Object>>} params.eventsByDay - voir bucketWeekEvents
 * @param {Object} params.options - voir CONFIG.PROG_BUILDER.DEFAULTS
 * @returns {Promise<any>} le canvas dessiné
 */
export async function renderProgImage(env, { monday, sunday, weekNumber, eventsByDay, options: rawOptions }) {
    const options = { ...CONFIG.PROG_BUILDER.DEFAULTS, ...rawOptions };
    const FONT = env.font;
    const accent = options.accent || '#6366f1';
    const totalSessions = eventsByDay.reduce((n, d) => n + d.length, 0);

    // Préchargement de toutes les images nécessaires (en parallèle).
    const bgDef = PROG_BACKGROUNDS[options.background] || PROG_BACKGROUNDS.gradient;
    const wanted = new Set([LOGO]);
    if (bgDef.image) wanted.add(bgDef.image);
    eventsByDay.flat().forEach(e => {
        if (e.img) wanted.add(`./assets/img/badges/${e.img}`);
        if (options.showBanners && typeof e.image === 'string' && e.image.startsWith('./assets/')) wanted.add(e.image);
    });
    const images = new Map();
    await Promise.all([...wanted].map(async src => images.set(src, await env.loadImage(src).catch(() => null))));

    // Mesure du texte de la note (dépend de la police) sur un canvas jetable.
    const measureCtx = env.createCanvas(10, 10).getContext('2d');
    measureCtx.font = `600 24px ${FONT}`;
    const noteLines = options.note ? wrapText(measureCtx, options.note, WIDTH - PAD * 2 - 56, 4) : [];

    const height = computeHeight(eventsByDay, options, noteLines);
    const canvas = env.createCanvas(WIDTH, height);
    const ctx = canvas.getContext('2d');

    // --- Fond --------------------------------------------------------------------------------
    const base = ctx.createLinearGradient(0, 0, 0, height);
    base.addColorStop(0, '#0f172a');
    base.addColorStop(1, '#05070b');
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, WIDTH, height);

    const bgImg = bgDef.image ? images.get(bgDef.image) : null;
    if (bgImg) {
        ctx.globalAlpha = 0.45;
        drawBlurred(env, ctx, bgImg, 0, 0, WIDTH, height);
        ctx.globalAlpha = 1;
        // Bannière nette en tête, fondue vers le bas.
        const headerH = HEADER_BASE + 60;
        ctx.save();
        ctx.globalAlpha = 0.35;
        drawCover(ctx, bgImg, 0, 0, WIDTH, headerH);
        ctx.restore();
        const fade = ctx.createLinearGradient(0, 0, 0, headerH);
        fade.addColorStop(0, 'rgba(5,7,11,0.25)');
        fade.addColorStop(1, 'rgba(5,7,11,0.0)');
        ctx.fillStyle = fade;
        ctx.fillRect(0, 0, WIDTH, headerH);
        const veil = ctx.createLinearGradient(0, 0, 0, height);
        veil.addColorStop(0, 'rgba(5,7,11,0.15)');
        veil.addColorStop(Math.min(0.99, (headerH) / height), 'rgba(5,7,11,0.78)');
        veil.addColorStop(1, 'rgba(5,7,11,0.92)');
        ctx.fillStyle = veil;
        ctx.fillRect(0, 0, WIDTH, height);
    }

    // Halo d'accent.
    const glow = ctx.createRadialGradient(WIDTH * 0.15, 0, 0, WIDTH * 0.15, 0, 700);
    glow.addColorStop(0, hexToRgba(accent, 0.35));
    glow.addColorStop(1, hexToRgba(accent, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, WIDTH, Math.min(height, 900));

    // --- En-tête -----------------------------------------------------------------------------
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    const logo = images.get(LOGO);
    let brandX = PAD;
    if (logo) {
        ctx.save();
        roundRect(ctx, PAD, 52, 64, 64, 16);
        ctx.clip();
        ctx.drawImage(logo, PAD, 52, 64, 64);
        ctx.restore();
        brandX = PAD + 84;
    }
    ctx.fillStyle = '#f8fafc';
    ctx.font = `800 34px ${FONT}`;
    ctx.fillText('2GETHER', brandX, 82);
    ctx.fillStyle = hexToRgba(accent, 1);
    ctx.font = `800 18px ${FONT}`;
    ctx.fillText('PROGRAMME DE LA SEMAINE', brandX, 110);

    // Pastille "N sessions" à droite.
    const pill = `${totalSessions} session${totalSessions > 1 ? 's' : ''}`;
    ctx.font = `800 22px ${FONT}`;
    const pillW = ctx.measureText(pill).width + 40;
    ctx.fillStyle = hexToRgba(accent, 0.22);
    roundRect(ctx, WIDTH - PAD - pillW, 62, pillW, 46, 23);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(accent, 0.6);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.fillText(pill, WIDTH - PAD - pillW / 2, 93);
    ctx.textAlign = 'left';

    ctx.fillStyle = '#ffffff';
    ctx.font = `900 84px ${FONT}`;
    ctx.fillText(`Semaine ${weekNumber}`, PAD, 222);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = `600 30px ${FONT}`;
    ctx.fillText(`Du lundi ${formatHeaderDate(monday)} au dimanche ${formatHeaderDate(sunday)}`, PAD, 268, WIDTH - PAD * 2);

    let y = HEADER_BASE;
    if (options.headline) {
        ctx.fillStyle = hexToRgba(accent, 1);
        ctx.font = `800 36px ${FONT}`;
        ctx.fillText(fitText(ctx, options.headline, WIDTH - PAD * 2), PAD, y + 30);
        y += HEADLINE_HEIGHT;
    }

    // --- Jours -------------------------------------------------------------------------------
    eventsByDay.forEach((dayEvents, i) => {
        if (dayEvents.length === 0 && !options.showEmptyDays) return;
        const dayDate = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
        const hasEvents = dayEvents.length > 0;

        ctx.fillStyle = hasEvents ? hexToRgba(accent, 1) : 'rgba(255,255,255,0.15)';
        roundRect(ctx, PAD, y + 12, 8, 32, 4);
        ctx.fill();
        ctx.fillStyle = hasEvents ? '#f8fafc' : '#64748b';
        ctx.font = `900 28px ${FONT}`;
        const label = `${DAY_LABELS[i].toUpperCase()} ${dayDate.getDate()}`;
        ctx.fillText(label, PAD + 24, y + 40);
        const labelW = ctx.measureText(label).width;
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        ctx.fillRect(PAD + 24 + labelW + 20, y + 30, WIDTH - PAD - (PAD + 24 + labelW + 20), 2);
        y += DAY_HEADER;

        if (!hasEvents) {
            ctx.fillStyle = '#475569';
            ctx.font = `italic 500 22px ${FONT}`;
            ctx.fillText('Rien de prévu', PAD + 24, y + 26);
            y += EMPTY_DAY + DAY_GAP;
            return;
        }

        dayEvents.forEach((e, idx) => {
            const x = PAD;
            const w = WIDTH - PAD * 2;
            const col = e.col || accent;

            // Carte "verre".
            ctx.fillStyle = 'rgba(15,23,42,0.72)';
            roundRect(ctx, x, y, w, CARD_HEIGHT, 20);
            ctx.fill();
            ctx.fillStyle = hexToRgba(col, 0.10);
            roundRect(ctx, x, y, w, CARD_HEIGHT, 20);
            ctx.fill();

            const banner = options.showBanners && typeof e.image === 'string' ? images.get(e.image) : null;
            if (banner) drawFadedBanner(env, ctx, banner, x + w - 360, y, 360, CARD_HEIGHT, 20);

            ctx.strokeStyle = 'rgba(255,255,255,0.09)';
            ctx.lineWidth = 1.5;
            roundRect(ctx, x, y, w, CARD_HEIGHT, 20);
            ctx.stroke();

            // Liseré de couleur du type.
            ctx.save();
            roundRect(ctx, x, y, w, CARD_HEIGHT, 20);
            ctx.clip();
            ctx.fillStyle = col;
            ctx.fillRect(x, y, 7, CARD_HEIGHT);
            ctx.restore();

            // Icône du type.
            const badge = e.img ? images.get(`./assets/img/badges/${e.img}`) : null;
            const iconX = x + 28;
            const iconY = y + (CARD_HEIGHT - 64) / 2;
            ctx.fillStyle = hexToRgba(col, 0.18);
            roundRect(ctx, iconX, iconY, 64, 64, 16);
            ctx.fill();
            if (badge) ctx.drawImage(badge, iconX + 8, iconY + 8, 48, 48);

            // Heure.
            const timeX = iconX + 88;
            ctx.fillStyle = hexToRgba(accent, 1);
            ctx.font = `900 30px ${FONT}`;
            const time = e.allDay || !e.heure ? 'Journée' : e.heure.replace(':', 'h');
            ctx.fillText(time, timeX, y + 60);

            // Titre + sous-ligne.
            const textX = timeX + 130;
            const textMax = x + w - textX - 28;
            ctx.fillStyle = '#ffffff';
            ctx.font = `800 30px ${FONT}`;
            ctx.fillText(fitText(ctx, e.title, textMax), textX, y + 46);

            const host = (e.meta?.host || e.meta?.orga || CONFIG.DEFAULT_HOST).trim();
            const subParts = [e.type, e.episode || e.sub, host ? `par ${host}` : null].filter(Boolean);
            ctx.fillStyle = '#94a3b8';
            ctx.font = `600 21px ${FONT}`;
            ctx.fillText(fitText(ctx, subParts.join('  ·  '), textMax), textX, y + 78);

            y += CARD_HEIGHT + (idx < dayEvents.length - 1 ? CARD_GAP : 0);
        });
        y += DAY_GAP;
    });

    // --- Note libre --------------------------------------------------------------------------
    if (noteLines.length > 0) {
        y += 8;
        const boxH = 32 + noteLines.length * NOTE_LINE;
        ctx.fillStyle = hexToRgba(accent, 0.14);
        roundRect(ctx, PAD, y, WIDTH - PAD * 2, boxH, 18);
        ctx.fill();
        ctx.fillStyle = hexToRgba(accent, 1);
        ctx.fillRect(PAD, y + 14, 6, boxH - 28);
        ctx.fillStyle = '#e2e8f0';
        ctx.font = `600 24px ${FONT}`;
        noteLines.forEach((line, li) => ctx.fillText(line, PAD + 32, y + 42 + li * NOTE_LINE));
        y += boxH + 16;
    }

    // --- Pied --------------------------------------------------------------------------------
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(PAD, height - FOOTER + 16, WIDTH - PAD * 2, 2);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = `700 22px ${FONT}`;
    ctx.fillText(CONFIG.SITE_URL.replace(/^https?:\/\//, '').replace(/\/$/, ''), PAD, height - 36);
    ctx.fillStyle = '#64748b';
    ctx.font = `500 19px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText('Programme sous réserve de modifications', WIDTH - PAD, height - 36);
    ctx.textAlign = 'left';

    return canvas;
}
