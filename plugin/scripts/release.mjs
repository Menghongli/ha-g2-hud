// npm run release [-- "changelog text"] [--beta]
// Builds + packs, then creates the app on first run or uploads a new version afterwards.
// Uploads start as Private builds; testers install beta builds from Even app → Me → Beta tester.
// --beta also promotes the version to your Beta channel so it shows up in the glasses' app menu.
import { readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const beta = args.includes('--beta');
const changelog = args.filter((a) => a !== '--beta').join(' ') || 'Update';
const OUT = 'ha-g2-hud.ehpk';

const run = (cmd, a, opts = {}) => {
  console.log(`\n$ ${cmd} ${a.join(' ')}`);
  const r = spawnSync(cmd, a, { cwd: root, stdio: 'inherit', ...opts });
  if (r.status !== 0) { console.error(`\n✗ ${cmd} ${a[0]} failed (exit ${r.status})`); process.exit(r.status || 1); }
};
const quiet = (a) => {
  try { return { ok: true, out: execFileSync('npx', ['evenhub', ...a], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; }
  catch (e) { return { ok: false, out: String(e.stdout || '') + String(e.stderr || '') }; }
};

if (!quiet(['self-check']).ok) {
  console.error('Not logged in. Run: npx evenhub login   (use your Even Realities app account)');
  process.exit(1);
}

run('npm', ['run', 'pack']);
const app = JSON.parse(readFileSync(path.join(root, 'app.json'), 'utf8'));
if (!app.permissions[0].whitelist[0].startsWith('https://')) {
  console.error('Bridge URL must be HTTPS for a release build (set VITE_BRIDGE_URL in plugin/.env).');
  process.exit(1);
}

const exists = quiet(['ls', app.package_id]).ok;
if (!exists) {
  run('npx', ['evenhub', 'create', OUT, '--package-id', app.package_id, '--name', app.name, '--tagline', app.tagline,
    '--description', app.description, '--icon', 'public/icon.png']);
} else {
  run('npx', ['evenhub', 'upload', OUT, '--package-id', app.package_id, '-m', changelog.slice(0, 500)]);
}
if (beta) run('npx', ['evenhub', 'promote', app.version, '--package-id', app.package_id, '--to', 'beta']);

console.log(`
✓ ${app.name} ${app.version} uploaded as a Private build.
  Install: Even Realities app → Me → Beta tester → Install (add yourself first: npx evenhub testers add <email>)
  ${beta ? 'Promoted to Beta: it now appears in the glasses app menu.' : 'Tip: `npm run release -- --beta` puts it in the glasses app menu.'}
  Next upload: bump the version first (npm version patch), then npm run release -- "what changed"
`);
