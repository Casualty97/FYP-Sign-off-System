// Owner: Role 3, Jun Kai.
// "What to do" on the Incidents panel: step-by-step help for each kind of incident, written here once so the wording is
// always right. The advisor only picks which help fits, from the ones allowed for that detector; it never writes steps.
// Markup for the page: **bold**, [[Key]] for a keyboard key, and {busiest}, which the page replaces with the busiest
// programmes right now (that step is left out when the list cannot be read). Pure functions, apart from the MySQL
// service name, which comes from the last lookup in health/mysqlService.js unless one is given.
// <Jun Kai start>
const mysqlService = require('../health/mysqlService');
const { RULES } = require('../maintenance/detector');
const { MISSING_TABLE, NO_QUESTIONS } = require('../maintenance/probes');
const { shapeOf, riseSpan } = require('./detectors');
const key = (name) => `[[${name}]]`;
const step = (text, live = null) => (live ? { text, live } : { text });
const OPEN_TASK_MANAGER = `Press ${key('Ctrl')} + ${key('Shift')} + ${key('Esc')} to open Task Manager.`;
const RESTART_APP = 'restart the app at a quiet time: **Operating Hours** in the sidebar (System Admin only), switch to **Manual**, press **Restart application**, then switch back to **Automatic**';
// A busy programme may be a backup, an export or the kiosk itself, so no step ever says to end one. The warning sits
// in this step, so it stays when the busiest list cannot be read and its step is left out. Ollama only while the Local
// AI models switch is on: off, nothing in the app uses it
const CAREFUL = 'Do not end a programme you do not recognise. A programme you know is not needed, for example a game or a video left open, ' +
    'can be closed the normal way. For anything else, ask IT.';
const careful = (localAi = true) => (localAi
    ? `${CAREFUL} Leave **Node.js**, **MySQL** and **Ollama** running: the kiosk runs on Node.js, with MySQL as its database and Ollama as the local AI.`
    : `${CAREFUL} Leave **Node.js** and **MySQL** running: the kiosk runs on Node.js, with MySQL as its database.`);

// the help each detector may show, its default first: an advisor answer outside this list falls back to the default.
// 'none' ("Nothing to do yet") only where waiting is a real answer: a PC that is busier than usual, or a rise whose
// readings show that it came at once or is over. A climb, a rise that may be one, and something that is down, full,
// silent or failing never get it, whatever the advisor answers.
function allowedFor(incident) {
    const detector = incident && incident.detector;
    const subject = String((incident && incident.subject) || '');
    const orWait = (actions) => (incident.severity === 'critical' ? actions : [...actions, 'none']);
    switch (detector) {
        case 'spike':
        case 'timeOfDay': return orWait(['close-heavy-apps']);
        case 'drift': {
            const shape = shapeOf(incident);
            const own = subject === 'disk' ? 'free-disk-space' : 'close-heavy-apps';
            // the archive and the restart are for a climb that goes on, not for a rise that came at once
            if (shape === 'climb') return [subject === 'disk' ? 'run-archive-now' : 'restart-kiosk-server', own];
            return ['step', 'jumps', 'level'].includes(shape) ? orWait([own]) : [own];
        }
        case 'disk': return ['free-disk-space', 'run-archive-now'];
        case 'services':
            if (subject === 'database') return ['check-mysql'];
            if (subject === 'kiosk') return ['restart-kiosk-server'];
            if (subject === 'email') return ['check-mail-login'];
            return ['review-server-log'];
        case 'tablets': return ['check-tablet'];
        case 'logs': return ['review-server-log'];
        case 'path': return ['check-visitor-path'];
        default: return ['none'];
    }
}

function chooseAction(incident, advice) {
    const allowed = allowedFor(incident);
    const wanted = advice && typeof advice.action === 'string' ? advice.action : '';
    return allowed.includes(wanted) ? wanted : allowed[0];
}

// the evidence of an incident, which can still be the saved text
function evidenceOf(incident) {
    let evidence = incident && incident.evidence;
    if (typeof evidence === 'string') { try { evidence = JSON.parse(evidence); } catch { evidence = null; } }
    return evidence && typeof evidence === 'object' ? evidence : {};
}

// detectDrift looks at the whole rise, so its alarm goes on long after the level went flat: for memory while the rise is
// in the last 24 hours, for disk use while it is in the last 7 days
const riseStays = (subject) => (subject === 'disk'
    ? 'This incident can stay open for days after disk use stopped going up, because it looks at the whole rise. **Hardware** in the sidebar shows the level now.'
    : 'This incident can stay open for hours after memory use stopped going up, because it looks at the whole rise. **Hardware** in the sidebar shows the level now.');

// CPU, memory or GPU: find the programme in Task Manager, and close it only when it is known not to be needed
function busySteps(part, localAi = true, last = null) {
    const column = part === 'memory' ? 'Memory' : part === 'gpu' ? 'GPU' : 'CPU';
    const third = part === 'gpu'
        ? step('Look for video calls, games or a browser playing video.')
        : part === 'memory' ? step('Right now the most memory is used by {busiest}.', 'memory') : step('The busiest right now: {busiest}.', 'cpu');
    return [
        step(OPEN_TASK_MANAGER),
        step(`On the **Processes** tab, click the **${column}** column so the busiest programme is at the top.`),
        third,
        step(careful(localAi)),
        step(last || `Nothing else to do: this incident closes by itself once ${part === 'memory' ? 'memory use' : column} is back to normal.`)
    ];
}

// Disk use that did not climb bit by bit: what was written at that time shows what takes the space
function diskRiseSteps(incident) {
    const span = riseSpan(evidenceOf(incident));
    return [
        step(LOOK_AT_DRIVE),
        step(span
            ? `Disk use went up between about **${span[0]}** and **${span[1]}**, Singapore time. Look for what was added in that time: open the **Downloads** folder and sort it by date.`
            : 'Look for what was added while disk use went up: open the **Downloads** folder and sort it by date.'),
        step('An archive run, a data export, a backup or an update also writes large files. **Visitor Data Archive** in the sidebar (System Admin only) lists its runs under **History**, and IT knows the times of the backups.'),
        step('Do not delete a file you do not recognise: it may be a backup or a part of the kiosk. Ask IT first.'),
        step(riseStays('disk'))
    ];
}

// A visitor path fault, by step and by what the check saw (runner.js). First what it means for visitors, then where to
// look, then when to get help. A restart is never a step here: the check does not show which program is at fault
const NEW_RESULT = 'The visitor path steps on this page show the new result. The text after **Flagged** is the failure that was saved with this incident, so it can be older.';
const TRY_AGAIN = `Press **Check again** on this incident to try the step now. ${NEW_RESULT}`;
const OPEN_LOG = 'If it still fails, open the **logs** folder in the project folder and open **app-events-server.jsonl** with Notepad.';
// probes.js writes nothing there. The route of the questions and the real save (feedback/routes.js) do when a query fails
const PATH_LOG = `${OPEN_LOG} This check writes no line of its own there, but another part of the server may have written an error at that time.`;
const SAVE_LOG = `${OPEN_LOG} The test uses the real save of the feedback form, which usually writes an error there when the database refuses a part of it.`;
const QUESTIONS_LOG = `${OPEN_LOG} Each time the database refuses to give the questions, the server writes a line with **Error fetching questions**.`;
const PATH_HELP = 'If the step still fails, tell the team straight away. Send them the new result of the step, the text after **Flagged** and any error lines you found. Do not wait for it to pass: visitors can meet this fault until the step works again. This incident closes by itself some minutes after that.';
const DB_CARDS = 'Open **System Health** in the sidebar, press **Check now** and look at the cards **MySQL database** and **Disk space**: the kiosk cannot save when the database is down or the disk is full.';
const PATH_STEPS = {
    start: () => [
        `${RULES.start.means} Open the kiosk page on one tablet to see what they see.`,
        TRY_AGAIN,
        'Open **Hardware** in the sidebar and look at the CPU and the memory: a server PC that is very busy can answer too late.',
        PATH_LOG, PATH_HELP
    ],
    db: () => [
        RULES.db.means,
        DB_CARDS,
        'If **MySQL database** is down, ask IT to look at the database. Do not restart a MySQL service yourself: this check does not show which one the kiosk uses.',
        'If **Disk space** shows little space left, ask IT what can be removed. Do not delete a file you do not recognise.',
        TRY_AGAIN, PATH_LOG, PATH_HELP
    ],
    'db:warn': () => [
        'The table that this check writes to is missing, so the check cannot show whether the database can save. It does not show that feedback of visitors was lost.',
        'Ask the team to run **npm run db:migrate** in the project folder: it adds the tables that are missing.',
        `After that, press **Check again** on this incident to try the step again. ${NEW_RESULT}`,
        'If the new result still says that the table is missing, tell the team straight away. Other tables may be missing too.'
    ],
    questions: () => [
        RULES.questions.means,
        TRY_AGAIN,
        'Open **System Health** in the sidebar, press **Check now** and look at the card **MySQL database**: the questions come from the database.',
        QUESTIONS_LOG, PATH_HELP
    ],
    'questions:warn': () => [
        RULES.questions.warn.means,
        'Open **Questions** in the sidebar (System Admin only) and check that the questions for visitors are **Active**. If they were switched off by mistake, switch them on again.',
        'If there are active questions, the server may not be able to read them: open **System Health**, press **Check now** and look at the card **MySQL database**.',
        TRY_AGAIN, QUESTIONS_LOG, PATH_HELP
    ],
    save: () => [
        RULES.save.means,
        TRY_AGAIN,
        'Open **Feedback** in the sidebar and look at the newest **Date** in the list: it shows when the last sign off of a visitor was saved.',
        DB_CARDS,
        SAVE_LOG, PATH_HELP
    ],
    other: () => ['A step that visitors need failed its check, so a visitor may get stuck there.', TRY_AGAIN, DB_CARDS, PATH_LOG, PATH_HELP]
};
// A warning has its own words only when its answer says which one it is. Any other one, for example about a
// certificate, gets the words of the step
const KNOWN_WARN = new Map([[NO_QUESTIONS, 'questions:warn'], [MISSING_TABLE, 'db:warn']]);
function pathCase(incident) {
    const { state, summary } = evidenceOf(incident);
    const known = (state === 'warn' && KNOWN_WARN.get(summary)) || '';
    const subject = String((incident && incident.subject) || '');
    return known.split(':')[0] === subject ? known : subject;
}
// The first text of these four only says what visitors meet. It is marked, because the Maintenance page says it above its list
const MEANS_FIRST = ['db', 'questions', 'questions:warn', 'save'];
function pathSteps(incident) {
    const name = pathCase(incident);
    return (Object.hasOwn(PATH_STEPS, name) ? PATH_STEPS[name] : PATH_STEPS.other)().map((text, i) => (i === 0 && MEANS_FIRST.includes(name) ? { ...step(text), means: true } : step(text)));
}

// The database does not answer. Only a service proven to be the kiosk's own is named as the one to start: starting
// another MySQL could take the kiosk's port or disturb somebody else's program
const MYSQL_CLOSES = 'Wait a minute: this incident closes once the database answers.';
const MYSQL_EVENTS = 'If it will not start, open **Event Viewer**, **Windows Logs**, **Application**, look for MySQL errors and tell the team.';
const OPEN_SERVICES = `Press the ${key('Windows')} key, type **Services** and open it.`;
function mysqlDownSteps(mysql) {
    if (mysql.kind !== 'service') return [`${mysqlService.hint(mysql)}.`, MYSQL_CLOSES];
    return [OPEN_SERVICES, `Find ${mysqlService.nameOf(mysql, '**')} in the list: it runs the kiosk's database.`,
        'If its status is not **Running**, right-click it and choose **Start**.', MYSQL_CLOSES,
        'If it is **Running** and this incident stays open, ask IT to restart it.', MYSQL_EVENTS];
}

// the last step for a slow database: a restart by hand at a quiet time, and only of a service proven to be the kiosk's
const mysqlSlowStep = (mysql) => (mysql.kind === 'service'
    ? `If it stays slow for an hour, restart MySQL by hand at a quiet time: **Services**, right-click ${mysqlService.nameOf(mysql, '**')}, **Restart**.`
    : "If it stays slow for an hour, ask IT to restart the kiosk's database at a quiet time. Do not restart a MySQL service yourself.");

const KIOSK_LOG = [
    step('Open the **logs** folder in the project folder and open **app-events-kiosk.jsonl** with Notepad.'),
    step(`Press ${key('Ctrl')} + ${key('End')} to jump to the newest lines: they say why the kiosk server stopped.`),
    step('Send those lines to the team. This incident stays open until the kiosk answers again.')
];

const WAIT_IS_FINE = ['spike', 'timeOfDay', 'drift', 'test'];

// the disk readings are of the drive the project is on (hardware/collect.js)
const LOOK_AT_DRIVE = 'Open **This PC** and look at how much space is free on the drive the kiosk is on.';

// each takes the incident and { localAi }: whether the Local AI models switch is on
const STEPS = {
    'close-heavy-apps': (incident, { localAi = true } = {}) => busySteps(['memory', 'gpu'].includes(String(incident.subject)) ? String(incident.subject) : 'cpu', localAi,
        incident.detector === 'drift' ? riseStays('memory') : null),
    'restart-kiosk-server': (incident, { localAi = true } = {}) => {
        if (incident.detector === 'drift') {
            return [
                step(`${OPEN_TASK_MANAGER} Click the **Memory** column.`),
                step('Right now the most memory is used by {busiest}.', 'memory'),
                // Task Manager cannot tell which Node.js is the kiosk; the busiest list checks it by process id
                step(`If the busiest list names **Node.js (the kiosk)** at the top and it keeps growing, ${RESTART_APP}.`),
                step('If another programme keeps growing, do not end it unless you know it is not needed, for example a game or a video left open: ' +
                    `close that the normal way. For anything else, ask IT. Leave **Node.js**${localAi ? ', **MySQL** and **Ollama**' : ' and **MySQL**'} running.`),
                step('If memory climbs again day after day, tell the team: the app may be holding on to memory.'),
                step(riseStays('memory'))
            ];
        }
        return [
            step('Open **Operating Hours** in the sidebar (System Admin only).'),
            step('In **Manual** mode, press **Start kiosk**. In **Automatic** mode it starts by itself within 5 minutes while a policy keeps the kiosk on.'),
            step('Wait half a minute: this incident closes once the kiosk answers again.')
        ];
    },
    'check-mysql': (incident, { mysql = mysqlService.current() } = {}) => (incident.kind === 'slow'
        ? [
            ...(mysql.kind === 'elsewhere'
                ? [step(`The kiosk's database is at ${mysql.host}, not on this PC. Ask IT what is using the CPU and the disk on the PC with this address.`)]
                : [
                    step(`${OPEN_TASK_MANAGER} Click the **CPU** column, then the **Disk** column.`),
                    step('If **mysqld** is at the top, give it a few minutes: a backup or a large archive slows it for a while.')
                ]),
            step('A programme using the disk heavily may be a backup, an export or an archive run, so do not end it. ' +
                'Check first whether one is planned or running: the **Visitor Data Archive** page (System Admin only) shows the archive runs, and you can ask IT for the backup times.'),
            step(mysqlSlowStep(mysql))
        ]
        : mysqlDownSteps(mysql).map((text) => step(text))),
    'free-disk-space': (incident) => (incident.detector === 'drift' && shapeOf(incident) !== 'climb' ? diskRiseSteps(incident) : [
        step(LOOK_AT_DRIVE),
        step('Empty the Recycle Bin: right-click it on the desktop and choose **Empty Recycle Bin**.'),
        step(`Run Disk Cleanup: press the ${key('Windows')} key, type **Disk Cleanup**, choose the drive the kiosk is on, tick **Temporary files** and **Recycle Bin**, then **OK**.`),
        step('Archive old visitor records on the **Visitor Data Archive** page (System Admin only): their photos take the most space.'),
        step('Check the **Downloads** folder for large files nobody needs.'),
        ...(incident.detector === 'drift' ? [step(riseStays('disk'))] : [])
    ]),
    'run-archive-now': (incident) => [
        step('Open **Visitor Data Archive** in the sidebar (System Admin only).'),
        step('Press **Archive now** and choose which records to take: their photos take the most space.'),
        step('Copy the finished zip to a safe place (a USB drive or the shared drive).'),
        step(incident.detector === 'drift' ? riseStays('disk') : 'Check **This PC** again in a day: this incident closes once the disk stops filling this fast.')
    ],
    'check-mail-login': () => [
        step('Open **Mail Account** in the sidebar (System Admin only) and press **Check again**.'),
        step('For Gmail, make a new **App Password** (Google Account, **Security**, **2-Step Verification**, **App passwords**).'),
        step('Paste it into the password box and press **Save**.'),
        step('This incident closes once the login works again.')
    ],
    'check-tablet': (incident) => {
        const evidence = incident.evidence && typeof incident.evidence === 'object' ? incident.evidence : {};
        if (incident.kind === 'all-offline') {
            return [
                step('Check the kiosk PC is on the network: the network icon at the bottom right of the screen.'),
                step('Check the Wi-Fi router is on: the tablets reach the kiosk PC through it.'),
                step('On **System Health**, check the **Kiosk server** card: if it is down, start it first (**Operating Hours** in the sidebar, System Admin only).'),
                step('Reopen the kiosk page on one tablet to see if it comes back.')
            ];
        }
        const name = typeof evidence.name === 'string' && evidence.name.trim() ? evidence.name.trim() : 'the tablet';
        return [
            step(`Go to the tablet **${name}** and check the screen is on and it is charging.`),
            step('Check it is on the same Wi-Fi as the kiosk PC (**Settings**, **Wi-Fi**).'),
            step('Reopen the kiosk page: scan the QR code on the **Feedback QR Code** page (System Admin only), or pull down to refresh.'),
            step('Within a minute it reports again and this incident closes by itself.')
        ];
    },
    'review-server-log': (incident) => {
        const evidence = incident.evidence && typeof incident.evidence === 'object' ? incident.evidence : {};
        const file = evidence.process === 'kiosk' ? 'app-events-kiosk.jsonl' : 'app-events-server.jsonl';
        return [
            step('Open the **logs** folder in the project folder.'),
            step(`Open **${file}** with Notepad and press ${key('Ctrl')} + ${key('End')} to jump to the newest lines.`),
            step('Find the lines with the error shown under **What happened** and note which part failed.'),
            step(`If the errors keep coming, ${RESTART_APP}, and send the lines to the team.`)
        ];
    },
    'check-visitor-path': (incident) => pathSteps(incident),
    none: (incident) => {
        // a kind nobody wrote help for is not a reason to wait: nothing here knows what it means
        if (!WAIT_IS_FINE.includes(incident.detector)) return [step('There are no steps for this kind of incident yet. Send its title to the team and ask what to do.')];
        return [
            step('Nothing to do yet: keep an eye on it.'),
            step(incident.detector === 'drift' ? riseStays(String(incident.subject)) : 'This incident closes by itself once the readings are normal again.')
        ];
    }
};

// The help for one incident: the steps, and the fix the app can do itself when one applies (fixKey from fixes.js).
// With a fix on offer, its card leads and the steps become what to try if it does not come back. localAi: the Local
// AI models switch (the steps say to keep Ollama running only while it is on). mysql: the service lookup's answer, for
// tests; left out, the last answer is used.
function helpFor(incident, advice, { fixKey = null, fixesOn = true, localAi = true, mysql } = {}) {
    if (!incident) return null;
    const action = chooseAction(incident, advice);
    const steps = (STEPS[action] || STEPS.none)(incident, { localAi, ...(mysql ? { mysql } : {}) });
    if (fixKey && fixesOn) {
        const fallback = action === 'restart-kiosk-server' && incident.detector === 'services' ? KIOSK_LOG : steps;
        return { action, fix: fixKey, steps: [], fallback: { title: 'If it does not come back', steps: fallback } };
    }
    const withLog = action === 'restart-kiosk-server' && incident.detector === 'services';
    return { action, fix: null, steps, fallback: withLog ? { title: 'If it does not come back', steps: KIOSK_LOG } : null };
}

module.exports = { allowedFor, chooseAction, helpFor, mysqlSlowStep, pathCase, STEPS };
// <Jun Kai end>
