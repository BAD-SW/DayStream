import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

// Text saved with the wrong encoding shows on screen as "Â·" for "·", "â€“" for "–" or "Ã©" for "é".
// This fails on any such character in the client or server code, translations included.

const ROOTS = ['src', 'tests', '../server/src', '../server/tests'].map((r) => path.resolve(__dirname, '..', r));
// UTF-8 read as Windows-1252: a lead byte shown as Â, Ã or â followed by a continuation byte's character.
const DAMAGED = /[ÂÃ][\u0080-\u00BF]|â€[\u0080-\u00BF\u2018-\u201E\u2022\u2026\u2122\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u02C6\u02DC\u20AC]|ðŸ/;

function files(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'dist' ? [] : files(p);
    return /\.(tsx?|css|json|sql)$/.test(e.name) && p !== __filename ? [p] : [];
  });
}

describe('Text encoding', () => {
  it('has no characters damaged by a wrong encoding', () => {
    const found: string[] = [];
    for (const f of ROOTS.flatMap(files)) {
      fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
        if (DAMAGED.test(line)) found.push(`${path.relative(path.resolve(__dirname, '../..'), f)}:${i + 1}`);
      });
    }
    expect(found).toEqual([]);
  });
});
