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
const { PHOTO_FAILED } = require('../maintenance/saveCheck');
const { shapeOf, riseSpan } = require('./detectors');
const { tabletSteps } = require('./tabletCard');
const mailAccount = require('../email/state');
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
// 'none' ("Nothing to do yet") only where waiting is a real answer: a PC that is busier than usual, or a rise of
// memory whose readings show that it came at once or is over. A climb, a rise that may be one, a rise of the disk (it is only
// an incident while it can fill the disk), and something that is down, full, silent or failing never get it, whatever the
// advisor answers.
function allowedFor(incident) {
    const detector = incident && incident.detector;
    const subject = String((incident && incident.subject) || '');
    const orWait = (actions) => (incident.severity === 'critical' ? actions : [...actions, 'none']);
    switch (detector) {
        case 'spike':
        case 'timeOfDay': return climbs(incident) ? ['close-heavy-apps'] : orWait(['close-heavy-apps']);
        case 'drift': {
            const shape = shapeOf(incident);
            const own = subject === 'disk' ? 'free-disk-space' : 'close-heavy-apps';
            // the archive and the restart are for a climb that goes on, not for a rise that came at once
            if (shape === 'climb') return [subject === 'disk' ? 'run-archive-now' : 'restart-kiosk-server', own];
            return subject !== 'disk' && ['step', 'jumps', 'level'].includes(shape) ? orWait([own]) : [own];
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

// detectDrift looks at the whole rise, so its alarm goes on after the level went flat. For memory until most of the rise is gone
// (stillHigh). An incident of disk use stays until no hour of the last 24 says that the disk can be full soon (diskRise)
const riseStays = (subject) => (subject === 'disk'
    ? 'This incident can stay open for about two days after disk use stopped going up, and longer while the disk may be full soon. **Hardware** in the sidebar shows the level now.'
    : 'This incident stays open until memory use goes down again, or until a System Admin presses **False alarm** on it. **Hardware** in the sidebar shows the level now.');

// memory that has climbed for days or weeks (detectTimeOfDay): waiting does not end it
const climbs = (incident) => incident.detector === 'timeOfDay' && evidenceOf(incident).baselineKind === 'climb';
const CLIMB_ENDS = 'Do not wait for this to go away: memory use has climbed day by day. When you know the programme that grew, close it and open it again. Or restart the server PC at a quiet time, and check that the kiosk is back after it. If this PC needs that much memory now and nothing is wrong, a System Admin presses **False alarm** on this incident.';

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
        step(last || `Nothing else to do: this incident closes by itself once ${part === 'memory' ? 'memory use' : column} is back to normal.${part === 'memory' ? ' If it comes back on most days and no programme stands out, ask IT to look at the memory of the server PC.' : ''}`)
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

// A visitor path fault, by step and by what the check saw (runner.js). Visitors are stopped or may be, so the help is
// short: what to tell the visitors who wait (tell), then at most three steps in the order of their use, the quickest
// first, and the last one is always who to call. What only a technician can use, such as the log file, is marked (team)
// and the page folds it away. A restart is never a step here: the check does not show which program is at fault
const AGAIN = 'Press **Check again** on this incident.';
const CALL_IT = 'call IT support now and read them the title of this incident and the text after **Flagged**.';
// the card itself says which service to start, and only for one that is proven to be the kiosk's own (mysqlService.js)
const DB_CARD = 'open **System Health** in the sidebar, press **Check now** and look at the card **MySQL database**. If it shows a problem, do only what the card says';
// A tablet keeps the answers when a save fails, until nobody has touched it for 10 minutes or the main server was
// restarted. A save that hangs shows no error: the button stays on "Submitting" (frontend/feedback)
// The error on the tablet is one of three (feedback/routes.js): try again, saved already, or could not be checked
const TELL_SAVE = 'If the last button shows an error, do what it says. Only when it says **Please try again**, wait a minute and press it again. If that fails too, or it stays on **Submitting** for a minute, please try again before you leave the centre.';
const COULD_NOT = 'If a tablet says that it **could not check** the save, search the name of the visitor in **Feedback**: if it is listed, it is saved.';
const TELL_LATER = 'The kiosk has a problem and somebody is looking at it. Please try again before you leave the centre.';
// a query for the questions that fails gives an empty list too, and then the save can fail as well (feedback/routes.js)
const TELL_SKIP = 'Press **Skip Feedback** on the page without questions: the pledge comes next. If the last button then shows an error, do what it says, or try again before you leave the centre.';
const NEW_RESULT = 'The visitor path steps on this page show the new result. The text after **Flagged** is the failure that was saved with this incident, so it can be older.';
const OPEN_LOG = 'Open the **logs** folder in the project folder and open **app-events-server.jsonl** with Notepad.';
// probes.js writes nothing there. The route of the questions and the real save (feedback/routes.js) do when a query fails
const PATH_LOG = `${OPEN_LOG} This check writes no line of its own there, but another part of the server may have written an error at that time.`;
const SAVE_LOG = `${OPEN_LOG} The test uses the real save of the feedback form, which usually writes an error there when the database refuses a part of it.`;
const QUESTIONS_LOG = `${OPEN_LOG} Each time the database refuses to give the questions, the server writes a line with **Error fetching questions**.`;
const CLOSES = 'This incident closes by itself some minutes after the step works again.';
const DISK_CARD = 'If the card **Disk space** shows little space left, the database may not be able to save. Do not delete a file you do not recognise.';
// a tablet that waits for a save that hangs has no time limit of its own
const STUCK = 'Open the kiosk page again on a tablet that stays on **Submitting**.';
// a tablet asks for the questions only when the page opens (frontend/feedback)
const RELOAD = 'When it passes, open the kiosk page again on each tablet where the questions are missing, once nobody is using it.';
const PATH_STEPS = {
    start: () => ({
        means: RULES.start.means, tell: TELL_LATER,
        steps: [
            'Open the kiosk page on one tablet. If it opens, the kiosk page works there. Then press **Check again** on this incident.',
            'If it still fails, open **Hardware** in the sidebar. A server PC with its CPU or memory almost full can answer too late: wait 2 minutes and press **Check again** once more.',
            `If it still fails, ${CALL_IT}`
        ],
        team: [PATH_LOG, NEW_RESULT, CLOSES]
    }),
    db: () => ({
        means: RULES.db.means, tell: TELL_SAVE,
        steps: [`${AGAIN} ${STUCK} ${COULD_NOT}`, `If it still fails, ${DB_CARD}.`, `If that does not help, ${CALL_IT}`],
        team: [DISK_CARD, PATH_LOG, NEW_RESULT, CLOSES]
    }),
    'db:warn': () => ({
        steps: [
            'The table that this check writes to is missing, so the check cannot show whether the database can save. It does not show that feedback of visitors was lost.',
            'Do one sign off on a tablet yourself (it is saved like that of a visitor). If it ends with the thank you page, visitors can go on.',
            'Ask IT support to add the missing table. How is under **For the technical team**.'
        ],
        team: ['Run **npm run db:migrate** in the project folder: it adds the tables that are missing.', `Then press **Check again** on this incident. If it still says that the table is missing, tell the team straight away: other tables may be missing too. ${NEW_RESULT}`]
    }),
    questions: () => ({
        means: RULES.questions.means, tell: TELL_SKIP,
        steps: [`${AGAIN} ${RELOAD}`, `If it still fails, ${DB_CARD}.`, `If that does not help, ${CALL_IT}`],
        team: [QUESTIONS_LOG, NEW_RESULT, CLOSES]
    }),
    'questions:warn': () => ({
        means: RULES.questions.warn.means, tell: TELL_SKIP,
        steps: [
            'Open **Questions** in the sidebar (System Admin only) and look whether the questions for visitors are **Active**. If they were switched off by mistake, switch them on again.',
            `${AGAIN} ${RELOAD}`,
            `If there are active questions and it still fails, ${CALL_IT}`
        ],
        team: [`The server may not be able to read the questions: ${DB_CARD}.`, QUESTIONS_LOG, NEW_RESULT, CLOSES]
    }),
    save: () => ({
        means: RULES.save.means, tell: TELL_SAVE,
        steps: [`${AGAIN} ${STUCK} ${COULD_NOT}`, `If it still fails, ${DB_CARD}.`, `If that does not help, ${CALL_IT}`],
        team: ['**Feedback** in the sidebar shows when the last sign off of a visitor was saved: look at the newest **Date**.', 'A tablet that says that the email was already used today can mean that the first try was saved after all: look for it in **Feedback**.', DISK_CARD, SAVE_LOG, NEW_RESULT, CLOSES]
    }),
    'save:warn': () => ({
        means: RULES.save.warn.means, tell: 'Press **Back**, then the **Retake** button, then **Back** again, and choose **Continue Without a Photo**. Your answers are kept.',
        steps: ['Look at the card **Disk space** in **System Health**. If it shows little space left, that is the reason. Do not delete a file you do not recognise.', AGAIN, `If it still fails, ${CALL_IT}`],
        team: ['The kiosk has to be allowed to write to the folders **uploads/photos** and **uploads/processed**. The reason that Windows gave stands behind the last answer.', NEW_RESULT, CLOSES]
    }),
    // no visitor waits for the wall, so there is nothing to tell them
    wall: () => ({
        means: 'The page on the wall does not load its leaves. Visitors do not need it to sign off.',
        steps: [
            `Go to the wall screen and open **http://localhost:3003/tree** in its browser again. When that address is open there already, ${key('F5')} on the keyboard of the server PC is enough.`,
            'If the page shows an earlier year, go back to this year.',
            'If the leaves are still missing, ask IT to look at the wall screen and read them the title of this incident.'
        ],
        team: ['The server only sees when a wall page last asked for its leaves, not whether the monitor is on.', 'This incident closes by itself about 10 minutes after the page loads its leaves again.']
    }),
    other: () => ({
        tell: TELL_LATER,
        steps: ['A step that visitors need failed its check, so a visitor may get stuck there. Try the kiosk page on one tablet.', AGAIN, `If it still fails, ${CALL_IT}`],
        team: [DISK_CARD, PATH_LOG, NEW_RESULT, CLOSES]
    })
};
// A warning has its own words only when its answer says which one it is. Any other one, for example about a
// certificate, gets the words of the step
const KNOWN_WARN = new Map([[NO_QUESTIONS, 'questions:warn'], [MISSING_TABLE, 'db:warn'], [PHOTO_FAILED, 'save:warn']]);
function pathCase(incident) {
    const { state, summary } = evidenceOf(incident);
    const known = (state === 'warn' && KNOWN_WARN.get(summary)) || '';
    const subject = String((incident && incident.subject) || '');
    return known.split(':')[0] === subject ? known : subject;
}
// means only says what visitors meet. It is marked, because the Maintenance page says it above its list. tell is what to
// say to visitors who wait, and team is for a technician: the page draws both apart from the steps (incidentStepsList)
function pathSteps(incident) {
    const name = pathCase(incident);
    return marked((Object.hasOwn(PATH_STEPS, name) ? PATH_STEPS[name] : PATH_STEPS.other)());
}
function marked({ means, tell, steps, team }) {
    return [...(means ? [{ ...step(means), means: true }] : []), ...(tell ? [{ ...step(tell), tell: true }] : []), ...steps.map((text) => step(text)), ...team.map((text) => ({ ...step(text), team: true }))];
}

// The database does not answer. Only a service proven to be the kiosk's own is named as the one to start: starting
// another MySQL could take the kiosk's port or disturb somebody else's program
const MYSQL_CLOSES = 'Press **Check now** in **System Health**: the card **MySQL database** shows at once whether it answers. This incident closes by itself some minutes later.';
const MYSQL_EVENTS = 'If it will not start, open **Event Viewer**, **Windows Logs**, **Application**, look for MySQL errors and tell the team.';
const OPEN_SERVICES = `Press the ${key('Windows')} key, type **Services** and open it.`;
function mysqlDownSteps(mysql) {
    if (mysql.kind !== 'service') return [`${mysqlService.hint(mysql)}.`, MYSQL_CLOSES];
    return [OPEN_SERVICES, `Find ${mysqlService.nameOf(mysql, '**')} in the list: it runs the kiosk's database.`,
        'If its status is not **Running**, right-click it and choose **Start**.', MYSQL_CLOSES,
        'If it is **Running** and the card still shows a problem, ask IT to restart it.', MYSQL_EVENTS];
}

// the last step for a slow database: a restart by hand at a quiet time, and only of a service proven to be the kiosk's
const mysqlSlowStep = (mysql) => (mysql.kind === 'service'
    ? `If it stays slow for an hour, restart MySQL by hand at a quiet time: **Services**, right-click ${mysqlService.nameOf(mysql, '**')}, **Restart**.`
    : "If it stays slow for an hour, ask IT to restart the kiosk's database at a quiet time. Do not restart a MySQL service yourself.");

// After a start that did not help. The server can answer and still not load its data, so nothing here says that it stopped
const KIOSK_LOG = [
    step('Look at the wall screen: does it show the tree? The tablets do not use the kiosk server.'),
    step('Call IT support and read them what this incident says about the start and its checks. What they need is under **For the technical team**.'),
    { ...step(`Open the **logs** folder in the project folder and open **app-events-kiosk.jsonl** with Notepad. ${key('Ctrl')} + ${key('End')} jumps to the newest lines: what the kiosk server wrote last, for example why it stopped or what it could not read.`), team: true },
    { ...step('A kiosk server that starts while the database does not answer runs and waits for it, and shows no leaves until then. Look at the card **MySQL database** in **System Health** first.'), team: true }
];

const WAIT_IS_FINE = ['spike', 'timeOfDay', 'drift', 'test'];

// the zip is about as large as the photos in it, and it stays in a folder of the project until another one is set
const ARCHIVE_ROOM = 'Archive old visitor records on the **Visitor Data Archive** page (System Admin only), but only when its folder is on another drive: else it frees nothing, because the zip is about as large as the photos. The records leave the database, so ask the team first.';
// the disk readings are of the drive the project is on (hardware/collect.js)
const LOOK_AT_DRIVE = 'Open **This PC** and look at how much space is free on the drive the kiosk is on.';

// A mail login that fails, by what the check saw (email/mailFault.js, saved as evidence.summary). An incident from before
// the check told them apart says "Cannot log in" for all of them, so its steps begin with a new check
const MAIL_PAGE = 'Open **Mail Account** in the sidebar (System Admin only) and press **Check again**';
const MAIL_TELL = 'The email may not arrive. A sign off does not need it.';
const MAIL_CLOSES = '**Mail Account** (System Admin only) shows at once whether it works again. This incident closes by itself later, about 15 minutes after that. Emails that were not sent meanwhile are not sent again by themselves.';
function mailSteps(incident) {
    // refused: a sign in was refused earlier in this incident (incidents.js), so the password is never called fine
    const { code } = mailAccount.ofRow({ status: 'down', summary: evidenceOf(incident).summary }), refused = evidenceOf(incident).refused === true;
    const EARLIER = 'The login was refused earlier in this incident, so the password may be wrong too.';
    if (mailAccount.FILE_FAULTS.includes(code)) return { steps: [
        `Open **Mail Account** in the sidebar (System Admin only), enter the account again and press **Save**. The kiosk asks the mail server first and saves only a login that works.${code === 'unreadable' ? ' It keeps a copy of the damaged file.' : ''}`,
        'If you do not know the password, call the person who looks after the email account of the kiosk. If you do not know who that is, ask IT.',
        ...(code === 'gone' ? ['If somebody took the account out on purpose, nothing is broken. A System Admin then presses **False alarm** on this incident, and it stays quiet while the PC runs. For 30 days at most the pages still say that the account is gone, and the incident can open again after the PC was off.'] : [])
    ] };
    if (code === 'unreachable') return { steps: [
        'Open any website on the server PC. If none opens, the PC has no internet: check its network cable or Wi-Fi.',
        refused ? EARLIER : 'Leave the password as it is: the mail server was not reached, so nothing is known about the password.',
        `When websites open, ${MAIL_PAGE.replace('Open', () => 'open')}. If the mail server still cannot be reached, ask IT. What they need is under **For the technical team**.`
    ], team: ['Does the network let the server PC reach the mail server? Gmail uses port 465, Outlook port 587.'] };
    if (code === 'later') return { steps: ['Wait an hour. The mail server answers and asks to try later, for example after many sign ins or emails in a short time.',
        `${refused ? EARLIER : 'Do not make a new password for this.'} After the wait: ${MAIL_PAGE.replace('Open', () => 'open')} once.`, 'If it says the same the next day, ask IT.'] };
    if (code === 'certificate') return { steps: ['Compare the date and the time of the server PC with your phone. With a wrong date the mail server cannot be trusted.',
        'If they are wrong, ask IT to set the clock. If they are right, ask IT: something in the network may stand between this PC and the mail server.', `After that: ${MAIL_PAGE.replace('Open', () => 'open')}.`] };
    if (code === 'refused') return { steps: [`${MAIL_PAGE}. If it now says that the mail server cannot be reached, ask IT to look at the internet of this PC first.`,
        'If it still says that it cannot log in, call the person who looks after the email account of the kiosk. Only that person should make a new password.',
        'If you do not know who that is, ask IT.'],
        team: ['For a Gmail account, make a new **App Password** in the Google Account of the kiosk: **Security**, **2-Step Verification**, **App passwords**.',
            'Paste it into the password box on **Mail Account** and press **Save**. It is only saved when the mail server accepts it.'] };
    return { steps: [`${MAIL_PAGE}.`, 'If it still fails, open **System Health** in the sidebar. The card **Email (SMTP)** shows the error.', `Ask IT and read them that error. ${refused ? EARLIER : 'Do not change the password before that.'}`] };
}

// each takes the incident and { localAi }: whether the Local AI models switch is on
const STEPS = {
    'close-heavy-apps': (incident, { localAi = true } = {}) => busySteps(['memory', 'gpu'].includes(String(incident.subject)) ? String(incident.subject) : 'cpu', localAi,
        incident.detector === 'drift' ? riseStays('memory') : climbs(incident) ? CLIMB_ENDS : null),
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
            step('Press **Check now** in **System Health** after a minute: the card of the kiosk server shows whether it answers again. This incident closes by itself some 10 to 15 minutes later.')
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
        step(ARCHIVE_ROOM),
        step('Check the **Downloads** folder for large files nobody needs.'),
        ...(incident.detector === 'drift' ? [step(riseStays('disk'))] : [])
    ]),
    'run-archive-now': (incident) => [
        step(ARCHIVE_ROOM),
        step('If the team agrees, open **Visitor Data Archive** in the sidebar (System Admin only) and set the archive folder to another drive.'),
        step('Press **Archive now** and choose which records to take.'),
        step(incident.detector === 'drift' ? riseStays('disk') : 'Check **This PC** again in a day: this incident closes once the disk stops filling this fast.')
    ],
    'check-mail-login': (incident) => { const { steps, team = [] } = mailSteps(incident); return marked({ tell: MAIL_TELL, steps: steps.concat(MAIL_CLOSES), team }); },
    'check-tablet': (incident) => tabletSteps(incident, evidenceOf(incident)),
    // burst: the answer of maintenance/burst.js for a burst of errors, or null. It names the part the errors come from, so staff get the
    // step of that part. The log files stay for the technical team, and only for errors of no part
    'review-server-log': (incident, { burst = null } = {}) => {
        const evidence = incident.evidence && typeof incident.evidence === 'object' ? incident.evidence : {}, main = burst && burst.step;
        if (evidence.test) return [step('This is a test, so there is no error to look for. For a real one the part that fails and one next step stand here.')];
        if (burst && !main) return []; // closed: nothing is left to do
        if (main && main.steps === 'disk') return STEPS['free-disk-space']({ detector: 'disk' });
        if (main && main.steps === 'drive') return [step('On the server PC, open **This PC** and look for a drive that is nearly full: its bar is red. If there is none, ask IT.'), ...STEPS['free-disk-space']({ detector: 'disk' }).slice(1).filter((s) => !s.text.includes('Archive')).map((s) => ({ ...s, text: s.text.replace('the drive the kiosk is on', 'that drive') }))];
        if (main && main.steps === 'mail') { const { steps, team = [] } = mailSteps({ evidence: { summary: burst.found } }); return marked({ tell: MAIL_TELL, steps, team }); }
        const next = main && [step(main.text + (main.admin ? ' (System Admin only)' : '')), ...(main.after ? [step(main.after.text)] : [])];
        if (next && burst.row !== 12) return next;
        // a burst counts the errors of both servers together, so only a new line knows its file
        const [server, kiosk] = ['**app-events-server.jsonl**', '**app-events-kiosk.jsonl**'];
        const open = evidence.process === 'kiosk' ? `Open ${kiosk}` : evidence.process ? `Open ${server}` : `Open ${server}, and then ${kiosk},`;
        const files = [
            step('Open the **logs** folder in the project folder.'),
            step(`${open} with Notepad and press ${key('Ctrl')} + ${key('End')} to jump to the newest lines.`),
            step('Find the newest lines with the level **error** and note which part failed.'),
            step(`If the errors keep coming, ${RESTART_APP}, and send the lines to the team.`)
        ];
        return next ? [...next, ...files.map((line) => ({ ...line, team: true }))] : files;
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
function helpFor(incident, advice, { fixKey = null, fixesOn = true, localAi = true, mysql, burst = null } = {}) {
    if (!incident) return null;
    const action = chooseAction(incident, advice);
    const steps = (STEPS[action] || STEPS.none)(incident, { localAi, burst, ...(mysql ? { mysql } : {}) });
    if (fixKey && fixesOn) {
        const fallback = action === 'restart-kiosk-server' && incident.detector === 'services' ? KIOSK_LOG : steps;
        return { action, fix: fixKey, steps: [], fallback: { title: 'If it does not come back', steps: fallback } };
    }
    const withLog = action === 'restart-kiosk-server' && incident.detector === 'services';
    return { action, fix: null, steps, fallback: withLog ? { title: 'If it does not come back', steps: KIOSK_LOG } : null };
}

module.exports = { allowedFor, chooseAction, helpFor, mysqlSlowStep, pathCase, STEPS };
// <Jun Kai end>
