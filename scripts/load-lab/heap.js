// Owner: Role 3, Jun Kai.
// Compares two heap snapshots of the same process (scripts/long-run.js takes one after the warm up and one at the end):
// which kinds of objects became more, and what holds the objects that were made in between and are still there. That is
// where a leak is looked for. Only names of classes and properties leave this script, never the text of a string, and the
// snapshots themselves are deleted.
//   node scripts/load-lab/heap.js <first.heapsnapshot> <last.heapsnapshot> <answer.json>
// <Jun Kai start>
const fs = require('fs');

const TOP = 30;
const tidy = (name) => (/@/.test(name) ? '(key)' : String(name).replace(/[0-9a-f]{8,}|\d+/gi, '#').slice(0, 60));

function read(snapshot) {
    const { node_fields: nodeFields, node_types: nodeTypes, edge_fields: edgeFields, edge_types: edgeTypes } = snapshot.snapshot.meta;
    const n = Object.fromEntries(nodeFields.map((f, i) => [f, i]));
    const e = Object.fromEntries(edgeFields.map((f, i) => [f, i]));
    const { nodes, edges, strings } = snapshot;
    const width = nodeFields.length;
    const count = nodes.length / width;
    const typeOf = (i) => nodeTypes[n.type][nodes[i * width + n.type]];
    return {
        count, width, edges, edgeWidth: edgeFields.length, e, strings,
        typeOf,
        idOf: (i) => nodes[i * width + n.id],
        sizeOf: (i) => nodes[i * width + n.self_size],
        edgesOf: (i) => nodes[i * width + n.edge_count],
        // the text of a string is its name, so for those only the kind is said
        nameOf: (i) => { const type = typeOf(i); return /string|symbol|number|bigint/.test(type) ? `(${type})` : `${type} ${tidy(strings[nodes[i * width + n.name]]).split(' ').slice(0, 3).join(' ')}`; },
        edgeType: (k) => edgeTypes[e.type][edges[k + e.type]],
    };
}

function classes(heap) {
    const out = new Map();
    let bytes = 0;
    for (let i = 0; i < heap.count; i++) {
        const name = heap.nameOf(i), size = heap.sizeOf(i);
        const row = out.get(name) || [0, 0];
        row[0]++; row[1] += size; bytes += size;
        out.set(name, row);
    }
    return { rows: out, bytes };
}

// the way from the root to each object, as short as it can be: for each object the one that holds it and by which name
function holders(heap) {
    const from = new Int32Array(heap.count).fill(-1), by = new Int32Array(heap.count).fill(-1);
    const first = new Int32Array(heap.count + 1);
    for (let i = 0; i < heap.count; i++) first[i + 1] = first[i] + heap.edgesOf(i) * heap.edgeWidth;
    const line = new Int32Array(heap.count);
    let head = 0, tail = 1;
    from[0] = 0;
    // what only the running code holds is looked at last, so an object that also has a name is found by its name
    const last = [];
    while (head < tail || last.length) {
        if (head === tail) line[tail++] = last.pop();
        const at = line[head++];
        for (let k = first[at]; k < first[at + 1]; k += heap.edgeWidth) {
            if (heap.edgeType(k) === 'weak') continue;
            const to = heap.edges[k + heap.e.to_node] / heap.width;
            if (from[to] !== -1) continue;
            from[to] = at; by[to] = k;
            if (heap.nameOf(to).includes('(Stack roots)')) last.push(to); else line[tail++] = to;
        }
    }
    const step = (i) => {
        const k = by[i], type = heap.edgeType(k), name = heap.edges[k + heap.e.name_or_index];
        return type === 'element' || type === 'hidden' ? '[]' : `.${tidy(heap.strings[name])}`;
    };
    return { from, step };
}

function compare(firstSnapshot, lastSnapshot) {
    const a = read(firstSnapshot), b = read(lastSnapshot);
    const was = classes(a), now = classes(b);
    let newest = 0;
    for (let i = 0; i < a.count; i++) if (a.idOf(i) > newest) newest = a.idOf(i);
    const { from, step } = holders(b);
    const held = new Map();
    let made = 0;
    for (let i = 1; i < b.count; i++) {
        if (b.idOf(i) <= newest || from[i] === -1) continue;
        made += b.sizeOf(i);
        // up to the first holder that was already there in the first snapshot
        let at = i, below = i;
        while (at !== 0 && b.idOf(at) > newest) { below = at; at = from[at]; }
        const way = [step(below)];
        for (let up = at, n = 0; up !== 0 && n < 7; up = from[up], n++) way.unshift(`${step(up)} <${b.nameOf(up)}>`);
        const key = `${way.join(' ')} holds <${b.nameOf(below)}>`;
        const row = held.get(key) || [0, 0];
        row[0]++; row[1] += b.sizeOf(i);
        held.set(key, row);
    }
    const kb = (bytes) => Math.round(bytes / 102.4) / 10;
    const more = [...now.rows].map(([name, [n, size]]) => { const [n0, size0] = was.rows.get(name) || [0, 0]; return { name, more: n - n0, now: n, kb: kb(size - size0) }; })
        .filter((r) => r.kb > 0).sort((x, y) => y.kb - x.kb).slice(0, TOP);
    return {
        firstKb: kb(was.bytes), lastKb: kb(now.bytes), madeSinceKb: kb(made), more,
        heldBy: [...held].map(([way, [n, size]]) => ({ way, objects: n, kb: kb(size) })).sort((x, y) => y.kb - x.kb).slice(0, TOP),
    };
}

module.exports = { compare };
if (require.main === module) {
    const [first, last, answer] = process.argv.slice(2);
    fs.writeFileSync(answer, JSON.stringify(compare(JSON.parse(fs.readFileSync(first, 'utf8')), JSON.parse(fs.readFileSync(last, 'utf8'))), null, 1));
}
// <Jun Kai end>
