// Exceptions d'occurrence (V3.3) : annuler ou déplacer UNE date d'une série (hebdo, épisodes
// datés...) sans toucher au reste de la ligne. Deux lignes de métadonnées, dans Tags ou Notes :
//
//   @sauf:12/02/2026 motif facultatif                -> cette date est annulée
//   @déplacé:12/02/2026>19/02/2026 21:30 motif        -> cette date est déplacée (heure facultative)
//
// Interprétées par EventGenerator.generate() (même code sur le site et sur l'API). Le motif est
// nettoyé des mots-clés qui changeraient le sens de TOUTE la ligne (annulé, reporté, hebdo...,
// voir EventGenerator) : une ligne "@sauf:... annulé car malade" annulerait sinon la série entière.
const SKIP_RE = /^@sauf\s*:\s*(\d{2})\/(\d{2})\/(\d{4})\s*(.*)$/i;
const MOVE_RE = /^@d[ée]plac[ée]e?\s*:\s*(\d{2})\/(\d{2})\/(\d{4})\s*>\s*(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{1,2})[:h](\d{2}))?\s*(.*)$/i;
const RESERVED_WORDS = /(?<!\p{L})(annul|report|hebdo|remplac|pause|reprise|partenaire|sanctuaire)\p{L}*/giu;

const isoToFr = (iso) => iso.split('-').reverse().join('/');

/** Retire d'un motif les mots qui changeraient l'interprétation de toute la ligne. */
export function sanitizeReason(reason) {
    return String(reason || '').replace(/[\r\n]+/g, ' ').replace(RESERVED_WORDS, '').replace(/\s{2,}/g, ' ').trim().slice(0, 120);
}

/**
 * @param {string} text - Tags + Notes
 * @returns {{skips: Map<string, string>, moves: Map<string, {date: string, time: string|null, reason: string}>}}
 *   clés = date d'origine "YYYY-MM-DD"
 */
export function parseOccurrenceExceptions(text) {
    const skips = new Map();
    const moves = new Map();
    for (const raw of String(text || '').split('\n')) {
        const line = raw.trim();
        if (!line.startsWith('@')) continue;
        const s = SKIP_RE.exec(line);
        if (s) {
            skips.set(`${s[3]}-${s[2]}-${s[1]}`, s[4].trim());
            continue;
        }
        const m = MOVE_RE.exec(line);
        if (m) {
            moves.set(`${m[3]}-${m[2]}-${m[1]}`, {
                date: `${m[6]}-${m[5]}-${m[4]}`,
                time: m[7] ? `${m[7].padStart(2, '0')}:${m[8]}` : null,
                reason: m[9].trim()
            });
        }
    }
    return { skips, moves };
}

function lineDate(line) {
    const s = SKIP_RE.exec(line.trim()) || MOVE_RE.exec(line.trim());
    return s ? `${s[3]}-${s[2]}-${s[1]}` : null;
}

/** Retire toute exception (annulation ou déplacement) posée sur la date d'origine `dateIso`. */
export function removeException(text, dateIso) {
    return String(text || '').split('\n').filter(l => lineDate(l) !== dateIso).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Ajoute (ou remplace) l'annulation de la date `dateIso` ("YYYY-MM-DD"). */
export function addSkip(text, dateIso, reason = '') {
    const clean = sanitizeReason(reason);
    return `${removeException(text, dateIso)}\n@sauf:${isoToFr(dateIso)}${clean ? ` ${clean}` : ''}`.trim();
}

/** Ajoute (ou remplace) le déplacement de `fromIso` vers `toIso` (+ heure "HH:MM" facultative). */
export function addMove(text, fromIso, toIso, time = null, reason = '') {
    const clean = sanitizeReason(reason);
    return `${removeException(text, fromIso)}\n@déplacé:${isoToFr(fromIso)}>${isoToFr(toIso)}${time ? ` ${time}` : ''}${clean ? ` ${clean}` : ''}`.trim();
}

/** "2026-02-13T21:00:00" -> "ven. 13 févr. à 21h00" (ou sans heure si 12:00 par défaut d'un jour entier). */
export function formatOccurrenceDate(start, withTime = true) {
    const d = new Date(start);
    const date = d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
    if (!withTime) return date;
    return `${date} à ${String(d.getHours()).padStart(2, '0')}h${String(d.getMinutes()).padStart(2, '0')}`;
}
