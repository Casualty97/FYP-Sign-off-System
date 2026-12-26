// Owner: Role 3, Jun Kai.
// "What to do" for a tablet that stopped reporting: one card with what its screen can show and what to do then. Nobody has
// to know the cause. A person looks at the tablet, does the line that fits, and looks again. The server cannot see a
// tablet, so the lines are always the same, and only the first sentence depends on the incident.
// Each sentence stands beside the thing it tells to do (its first part). tests/unit/tabletCard.test.js plays only those
// parts through every cause, alone and two at a time, so a card without a way out is found there. null: nothing to do in it.
// None of it was tried on a real tablet yet: drill F in docs/validation-procedures.md.
// <Jun Kai start>
const upper = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const LIST = '**System Health**, **Tablets**';
const OPEN = 'open the kiosk page again: type the address below in the browser of the tablet, or scan the code with the camera of the tablet.';

// sees: what stands on the screen. short: the line on the card. lines: the whole of it, for who opens the line
const SHOWS = [
    { key: 'dark', sees: 'Nothing, it is dark', short: 'Plug it in and switch it on.', lines: [
        ['power', 'Plug it in, wait some minutes and switch it on.'],
        [null, 'If it was only asleep, set its screen to stay on, or it goes dark again.'],
        [null, 'If it stays dark with another cable too, the tablet may be broken: call IT support.']
    ] },
    { key: 'offline', sees: '"The kiosk is offline"', short: 'Look at its Wi-Fi first.', lines: [
        ['wifi', 'Do not open the page again yet: it comes back by itself once it reaches the server PC. Look in **Settings**, **Wi-Fi** on the tablet.'],
        ['join', 'Its Wi-Fi is off, or on another network: switch it on and join the Wi-Fi of the kiosk.'],
        ['router', 'The Wi-Fi of the kiosk is not in the list, or you cannot open the settings: look whether the Wi-Fi router has power.'],
        ['lamp', 'No lamp on the router is on: switch it on and wait some minutes.'],
        ['open', `It is on the Wi-Fi of the kiosk already, or the router had power all the time: ${OPEN}`]
    ] },
    { key: 'warning', sees: 'A warning, such as "not private"', short: 'Compare the address first.', lines: [
        ['compare', 'Look at the address in the bar of the browser.'],
        ['accept', 'It has the same numbers as the address below: press **Advanced** (or **Show Details**) and go on to the page.'],
        ['open', 'It has other numbers: do not go on. Open the kiosk page with the address below.']
    ] },
    { key: 'start', sees: 'The start page, or "The kiosk is closed"', short: 'Look whether it is Online again.', lines: [
        ['list', `This is also how it looks when it works. If you have just done something, wait two minutes. Then look at ${LIST}: when it is **Online** there, you are done.`],
        ['open', `It is still **Offline** there: ${OPEN} The page can hang without showing it.`]
    ] },
    { key: 'other', sees: 'An error page, or anything else', short: 'Open the kiosk page again.', lines: [
        ['open', upper(OPEN)]
    ] },
    { key: 'absent', sees: 'The tablet is not there', short: 'Not in use any more? Clear its name.', lines: [
        ['clear', `Not in use any more: clear its name on ${LIST} (press the pencil beside it, empty the field, **Save**). Then it is not watched any more, nobody has to go to it, and this incident closes by itself.`],
        [null, 'Still in use: find it first. Only the tablet itself can show what is wrong.']
    ] }
];
const AFTER = [
    { key: 'name', sees: 'The page opens, but two minutes later the tablet is still listed as Offline', short: 'Look whether it counts as a new tablet.', lines: [
        ['find', `It may count as a new tablet now. On ${LIST}, look for entries that are **Online** and begin with **dev-** instead of a name. Phones of visitors are in that list too.`],
        ['name', 'Only one of them has the battery level that this tablet shows: clear the name of the old entry first, then give that name to this one, each with the pencil beside it.'],
        ['which', 'More than one has it, or the list shows no battery: close the page on the tablet. The entry that goes **Offline** some minutes later, and **Online** again when you open the page again, is this tablet. Give it the name in the same way.'],
        [null, 'You cannot tell which one it is: change nothing and call IT support.']
    ] },
    { key: 'still', sees: 'The page still does not open, or it says "The kiosk is offline"', short: 'Look at the Wi-Fi, the router and the server PC.', lines: [
        ['wifi', 'Look in **Settings**, **Wi-Fi** on the tablet, if you have not done that yet.'],
        ['join', 'Its Wi-Fi is off, or on another network: switch it on and join the Wi-Fi of the kiosk, then open the kiosk page again.'],
        ['router', 'The Wi-Fi of the kiosk is not in the list, or you cannot open the settings: look whether the Wi-Fi router has power.'],
        ['lamp', 'No lamp on the router is on: switch it on, wait some minutes, then open the kiosk page again.'],
        ['pc', 'Look at the server PC: is it on the network that it always uses? The sign of the network is at the bottom right of its screen.'],
        ['pcjoin', 'It is not: connect it again, then open the kiosk page again.'],
        ['it', 'It is, and the page still does not open: something in the Wi-Fi or in Windows may keep the tablet away from the server PC. Nobody can tell which from here, so call IT support and read them the text below.']
    ] }
];
const FOR_IT = [
    'For IT support: tell them what the tablet shows, whether it is on the Wi-Fi of the kiosk, and the address of the page. Then ask: "Does Windows on the server PC count its network as Private? The firewall rule of the kiosk does not count on a Public one. And does the Wi-Fi let its devices reach each other?"',
    'If the address of the server PC is a new one, ask them to give it a fixed one. Otherwise every tablet can count as a new one again the next time.'
];

const cases = (rows) => rows.map((row) => ({ ...row, lines: row.lines.map(([does, text]) => ({ does, text })) }));
// text stays whole sentences, for a reader that does not know cases
const table = (title, rows, more = []) => ({ title, cases: cases(rows), more, text: [title, ...rows.map((row) => `${row.sees}: ${row.lines.map(([, line]) => line).join(' ')}`), ...more].join(' ') });

// evidence: what was saved with the incident, as an object
function tabletSteps(incident, evidence) {
    const name = typeof evidence.name === 'string' ? evidence.name.trim() : '', all = incident.kind === 'all-offline';
    // a name such as "Tablet 2" already says what it is
    const go = `go to ${all ? 'the nearest tablet' : !name ? 'the tablet' : /^tablet\b/i.test(name) ? `**${name}**` : `the tablet **${name}**`} and look at its screen before you touch it.`;
    const test = evidence.test === true, closes = test ? 'A test incident closes by itself 10 minutes after it was opened.' : 'While the checks for faults run, this incident closes by itself some 10 to 15 minutes later.';
    return [
        { text: test ? `This is a test incident, so nobody has to go to a tablet. On a real one, ${go}` : upper(go), lead: true, test },
        { text: 'If somebody is using the tablet, wait until they are done. After each step look at the screen again and take the line that fits then.' },
        { text: 'Take the card with you: open all lines and take photos of it.', all: true },
        table('What does the tablet show?', SHOWS),
        { text: 'The kiosk page, with the address that the server PC has now. Type the whole address in the browser of the tablet, or scan the code with the camera of the tablet, not with your own phone. An old bookmark or code can lead nowhere.', address: true },
        { ...table('Not solved yet?', AFTER, FOR_IT), soft: 'The line that fits did not help.', fold: true },
        { text: `It works again when ${LIST} shows it as **Online**. ${all ? 'Then do the same on the other tablets. ' : ''}${closes}` }
    ];
}

module.exports = { tabletSteps };
// <Jun Kai end>
