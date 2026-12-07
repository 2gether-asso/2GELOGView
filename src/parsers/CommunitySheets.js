// Lecture des onglets « S.Ciné Choix AAAA » et « Boîte à idées » du Google Sheet (V3.4).
// Fonctions pures sur des lignes déjà découpées (tableau de tableaux de cellules, comme le
// renvoie Papa.parse avec header:false) : partagées par l'API (import) et les tests.

const DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

/** Clé de comparaison de titres : casse, accents et espaces ignorés. */
export function titleKey(s) {
    return clean(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * Onglet « S.Ciné Choix » : une ligne par mercredi (colonne Dates puis « Choix Proposés »).
 * Convention du tableur : « / » = case vide d'une ligne remplie ; plusieurs films = vote de la
 * semaine ; un seul film suivi de « / » = film retenu ; un texte seul = note (Pas de Diffusion,
 * TRÊVE, Meet Up, report...). Les semaines encore vides ne sont pas retenues.
 * @param {string[][]} rows
 * @returns {{date: string, kind: 'vote'|'film'|'note', items: string[]}[]}
 */
export function parseCineRows(rows) {
    const out = [];
    for (const cells of rows || []) {
        const idx = cells.findIndex(c => DATE_RE.test(clean(c)));
        if (idx === -1) continue;
        const [, d, m, y] = clean(cells[idx]).match(DATE_RE);
        const rest = cells.slice(idx + 1).map(clean);
        const filled = rest.filter(c => c && c !== '/');
        if (filled.length === 0) continue;
        const kind = filled.length >= 2 ? 'vote' : (rest.includes('/') ? 'film' : 'note');
        const seen = new Set();
        const items = filled.filter(t => !seen.has(titleKey(t)) && seen.add(titleKey(t)));
        out.push({ date: `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`, kind, items });
    }
    return out;
}

/**
 * Ajoute à chaque semaine de vote le film retenu (`winner`) : celui de la semaine suivante
 * s'il figurait parmi les propositions (une note « Titre - Reporté... » compte aussi).
 * @param {{date: string, kind: string, items: string[]}[]} weeks
 */
export function withCineWinners(weeks) {
    const sorted = [...weeks].sort((a, b) => a.date.localeCompare(b.date));
    return sorted.map((w, i) => {
        if (w.kind !== 'vote') return { ...w, winner: null };
        if (w.items.length === 1) return { ...w, winner: w.items[0] }; // vote unanime (« Deadpool » ×4)
        const next = sorted[i + 1];
        const nextTitle = next && next.kind !== 'vote' ? titleKey(next.items[0]) : '';
        const winner = nextTitle
            ? w.items.find(p => nextTitle === titleKey(p) || nextTitle.startsWith(`${titleKey(p)} -`)) || null
            : null;
        return { ...w, winner };
    });
}

/** "07:20:00" → "07:20", "121:00:00" → "121:00", texte libre conservé. */
function cleanDuration(v) {
    const s = clean(v);
    const m = s.match(/^(\d{1,3}):(\d{2})(?::\d{2})?$/);
    return m ? `${m[1].padStart(2, '0')}:${m[2]}` : s;
}

/**
 * Onglet « Boîte à idées » : colonnes Films, Jeux, Séries (+ détails et durée totale des séries).
 * @param {string[][]} rows
 * @returns {{category: 'film'|'jeu'|'serie', title: string, details: string, duration: string}[]}
 */
export function parseIdeaRows(rows) {
    const headerAt = (rows || []).findIndex(r => r.some(c => /^films?$/i.test(clean(c))));
    if (headerAt === -1) return [];
    const header = rows[headerAt].map(c => titleKey(c));
    const col = (re) => header.findIndex(h => re.test(h));
    const films = col(/^films?$/);
    const jeux = col(/^jeux?$/);
    const series = col(/^series?$/);
    const out = [];
    const seen = new Set();
    const push = (category, title, details = '', duration = '') => {
        const t = clean(title);
        const key = `${category}|${titleKey(t)}`;
        if (!t || seen.has(key)) return;
        seen.add(key);
        out.push({ category, title: t, details: clean(details), duration: cleanDuration(duration) });
    };
    for (const r of rows.slice(headerAt + 1)) {
        if (films !== -1) push('film', r[films]);
        if (jeux !== -1) push('jeu', r[jeux]);
        if (series !== -1) push('serie', r[series], r[series + 1], r[series + 2]);
    }
    return out;
}
