// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The greys of the admin pages: readable on the most tinted card in both modes, and a page that sets its own greys for
// light mode sets them for dark mode too.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CSS = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'admin.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const TINTED = { light: '#f2f2f6', dark: '#1a2a42' };

function contrast(one, two) {
    const light = [one, two].map((hex) => {
        const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }).sort((a, b) => b - a);
    return (light[0] + 0.05) / (light[1] + 0.05);
}

// every rule that sets both greys: its mode, the parts it is for and the two colours
const RULES = [...CSS.matchAll(/([^{}]+)\{\s*--color-dark-gray: (#[0-9a-f]{6}); --color-muted: (#[0-9a-f]{6});/g)].map((m) => {
    const dark = m[1].includes('html[data-theme="dark"]');
    return { mode: dark ? 'dark' : 'light', parts: (m[1].match(/[#.][A-Za-z][\w-]*/g) || []).sort(), greys: [m[2], m[3]] };
});

test('the greys that the pages set are readable on a tinted card, in light and in dark mode', () => {
    assert.equal(RULES.length > 20, true, String(RULES.length));
    for (const rule of RULES) for (const grey of rule.greys) assert.equal(contrast(grey, TINTED[rule.mode]) >= 4.5, true, `${grey} in ${rule.mode} mode for ${rule.parts.join(', ')}: ${contrast(grey, TINTED[rule.mode]).toFixed(2)}`);
});

test('a page with its own greys for light mode has them for dark mode too', () => {
    const of = (mode) => new Set(RULES.filter((rule) => rule.mode === mode).flatMap((rule) => rule.parts));
    const [light, dark] = [of('light'), of('dark')];
    assert.deepEqual([...light].filter((part) => !dark.has(part)), []);
    assert.equal(light.has('#maintenance-page') && light.has('#feedback-report-page'), true);
});

test('the soft grey of the widgets and of the Maintenance page is readable on a tinted card in both modes', () => {
    const soft = [...CSS.matchAll(/--wg-soft: (#[0-9a-f]{6});/g)].map((m) => m[1]);
    assert.equal(contrast(soft[0], TINTED.light) >= 4.5, true, soft[0]);
    assert.equal(contrast(soft[1], TINTED.dark) >= 4.5, true, soft[1]);
});
// <Jun Kai end>
