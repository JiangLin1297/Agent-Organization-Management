import { randomInt } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

const [criteriaFile, baselineFile, reviewedFile, folder] = process.argv.slice(2);
if (!criteriaFile || !baselineFile || !reviewedFile || !folder) {
  throw new Error('Usage: node tests/blind-review-packet.mjs <criteria.md> <solo.md> <reviewed.md> <new-output-directory>');
}

const files = [baselineFile, reviewedFile].map(file => resolve(file));
if (files[0] === files[1]) throw new Error('Choose two distinct final deliveries.');
const [criteria, ...deliveries] = await Promise.all([criteriaFile, ...files].map(file => readFile(file, 'utf8')));
if (![criteria, ...deliveries].every(value => value.trim())) throw new Error('Criteria and both deliveries must contain text.');

const labels = randomInt(2) === 0 ? ['A', 'B'] : ['B', 'A'];
await mkdir(folder);
const packet = join(folder, 'judge');
await mkdir(packet);
await Promise.all([
  writeFile(join(packet, 'criteria.md'), criteria, { flag: 'wx' }),
  ...deliveries.map((delivery, index) => writeFile(join(packet, 'delivery-' + labels[index] + '.md'), delivery, { flag: 'wx' })),
  writeFile(join(folder, 'organizer-key.json'), JSON.stringify({
    solo: { label: labels[0], file: basename(files[0]) },
    reviewed: { label: labels[1], file: basename(files[1]) },
  }, null, 2) + '\n', { flag: 'wx' }),
]);
console.log('Share only the judge directory. Record the scores before opening organizer-key.json.');
