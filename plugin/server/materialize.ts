// The proxy runs as its own `node` process, so it must exist on disk. Paseo bundles this plugin (no import.meta.url / __dirname), so the sources are
// embedded in bundle.generated.ts and written to <state>/runtime/<content id>/ at startup. A new plugin version gets a new directory.
import { existsSync, mkdirSync, writeFileSync, renameSync, rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { BUNDLE_ID, BUNDLE_FILES } from './bundle.generated.ts';

export function materialize(stateDir: string): { root: string; runTs: string; recertify: string } {
  const root = join(stateDir, 'runtime', BUNDLE_ID);
  const intact = () => Object.entries(BUNDLE_FILES).every(([p, body]) => { try { return readFileSync(join(root, p), 'utf8') === body; } catch { return false; } });
  if (!intact()) {
    const tmp = `${root}.${process.pid}.tmp`; rmSync(tmp, { recursive: true, force: true });
    for (const [p, body] of Object.entries(BUNDLE_FILES)) { const f = join(tmp, p); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body); }
    try { if (existsSync(root)) rmSync(root, { recursive: true, force: true }); renameSync(tmp, root); }
    catch (e) { rmSync(tmp, { recursive: true, force: true }); if (!intact()) throw e; }   // another process won the race
  }
  return { root, runTs: join(root, 'src/transport/run.ts'), recertify: join(root, 'scripts/recertify.mjs') };
}
