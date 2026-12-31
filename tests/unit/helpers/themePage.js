// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Style & Theme without a browser: runs themes.js with a stand in for the storage of a browser and for the saved themes
// that the server keeps for an account.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const FILE = path.join(__dirname, '../../../frontend/admin/js/themes.js');

// the saved themes of one account; every browser of the account uses the same ones
function server() {
    const own = { themes: [], down: false, late: null, account: null }; // late: what an answer waits for, account: whose sign in the browser holds
    own.use = (id) => own.themes.forEach((theme) => { theme.is_active = theme.id === id; });
    own.add = (name, colors) => own.themes.push({ id: own.themes.length + 1, theme_name: name, theme_data: { global: { colors } } });
    own.answer = async (url, options = {}) => {
        const give = (body, status = 200) => ({ ok: status === 200, status, headers: { get: () => own.account && `${own.account}.system_admin.x` }, json: async () => structuredClone(body) });
        if (own.down === 'lost') throw new TypeError('Failed to fetch');
        if (own.down) return give({ error: 'down' }, 500);
        if (url.endsWith('/active')) {
            const answer = give({ theme: structuredClone(own.themes.find((theme) => theme.is_active) || null) });
            await own.late;
            return answer;
        }
        if (url.endsWith('/deactivate-all')) { own.use(null); return give({}); }
        if (url.endsWith('/activate')) { own.use(Number(url.split('/').at(-2))); return give({}); }
        if (options.method !== 'POST') return give({ themes: own.themes });
        const sent = JSON.parse(options.body);
        own.add(sent.theme_name, sent.theme_data.global.colors);
        if (sent.is_active) own.use(own.themes.length);
        return give({ theme_id: own.themes.length });
    };
    return own;
}

const settle = () => new Promise(setImmediate);

// One tab of a browser (storage: a Map). Opening one again on the same storage is what a new sign in gives, and with
// signIn: false what a refresh gives
async function open(storage, themes, { name = 'kai', signIn = true } = {}) {
    const parts = { 'theme-status': { dataset: {} } }, heard = {};
    const element = () => ({ dataset: {}, classList: { toggle() {} }, style: { setProperty() {} }, setAttribute() {}, append() {}, querySelector: () => element(), querySelectorAll: () => [], addEventListener() {} });
    const world = vm.createContext({
        console: { log() {}, warn() {}, error() {} }, setTimeout() {}, escapeHtml: String, uiConfirm: async () => true, showNotification() {},
        fetch: themes.answer, window: { addEventListener: (event, work) => { heard[event] = work; } },
        sessionStorage: { getItem: (key) => ({ loggedUser: name, accountId: name === 'kai' ? '1' : '2' }[key] || null) },
        localStorage: { getItem: (key) => (storage.has(key) ? storage.get(key) : null), setItem: (key, value) => { storage.set(key, String(value)); }, removeItem: (key) => { storage.delete(key); } },
        document: { getElementById: (id) => parts[id] || null, createElement: element, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, head: { appendChild: (made) => { parts[made.id] = made; } }, documentElement: { dataset: {} } }
    });
    vm.runInContext(fs.readFileSync(FILE, 'utf8') + '\nthemeSettings = getDefaultThemeSettings();', world, { filename: 'themes.js' });
    const run = (code) => vm.runInContext(code, world);
    if (signIn) for (let i = 0; i < 2; i += 1) await run('loadActiveThemeOnLogin()'); // core.js asks twice
    else run('loadThemeSettings(); applyThemeSettings();');
    await settle();
    return {
        run, says: () => parts['theme-status'],
        show: (id, element) => { parts[id] = element; },
        page: () => run('initThemeSettings()'), // Style & Theme is opened
        fire: (event) => heard[event](),
        pick: (option, value, section = 'global') => run(`updateColor('${section}', '${option}', '${value}')`),
        save: async () => { run('saveThemeSettings()'); await settle(); },
        colour: (option, section = 'global') => run(`themeEffectiveColors('${section}')['${option}']`).toUpperCase(),
        // what the last rule for exactly this selector sets
        rule(selector, property) {
            const rules = [...parts['dynamic-theme-styles'].textContent.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, names]) => names.split(',').some((one) => one.trim() === selector));
            return rules.flatMap(([, , body]) => body.split(';').map((line) => line.split(/:(.*)/s))).filter(([key]) => key.trim() === property).map(([, value]) => value.replace('!important', '').trim()).at(-1);
        }
    };
}

module.exports = { server, open };
// <Jun Kai end>
