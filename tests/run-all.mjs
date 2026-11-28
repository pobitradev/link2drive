/* Link2Drive — run the whole test suite. Usage: npm test */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const files = ['test-guard.mjs', 'test-filename.mjs', 'test-transfer.mjs'];
let failed = 0;
for (const f of files) {
  console.log('\n=== ' + f + ' ===');
  const r = spawnSync(process.execPath, [path.join(here, f)], { stdio: 'inherit' });
  if (r.status !== 0) failed++;
}
console.log(failed ? '\nSUITE FAILED' : '\nSUITE PASSED');
process.exit(failed ? 1 : 0);
