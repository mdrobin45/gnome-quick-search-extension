// Run with: gjs -m tests/unit.js
import System from 'system';
import {calculate} from '../extension/lib/calc.js';
import {fold, score} from '../extension/lib/match.js';

let failed = 0;
function equal(actual, expected, label) {
    if (actual !== expected) {
        failed++;
        print(`FAIL ${label}: got ${actual}, expected ${expected}`);
    }
}
const rank = (q, n, c) => score(fold(q), fold(q).split(' '), fold(n), c);

for (const [input, expected] of [
    ['2+2', '4'], ['2 + 3 * 4', '14'], ['(2+3)*4', '20'], ['0.1+0.2', '0.3'],
    ['2^10', '1024'], ['2^3^2', '512'], ['-2^2', '-4'], ['2^-1', '0.5'], ['10/4', '2.5'],
    ['17 % 5', '2'], ['20% * 50', '10'], ['sqrt(16)', '4'], ['2*pi', '6.28318530718'],
    ['1,000 + 1', '1001'], ['3×4', '12'], ['=5*5', '25'], ['5*5=', '25'],
    ['1/0', null], ['42', null], ['firefox', null], ['c++', null], ['a-b', null],
    ['2+', null], ['', null], ['-5', null], ['constructor(1)', null],
    ['('.repeat(5000), null], ['-'.repeat(5000) + '1', null],
])
    equal(calculate(input), expected, `calculate(${input.slice(0, 20)})`);

equal(fold('Résumé'), 'resume', 'accents');
equal(rank('zzz', 'Firefox'), 0, 'no match');
equal(rank('vsc', 'Visual Studio Code') > 0, true, 'initials');
equal(rank('fire', 'Firefox') > rank('fire', 'Campfire'), true, 'prefix beats substring');
equal(rank('report', 'report.pdf') > rank('report', 'reporting.pdf'), true, 'whole stem first');
equal(rank('code', 'VS Code') > rank('code', 'Barcode'), true, 'word start beats middle');
equal(rank('report 2026', 'Report final.pdf', '/home/x/2026/report final.pdf') > 0, true, 'path term');
equal(rank('foo bar', 'other.txt', '/foo/bar/other.txt'), 0, 'needs a name match');

print(failed ? `${failed} failed` : 'all passed');
System.exit(failed ? 1 : 0);
