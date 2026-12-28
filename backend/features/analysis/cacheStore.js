// Owner: Role 3, Jun Kai. Previous team: Yu Kang (1).
//==============================================================
// feedbackAnalysisCacheStore.js (Done by Yu Kang)
// This module provides a caching mechanism for feedback analysis results.
// It supports both JSON file storage and MySQL database storage, allowing for flexible caching strategies.
// - The cache is keyed by a combination of analysis mode, model name, and normalized text, ensuring that identical analyses are reused.
// - The cache entries include sentiment results, hit counts, and timestamps for when the analysis was performed and last used.
// - The module provides functions to retrieve and save multiple cache entries, as well as to manage the storage mode (JSON, database, or both).
// - The cache is automatically hydrated from the chosen storage medium upon initialization, ensuring that previously cached results are available for reuse.
// - The module also includes functions to normalize text and model names, ensuring consistent cache key generation.
// - The cache settings are persisted in a JSON file, allowing for easy configuration of the storage mode.
//==============================================================


const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const paths = require('../../core/paths');
const { writeJsonAtomic } = require('../../core/jsonFile'); // <Jun Kai/>

const db = require('../../core/db');
const { patient } = require('../archive/runLock'); // <Jun Kai/>

// <Jun Kai start>
// Part of every cache key. Version 2 (December 2026): an answer cached under version 1 may be a failed or unreadable
// model call that was counted as neutral, or a free text reply read by an older word rule, so none of them is served
// any more. Loading the cache removes them (dropOlderVersions), and each comment is asked again once per model.
const CACHE_SCHEMA_VERSION = 2;
const SENTIMENTS = ['positive', 'neutral', 'negative'];
// <Jun Kai end>
const CACHE_DIR = paths.CACHE;
const CACHE_FILE = path.join(CACHE_DIR, 'feedback-analysis-cache.json');
const CACHE_SETTINGS_FILE = path.join(CACHE_DIR, 'feedback-analysis-cache-settings.json');
const CACHE_TABLE = 'feedback_analysis_cache';

const MODE_MODEL_NAMES = {
    'rule-based': 'rule-based',
    xenova: 'Xenova/bert-base-multilingual-uncased-sentiment',
    localgpt: 'phi3',
    qwen: 'qwen2.5:3b',
    gemma: 'gemma2:2b'
};

const cacheMap = new Map();
let readyPromise = null;
let storageMode = 'both';

function toCustomDateString(value) {
    if (value === undefined || value === null) {
        return mysqlDate();
    }
    let date;
    if (value instanceof Date) {
        date = value;
    } else if (typeof value === 'string' || typeof value === 'number') {
        const parsed = new Date(value);
        if (!isNaN(parsed)) {
            date = parsed;
        } else {
            date = new Date();
        }
    } else {
        date = new Date();
    }
    return mysqlDate(date);
}

function mysqlDate(date = new Date()) {
        const pad = (n) => String(n).padStart(2, '0');
        const year = date.getFullYear();
        const month = pad(date.getMonth() + 1);
        const day = pad(date.getDate());
        const hours = pad(date.getHours());
        const minutes = pad(date.getMinutes());
        const seconds = pad(date.getSeconds());
        return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

function ensureCacheDir() {
    if (!fs.existsSync(CACHE_DIR)) {
        fs.mkdirSync(CACHE_DIR, { recursive: true });
    }
}

function ensureSettingsDir() {
    const settingsDir = path.dirname(CACHE_SETTINGS_FILE);
    if (!fs.existsSync(settingsDir)) {
        fs.mkdirSync(settingsDir, { recursive: true });
    }
}

function normalizeStorageMode(value) {
    const mode = String(value || '').trim().toLowerCase();
    if (mode === 'json' || mode === 'database' || mode === 'both') {
        return mode;
    }
    return 'both';
}

function readStorageMode() {
    try {
        if (!fs.existsSync(CACHE_SETTINGS_FILE)) {
            return 'both';
        }

        const raw = fs.readFileSync(CACHE_SETTINGS_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        return normalizeStorageMode(parsed.storageMode);
    } catch (error) {
        console.warn('⚠️ Feedback analysis cache settings load skipped:', error.message);
        return 'both';
    }
}



function writeCacheToFile() {
    ensureCacheDir();

    const filePayload = {
        version: CACHE_SCHEMA_VERSION,
        updatedAt: mysqlDate(),
        entries: Object.fromEntries(cacheMap.entries())
    };

    fs.writeFileSync(
        CACHE_FILE,
        JSON.stringify(filePayload, null, 2),
        'utf8'
    );

    fs.rmSync(HELD_NOTE, { force: true }); // <Jun Kai/> the file is new now
    console.debug(`✅ JSON cache synced (${cacheMap.size} entries)`);
}
// <Jun Kai start>
// Stands beside a file that could not be changed when records were deleted, so it still has their words. The next start must
// not read them back
const HELD_NOTE = `${CACHE_FILE}.held`;
function dropHeldFile() {
    if (!fs.existsSync(HELD_NOTE)) return false;
    if (fs.existsSync(CACHE_FILE)) fs.unlinkSync(CACHE_FILE);
    fs.rmSync(HELD_NOTE, { force: true });
    return true;
}
// <Jun Kai end>

async function writeCacheToDatabase() {
    if (cacheMap.size === 0) {
        return;
    }

    const values = Array.from(cacheMap.values()).map(entry => [
        entry.cacheKey,
        entry.mode,
        entry.modelName,
        entry.normalizedText,
        entry.sourceText,
        entry.sentiment,
        entry.hitCount,
        entry.analyzedAt,
        entry.lastUsedAt
    ]);

    const sql = `
        INSERT INTO ${CACHE_TABLE}
        (
            cache_key,
            analysis_mode,
            model_name,
            normalized_text,
            source_text,
            sentiment,
            hit_count,
            analyzed_at,
            last_used_at
        )
        VALUES ?
        ON DUPLICATE KEY UPDATE
            analysis_mode = VALUES(analysis_mode),
            model_name = VALUES(model_name),
            normalized_text = VALUES(normalized_text),
            source_text = VALUES(source_text),
            sentiment = VALUES(sentiment),
            hit_count = VALUES(hit_count),
            analyzed_at = VALUES(analyzed_at),
            last_used_at = VALUES(last_used_at)
    `;

    await db.pool.promise().query(sql, [values]);

    console.debug(`✅ Database cache synced (${cacheMap.size} entries)`);
}


function writeStorageMode(mode) {
    try {
        ensureSettingsDir();
        const payload = {
            storageMode: normalizeStorageMode(mode),
            updatedAt: mysqlDate()
        };

        writeJsonAtomic(CACHE_SETTINGS_FILE, payload, { flush: true }); // <Jun Kai/> a stop in the middle keeps the old file
        return true;
    } catch (error) {
        console.error('❌ Failed to save feedback analysis cache settings:', error.message);
        return false;
    }
}

function normalizeAnalysisText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function getModelName(mode) {
    return MODE_MODEL_NAMES[mode] || mode || 'unknown';
}

function buildCacheKey(mode, modelName, text) {
    return keyOfVersion(CACHE_SCHEMA_VERSION, mode, modelName, text); // <Jun Kai/>
}

// <Jun Kai start>
// The key a comment's answer has under one key version
function keyOfVersion(version, mode, modelName, text) {
    return crypto
        .createHash('sha256')
        .update([version, mode || '', modelName || '', normalizeAnalysisText(text)].join('|'))
        .digest('hex');
}

// getMany only ever looks an answer up by its current version key, so an answer cached under an older version is never
// served again. Loading the cache drops those answers, so the file and the table stop copying them to each other on
// every start. Only an entry whose key really is an older version's key is dropped; one whose key matches no version
// is kept. Returns the keys dropped.
function dropOlderVersions() {
    const dropped = [];
    for (const [key, entry] of cacheMap) {
        for (let version = 1; version < CACHE_SCHEMA_VERSION; version++) {
            if (key === keyOfVersion(version, entry.mode, entry.modelName, entry.normalizedText ?? entry.sourceText)) {
                cacheMap.delete(key);
                dropped.push(key);
                break;
            }
        }
    }
    if (dropped.length) console.log(`Feedback analysis cache: removed ${dropped.length} answer${dropped.length === 1 ? '' : 's'} cached under an older key version`);
    return dropped;
}

// The texts of deleted records, as a hash with the time they were cleared. An analysis asks its model for minutes: when it
// read a text before that time, it must not store it again afterwards. Loading the file or the table must not either
const cleared = new Map();
const hashOf = (text) => crypto.createHash('sha256').update(normalizeAnalysisText(text)).digest('hex');
const mayStore = (text, readAt) => !(cleared.get(hashOf(text)) >= readAt);

// removes the dropped answers from the table; a failure leaves them there (they are never served) and loading goes on
async function deleteFromTable(keys) {
    try {
        for (let i = 0; i < keys.length; i += 500) {
            await db.pool.promise().query(`DELETE FROM ${CACHE_TABLE} WHERE cache_key IN (?)`, [keys.slice(i, i + 500)]);
        }
    } catch (error) {
        console.warn('⚠️ Older feedback analysis cache rows could not be removed from the database:', error.message);
    }
}
// <Jun Kai end>

function createCacheEntry({ mode, modelName, text, sentiment, hitCount = 1, analyzedAt, lastUsedAt}) {
    const normalizedText = normalizeAnalysisText(text);
    const cacheKey = buildCacheKey(mode, modelName, normalizedText);

    return {
        cacheKey,
        mode,
        modelName,
        normalizedText,
        sourceText: String(text || '').trim(),
        sentiment,
        hitCount,
        analyzedAt: toCustomDateString(analyzedAt),
        lastUsedAt: toCustomDateString(lastUsedAt)
    };
}

function upsertCacheEntry(entry) {
    if (!entry || !entry.cacheKey) {
        return null;
    }

    const existing = cacheMap.get(entry.cacheKey);
    const merged = {
        ...existing,
        ...entry,
        hitCount: Number(entry.hitCount ?? existing?.hitCount ?? 1) || 1,
        analyzedAt: toCustomDateString(entry.analyzedAt ?? existing?.analyzedAt),
        lastUsedAt: toCustomDateString(entry.lastUsedAt ?? existing?.lastUsedAt)
    };

    cacheMap.set(entry.cacheKey, merged);
    return merged;
}

function hydrateFromFile() {
    ensureCacheDir();

    if (!fs.existsSync(CACHE_FILE)) {
        return;
    }

    try {
        if (fs.existsSync(HELD_NOTE)) return; // <Jun Kai/> still held
        const parsed = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
        const entries = Array.isArray(parsed.entries)
            ? parsed.entries
            : Object.values(parsed.entries || {});

        entries.forEach(entry => {
            // Normalise dates if they exist in the file
            if (entry.analyzedAt) entry.analyzedAt = toCustomDateString(entry.analyzedAt);
            if (entry.lastUsedAt) entry.lastUsedAt = toCustomDateString(entry.lastUsedAt);
            if (!mayStore(entry.normalizedText || entry.sourceText, 0)) return; // <Jun Kai/>
            upsertCacheEntry(entry)
        });
        console.log(`✅ Loaded ${cacheMap.size} feedback analysis cache entr${cacheMap.size === 1 ? 'y' : 'ies'} from file`);
    } catch (error) {
        console.error('❌ Failed to read feedback analysis cache file:', error.message);
    }
}

async function hydrateFromDatabase() {
    try {
        const [rows] = await db.pool.promise().query(
            `SELECT cache_key, analysis_mode, model_name, normalized_text, source_text, sentiment, hit_count, analyzed_at, last_used_at
             FROM ${CACHE_TABLE}
             ORDER BY last_used_at DESC, analyzed_at DESC`
        );

        (rows || []).forEach(row => {
            // Convert any Date objects to our string format
            let analyzedAt = row.analyzed_at;
            let lastUsedAt = row.last_used_at;
            if (analyzedAt instanceof Date) {
                analyzedAt = mysqlDate(analyzedAt);
            }
            if (lastUsedAt instanceof Date) {
                lastUsedAt = mysqlDate(lastUsedAt);
            }
            if (!mayStore(row.normalized_text || row.source_text, 0)) return; // <Jun Kai/>

            upsertCacheEntry({
                cacheKey: row.cache_key,
                mode: row.analysis_mode,
                modelName: row.model_name,
                normalizedText: row.normalized_text,
                sourceText: row.source_text,
                sentiment: row.sentiment,
                hitCount: row.hit_count,
                analyzedAt: row.analyzed_at,
                lastUsedAt: row.last_used_at
            });
        });

        console.log(`✅ Loaded feedback analysis cache from database (${rows.length} row${rows.length === 1 ? '' : 's'})`);
    } catch (error) {
        console.warn('⚠️ Feedback analysis cache database load skipped:', error.message);
    }
}

async function ensureCacheTable() {
    await db.pool.promise().query(
        `CREATE TABLE IF NOT EXISTS ${CACHE_TABLE} (
            cache_key VARCHAR(255) PRIMARY KEY,
            analysis_mode VARCHAR(50) NOT NULL,
            model_name VARCHAR(100) NOT NULL,
            normalized_text TEXT NOT NULL,
            source_text TEXT NOT NULL,
            sentiment ENUM('positive', 'neutral', 'negative') NOT NULL,
            hit_count INT NOT NULL DEFAULT 1,
            analyzed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            last_used_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            INDEX idx_analysis_mode (analysis_mode),
            INDEX idx_model_name (model_name),
            INDEX idx_last_used_at (last_used_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
}

async function saveEntryToDatabase(entry) {
    if (!entry) return;

    try {
        const sql = `
            INSERT INTO ${CACHE_TABLE}
            (
                cache_key,
                analysis_mode,
                model_name,
                normalized_text,
                source_text,
                sentiment,
                hit_count,
                analyzed_at,
                last_used_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
            ON DUPLICATE KEY UPDATE
                sentiment = VALUES(sentiment),
                hit_count = hit_count + 1,
                last_used_at = NOW()
        `;

        await db.pool.promise().execute(sql, [
            entry.cacheKey,
            entry.mode,
            entry.modelName,
            entry.normalizedText,
            entry.sourceText,
            entry.sentiment,
            entry.hitCount
        ]);

    } catch (err) {
        console.error('❌ Failed to save cache entry to database:', err.message);
    }
}

async function ensureReady() {
    if (!readyPromise) {
        readyPromise = (async () => {
            storageMode = readStorageMode();
            try { dropHeldFile(); } catch { /* held again: hydrateFromFile leaves it alone */ } // <Jun Kai/>

            try {
                if (storageMode === 'database' || storageMode === 'both') {
                    await ensureCacheTable();
                }
            } catch (error) {
                console.warn('⚠️ Feedback analysis cache table could not be ensured:', error.message);
            }

            if (storageMode === 'json') {
                hydrateFromFile();
                // <Jun Kai start>
                if (dropOlderVersions().length) writeCacheToFile();
                // <Jun Kai end>
            }

            if (storageMode === 'database') {
                await hydrateFromDatabase();
                await deleteFromTable(dropOlderVersions()); // <Jun Kai/>
            }

            if (storageMode === 'both') {
                hydrateFromFile();
                await hydrateFromDatabase();
                const dropped = dropOlderVersions(); // <Jun Kai/>

                // Make both storage locations identical
                writeCacheToFile();
                await writeCacheToDatabase();
                await deleteFromTable(dropped); // <Jun Kai/>
            }
            return true;
        })();
        readyPromise.catch(() => { readyPromise = null; }); // <Jun Kai/> one fault must not stop every later try until the next restart
    }

    return readyPromise;
}

async function getMany(mode, modelName, texts) {
    await ensureReady();

    const lookup = new Map();
    const resolvedModelName = modelName || getModelName(mode);

    (texts || []).forEach(text => {
        const normalizedText = normalizeAnalysisText(text);
        if (!normalizedText) {
            return;
        }

        const cacheKey = buildCacheKey(mode, resolvedModelName, normalizedText);
        const entry = cacheMap.get(cacheKey);

        if (entry) {
            lookup.set(normalizedText, entry);

            // Update statistics
            entry.hitCount++;
            entry.lastUsedAt = mysqlDate();
        }
    });

    return lookup;
}

// <Jun Kai/> readAt: when these texts were read from the database (performance.now())
async function saveMany(entries, readAt = performance.now()) {
    console.debug(`Saving ${entries.length} cache entries`);
    await ensureReady();

    const preparedEntries = [];
    const seenKeys = new Set();

    (entries || []).forEach(entry => {
        const mode = entry?.mode || 'unknown';
        const modelName = entry?.modelName || getModelName(mode);
        const normalizedText = normalizeAnalysisText(entry?.text);

        if (!normalizedText) {
            return;
        }
        // <Jun Kai/> only one of the three answers is stored; anything else is skipped, never saved as neutral
        if (!SENTIMENTS.includes(entry.sentiment)) return;
        if (!mayStore(normalizedText, readAt)) return; // <Jun Kai/>
        cleared.delete(hashOf(normalizedText)); // <Jun Kai/> somebody else has written the same words since

        const cacheEntry = createCacheEntry({
            mode,
            modelName,
            text: entry.text,
            sentiment: entry.sentiment // <Jun Kai/> checked above, no neutral default
        });

        if (seenKeys.has(cacheEntry.cacheKey)) {
            return;
        }

        seenKeys.add(cacheEntry.cacheKey);
        preparedEntries.push(cacheEntry);
        upsertCacheEntry(cacheEntry);
    });

    if (preparedEntries.length === 0) {
        return;
    }

    // <Jun Kai start>
    // An older copy of the same comment for the same mode and model (cached under an older key version) is replaced
    // by the fresh answer, so a comment is never kept twice in the cache
    const freshKeyOf = new Map(preparedEntries.map((e) => [[e.mode, e.modelName, e.normalizedText].join('|'), e.cacheKey]));
    const staleKeys = [];
    for (const [key, old] of cacheMap) {
        const freshKey = freshKeyOf.get([old.mode, old.modelName, normalizeAnalysisText(old.normalizedText || old.sourceText)].join('|'));
        if (freshKey && freshKey !== key) {
            cacheMap.delete(key);
            staleKeys.push(key);
        }
    }
    // <Jun Kai end>

    if (storageMode === 'json' || storageMode === 'both') writeCacheToFile(); // <Jun Kai/> the same file as before, and its note goes

    if (storageMode === 'database' || storageMode === 'both') {
        try {
            const sql = `
                INSERT INTO ${CACHE_TABLE}
                    (cache_key, analysis_mode, model_name, normalized_text, source_text, sentiment, hit_count, analyzed_at, last_used_at)
                VALUES ?
                ON DUPLICATE KEY UPDATE
                    analysis_mode = VALUES(analysis_mode),
                    model_name = VALUES(model_name),
                    normalized_text = VALUES(normalized_text),
                    source_text = VALUES(source_text),
                    sentiment = VALUES(sentiment),
                    hit_count = VALUES(hit_count),
                    analyzed_at = VALUES(analyzed_at),
                    last_used_at = VALUES(last_used_at)
            `;

            const values = preparedEntries.map(entry => [
                entry.cacheKey,
                entry.mode,
                entry.modelName,
                entry.normalizedText,
                entry.sourceText,
                entry.sentiment,
                entry.hitCount,
                entry.analyzedAt,
                entry.lastUsedAt
            ]);

            // <Jun Kai start>
            const noAnswer = await db.pool.promise().query(sql, [values]).then(() => null, (error) => error);
            // a record that was deleted while the INSERT was still open: its deletion could not see these rows. They can also be
            // there when the answer of the INSERT got lost
            const gone = preparedEntries.filter((entry) => !mayStore(entry.normalizedText, readAt)).map((entry) => entry.cacheKey);
            if (gone.length) await patient(() => db.pool.promise().query(`DELETE FROM ${CACHE_TABLE} WHERE cache_key IN (?)`, [gone]));
            if (noAnswer) throw noAnswer;
            // the older copies replaced above
            for (let i = 0; i < staleKeys.length; i += 500) {
                await db.pool.promise().query(`DELETE FROM ${CACHE_TABLE} WHERE cache_key IN (?)`, [staleKeys.slice(i, i + 500)]);
            }
            // <Jun Kai end>
        } catch (error) {
            console.warn('⚠️ Feedback analysis cache database write skipped:', error.message);
        }
    }
}

function getStorageMode() {
    return storageMode;
}

function setStorageMode(mode) {
    const normalized = normalizeStorageMode(mode);
    const persisted = writeStorageMode(normalized);
    if (persisted) {
        storageMode = normalized;
        readyPromise = null;
    }
    return persisted ? storageMode : null;
}

async function reloadCache() {
    cacheMap.clear();
    readyPromise = null;
    await ensureReady();
    return storageMode;
}

module.exports = {
    ensureReady,
    getMany,
    saveMany,
    normalizeAnalysisText,
    getModelName,
    buildCacheKey,
    getStorageMode,
    setStorageMode,
    reloadCache,
    normalizeStorageMode
};

// <Jun Kai start>
const FILE_TRIES = 3;
const FILE_WAIT_MS = 100;

// Takes the wanted texts out of the JSON file. '' when they are gone, otherwise the code of the error
async function clearFile(isWanted) {
    for (let attempt = 1; ; attempt++) {
        try {
            if (storageMode === 'json' || storageMode === 'both') writeCacheToFile();
            else if (!dropHeldFile()) {
                // database mode: memory came from the table, so filter the file itself (read and write with no await between)
                let parsed;
                try { parsed = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch (error) {
                    if (error.code === 'ENOENT') return ''; // no file, so nothing to clear
                    if (error.code) throw error;
                }
                if (!parsed) fs.unlinkSync(CACHE_FILE); // damaged: no storage mode can use it, and it can still hold the texts
                else {
                    const isList = Array.isArray(parsed.entries);
                    const list = isList ? parsed.entries : Object.entries(parsed.entries || {});
                    const kept = isList ? list.filter((entry) => !isWanted(entry)) : list.filter(([, entry]) => !isWanted(entry));
                    if (kept.length !== list.length) {
                        parsed.entries = isList ? kept : Object.fromEntries(kept);
                        fs.writeFileSync(CACHE_FILE, JSON.stringify(parsed, null, 2), 'utf8');
                    }
                }
            }
            return '';
        } catch (error) {
            if (attempt === FILE_TRIES) {
                try { fs.statSync(CACHE_FILE); } catch ({ code }) { if (code === 'ENOENT') return ''; } // there is no file that holds anything
                try { fs.writeFileSync(HELD_NOTE, ''); } catch { /* the message tells staff to delete the file */ }
                return error.code || 'unknown error';
            }
            await new Promise((resolve) => setTimeout(resolve, FILE_WAIT_MS)); // a virus scanner or a backup may be reading it
        }
    }
}

// Removes every cached analysis of these texts (their records are being deleted, or were) from memory, the JSON file and
// the table, whatever the storage mode is now: a store the admin switched away from still holds old entries, and
// switching back to "both" copies them into the other store. Returns how many entries left memory.
// ask: the query of a transaction, so the table goes with the records or not at all. Its rows are found first and deleted by
// key, so a deletion does not wait for a report that is saving other answers.
// Throws when a text may still be there. error.cacheFile: only the file still has it, error.code says why.
async function purgeTexts(texts, ask = async (sql, params) => (await db.pool.promise().query(sql, params))[0]) {
    const wanted = new Set([...(texts || [])].map(normalizeAnalysisText).filter(Boolean));
    if (wanted.size === 0) return 0;
    // load first: in "both" mode loading rewrites the table from memory, which would bring purged rows back. When it cannot
    // load, the file and the table are cleared all the same
    await ensureReady().catch(() => {});
    const now = performance.now();
    for (const text of wanted) cleared.set(hashOf(text), now);
    const isWanted = (entry) => wanted.has(normalizeAnalysisText(entry && (entry.normalizedText || entry.sourceText)));
    let removed = 0;
    for (const [key, entry] of cacheMap) {
        if (isWanted(entry)) {
            cacheMap.delete(key);
            removed++;
        }
    }
    const code = await clearFile(isWanted);
    try {
        // the texts have no index: for many of them one look at the whole table is quicker than one for every 500
        const rows = wanted.size > 500
            ? (await ask(`SELECT cache_key, normalized_text AS normalizedText FROM ${CACHE_TABLE}`, [])).filter(isWanted)
            : await ask(`SELECT cache_key FROM ${CACHE_TABLE} WHERE normalized_text IN (?)`, [[...wanted]]);
        for (let i = 0; i < rows.length; i += 500) await ask(`DELETE FROM ${CACHE_TABLE} WHERE cache_key IN (?)`, [rows.slice(i, i + 500).map((row) => row.cache_key)]);
    } catch (error) {
        if (error.code !== 'ER_NO_SUCH_TABLE') throw error; // json mode never creates the table
    }
    if (code) throw Object.assign(new Error(`the file of the stored AI answers could not be changed (${code})`), { code, cacheFile: true });
    return removed;
}

// Words of records that are gone: deleted before 28 December 2026, when a deletion left them here, or by a script. Each start of
// the server takes them out once. Nothing is loaded or written when there are none. The store is read before the records, so a text
// that comes in meanwhile is not on the list. A file that nobody can read goes as a whole: it is only a store, the model answers again
let orphansGone = false;
async function dropOrphans() {
    if (orphansGone) return 0;
    dropHeldFile();
    const words = new Set(), add = (entry) => words.add(normalizeAnalysisText(entry && (entry.normalizedText || entry.sourceText)));
    cacheMap.forEach(add);
    if (fs.existsSync(CACHE_FILE)) {
        try { Object.values(JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')).entries || {}).forEach(add); } catch (error) {
            if (error.code) throw error;
            fs.unlinkSync(CACHE_FILE);
        }
    }
    const ask = async (sql) => (await db.pool.promise().query(sql))[0];
    (await ask(`SELECT normalized_text AS normalizedText FROM ${CACHE_TABLE}`).catch((error) => { if (error.code === 'ER_NO_SUCH_TABLE') return []; throw error; })).forEach(add);
    if (words.size) for (const row of await ask('SELECT comment AS text FROM feedback UNION ALL SELECT answer_value FROM feedback_answers')) words.delete(normalizeAnalysisText(row.text));
    words.delete('');
    await purgeTexts(words);
    orphansGone = true;
    if (words.size) console.log(`Feedback analysis cache: the words of deleted records were removed (${words.size})`);
    return words.size;
}

// For the one who deletes, when the file still has the texts
const notClearedText = (code) => (code ? `Typed answers that the AI report may have stored could not be cleared (${code}). They may still be in the file ${path.basename(CACHE_FILE)} in the folder backend/cache on the server PC. Delete that file by hand. The next AI report makes a new one.` : '');

module.exports.purgeTexts = purgeTexts;
module.exports.dropOrphans = dropOrphans;
module.exports.notClearedText = notClearedText;
// <Jun Kai end>
