// Rendu de l'image "Programme" (V3.1, étendu en V3.3) - PARTAGÉ entre le Prog Builder du site
// (navigateur, <canvas>) et l'API (@napi-rs/canvas, voir server/src/services/prog.js : posts
// manuels, programmés, mises à jour automatiques et post du lundi). Aucune dépendance au DOM ni à
// Node ici : tout ce qui diffère entre les deux environnements est injecté via `env` :
//   env.createCanvas(w, h), env.font
//   env.loadImage(src)        - src = "./assets/..." (dépôt), "asset:12" (image envoyée sur l'API)
//                               ou "https://image.tmdb.org/..." (affiche TMDB, via le proxy de l'API)
//   env.resolvePoster?(event) - URL d'affiche TMDB d'un film/série (optionnel)
//   env.qrMatrix?(text)       - {size, data} du QR code (optionnel)
// pour garantir que l'aperçu du Builder et l'image postée soient identiques.
import { CONFIG } from '../config.js';
import { embedFileName } from '../utils/EmbedId.js';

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

export const PROG_FORMATS = {
    portrait: { label: 'Portrait (Discord)', width: 1080, height: null },
    square:   { label: 'Carré 1:1', width: 1080, height: 1080 },
    story:    { label: 'Story 9:16', width: 1080, height: 1920 },
    banner:   { label: 'Bannière 16:9', width: 1920, height: 1080 }
};

export const PROG_RANGES = {
    week: 'Semaine',
    weekend: 'Week-end',
    twoWeeks: '2 semaines',
    month: 'Mois',
    custom: 'Dates libres'
};

export const PROG_DENSITIES = { auto: 'Automatique', large: 'Aérée', comfortable: 'Normale', compact: 'Compacte' };

export const DEFAULT_MESSAGE_TEMPLATE = '{role}📅 **{titre}** — le planning complet en temps réel sur {lien}';

/** Réglages d'un préréglage (style + message) : tout sauf la période et les choix par session. */
export const PROG_DEFAULT_OPTIONS = {
    ...CONFIG.PROG_BUILDER.DEFAULTS,
    format: 'portrait',
    density: 'auto',
    showCanceled: false,
    posterSource: 'local',
    showQr: false,
    partnerLogos: [],
    title: '',
    messageTemplate: DEFAULT_MESSAGE_TEMPLATE,
    appendLinks: false,
    autoUpdate: true
};

const LOGO = './assets/img/icon.png';
const WIDTH = 1080;
const PAD = 56;
const DAY_LABELS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const DENSITY = {
    large:       { card: 136, gap: 14, title: 36, sub: 23, time: 34, icon: 76, banner: 420 },
    comfortable: { card: 104, gap: 12, title: 30, sub: 21, time: 30, icon: 64, banner: 360 },
    compact:     { card: 76,  gap: 8,  title: 25, sub: 18, time: 25, icon: 48, banner: 280 }
};
const HEADER_BASE = 300;
const HEADLINE_HEIGHT = 56;
const DAY_HEADER = 58;
const EMPTY_DAY = 46;
const DAY_GAP = 22;
const NOTE_LINE = 36;
const TMDB_CATEGORIES = new Set(['visionnage', 'hors prog']);

// ---------------------------------------------------------------------------------------------
// Périodes & sélection des événements (utilisées telles quelles par le Builder ET l'API).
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

export function localDayStr(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseDay(str) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str || '');
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const fmtDay = (d) => `${d.getDate()} ${MONTHS[d.getMonth()]}`;

/**
 * Période couverte par une image. `range` : {kind, offset} (relatif à `now`, ex: post du lundi)
 * ou {kind, start, end} en dates absolues "YYYY-MM-DD" (posts enregistrés/programmés).
 * @returns {{kind: string, start: Date, end: Date, days: number, weekNumber: number, title: string, period: string, brand: string, startStr: string, endStr: string}}
 */
export function resolveRange(range = {}, now = new Date()) {
    const kind = PROG_RANGES[range.kind] ? range.kind : 'week';
    const offset = Number(range.offset) || 0;
    let start;
    let end;
    const absStart = parseDay(range.start);
    const absEnd = parseDay(range.end);
    if (absStart && absEnd && absEnd >= absStart) {
        start = absStart;
        end = absEnd.getTime() - absStart.getTime() > 61 * 86400000 ? addDays(absStart, 61) : absEnd;
    } else if (kind === 'weekend') {
        const { monday } = getWeekRange(now, offset);
        start = addDays(monday, 4);
        end = addDays(monday, 6);
    } else if (kind === 'twoWeeks') {
        start = getWeekRange(now, offset).monday;
        end = addDays(start, 13);
    } else if (kind === 'month') {
        start = new Date(now.getFullYear(), now.getMonth() + offset, 1);
        end = new Date(start.getFullYear(), start.getMonth() + 1, 0);
    } else {
        start = getWeekRange(now, offset).monday;
        end = addDays(start, 6);
    }
    const days = Math.round((end - start) / 86400000) + 1;
    const weekNumber = isoWeekNumber(start);
    const monthName = MONTHS[start.getMonth()];
    let title;
    let brand;
    if (kind === 'week' && days === 7 && start.getDay() === 1) {
        title = `Semaine ${weekNumber}`;
        brand = 'PROGRAMME DE LA SEMAINE';
    } else if (kind === 'weekend') {
        title = 'Ce week-end';
        brand = 'PROGRAMME DU WEEK-END';
    } else if (kind === 'month' && start.getDate() === 1 && days >= 28) {
        title = monthName.charAt(0).toUpperCase() + monthName.slice(1);
        brand = `PROGRAMME DU MOIS · ${start.getFullYear()}`;
    } else if (kind === 'twoWeeks') {
        title = `Semaines ${weekNumber} & ${isoWeekNumber(addDays(start, 7))}`;
        brand = 'PROGRAMME DES 2 SEMAINES';
    } else {
        title = 'Au programme';
        brand = 'PROGRAMME';
    }
    const period = days === 1
        ? `Le ${DAY_LABELS[(start.getDay() + 6) % 7].toLowerCase()} ${fmtDay(start)}`
        : `Du ${DAY_LABELS[(start.getDay() + 6) % 7].toLowerCase()} ${fmtDay(start)} au ${DAY_LABELS[(end.getDay() + 6) % 7].toLowerCase()} ${fmtDay(end)}`;
    return { kind, start, end, days, weekNumber, title, period, brand, startStr: localDayStr(start), endStr: localDayStr(end) };
}

/** Clé stable d'une session (exclusions, mise en avant et textes personnalisés du Builder). */
export function progEventKey(e) {
    return `${e.start}|${e.title}`;
}

/**
 * Sessions de la période, réparties par jour et triées par heure. Les sessions "Prévu" sont
 * toujours exclues ; les annulées/reportées seulement si `showCanceled` (affichées avec un tampon).
 * @returns {Array<Array<Object>>} un tableau par jour de la période
 */
export function bucketRangeEvents(events, start, days, { excludedKeys = [], showCanceled = false } = {}) {
    const excluded = new Set(excludedKeys);
    const dayStrs = Array.from({ length: days }, (_, i) => localDayStr(addDays(start, i)));
    const indexOf = new Map(dayStrs.map((d, i) => [d, i]));
    const buckets = dayStrs.map(() => []);
    events.forEach(e => {
        if (e.isPlanned || (e.isCanceled && !showCanceled) || excluded.has(progEventKey(e))) return;
        const idx = indexOf.get(e.start.split('T')[0]);
        if (idx !== undefined) buckets[idx].push(e);
    });
    buckets.forEach(b => b.sort((a, c) => a.start.localeCompare(c.start)));
    return buckets;
}

/** Compatibilité V3.1 : 7 jours à partir du lundi. */
export function bucketWeekEvents(events, monday, excludedKeys = []) {
    return bucketRangeEvents(events, monday, 7, { excludedKeys });
}

/** Toutes les sessions candidates de la période (y compris exclues et annulées), pour la liste du Builder. */
export function listRangeEvents(events, start, days) {
    return bucketRangeEvents(events, start, days, { showCanceled: true }).flat();
}

export function listWeekEvents(events, monday) {
    return listRangeEvents(events, monday, 7).filter(e => !e.isCanceled);
}

// ---------------------------------------------------------------------------------------------
// Message Discord & contrôles avant envoi
// ---------------------------------------------------------------------------------------------

export function eventHost(e) {
    return String(e.meta?.host || e.meta?.orga || CONFIG.DEFAULT_HOST || '').trim();
}

function sessionLine(e) {
    const time = e.allDay || !e.heure ? '' : `${e.heure.replace(':', 'h')} — `;
    return `• ${time}**${e.title}**${e.isCanceled ? ' ~~annulé~~' : ''}`;
}

/**
 * Message qui accompagne l'image. Variables : {role} {titre} {semaine} {periode} {debut} {fin}
 * {nb_sessions} {lien} {liste}.
 */
export function buildProgMessage({ template, range, eventsByDay, roleId = '', siteUrl = CONFIG.SITE_URL, appendLinks = false }) {
    const site = siteUrl.replace(/\/$/, '');
    const active = eventsByDay.flat().filter(e => !e.isCanceled);
    const list = eventsByDay.map((day, i) => {
        if (day.length === 0) return null;
        const d = addDays(range.start, i);
        return `**${DAY_LABELS[(d.getDay() + 6) % 7]} ${d.getDate()}**\n${day.map(sessionLine).join('\n')}`;
    }).filter(Boolean).join('\n');
    const vars = {
        role: roleId ? `<@&${roleId}>\n` : '',
        titre: range.kind === 'week' ? `Programme de la ${range.title.toLowerCase()}` : `${range.title} — ${range.period.toLowerCase()}`,
        semaine: String(range.weekNumber),
        periode: range.period,
        debut: fmtDay(range.start),
        fin: fmtDay(range.end),
        nb_sessions: String(active.length),
        lien: site,
        liste: list
    };
    let text = String(template || DEFAULT_MESSAGE_TEMPLATE).replace(/\{(\w+)\}/g, (all, key) => (key in vars ? vars[key] : all));
    if (appendLinks) {
        // Liens nus (jamais en [texte](url)) : Discord les déplie en cartes d'aperçu.
        const links = active.map(e => `${site}/e/${embedFileName(e.id)}.html`);
        for (const link of links) {
            if (text.length + link.length + 1 > 1990) break;
            text += `\n${link}`;
        }
    }
    return text.slice(0, 2000);
}

/** Points à vérifier avant d'envoyer (affichés dans le Builder, jamais bloquants). */
export function checkProgWarnings({ eventsByDay, options = {}, featuredKey = null, overrides = {}, message = '' }) {
    const warnings = [];
    const all = eventsByDay.flat();
    const active = all.filter(e => !e.isCanceled);
    if (active.length === 0) warnings.push({ level: 'warn', text: 'Aucune session sur la période : l’image sera vide.' });
    const noTime = active.filter(e => e.allDay || !e.heure);
    if (noTime.length) warnings.push({ level: 'info', text: `${noTime.length} session(s) sans heure (affichées « Journée ») : ${noTime.slice(0, 3).map(e => e.title).join(', ')}.` });
    eventsByDay.forEach(day => {
        const sessions = day.filter(e => !e.isCanceled && !e.allDay && e.heure);
        for (let i = 1; i < sessions.length; i++) {
            const prev = sessions[i - 1];
            const prevEnd = prev.end && prev.end.includes('T') ? prev.end : null;
            if (prevEnd && prevEnd > sessions[i].start) {
                warnings.push({ level: 'warn', text: `Chevauchement : « ${prev.title} » se termine après le début de « ${sessions[i].title} » (${sessions[i].start.slice(0, 10).split('-').reverse().join('/')}).` });
            }
        }
    });
    const limit = options.density === 'compact' ? 40 : 34;
    const long = all.filter(e => !overrides[progEventKey(e)]?.title && e.title.length > limit);
    if (long.length) warnings.push({ level: 'info', text: `Titre(s) peut-être tronqué(s) sur l’image : ${long.slice(0, 3).map(e => `« ${e.title} »`).join(', ')} — raccourcissez-les via ✏️.` });
    if (featuredKey && !all.some(e => progEventKey(e) === featuredKey)) warnings.push({ level: 'info', text: 'La session « à la une » ne fait plus partie de la sélection.' });
    if (all.some(e => e.isCanceled)) warnings.push({ level: 'info', text: 'Des sessions annulées/reportées sont affichées avec un tampon.' });
    if (message.length > 2000) warnings.push({ level: 'warn', text: 'Message Discord trop long (2000 caractères max) : il sera tronqué.' });
    return warnings;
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
    const words = String(text).split(/\s+/).filter(Boolean);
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
    return lines.map(l => fitText(ctx, l, maxWidth));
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

/** Image entière "contain" centrée dans le rectangle. */
function drawContain(ctx, img, x, y, w, h) {
    const scale = Math.min(w / img.width, h / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

/**
 * Flou "pauvre" mais universel : réduction très forte puis agrandissement lissé. ctx.filter
 * n'est pas supporté partout (Safari) - ce procédé donne le même rendu partout.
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
function drawFadedBanner(env, ctx, img, x, y, w, h, radius, strength = 0.6) {
    const tmp = env.createCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
    const tctx = tmp.getContext('2d');
    drawCover(tctx, img, 0, 0, tmp.width, tmp.height);
    tctx.globalCompositeOperation = 'destination-in';
    const grad = tctx.createLinearGradient(0, 0, tmp.width, 0);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.45, `rgba(0,0,0,${strength * 0.3})`);
    grad.addColorStop(1, `rgba(0,0,0,${strength})`);
    tctx.fillStyle = grad;
    tctx.fillRect(0, 0, tmp.width, tmp.height);
    ctx.save();
    roundRect(ctx, x, y, w, h, radius);
    ctx.clip();
    ctx.drawImage(tmp, x, y);
    ctx.restore();
}

function drawBackground(env, ctx, w, h, bgImg, accent) {
    const base = ctx.createLinearGradient(0, 0, 0, h);
    base.addColorStop(0, '#0f172a');
    base.addColorStop(1, '#05070b');
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, w, h);

    if (bgImg) {
        ctx.globalAlpha = 0.45;
        drawBlurred(env, ctx, bgImg, 0, 0, w, h);
        ctx.globalAlpha = 1;
        const headerH = Math.min(h, HEADER_BASE + 60);
        ctx.save();
        ctx.globalAlpha = 0.35;
        drawCover(ctx, bgImg, 0, 0, w, headerH);
        ctx.restore();
        const veil = ctx.createLinearGradient(0, 0, 0, h);
        veil.addColorStop(0, 'rgba(5,7,11,0.15)');
        veil.addColorStop(Math.min(0.99, headerH / h), 'rgba(5,7,11,0.78)');
        veil.addColorStop(1, 'rgba(5,7,11,0.92)');
        ctx.fillStyle = veil;
        ctx.fillRect(0, 0, w, h);
    }

    const glow = ctx.createRadialGradient(w * 0.15, 0, 0, w * 0.15, 0, 700);
    glow.addColorStop(0, hexToRgba(accent, 0.35));
    glow.addColorStop(1, hexToRgba(accent, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, Math.min(h, 900));
}

/** Tampon "ANNULÉ"/"REPORTÉ" incliné. */
function drawStamp(ctx, font, text, cx, cy, size = 1) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-0.16);
    ctx.font = `900 ${Math.round(26 * size)}px ${font}`;
    const w = ctx.measureText(text).width + 34 * size;
    const h = 46 * size;
    ctx.fillStyle = 'rgba(127,29,29,0.55)';
    roundRect(ctx, -w / 2, -h / 2, w, h, 10 * size);
    ctx.fill();
    ctx.strokeStyle = '#f87171';
    ctx.lineWidth = 3 * size;
    ctx.stroke();
    ctx.fillStyle = '#fecaca';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 0, 2 * size);
    ctx.restore();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
}

function drawPill(ctx, font, text, x, y, color, size = 16) {
    ctx.font = `900 ${size}px ${font}`;
    const w = ctx.measureText(text).width + size * 1.2;
    const h = size * 1.7;
    ctx.fillStyle = hexToRgba(color, 0.25);
    roundRect(ctx, x, y, w, h, h / 2);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(color, 0.8);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, x + size * 0.6, y + h * 0.7);
    return w;
}

function drawQr(ctx, matrix, x, y, size) {
    const quiet = 2;
    const cells = matrix.size + quiet * 2;
    const cell = size / cells;
    ctx.fillStyle = '#ffffff';
    roundRect(ctx, x, y, size, size, 10);
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    for (let r = 0; r < matrix.size; r++) {
        for (let c = 0; c < matrix.size; c++) {
            // Uint8Array (serveur) ou chaîne "0101..." : '0' est une chaîne non vide, donc vraie.
            const v = matrix.data[r * matrix.size + c];
            if (v === 1 || v === true || v === '1') {
                ctx.fillRect(x + (c + quiet) * cell, y + (r + quiet) * cell, Math.ceil(cell), Math.ceil(cell));
            }
        }
    }
}

/** URL d'image d'un événement exploitable par le canvas (asset du dépôt ou envoyé sur l'API). */
function localImageSrc(e) {
    if (typeof e.image !== 'string') return null;
    if (e.image.startsWith('./assets/')) return e.image;
    const m = /\/api\/v1\/assets\/(\d+)/.exec(e.image);
    if (m && CONFIG.API_URL && e.image.startsWith(CONFIG.API_URL)) return `asset:${m[1]}`;
    return null;
}

function timeLabel(e) {
    return e.allDay || !e.heure ? 'Journée' : e.heure.replace(':', 'h');
}

function stampLabel(e) {
    if (!e.isCanceled) return null;
    if (e.exception?.kind === 'reporté') return 'REPORTÉ';
    if (e.exception?.kind === 'annulé') return 'ANNULÉ';
    return /report[eé]/i.test(`${e.notes || ''} ${(e.tags || []).join(' ')}`) ? 'REPORTÉ' : 'ANNULÉ';
}

/** Modèles d'affichage des sessions (textes personnalisés, tampons, mise en avant). */
function buildViewModels(eventsByDay, { featuredKey, overrides = {} }) {
    return eventsByDay.map(day => day.map(e => {
        const key = progEventKey(e);
        const o = overrides[key] || {};
        const host = eventHost(e);
        const autoSub = [e.isCanceled && e.exception?.kind === 'reporté' ? null : e.type, e.episode || e.sub, host ? `par ${host}` : null].filter(Boolean).join('  ·  ');
        return {
            e,
            key,
            title: (o.title || e.title || '').trim(),
            sub: (o.sub ?? autoSub).trim(),
            time: timeLabel(e),
            col: e.col || null,
            stamp: stampLabel(e),
            moved: e.exception?.kind === 'déplacé',
            featured: key === featuredKey,
            banner: null
        };
    }));
}

function chooseDensity(requested, sessions) {
    if (requested && DENSITY[requested]) return requested;
    if (sessions <= 4) return 'large';
    if (sessions <= 10) return 'comfortable';
    return 'compact';
}

// --------------------------------------------------------------------------- disposition "liste"

function footerHeight(options, logosCount) {
    let h = 96;
    if (logosCount > 0) h += 84;
    if (options.showQr) h = Math.max(h, 190);
    return h;
}

function listHeight(vms, options, density, noteLines, logosCount) {
    const d = DENSITY[density];
    let h = HEADER_BASE + (options.headline ? HEADLINE_HEIGHT : 0);
    vms.forEach(day => {
        if (day.length === 0 && !options.showEmptyDays) return;
        h += DAY_HEADER;
        if (day.length === 0) h += EMPTY_DAY;
        else h += day.reduce((sum, vm) => sum + (vm.featured ? Math.round(d.card * 1.7) : d.card), 0) + (day.length - 1) * d.gap;
        h += DAY_GAP;
    });
    if (noteLines.length > 0) h += 40 + noteLines.length * NOTE_LINE + 16;
    return h + footerHeight(options, logosCount);
}

function drawHeader(ctx, FONT, images, ctxInfo, width) {
    const { range, options, accent, totalSessions } = ctxInfo;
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
    ctx.fillText(range.brand, brandX, 110);

    const pill = `${totalSessions} session${totalSessions > 1 ? 's' : ''}`;
    ctx.font = `800 22px ${FONT}`;
    const pillW = ctx.measureText(pill).width + 40;
    ctx.fillStyle = hexToRgba(accent, 0.22);
    roundRect(ctx, width - PAD - pillW, 62, pillW, 46, 23);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(accent, 0.6);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.fillText(pill, width - PAD - pillW / 2, 93);
    ctx.textAlign = 'left';

    ctx.fillStyle = '#ffffff';
    ctx.font = `900 84px ${FONT}`;
    ctx.fillText(fitText(ctx, options.title || range.title, width - PAD * 2), PAD, 222);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = `600 30px ${FONT}`;
    ctx.fillText(fitText(ctx, range.period, width - PAD * 2), PAD, 268);
}

function drawCard(env, ctx, FONT, images, vm, { x, y, w, h, density, accent }) {
    const d = DENSITY[density];
    const col = vm.col || accent;
    const scale = vm.featured ? 1.2 : 1;

    ctx.save();
    if (vm.stamp) ctx.globalAlpha = 0.55;
    ctx.fillStyle = 'rgba(15,23,42,0.72)';
    roundRect(ctx, x, y, w, h, 20);
    ctx.fill();
    ctx.fillStyle = hexToRgba(col, vm.featured ? 0.2 : 0.1);
    roundRect(ctx, x, y, w, h, 20);
    ctx.fill();

    const banner = vm.banner ? images.get(vm.banner) : null;
    if (banner) {
        const bw = vm.featured ? w * 0.62 : d.banner;
        drawFadedBanner(env, ctx, banner, x + w - bw, y, bw, h, 20, vm.featured ? 0.85 : 0.6);
    }

    ctx.strokeStyle = vm.featured ? hexToRgba(accent, 0.95) : 'rgba(255,255,255,0.09)';
    ctx.lineWidth = vm.featured ? 3 : 1.5;
    roundRect(ctx, x, y, w, h, 20);
    ctx.stroke();

    ctx.save();
    roundRect(ctx, x, y, w, h, 20);
    ctx.clip();
    ctx.fillStyle = col;
    ctx.fillRect(x, y, 7, h);
    ctx.restore();

    const iconSize = Math.round(d.icon * scale);
    const badge = vm.e.img ? images.get(`./assets/img/badges/${vm.e.img}`) : null;
    const iconX = x + 24;
    const iconY = y + (h - iconSize) / 2;
    ctx.fillStyle = hexToRgba(col, 0.18);
    roundRect(ctx, iconX, iconY, iconSize, iconSize, 14);
    ctx.fill();
    if (badge) ctx.drawImage(badge, iconX + iconSize * 0.125, iconY + iconSize * 0.125, iconSize * 0.75, iconSize * 0.75);

    const timeX = iconX + iconSize + 22;
    const titleSize = Math.round(d.title * scale);
    const subSize = Math.round(d.sub * scale);
    const timeSize = Math.round(d.time * scale);
    ctx.font = `900 ${timeSize}px ${FONT}`;
    const timeW = Math.max(ctx.measureText('00h00').width, ctx.measureText(vm.time).width);
    const textX = timeX + timeW + 26;
    const textMax = x + w - textX - (vm.stamp ? 190 : 28);

    let titleY;
    let subY;
    if (vm.featured) {
        drawPill(ctx, FONT, '★ À LA UNE', textX, y + 18, accent, 15);
        titleY = y + h / 2 + titleSize * 0.35;
        subY = titleY + subSize + 14;
    } else {
        titleY = y + h / 2 - (density === 'compact' ? 2 : 6);
        subY = y + h / 2 + subSize + (density === 'compact' ? 4 : 8);
    }

    ctx.fillStyle = hexToRgba(accent, 1);
    ctx.font = `900 ${timeSize}px ${FONT}`;
    ctx.fillText(vm.time, timeX, y + h / 2 + timeSize * 0.35);

    ctx.fillStyle = '#ffffff';
    ctx.font = `800 ${titleSize}px ${FONT}`;
    const title = fitText(ctx, vm.title, textMax);
    ctx.fillText(title, textX, titleY);
    if (vm.stamp) {
        const tw = ctx.measureText(title).width;
        ctx.fillRect(textX, titleY - titleSize * 0.32, tw, 3);
    }

    if (vm.sub) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = `600 ${subSize}px ${FONT}`;
        ctx.fillText(fitText(ctx, vm.sub, textMax), textX, subY);
    }
    ctx.restore();

    if (vm.moved && !vm.stamp) {
        ctx.font = `900 14px ${FONT}`;
        const label = 'NOUVELLE DATE';
        const pw = ctx.measureText(label).width + 18;
        drawPill(ctx, FONT, label, x + w - pw - 22, y + 12, '#f59e0b', 14);
    }
    if (vm.stamp) drawStamp(ctx, FONT, vm.stamp, x + w - 105, y + h / 2, density === 'compact' ? 0.8 : 1);
}

function drawFooter(ctx, FONT, images, { width, height, options, logos, qr }) {
    const footH = footerHeight(options, logos.length);
    const top = height - footH;
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(PAD, top + 16, width - PAD * 2, 2);

    const qrSize = 140;
    const rightLimit = options.showQr && qr ? width - PAD - qrSize - 24 : width - PAD;
    if (options.showQr && qr) {
        drawQr(ctx, qr, width - PAD - qrSize, top + 34, qrSize);
    }

    let textY = height - 36;
    if (logos.length) {
        let lx = PAD;
        const ly = top + 34;
        ctx.fillStyle = '#64748b';
        ctx.font = `700 15px ${FONT}`;
        ctx.fillText('AVEC', lx, ly + 34);
        lx += ctx.measureText('AVEC').width + 18;
        for (const img of logos) {
            const lw = Math.min(170, (img.width / img.height) * 56);
            if (lx + lw > rightLimit) break;
            drawContain(ctx, img, lx, ly, lw, 56);
            lx += lw + 24;
        }
    }
    ctx.fillStyle = '#cbd5e1';
    ctx.font = `700 22px ${FONT}`;
    ctx.fillText(CONFIG.SITE_URL.replace(/^https?:\/\//, '').replace(/\/$/, ''), PAD, textY);
    ctx.fillStyle = '#64748b';
    ctx.font = `500 19px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText(options.showQr && qr ? 'Sous réserve de modifications' : 'Programme sous réserve de modifications', rightLimit, textY);
    ctx.textAlign = 'left';
}

function renderList(env, images, info, density) {
    const { range, options, accent, vms, noteLines, logos, qr } = info;
    const FONT = env.font;
    const d = DENSITY[density];
    const height = listHeight(vms, options, density, noteLines, logos.length);
    const canvas = env.createCanvas(WIDTH, height);
    const ctx = canvas.getContext('2d');
    drawBackground(env, ctx, WIDTH, height, info.bgImg, accent);
    drawHeader(ctx, FONT, images, info, WIDTH);

    let y = HEADER_BASE;
    if (options.headline) {
        ctx.fillStyle = hexToRgba(accent, 1);
        ctx.font = `800 36px ${FONT}`;
        ctx.fillText(fitText(ctx, options.headline, WIDTH - PAD * 2), PAD, y + 30);
        y += HEADLINE_HEIGHT;
    }

    vms.forEach((day, i) => {
        if (day.length === 0 && !options.showEmptyDays) return;
        const dayDate = addDays(range.start, i);
        const hasEvents = day.length > 0;
        ctx.fillStyle = hasEvents ? hexToRgba(accent, 1) : 'rgba(255,255,255,0.15)';
        roundRect(ctx, PAD, y + 12, 8, 32, 4);
        ctx.fill();
        ctx.fillStyle = hasEvents ? '#f8fafc' : '#64748b';
        ctx.font = `900 28px ${FONT}`;
        const label = `${DAY_LABELS[(dayDate.getDay() + 6) % 7].toUpperCase()} ${dayDate.getDate()}${range.days > 7 ? ` ${MONTHS[dayDate.getMonth()].slice(0, 4).toUpperCase()}.` : ''}`;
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
        day.forEach((vm, idx) => {
            const h = vm.featured ? Math.round(d.card * 1.7) : d.card;
            drawCard(env, ctx, FONT, images, vm, { x: PAD, y, w: WIDTH - PAD * 2, h, density, accent });
            y += h + (idx < day.length - 1 ? d.gap : 0);
        });
        y += DAY_GAP;
    });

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
    }
    drawFooter(ctx, FONT, images, { width: WIDTH, height, options, logos, qr });
    return canvas;
}

// --------------------------------------------------------------------------- disposition "colonnes" (16:9)

function renderColumns(env, images, info, format) {
    const { range, options, accent, vms, noteLines, logos, qr } = info;
    const FONT = env.font;
    const W = format.width;
    const H = format.height;
    const canvas = env.createCanvas(W, H);
    const ctx = canvas.getContext('2d');
    drawBackground(env, ctx, W, H, info.bgImg, accent);
    drawHeader(ctx, FONT, images, info, W);

    const days = vms.map((day, i) => ({ day, date: addDays(range.start, i) })).filter(c => c.day.length > 0 || options.showEmptyDays);
    const top = options.headline ? 340 : 300;
    if (options.headline) {
        ctx.fillStyle = hexToRgba(accent, 1);
        ctx.font = `800 34px ${FONT}`;
        ctx.fillText(fitText(ctx, options.headline, W - PAD * 2), PAD, 318);
    }
    const footH = footerHeight(options, logos.length);
    const bottom = H - footH - (noteLines.length ? 64 : 10);
    const gap = 20;
    const n = Math.max(1, days.length);
    const colW = (W - PAD * 2 - gap * (n - 1)) / n;
    const maxCards = Math.max(1, ...days.map(c => c.day.length));
    const avail = bottom - top - 64;
    const cardH = Math.max(64, Math.min(170, (avail - (maxCards - 1) * 12) / maxCards));

    days.forEach((c, i) => {
        const x = PAD + i * (colW + gap);
        ctx.fillStyle = 'rgba(255,255,255,0.05)';
        roundRect(ctx, x, top, colW, bottom - top, 18);
        ctx.fill();
        ctx.fillStyle = c.day.length ? '#f8fafc' : '#64748b';
        ctx.font = `900 24px ${FONT}`;
        ctx.fillText(fitText(ctx, `${DAY_LABELS[(c.date.getDay() + 6) % 7].toUpperCase()} ${c.date.getDate()}`, colW - 28), x + 16, top + 40);
        ctx.fillStyle = hexToRgba(accent, c.day.length ? 1 : 0.25);
        ctx.fillRect(x + 16, top + 52, 36, 4);
        let y = top + 70;
        if (c.day.length === 0) {
            ctx.fillStyle = '#475569';
            ctx.font = `italic 500 18px ${FONT}`;
            ctx.fillText('Rien de prévu', x + 16, y + 24);
        }
        c.day.forEach(vm => {
            if (y + cardH > bottom - 8) return;
            const col = vm.col || accent;
            ctx.save();
            if (vm.stamp) ctx.globalAlpha = 0.55;
            ctx.fillStyle = vm.featured ? hexToRgba(accent, 0.22) : 'rgba(15,23,42,0.75)';
            roundRect(ctx, x + 10, y, colW - 20, cardH, 14);
            ctx.fill();
            const banner = vm.banner ? images.get(vm.banner) : null;
            if (banner) drawFadedBanner(env, ctx, banner, x + 10, y, colW - 20, cardH, 14, 0.45);
            if (vm.featured) {
                ctx.strokeStyle = hexToRgba(accent, 0.95);
                ctx.lineWidth = 3;
                roundRect(ctx, x + 10, y, colW - 20, cardH, 14);
                ctx.stroke();
            }
            ctx.fillStyle = col;
            ctx.fillRect(x + 10, y + 10, 5, cardH - 20);
            ctx.fillStyle = hexToRgba(accent, 1);
            ctx.font = `900 22px ${FONT}`;
            ctx.fillText(vm.time, x + 28, y + 32);
            ctx.fillStyle = '#ffffff';
            ctx.font = `800 21px ${FONT}`;
            const lines = wrapText(ctx, vm.title, colW - 56, cardH > 110 ? 2 : 1);
            lines.forEach((l, li) => ctx.fillText(l, x + 28, y + 60 + li * 25));
            if (cardH > 92 && vm.sub) {
                ctx.fillStyle = '#94a3b8';
                ctx.font = `600 16px ${FONT}`;
                ctx.fillText(fitText(ctx, vm.sub, colW - 56), x + 28, y + cardH - 14);
            }
            ctx.restore();
            if (vm.stamp) drawStamp(ctx, FONT, vm.stamp, x + colW / 2, y + cardH / 2, 0.7);
            y += cardH + 12;
        });
    });

    if (noteLines.length) {
        ctx.fillStyle = '#e2e8f0';
        ctx.font = `600 22px ${FONT}`;
        ctx.fillText(fitText(ctx, noteLines.join(' '), W - PAD * 2), PAD, bottom + 44);
    }
    drawFooter(ctx, FONT, images, { width: W, height: H, options, logos, qr });
    return canvas;
}

/**
 * Dessine le programme.
 * @param {Object} env - voir en-tête du fichier
 * @param {Object} params
 * @param {Object} [params.range] - résultat de resolveRange (ou {monday, sunday, weekNumber} V3.1)
 * @param {Array<Array<Object>>} params.eventsByDay - voir bucketRangeEvents
 * @param {Object} params.options - voir PROG_DEFAULT_OPTIONS
 * @param {string|null} [params.featuredKey] - session "à la une" (voir progEventKey)
 * @param {Object} [params.overrides] - {clé: {title, sub}} textes propres à l'image
 * @returns {Promise<any>} le canvas dessiné
 */
export async function renderProgImage(env, params) {
    const options = { ...PROG_DEFAULT_OPTIONS, ...params.options };
    const range = params.range || resolveRange({ start: localDayStr(params.monday), end: localDayStr(params.sunday || addDays(params.monday, 6)), kind: 'week' });
    const FONT = env.font;
    const accent = options.accent || '#6366f1';
    const format = PROG_FORMATS[options.format] || PROG_FORMATS.portrait;
    const vms = buildViewModels(params.eventsByDay, { featuredKey: params.featuredKey, overrides: params.overrides || {} });
    const flat = vms.flat();
    const totalSessions = flat.filter(vm => !vm.stamp).length;

    // Visuels des cartes : asset local / envoyé sur l'API, ou affiche TMDB (via env.resolvePoster).
    await Promise.all(flat.map(async vm => {
        if (!options.showBanners && !vm.featured) return;
        vm.banner = localImageSrc(vm.e);
        const wantsPoster = (options.posterSource === 'tmdb' || vm.featured) && !vm.e.hasCustomImage && env.resolvePoster && TMDB_CATEGORIES.has(vm.e.category);
        if (wantsPoster) {
            const poster = await env.resolvePoster(vm.e).catch(() => null);
            if (poster) vm.banner = poster;
        }
    }));

    const bgDef = PROG_BACKGROUNDS[options.background];
    const bgSrc = bgDef ? bgDef.image : (/^asset:\d+$/.test(String(options.background)) ? options.background : null);
    const logoIds = (Array.isArray(options.partnerLogos) ? options.partnerLogos : []).slice(0, 6).map(id => `asset:${String(id).replace(/\D/g, '')}`);
    const wanted = new Set([LOGO, ...logoIds]);
    if (bgSrc) wanted.add(bgSrc);
    flat.forEach(vm => {
        if (vm.e.img) wanted.add(`./assets/img/badges/${vm.e.img}`);
        if (vm.banner) wanted.add(vm.banner);
    });
    const images = new Map();
    await Promise.all([...wanted].map(async src => images.set(src, await Promise.resolve(env.loadImage(src)).catch(() => null))));
    const qr = options.showQr && env.qrMatrix ? await env.qrMatrix(CONFIG.SITE_URL).catch(() => null) : null;

    const measureCtx = env.createCanvas(10, 10).getContext('2d');
    measureCtx.font = `600 24px ${FONT}`;
    const noteLines = options.note ? wrapText(measureCtx, options.note, WIDTH - PAD * 2 - 56, 4) : [];

    const info = {
        range, options, accent, vms, noteLines, totalSessions, qr,
        bgImg: bgSrc ? images.get(bgSrc) : null,
        logos: logoIds.map(id => images.get(id)).filter(Boolean)
    };

    if (format === PROG_FORMATS.banner && vms.filter(d => d.length || options.showEmptyDays).length <= 7) {
        return renderColumns(env, images, info, format);
    }

    let density = chooseDensity(options.density === 'auto' ? null : options.density, totalSessions);
    if (!format.height) return renderList(env, images, info, density);

    // Format fixe : la densité la plus aérée qui tient, sinon réduction proportionnelle.
    const order = ['large', 'comfortable', 'compact'];
    if (options.density === 'auto') {
        density = order.find(dn => listHeight(vms, options, dn, noteLines, info.logos.length) * (format.width / WIDTH) <= format.height) || 'compact';
    }
    const content = renderList(env, images, info, density);
    const canvas = env.createCanvas(format.width, format.height);
    const ctx = canvas.getContext('2d');
    drawBackground(env, ctx, format.width, format.height, info.bgImg, accent);
    const scale = Math.min(format.width / content.width, format.height / content.height);
    const dw = content.width * scale;
    const dh = content.height * scale;
    ctx.drawImage(content, (format.width - dw) / 2, (format.height - dh) / 2, dw, dh);
    return canvas;
}
