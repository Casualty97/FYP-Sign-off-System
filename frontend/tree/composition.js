/* Shared renderer for the admin preview and the HDMI wall. */
window.WallComposition = (() => {
    const names = {tree: 'Digital Tree', pulse: 'Live School Pulse', image: 'Image', audio: 'Song', video: 'Movie', game: 'Tic-tac-toe'};
    const media = ['image', 'audio', 'video'];
    const clamp = (value, low, high) => Math.max(low, Math.min(value, high));
    function mediaUrl(value) {
        if (typeof value !== 'string' || !value.trim()) return '';
        try {
            const url = new URL(value, location.origin);
            return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
        } catch { return ''; }
    }
    function game() {
        const board = document.createElement('div');
        board.className = 'wall-game';
        const result = document.createElement('strong');
        const cells = [];
        const reset = document.createElement('button');
        reset.textContent = 'New game';
        let turn, over;
        function start() {
            turn = 'X';
            over = false;
            cells.forEach(cell => { cell.textContent = ''; });
            result.textContent = 'X to play';
        }
        board.append(result);
        for (let i = 0; i < 9; i++) {
            const cell = document.createElement('button');
            cell.setAttribute('aria-label', 'Square ' + (i + 1));
            cell.onclick = () => {
                if (over || cell.textContent) return;
                cell.textContent = turn;
                const wins = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
                const won = wins.some(line => line.every(index => cells[index].textContent === turn));
                over = won || cells.every(button => button.textContent);
                result.textContent = won ? turn + ' wins' : over ? 'Draw' : (turn === 'X' ? 'O' : 'X') + ' to play';
                turn = turn === 'X' ? 'O' : 'X';
            };
            cells.push(cell);
            board.append(cell);
        }
        reset.onclick = start;
        board.append(reset);
        start();
        return board;
    }
    function position(box, item) {
        Object.assign(box.style, {left: item.x + '%', top: item.y + '%', width: item.w + '%', height: item.h + '%'});
    }
    const fit = new ResizeObserver(entries => {
        for (const {target, contentRect} of entries) {
            target.style.setProperty('--wall-fit', Math.min(contentRect.width / 1600, contentRect.height / 900));
        }
    });
    function mount(stage, item) {
        if (!item || !Object.hasOwn(names, item.kind)) return;
        const box = document.createElement('div');
        box.className = 'wall-item';
        position(box, item);
        let content;
        if (item.kind === 'pulse' || item.kind === 'tree') {
            content = document.createElement('iframe');
            content.title = names[item.kind];
            content.src = item.kind === 'pulse' ? '/pulse/' : '/tree/?tile=tree';
            fit.observe(box);
        } else if (item.kind === 'game') {
            content = game();
        } else {
            const src = mediaUrl(item.src);
            if (!src) return;
            content = document.createElement(item.kind === 'image' ? 'img' : item.kind);
            content.src = src;
            if (item.kind === 'image') content.alt = 'Wall image';
            else { content.controls = true; content.preload = 'metadata'; }
            content.addEventListener('error', () => {
                const message = document.createElement('span');
                message.textContent = 'Media unavailable. Check the file address.';
                content.replaceWith(message);
            }, {once: true});
        }
        box.append(content);
        stage.append(box);
        return box;
    }
    function remove(box) { fit.unobserve(box); box.remove(); }
    return {names, media, mediaUrl, clamp, position, mount, remove};
})();
