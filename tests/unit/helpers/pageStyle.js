// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// For the unit tests of a layout: what admin.css says about some selectors in a window of any size, without a browser.
const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '../../../frontend/admin/admin.css'), 'utf8').split('\r\n').join('\n').replace(/\/\*[\s\S]*?\*\//g, '');

// every rule whose selector is wanted, in the order of the style sheet, with the @media around it
function rulesOf(wanted) {
    const rules = [];
    (function cut(text, media) {
        for (let at = 0; at < text.length;) {
            const open = text.indexOf('{', at);
            if (open < 0) return;
            const head = text.slice(at, open).trim();
            let end = open + 1;
            for (let depth = 1; depth; end += 1) { if (text[end] === '{') depth += 1; else if (text[end] === '}') depth -= 1; }
            const inside = text.slice(open + 1, end - 1);
            if (head.startsWith('@media')) { if (/(min|max)-(width|height)/.test(head) && !/prefers|print/.test(head)) cut(inside, head); }
            else if (wanted(head)) rules.push({ media, head, says: inside.split(';').map((p) => [p.slice(0, p.indexOf(':')).trim(), p.slice(p.indexOf(':') + 1).trim()]) });
            at = end;
        }
    })(css, '');
    return rules;
}
function inWindow(rules, width, height) {
    const window = { width, height };
    return rules.filter(({ media }) => !media || media.split(',').some((q) => [...q.matchAll(/(min|max)-(width|height): (\d+)px/g)].every(([, side, way, px]) => (side === 'min' ? window[way] >= +px : window[way] <= +px))));
}

// pageStyle([selectors])(width, height) gives say(selector, property): the last value in the style sheet. More selectors in a
// list count as one element with rules of the same weight
function pageStyle(selectors) {
    const rules = rulesOf((head) => selectors.includes(head));
    return (width, height = 900) => {
        const now = inWindow(rules, width, height);
        return (selector, name) => {
            let found;
            for (const r of now) if ([].concat(selector).includes(r.head)) for (const [k, value] of r.says) if (k === name) found = value;
            return found;
        };
    };
}

// whether one part of a selector, like .a.b:not(.c)[data-x="y"]::before, fits an element { is: [classes], data, pseudo }. Gives
// its weight, or 0. A part this does not know, like :hover, never fits
function weightOf(part, el) {
    const bits = part.match(/::?[\w-]+(\([^)]*\))?|\.[\w-]+|\[[^\]]*\]|[\w*-]+/g) || [];
    let pseudo = '';
    const fits = bits.every((bit) => {
        if (bit[0] === '.') return el.is.includes(bit.slice(1));
        if (bit.startsWith('::')) { pseudo = bit.slice(2); return true; }
        const no = /^:not\((.*)\)$/.exec(bit), data = /^\[data-([\w-]+)(?:="([^"]*)")?\]$/.exec(bit);
        if (no) return !no[1].split(',').some((other) => weightOf(other.trim(), el));
        return Boolean(data) && (data[2] === undefined ? data[1] in (el.data || {}) : (el.data || {})[data[1]] === data[2]);
    });
    return fits && pseudo === (el.pseudo || '') ? bits.length : 0;
}
// the weight of a whole selector for the last element of a chain (its parents first), or 0
function weightIn(selector, chain) {
    const parts = selector.trim().split(/\s*(>)\s*|\s+/).filter(Boolean);
    const from = (i, at) => {
        const own = weightOf(parts[i], chain[at]);
        if (!own || !i) return own;
        const child = parts[i - 1] === '>', next = child ? i - 2 : i - 1;
        for (let up = at - 1; up >= 0; up -= 1) { const rest = from(next, up); if (rest) return rest + own; if (child) return 0; }
        return 0;
    };
    return from(parts.length - 1, chain.length - 1);
}
// pageElement(names)(width, height) gives look(chain, property): the value a browser takes for the last element of the chain,
// by weight and order, from every rule that names one of the classes
function pageElement(names) {
    const rules = rulesOf((head) => names.some((name) => head.includes(name)));
    return (width, height = 900) => {
        const now = inWindow(rules, width, height), known = new Map();
        return (chain, name) => {
            const key = JSON.stringify([chain, name]);
            if (known.has(key)) return known.get(key);
            let found, most = 0;
            for (const r of now) for (const [k, value] of r.says) if (k === name) {
                const weight = Math.max(...r.head.split(/,(?![^(]*\))/).map((selector) => weightIn(selector, chain)));
                if (weight && weight >= most) { found = value; most = weight; }
            }
            known.set(key, found);
            return found;
        };
    };
}

module.exports = { css, pageStyle, pageElement };
// <Jun Kai end>
