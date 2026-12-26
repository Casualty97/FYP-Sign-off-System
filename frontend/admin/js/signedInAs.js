// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Whose sign in this page works with. A browser holds one sign in for all its tabs, so another tab can change it while this
// page still shows the old name and menu. The server names the account with each answer (backend/core/signedInAs.js), and
// this file, which stands around the fetch of core.js, compares it with the one the page was opened for:
//  - another account: a dialog says so, and the server refuses changes until the page goes on with that account;
//  - the same account with a new name or role (an admin who edited the own account): the header and the menu follow.
const adminPageAccount = () => ({ id: sessionStorage.getItem('accountId'), name: sessionStorage.getItem('loggedUser'), role: sessionStorage.getItem('userRole') });

// "Go on as" was pressed before this load: the page belongs to the new account from its first line on. The old page keeps its
// own account to the end, because a load can take a moment and a page with typed text can be asked to stay
(() => {
    const next = sessionStorage.getItem('goOnAs');
    if (!next) return;
    const { id, name, role } = JSON.parse(next);
    sessionStorage.clear(); // the times and marks of the old account too
    for (const [key, value] of [['loggedUser', name], ['userRole', role], ['accountId', id]]) sessionStorage.setItem(key, value);
    // an account that is kept signed in is not signed out after a quiet time, in this tab either
    const kept = adminRememberHint();
    if (kept && kept.username === name) sessionStorage.setItem('rememberedUntil', kept.until);
})();

// may this role have the page that is open? The same two rules as adminPageFromAddress (navigation.js)
function adminPageStays(role) {
    const page = document.querySelector('.page.active'), key = page && page.id.slice(0, -5);
    return role === 'system_admin' || !key || !(ADMIN_ONLY_PAGES.includes(key) || document.querySelector(`.nav-item[data-admin-only][onclick*="showPage('${key}')"]`));
}

// the name and the role of the own account, now and wherever the page shows them (users.js calls it too)
function adminAccountIs(name, role) {
    const before = adminPageAccount();
    sessionStorage.setItem('loggedUser', name);
    sessionStorage.setItem('userRole', role);
    updateUIForUser(name, role, true);
    if (before.name !== name) showNotification(`Your account is now called ${name}.`, 'info');
    if (before.role !== role) showNotification(`Your role is now ${formatRoleName(role)}. The menu shows the pages it can open.`, 'info');
    if (adminPageStays(role)) return;
    unsavedDrop(); // the new role may not save here, so nothing waits for an answer
    if (adminWindow()) window.location.reload(); // an open window of a hidden page would block the whole screen
    else showPage('dashboard');
}

(() => {
    const inner = window.fetch;
    let open = false, other = null; // the dialog, and the account it named last

    function read(text) {
        const [, id, role, name] = /^(\d+)\.([^.]*)\.(.*)$/.exec(text || '') || [];
        try { return id ? { id, role: decodeURIComponent(role), name: decodeURIComponent(name) } : null; } catch { return null; }
    }

    async function otherAccount(now, before) {
        [other, open] = [now.id, true];
        const goOn = await uiConfirm({
            title: `This browser is now signed in as ${now.name}`,
            message: `A browser holds one sign in for all its tabs, and it now belongs to ${now.name} (${formatRoleName(now.role)}). This page was opened as ${before}, so nothing you change here is saved. Copy what you still need from it first. To work with two accounts, use a private window for the second one.`,
            confirmText: `Go on as ${now.name}`, cancelText: 'Stay on this page', byItself: true
        });
        open = false;
        if (!goOn) return;
        sessionStorage.setItem('goOnAs', JSON.stringify(now));
        window.location.reload();
    }

    function compare(now, page, refused) {
        if (!now) return;
        // a page that was opened before the server named accounts learns its own with the first answer. 0 is nobody's number
        if (page.id === null) sessionStorage.setItem('accountId', now.name === page.name ? now.id : '0');
        if (page.id === null && now.name === page.name) return;
        if (page.id === now.id) {
            other = null;
            if (page.name !== now.name || page.role !== now.role) adminAccountIs(now.name, now.role);
            return;
        }
        // once for each account, and again when somebody presses something that is refused
        const pressed = !navigator.userActivation || navigator.userActivation.isActive;
        if (!open && (other !== now.id || (refused && pressed))) otherAccount(now, page.name);
    }

    window.fetch = function (input, options) {
        const page = adminPageAccount();
        if (!page.name) return inner.call(this, input, options); // the login page
        const asked = input instanceof Request ? input : null;
        const change = !/^(GET|HEAD)$/i.test((options && options.method) || (asked && asked.method) || 'GET');
        const here = new URL(asked ? asked.url : input, window.location.href).origin === window.location.origin;
        let given = options;
        if (change && here && page.id) {
            const headers = new Headers((options && options.headers) || (asked && asked.headers) || undefined);
            headers.set('X-Page-Account', page.id);
            given = { ...options, headers };
        }
        return inner.call(this, input, given).then((response) => {
            // the account of this page changed while the answer was on its way: the answer is about the time before
            const now = adminPageAccount();
            const same = now.id === page.id && now.name === page.name && now.role === page.role;
            if (here && same) compare(read(response.headers.get('X-Signed-In-As')), now, response.status === 412);
            return response;
        });
    };
})();
// <Jun Kai end>
