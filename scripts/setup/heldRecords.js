// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Asked by the setup scripts before they delete: what is in the database, in words, and the word that lets them go on.
// "yes" is typed too fast, so it is the name of the database, as uninstall.cmd -RemoveData asks for it.
const RECORDS = [['feedback', 'sign off'], ['users', 'visitor'], ['lost_found_reports', 'lost and found report'],
    ['visitor_archives', 'line in the archive history', 'lines in the archive history'], ['admin_users', 'admin account']];

// ask(sql, values) gives rows. null: the database is not there or has no table, so nothing can be lost
async function recordsIn(ask, database, records = RECORDS) {
    const tables = new Set((await ask('SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?', [database])).map((row) => row.name.toLowerCase()));
    if (!tables.size) return null;
    const found = [];
    for (const [table, one, many = `${one}s`] of records.filter(([name]) => tables.has(name))) {
        try {
            const [{ n }] = await ask('SELECT COUNT(*) AS n FROM ??.??', [database, table]);
            found.push(`${n} ${Number(n) === 1 ? one : many}`);
        } catch { found.push(`${many} (it is not known how many)`); }
    }
    return found.length ? found : ['tables, but none that this script knows'];
}

const nameTyped = async (question, database) => (await question(`Type the name of the database (${database}) to delete all of this for good, or press Enter to stop: `)).trim() === database;

module.exports = { recordsIn, nameTyped };
// <Jun Kai end>
