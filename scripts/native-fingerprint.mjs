// Changes here need a new APK; everything else can ship as a hot update.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const files = execFileSync('git', ['ls-files', 'android', 'capacitor.config.json', 'mobile/version.json'], { encoding: 'utf8' }).split('\n').filter(Boolean);
const hash = createHash('sha256');
for (const file of files) hash.update(`${file}\0`).update(readFileSync(file)).update('\0');
const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
for (const name of Object.keys(dependencies).filter(n => n.startsWith('@capacitor')).sort()) hash.update(`${name}@${dependencies[name]};`);
console.log(hash.digest('hex'));
