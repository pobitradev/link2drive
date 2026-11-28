/* Link2Drive — filename parsing unit tests.
 * Run: node tests/test-filename.mjs  (exit 0 = all pass)
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const guard = require('../api/_guard.js');

let pass = 0, fail = 0;
function eq(actual, expected, label) {
  if (actual === expected) pass++;
  else { fail++; console.error(`FAIL: ${label}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`); }
}
const f = guard.filenameFrom;

eq(f('https://x.com/path/report.pdf', null), 'report.pdf', 'URL basename');
eq(f('https://x.com/dl', null), 'dl', 'extensionless basename kept');
eq(f('https://x.com/', null), 'download.bin', 'root URL falls back');
eq(f('https://x.com/files/my%20photo.jpg', null), 'my photo.jpg', 'URL-decoded basename');
eq(f('https://x.com/a/b/movie.mkv?token=abc123', null), 'movie.mkv', 'query string ignored');
eq(f('https://x.com/ignored.zip', 'attachment; filename="my file.zip"'), 'my file.zip', 'Content-Disposition quoted wins over URL');
eq(f('https://x.com/ignored.zip', "attachment; filename*=UTF-8''%E2%82%AC%20rates.xlsx"), '€ rates.xlsx', 'RFC 5987 filename* decoded');
eq(f('https://x.com/ignored.zip', 'attachment; filename=plain.txt'), 'plain.txt', 'Content-Disposition unquoted');
eq(f('https://x.com/x', 'attachment; filename="a/b\\c:d*e?f<g>i|j.txt"'), 'a_b_c_d_e_f_g_i_j.txt', 'hostile chars sanitized');
eq(f('https://x.com/.env', null), 'env', 'leading dot stripped (no dotfiles)');
eq(f('https://x.com/%2e%2e%2fsecret.txt', null), '_secret.txt', 'encoded traversal cannot escape: separators flattened, leading dots stripped');
eq(f('', ''), 'download.bin', 'everything empty falls back');
{
  const long = 'a'.repeat(300) + '.zip';
  const out = f('https://x.com/' + long, null);
  eq(out.length <= 180 && out.endsWith('.zip'), true, 'long names truncated, extension kept');
}

console.log(`test-filename: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
