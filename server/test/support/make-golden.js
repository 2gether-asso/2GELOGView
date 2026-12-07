// Régénère la référence anti-régression À PARTIR D'UNE AUTRE VERSION du code (jamais du code
// actuel, sinon le test ne protège plus rien) :
//   git worktree add ../.golden c1c0210
//   node test/support/make-golden.js ../.golden
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { buildSnapshot } from './snapshot.js';

const here = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
if (!process.argv[2] || path.resolve(process.argv[2]) === here) {
    console.error("Usage : node test/support/make-golden.js <dossier d'une AUTRE version du code> (jamais le dépôt courant)");
    process.exit(1);
}
const root = pathToFileURL(path.resolve(process.argv[2]) + path.sep).href;
const snap = await buildSnapshot(root);
await writeFile(new URL('../fixtures/sheet-golden.json', import.meta.url), JSON.stringify(snap, null, 1));
console.log(`Référence écrite depuis ${root} : ${snap.repoCount} occurrences, ${snap.perRow.length} lignes.`);
