// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Every CSV file the server makes: the feedback, audit log and school impact exports (features/archive/exportRoutes.js), the
// lost-and-found file and two older downloads (features/admin/routes.js), and the files in the archive zip
// (features/archive/visitorWriter.js). One cell stands in quotes:
//  - no value is an empty cell, but 0 and false are kept (0 used to come out blank);
//  - a date is written as YYYY-MM-DD HH:mm:ss in Singapore time, not the way JavaScript prints a Date;
//  - text that a spreadsheet would run as a formula (it starts with = + - @, a tab or a return) gets a ' in front, so
//    a visitor cannot put a formula into the file through a name or a pledge. A plain number such as -5 is left alone;
//  - so does text that Excel would change: the answer 1-2 became 1 February, the phone number +6591234567 became 6.59E+09
//    and 0123 lost its 0.
const EXCEL_CHANGES = /^(\d{1,4}[-/]\d{1,4}([-/]\d{1,4})?|\+\d{7,}|0\d+|\d{12,})$/;
const SGT = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

function csvCell(value) {
    if (value === null || value === undefined) return '""';
    let text;
    if (value instanceof Date) text = Number.isNaN(value.getTime()) ? '' : SGT.format(value);
    else text = String(value);
    if (typeof value !== 'number' && ((/^[=+\-@\t\r]/.test(text) && !/^[+-]?\d+(\.\d+)?$/.test(text)) || EXCEL_CHANGES.test(text))) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
}

// A whole file. The mark at its start (U+FEFF) tells Excel that the text is UTF-8: without it every Chinese or Tamil
// letter, curly quote and emoji turns into signs that nobody can read.
function toCsv(header, rows) {
    return `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

// The same for a list of objects, such as rows of the database: the fields of the first one are the columns
function listToCsv(list, header = Object.keys(list[0] || {})) {
    return toCsv(header, list.map((row) => header.map((name) => row[name])));
}

module.exports = { csvCell, toCsv, listToCsv };
// <Jun Kai end>
