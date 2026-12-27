// This runs only on the first selected deployment after the premiere.
// Use the same beacon verifier as the browser. No stored plaintext key.
import { readFileSync, openSync, readSync, writeSync, closeSync } from 'node:fs';

const [bundle, input, output] = process.argv.slice(2);
const lock = JSON.parse(readFileSync(0, 'utf8'));
if (lock.date !== '2027-01-01T00:00:00+08:00' || lock.round !== 35309812 ||
    lock.chunk !== 1048576 || lock.size !== 708397961 || Date.now() < Date.parse(lock.date)) {
  throw Error('Premiere is not available');
}
const source = readFileSync(bundle).toString('base64');
const { openEnvelope } = await import('data:text/javascript;base64,' + source);
const key = await openEnvelope(lock);
const src = openSync(input, 'r');
const dest = openSync(output, 'wx', 0o600);
try {
  for (let offset = 0; offset < lock.size; offset += lock.chunk) {
    const data = Buffer.alloc(Math.min(lock.chunk, lock.size - offset) + 28);
    if (readSync(src, data) !== data.length) throw Error('Truncated premiere');
    const block = await crypto.subtle.decrypt({
      name: 'AES-GCM',
      iv: data.subarray(0, 12),
      additionalData: Buffer.from('2026/' + offset)
    }, key, data.subarray(12));
    if (writeSync(dest, Buffer.from(block)) !== block.byteLength) throw Error('Short write');
  }
} finally {
  closeSync(src);
  closeSync(dest);
}
