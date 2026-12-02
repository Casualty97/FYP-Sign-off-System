document.addEventListener('DOMContentLoaded', async () => {
    const get = id => document.getElementById(id);
    const stage = get('wall-preview');
    const source = get('wall-source'), selection = get('wall-selection');
    const library = get('wall-library'), remove = get('wall-remove'), save = get('save-tree-position');
    const arrange = get('wall-arrange'), mediaForm = get('wall-media-form');
    const engineId = get('wall-engine-id');
    const status = get('tree-position-status');
    const wall = window.WallComposition;
    const items = [];
    let selected = -1;
    let saving = false;
    let fileKind = 'image';
    function select(index) {
        selected = index;
        selection.selectedIndex = index;
        remove.disabled = saving || index < 0;
        arrange.disabled = saving || items.length < 2;
        selection.disabled = saving || !items.length;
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
        const option = new Option();
        selection.add(option);
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.className = 'wall-move';
        const grip = document.createElement('button');
        grip.type = 'button';
        grip.className = 'wall-grip';
        box.append(handle, grip);
        function labelHandles() {
            const title = wall.names[item.kind];
            let label = title;
            const otherNames = Array.from(selection.options).filter(other => other !== option).map(other => other.text);
            for (let n = 2; otherNames.includes(label); n++) label = title + ' ' + n;
            option.text = label;
            handle.title = handle.ariaLabel = 'Move ' + label;
            grip.title = grip.ariaLabel = 'Resize ' + label;
        }
        labelHandles();
        box.addEventListener('wall-item-change', () => {
            labelHandles();
            changed();
        });
        box.addEventListener('focusin', () => select(items.indexOf(item)));
        let drag;
        box.onpointerdown = event => {
            if (saving || event.button !== 0 || drag) return;
            select(items.indexOf(item));
            if (event.target !== handle && event.target !== grip) return;
            event.preventDefault();
            event.target.focus();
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
            if (!delta || saving || (event.target !== handle && event.target !== grip)) return;
            event.preventDefault();
            adjust(item, item, ...delta, event.target === grip || event.shiftKey);
            wall.position(box, item);
            changed();
        };
    }
    selection.onchange = () => select(selection.selectedIndex);
    function applyEngine() {
        const value = engineId.value.trim();
        const valid = !value || window.WallSearch.validEngineId(value);
        engineId.setCustomValidity(valid ? '' : 'Enter the public engine ID, or clear the field to use Wikipedia.');
        if (valid && value !== stage.dataset.searchEngineId) wall.setSearchEngine(stage, value);
        return valid;
    }
    engineId.oninput = () => { engineId.setCustomValidity(''); changed(); };
    engineId.onchange = applyEngine;
    function addItem(kind, src) {
        const offset = 5 + (items.length % 6) * 5;
        const item = {kind, x: offset, y: offset, w: 45, h: 45};
        if (src) item.src = src;
        insert(item);
        select(items.length - 1);
        changed();
        status.textContent = wall.names[kind] + ' added. Save to update the wall.';
    }
    function addChoices(parent, kinds, heading) {
        const group = document.createElement('div');
        group.className = 'wall-choices';
        if (heading) {
            const label = document.createElement('h5');
            label.textContent = heading;
            parent.append(label);
        }
        for (const kind of kinds) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'wall-choice';
            button.textContent = wall.names[kind];
            button.onclick = () => {
                if (!wall.media.includes(kind)) return addItem(kind);
                fileKind = kind;
                mediaForm.hidden = false;
                get('wall-source-label').textContent = wall.names[kind] + ' file address';
                get('wall-add').textContent = 'Add ' + wall.names[kind].toLowerCase();
                source.focus();
            };
            group.append(button);
        }
        parent.append(group);
    }
    addChoices(get('wall-activities'), ['tree', 'pulse'], 'Displays');
    addChoices(get('wall-activities'), ['search', 'video', 'game'], 'Interactive boxes');
    addChoices(get('wall-media'), wall.media);
    mediaForm.onsubmit = event => {
        event.preventDefault();
        const value = source.value.trim();
        if (!/^(https?:\/\/|\/(?!\/))/i.test(value) || !wall.mediaUrl(value)) {
            status.textContent = 'Enter a direct file address, such as /assets/photo.jpg.';
            source.focus();
            return;
        }
        addItem(fileKind, value);
        source.value = '';
    };
    arrange.onclick = () => {
        const columns = Math.ceil(Math.sqrt(items.length));
        const rows = Math.ceil(items.length / columns);
        items.forEach((item, i) => {
            const row = Math.floor(i / columns);
            const width = 100 / Math.min(columns, items.length - row * columns);
            Object.assign(item, {x: (i % columns) * width, y: row * 100 / rows, w: width, h: 100 / rows});
            wall.position(stage.children[i], item);
        });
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
        if (!applyEngine()) {
            engineId.closest('details').open = true;
            engineId.reportValidity();
            return;
        }
        saving = true;
        stage.inert = true;
        save.disabled = library.disabled = remove.disabled = selection.disabled = arrange.disabled = true;
        try {
            const wallSearchEngineId = stage.dataset.searchEngineId;
            const response = await fetch('/api/admin/parameters', {method: 'PUT', headers: {'Content-Type':'application/json'},
                body: JSON.stringify({layoutSettings: {wallItems: items, wallSearchEngineId}})});
            const data = await response.json();
            const saved = data.parameters?.layoutSettings;
            if (!response.ok || !data.success || saved?.wallSearchEngineId !== wallSearchEngineId || JSON.stringify(saved.wallItems) !== JSON.stringify(items)) throw Error();
            status.textContent = 'Saved. Reload the wall display to see your layout.';
        } catch {
            status.textContent = 'Could not save the layout. Your edits are still here.';
            save.disabled = false;
        } finally {
            saving = false;
            stage.inert = library.disabled = false;
            select(selected);
        }
    };
    try {
        const response = await fetch('/api/parameters', {cache:'no-store'});
        const data = await response.json();
        if (!response.ok || !data.success) throw Error();
        const existing = data.parameters?.layoutSettings?.wallItems;
        wall.setSearchEngine(stage, data.parameters?.layoutSettings?.wallSearchEngineId);
        engineId.value = stage.dataset.searchEngineId;
        const initial = Array.isArray(existing) ? existing : [{kind:'tree', x:0, y:0, w:100, h:100}];
        initial.forEach(insert);
        select(items.length - 1);
        library.disabled = false;
        save.disabled = Array.isArray(existing);
    } catch { status.textContent = 'Could not load the wall layout. Reload Admin to retry.'; }
});
