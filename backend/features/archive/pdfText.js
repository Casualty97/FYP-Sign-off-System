// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The lines of the school impact report as the PDF needs them (exportRoutes.js, createSimplePdf). The built in font of a PDF,
// Helvetica, only has the letters of Western Europe. A line with other letters, such as a pledge in Chinese or Tamil or with
// an emoji, is drawn as a small picture with the fonts of Windows. When this PC does not have the font, the line says that
// the text stands in the CSV file. Every line is broken where the page ends.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOM = 487; // points between the two margins of the page
const DPI = 200;
const LETTERS = new Map([...new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 224 }, (_, i) => i + 32))].map((letter, i) => [letter, String.fromCharCode(i + 32)]));
// how wide Helvetica draws the letters from space to ~, in thousandths of the font size. The others count as the widest one
const WIDTHS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
    1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
    333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const widthOf = (text) => [...text].reduce((sum, letter) => sum + (WIDTHS[letter.charCodeAt(0) - 32] || 1015), 0) / 100; // at 10 points

function wrap(text) {
    const lines = [];
    let line = '';
    for (let word of text.split(' ')) {
        if (line && widthOf(`${line} ${word}`) <= ROOM) { line += ` ${word}`; continue; }
        if (line) lines.push(line);
        while (widthOf(word) > ROOM) { // one word that is wider than the page
            let end = 1;
            while (widthOf(word.slice(0, end + 1)) <= ROOM) end++;
            lines.push(word.slice(0, end));
            word = word.slice(end);
        }
        line = word;
    }
    return [...lines, line];
}

const FONTS = path.join(process.env.SystemRoot || 'C:\\Windows', 'Fonts');
const hasFont = (...names) => names.some((name) => fs.existsSync(path.join(FONTS, name)));
// A missing font gives empty boxes and no error, so only the languages of the kiosk are drawn, and only with their font here
function canDraw(text) {
    return hasFont('arial.ttf') && /^[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}\p{Script=Han}\p{Script=Tamil}]*$/u.test(text)
        && (!/\p{Script=Han}/u.test(text) || hasFont('msyh.ttc')) && (!/\p{Script=Tamil}/u.test(text) || hasFont('Nirmala.ttc', 'Nirmala.ttf'));
}

async function draw(text) {
    const markup = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const { data, info } = await require('sharp')({ text: { text: markup, font: 'Arial 10', dpi: DPI, width: Math.floor(ROOM / 72 * DPI), wrap: 'word-char' } })
        .extractChannel(0).raw().toBuffer({ resolveWithObject: true });
    return { picture: zlib.deflateSync(data).toString('latin1'), pixels: [info.width, info.height], width: info.width * 72 / DPI, height: info.height * 72 / DPI };
}

// One line of the report -> [{ text }] in the bytes of the PDF, or [{ picture, pixels, width, height }]
async function pdfLines(line) {
    const text = String(line).replace(/[\s\p{Cc}]+/gu, ' ').toWellFormed();
    const isPlain = (letter) => LETTERS.has(letter);
    let plain = text;
    if (![...text].every(isPlain)) {
        const drawn = canDraw(text) ? await draw(text).catch(() => null) : null;
        if (drawn) return [drawn];
        const letters = [...text], first = letters.findIndex((letter) => !isPlain(letter)), last = letters.findLastIndex((letter) => !isPlain(letter));
        plain = `${letters.slice(0, first).join('')}(this text cannot be printed here, read it in the CSV file)${letters.slice(last + 1).join('')}`;
    }
    return wrap(plain).map((part) => ({ text: [...part].map((letter) => LETTERS.get(letter)).join('') }));
}

module.exports = { pdfLines, canDraw, widthOf };
// <Jun Kai end>
