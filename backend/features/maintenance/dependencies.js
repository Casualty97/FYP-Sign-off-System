// Owner: Role 3, Jun Kai.
// The one table of what the kiosk is made of and what needs what, for the Maintenance page and the visitor path check.
// The path check (runner.js) takes its steps from here, and the page gets this same file from its own route in
// server.js (/admin/js/maintenanceDependencies.js), which reads no database, so the page still has it during the
// database outage it explains. The page keeps only where the boxes sit.
// <Jun Kai start>
const maintenanceDependencies = (() => {
    // the boxes of the Maintenance map. health: the System Health check that watches the part itself; a part with
    // none is not watched, so its state can only be expected from the parts it needs. need: the words of the path
    // check's "Not checked: needs ..." line
    const PARTS = {
        tablets: { name: 'Tablets', health: 'tablets' },
        admin: { name: 'Admin server', health: 'server', need: 'the start screen' },
        kiosk: { name: 'Kiosk server', health: 'kiosk' },
        database: { name: 'Database', health: 'database', need: 'the database' },
        email: { name: 'Email', health: 'email', need: 'mail' },
        ai: { name: 'Local AI', health: 'ollama', optional: true },
        pc: { name: 'Server PC', health: 'disk' },
        tree: { name: 'Tree wall' },
        pledge: { name: 'Pledgeboard' },
        archive: { name: 'Archive' }
    };

    // the visitor path check, in order. needs: the parts the step cannot run without, so a step is skipped when one of
    // them was found down earlier in the same run. blames: the box of the map the step belongs to. own: the step is the
    // part's own check, so its failure shows the part is down. The other steps each try one function that runs on the
    // parts it needs: the questions need the admin server to answer and the database to read. When step 1 and step 2
    // passed, a failure of the questions shows that this one function does not work, not that the whole database is
    // down. uses: the earlier steps it cannot run without (the save check builds its test sign off from the questions)
    const STEPS = [
        { key: 'start', label: 'Start screen', needs: ['admin'], blames: 'admin', own: true, timed: true },
        { key: 'db', label: 'Database', needs: ['database'], blames: 'database', own: true, timed: true },
        { key: 'questions', label: 'Questions', needs: ['admin', 'database'], blames: 'database', own: false, timed: true },
        // not timed: a pass is used again for an hour (saveCheck.js), so most runs have no time for it
        { key: 'save', label: 'Saving a sign off', needs: ['database'], uses: ['questions'], blames: 'database', own: false, timed: false },
        { key: 'mail', label: 'Mail', needs: ['email'], blames: 'email', own: true, timed: false }
    ];

    // What a visitor needs to sign off. Mail goes out after the visitor left, so without it a sign off still works
    const NEEDED = ['start', 'db', 'questions', 'save'];
    // What one saved path check says about signing off. steps: "key:state,..." (checksLog.js). 'down': a step a visitor needs
    // failed, 'warn': one needed a look, 'passed': all four passed, 'unknown': one of them was not tried or is missing
    const signOffOf = ({ steps, state }) => {
        if (!steps) return state === 'down' ? 'down' : 'unknown';
        const found = Object.fromEntries(steps.split(',').map((step) => step.split(':')));
        const states = NEEDED.map((key) => found[key]);
        return ['down', 'warn'].find((s) => states.includes(s)) || (states.every((s) => s === 'ok') ? 'passed' : 'unknown');
    };

    // user needs provider. required: the user cannot do its job without it. optional: the user works without it but
    // loses something (an email goes out after the visitor has left). conditional: only when a setting turns it on.
    // path: the visitor path check travels this line, through the steps blamed on the provider. drawn: false for a
    // line the map does not draw yet. In the order the map draws them, so the paint order stays
    const EDGES = [
        { key: 'kt', user: 'tree', provider: 'kiosk', kind: 'required' },
        { key: 'ia', user: 'admin', provider: 'ai', kind: 'conditional', setting: 'the AI adviser in AI Settings' },
        { key: 'ae', user: 'admin', provider: 'email', kind: 'optional', path: true },
        { key: 'dp', user: 'pledge', provider: 'database', kind: 'required' },
        { key: 'da', user: 'archive', provider: 'database', kind: 'required' },
        { key: 'ta', user: 'tablets', provider: 'admin', kind: 'required', path: true },
        { key: 'ad', user: 'admin', provider: 'database', kind: 'required', path: true },
        { key: 'dt', user: 'tree', provider: 'database', kind: 'required' },
        // both screens come from the kiosk server, the pledgeboard too
        { key: 'kp', user: 'pledge', provider: 'kiosk', kind: 'required', drawn: false }
    ];

    const stepOf = (key) => STEPS.find((s) => s.key === key) || null;
    // the steps whose failure is put on this part
    const stepsFor = (part) => STEPS.filter((s) => s.blames === part).map((s) => s.key);
    // the steps that travel a line of the map
    const edgeSteps = (key) => { const e = EDGES.find((x) => x.key === key); return e && e.path ? stepsFor(e.provider) : []; };
    // the parts that cannot do their job while this part is down and that no check of their own watches, so their
    // trouble is only expected, never seen
    const unwatchedUsers = (part) => EDGES.filter((e) => e.provider === part && e.kind === 'required' && PARTS[e.user] && !PARTS[e.user].health).map((e) => e.user);
    const drawnEdges = () => EDGES.filter((e) => e.drawn !== false).map((e) => e.key);

    const needsOf = (part) => EDGES.filter((e) => e.user === part && e.kind === 'required').map((e) => e.provider);
    // every part this part cannot work without, the parts those need too, nearest first
    const providers = (part) => {
        const out = [];
        const queue = needsOf(part);
        while (queue.length) {
            const p = queue.shift();
            if (p === part || out.includes(p)) continue;
            out.push(p);
            queue.push(...needsOf(p));
        }
        return out;
    };

    // obs: what the checks saw of each part just now, 'down' or 'ok'. Leave a part out when no check saw it, or when
    // what was seen is too old to count. Each part gets one state:
    //   observed   a check saw it down
    //   unaffected a check saw it working
    //   expected   no check saw it, and a part it needs was seen down (because: those parts)
    //   unknown    no check saw it, and nothing it needs was seen down, so nobody can say how it is
    // A part's own check always wins over what is expected of it. Only required lines carry trouble on, and only
    // through parts no check saw: a part seen working stops it
    const walk = (obs) => {
        const seen = obs || {};
        const down = (p) => seen[p] === 'down';
        const out = {};
        Object.keys(PARTS).forEach((part) => {
            if (down(part)) { out[part] = { state: 'observed', because: [] }; return; }
            if (seen[part] === 'ok') { out[part] = { state: 'unaffected', because: [] }; return; }
            const because = [];
            const visited = new Set([part]);
            const queue = needsOf(part);
            while (queue.length) {
                const p = queue.shift();
                if (visited.has(p)) continue;
                visited.add(p);
                if (down(p)) because.push(p);
                else if (seen[p] !== 'ok') queue.push(...needsOf(p));
            }
            out[part] = because.length ? { state: 'expected', because } : { state: 'unknown', because: [] };
        });
        return out;
    };

    return { PARTS, STEPS, EDGES, NEEDED, signOffOf, stepOf, stepsFor, edgeSteps, unwatchedUsers, drawnEdges, providers, walk };
})();

if (typeof module === 'object' && module.exports) module.exports = maintenanceDependencies;
// <Jun Kai end>
