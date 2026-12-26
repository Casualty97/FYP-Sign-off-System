// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Every CSV file the server makes: the feedback, audit log and school impact exports (features/archive/exportRoutes.js), the
// lost-and-found file and two older downloads (features/admin/routes.js), and the files in the archive zip
// (features/archive/visitorWriter.js). One cell stands in quotes:
//  - no value is an empty cell, but 0 and false are kept (0 used to come out blank);
//  - a date is written as YYYY-MM-DD HH:mm:ss in Singapore time, not the way JavaScript prints a Date;
//  - text that a spreadsheet would run as a formula (it starts with = + - @, a tab or a return) gets a ' in front, so
//    a visitor cannot put a formula into the file through a name or a pledge. A plain number such as -5 is left alone;
//  - so does text that Excel would turn into something else. Each kind below was opened in Excel. Text that Excel only shows a
//    little differently (5.5% as 5.50%, 24:00 as 24:00:00, true as TRUE) is left alone;
//  - the letter with the number 0 is taken out: Excel drops it, and the formula behind it would run.
const DAY = '(0?[1-9]|[12]\\d|3[01])', MONTH = '(0?[1-9]|1[0-2])', YEAR = '(\\d\\d|[1-9]|19\\d\\d|[2-9]\\d{3})', TO = ' *[-/] *';
const EXCEL_CHANGES = [
    new RegExp(`^(${MONTH}${TO}${YEAR}|${DAY}${TO}${MONTH}(${TO}${YEAR})?|${MONTH}${TO}${DAY}${TO}${YEAR}|\\d{4}${TO}${MONTH}${TO}${DAY})$`), // the answer 1-2 became 1 February
    /^(?=.*\d)(\d{1,2}[ /-]*)?(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)([ ,/-]*\d{1,4})?$/i, // May 5 became May 2005
    /^(\d{1,2} +[ap]m?|\d{1,2}:\d(:\d{1,2})?)$/i, // the class 5 A became 5:00 am, and 3:0 became 3:00
    /^\d+(\.\d+)?e[-+]?\d+$/i, // the class 3E5 became 300000
    /^(\+\d{7,}|\d{10,}|[-+]?0\d+)$/, // the phone number +6591234567 became 6.59E+09, and 0123 lost its 0
    /^([-+]?\d*\.\d*0|\([\d.,]+\))$/ // 7.30 became 7.3, and (5) became -5
];
const SGT = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

function csvCell(value) {
    if (value === null || value === undefined) return '""';
    let text;
    if (value instanceof Date) text = Number.isNaN(value.getTime()) ? '' : SGT.format(value);
    else text = String(value).replace(/\0/g, '');
    if (typeof value !== 'number' && ((/^[=+\-@\t\r]/.test(text) && !/^[+-]?\d+(\.\d+)?$/.test(text)) || EXCEL_CHANGES.some((kind) => kind.test(text.trim())))) text = `'${text}`;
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
