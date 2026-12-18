// SPDX-License-Identifier: GPL-2.0-or-later
// Pure text matching; no GNOME imports, so it can be unit-tested with gjs.

const BOUNDARY = /[\s\-_.()[\]/,]/;

/** Lower-case and strip accents, so "resume" finds "Résumé". */
export function fold(text) {
    // Plain ASCII is the common case, and skipping normalize() is much faster.
    // eslint-disable-next-line no-control-regex
    if (/^[\x00-\x7f]*$/.test(text))
        return text.toLowerCase();
    return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function atBoundary(name, index) {
    return index === 0 || BOUNDARY.test(name[index - 1]);
}

/** Score one folded term against a folded name. 0 means no match. */
function scoreTerm(term, name) {
    let index = name.indexOf(term);
    if (index === -1)
        return 0;
    if (index === 0) {
        if (name.length === term.length)
            return 1000;
        // "report" against "report.pdf" is as good as a whole-name match.
        return name[term.length] === '.' ? 950 : 800;
    }
    while (index !== -1) {
        if (atBoundary(name, index))
            return 650;
        index = name.indexOf(term, index + 1);
    }
    return 400;
}

/** "vsc" -> "Visual Studio Code": letters must follow word starts. */
function scoreInitials(query, name) {
    let initials = '';
    for (let i = 0; i < name.length; i++) {
        if (atBoundary(name, i) && !BOUNDARY.test(name[i]))
            initials += name[i];
    }
    return initials.startsWith(query) ? 600 : 0;
}

/**
 * Score a folded query against a folded name.
 *
 * @param {string} query - folded query
 * @param {string[]} terms - the query split on whitespace
 * @param {string} name - folded candidate name
 * @param {string} [context] - folded text (a path) that terms may also match,
 *   as long as at least one term matches the name itself
 * @returns {number} 0 for no match, higher is better
 */
export function score(query, terms, name, context = '') {
    const whole = scoreTerm(query, name);
    if (whole > 0)
        return whole - Math.min(name.length, 60);
    if (terms.length < 2) {
        const initials = query.length > 1 ? scoreInitials(query, name) : 0;
        return initials > 0 ? initials - Math.min(name.length, 60) : 0;
    }

    let total = 0;
    let inName = 0;
    for (const term of terms) {
        const value = scoreTerm(term, name);
        if (value > 0) {
            total += value;
            inName++;
        } else if (context.includes(term)) {
            total += 150;
        } else {
            return 0;
        }
    }
    if (inName === 0)
        return 0;
    return total / terms.length * 0.9 - Math.min(name.length, 60);
}
