document.addEventListener('DOMContentLoaded', async () => {
    const get = id => document.getElementById(id);
    const stage = get('wall-preview');
    const kind = get('wall-kind'), source = get('wall-source'), selection = get('wall-selection');
    const add = get('wall-add'), remove = get('wall-remove'), save = get('save-tree-position');
    const status = get('tree-position-status');
    const wall = window.WallComposition;
    const items = [];
    let selected = -1;
    let saving = false;
    function select(index) {
        selected = index;
        selection.selectedIndex = index;
        remove.disabled = saving || index < 0;
        Array.from(stage.children).forEach((box, i) => box.classList.toggle('selected', i === index));
    }
    function changed() {
        save.disabled = false;
        status.textContent = 'Unsaved layout';
    }
    function adjust(item, origin, dx, dy, resize) {
        if (resize) {
            item.w = wall.clamp(origin.w + dx, 5, 100 - item.x);
            item.h = wall.clamp(origin.h + dy, 5, 100 - item.y);
        } else {
            item.x = wall.clamp(origin.x + dx, 0, 100 - item.w);
            item.y = wall.clamp(origin.y + dy, 0, 100 - item.h);
        }
    }
    function insert(item) {
        const box = wall.mount(stage, item);
        if (!box) return;
        items.push(item);
        selection.add(new Option(wall.names[item.kind]));
        const grip = document.createElement('span');
        grip.className = 'wall-grip';
        box.append(grip);
        box.tabIndex = 0;
        box.setAttribute('aria-label', wall.names[item.kind]);
        box.onfocus = () => select(items.indexOf(item));
        let drag;
        box.onpointerdown = event => {
            if (saving || event.button !== 0 || drag) return;
            event.preventDefault();
            box.focus();
            select(items.indexOf(item));
            drag = {origin: {...item}, x: event.clientX, y: event.clientY, resize: event.target === grip, id: event.pointerId};
            box.setPointerCapture(event.pointerId);
        };
        box.onpointermove = event => {
            if (!drag || drag.id !== event.pointerId || saving) return;
            const rect = stage.getBoundingClientRect();
            adjust(item, drag.origin, 100 * (event.clientX - drag.x) / rect.width, 100 * (event.clientY - drag.y) / rect.height, drag.resize);
            wall.position(box, item);
            changed();
        };
        box.onlostpointercapture = () => { drag = null; };
        box.onkeydown = event => {
            const delta = {ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1]}[event.key];
            if (!delta || saving) return;
            event.preventDefault();
            adjust(item, item, ...delta, event.shiftKey);
            wall.position(box, item);
            changed();
        };
    }
    kind.onchange = () => { get('wall-source-label').hidden = !wall.media.includes(kind.value); };
    selection.onchange = () => select(selection.selectedIndex);
    add.onclick = () => {
        const offset = 5 + (items.length % 6) * 5;
        const item = {kind: kind.value, x: offset, y: offset, w: 45, h: 45};
        if (wall.media.includes(item.kind)) {
            const value = source.value.trim();
            if (!/^(https?:\/\/|\/(?!\/))/i.test(value) || !wall.mediaUrl(value)) {
                status.textContent = 'Enter a direct media file address, such as /assets/photo.jpg.';
                source.focus();
                return;
            }
            item.src = value;
        }
        insert(item);
        select(items.length - 1);
        source.value = '';
        changed();
    };
    remove.onclick = () => {
        wall.remove(stage.children[selected]);
        selection.remove(selected);
        items.splice(selected, 1);
        select(Math.min(selected, items.length - 1));
        changed();
    };
    save.onclick = async () => {
        saving = true;
        save.disabled = add.disabled = remove.disabled = selection.disabled = true;
        try {
            const response = await fetch('/api/admin/parameters', {method: 'PUT', headers: {'Content-Type':'application/json'},
                body: JSON.stringify({layoutSettings: {wallItems: items}})});
            const data = await response.json();
            if (!response.ok || !data.success || JSON.stringify(data.parameters?.layoutSettings?.wallItems) !== JSON.stringify(items)) throw Error();
            status.textContent = 'Saved. Reload the wall display to see your layout.';
        } catch {
            status.textContent = 'Could not save the layout. Your edits are still here.';
            save.disabled = false;
        } finally {
            saving = false;
            add.disabled = selection.disabled = false;
            remove.disabled = selected < 0;
        }
    };
    try {
        const response = await fetch('/api/parameters', {cache:'no-store'});
        const data = await response.json();
        if (!response.ok || !data.success) throw Error();
        const existing = data.parameters?.layoutSettings?.wallItems;
        const initial = Array.isArray(existing) ? existing : [{kind:'tree', x:0, y:0, w:100, h:100}];
        initial.forEach(insert);
        select(items.length - 1);
        add.disabled = false;
        save.disabled = Array.isArray(existing);
    } catch { status.textContent = 'Could not load the wall layout. Reload Admin to retry.'; }
});
