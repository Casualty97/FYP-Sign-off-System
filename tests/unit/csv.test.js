// Owner: Role 3, Jun Kai.
// Unit tests for one cell of a CSV download (backend/core/csv.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { csvCell, toCsv, listToCsv } = require('../../backend/core/csv');

test('0 and false are kept, no value is an empty cell', () => {
    assert.equal(csvCell(0), '"0"');
    assert.equal(csvCell(false), '"false"');
    assert.equal(csvCell(''), '""');
    assert.equal(csvCell(null), '""');
    assert.equal(csvCell(undefined), '""');
    assert.equal(csvCell(12.5), '"12.5"');
});

test('quotes are doubled and commas and line breaks stay inside the cell', () => {
    assert.equal(csvCell('He said "hi", twice'), '"He said ""hi"", twice"');
    assert.equal(csvCell('line 1\nline 2'), '"line 1\nline 2"');
});

test('a date is written in Singapore time as YYYY-MM-DD HH:mm:ss', () => {
    assert.equal(csvCell(new Date(Date.UTC(2026, 10, 18, 16, 30, 5))), '"2026-11-19 00:30:05"');
    assert.equal(csvCell(new Date('nonsense')), '""');
});

test('text that a spreadsheet would run as a formula gets a quote mark in front', () => {
    assert.equal(csvCell('=HYPERLINK("http://x","click")'), '"\'=HYPERLINK(""http://x"",""click"")"');
    assert.equal(csvCell('+65 1234'), '"\'+65 1234"');
    assert.equal(csvCell('@name'), '"\'@name"');
    assert.equal(csvCell('-cmd'), '"\'-cmd"');
    assert.equal(csvCell('\tcell'), '"\'\tcell"');
    // Excel drops the letter with the number 0 and runs what stands behind it
    assert.equal(csvCell('\0=1+1'), '"\'=1+1"');
    assert.equal(csvCell('1\0-2'), '"\'1-2"');
});

test('a plain number stays a number, also as text and when negative', () => {
    assert.equal(csvCell(-5), '"-5"');
    assert.equal(csvCell('-5'), '"-5"');
    assert.equal(csvCell('+3.5'), '"+3.5"');
    assert.equal(csvCell('I pledge to recycle - every day'), '"I pledge to recycle - every day"');
});

test('text that Excel would change into a date or another number gets a quote mark in front', () => {
    for (const text of ['1-2', '3/5', '10-12-2026', '+6591234567', '0123', '007', '123456789012', '6591234567',
        '1 - 2', '1 / 2', ' 3-4 ', '5 May', 'may 5', 'Mar 2026', '5 Jun 2026', 'Sept-5', 'JAN1', '3E5', '2e1', '3.5E5', '7.30', '100.00', '(5)',
        '13-1', '1-13', '1-50', '31-12-2026', '12/31/2026', '2026-12-31', '1-1900', '25/Dec', 'May/5', '5 May, 2026', '5 A', '10 am', '7 pm', '3:0', '16:9', '1E-5', '(5.5)', '(1,000)', '-5.50', '-007']) assert.equal(csvCell(text), `"'${text}"`);
    for (const text of ['5', '0', '-5', '0.5', '91234567', '2 to 5 times', '1-2 times', '2026-12-26 12:00:00', 'LF-00001', '10.0.0.1',
        'May', 'April Tan', 'Junction 8', 'Marina 5', 'Sec 3E5', '3E', 'E5', '1.5', '1-2-3-4', '(5) times',
        '9123-4567', '50/50', '100/100', '2026-2027', '2026/27', '2026-12', '13-14', '5-0', '0-5', '1-100', '32-12-2026', '5A', '10:30', '7:30 pm', '5.5%', '$5.50', '-5.5']) assert.equal(csvCell(text), `"${text}"`);
    assert.equal(csvCell(123456789012), '"123456789012"', 'a number of the database stays a number');
});

test('a file starts with the mark for UTF-8, has its column names and ends its lines as Windows does', () => {
    assert.equal(toCsv(['Name', 'Pledge'], [['李明', '=1+1'], [], ['A', 0]]), '\uFEFF"Name","Pledge"\r\n"李明","\'=1+1"\r\n\r\n"A","0"\r\n');
    assert.equal(toCsv(['Name'], []), '\uFEFF"Name"\r\n');
});

test('a list of objects: the first one gives the columns, in the same order for every row', () => {
    assert.equal(listToCsv([{ a: 1, b: 2 }, { b: 4, a: 3, c: 5 }]), '\uFEFF"a","b"\r\n"1","2"\r\n"3","4"\r\n');
    assert.equal(listToCsv([], ['a', 'b']), '\uFEFF"a","b"\r\n');
    assert.equal(listToCsv([]), '\uFEFF\r\n');
});
// <Jun Kai end>
