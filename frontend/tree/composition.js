/* Shared renderer for the admin preview and the HDMI wall. */
window.WallComposition = (() => {
    const names = {
        tree: 'Digital Tree', pulse: 'Live School Pulse', image: 'Image', audio: 'Audio',
        video: 'Video player', game: 'Tic-tac-toe', search: 'Search',
        netflix: 'Netflix', cricket: 'Doodle Cricket'
    };
    const media = ['image', 'audio'];
    const clamp = (value, low, high) => Math.max(low, Math.min(value, high));
    function mediaUrl(value) {
        if (typeof value !== 'string' || !value.trim()) return '';
        if (!/^(https?:\/\/|\/(?!\/))/i.test(value.trim()) || value.includes('\\')) return '';
        try {
            const url = new URL(value, location.origin);
            return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
        } catch { return ''; }
    }

    // Build provider URLs from a video ID. Other sources go to the native video element.
    function videoSource(value) {
        const link = typeof value === 'string' ? value.trim() : '';
        const bareYouTube = /^(?:(?:www\.|m\.|music\.)?youtube\.com|(?:www\.)?youtu\.be)\//i.test(link);
        const href = mediaUrl(bareYouTube ? 'https://' + link : link);
        if (!href) return {error: 'Enter a YouTube video link or a direct video file address.'};
        const url = new URL(href);
        const host = url.hostname.toLowerCase();
        const parts = url.pathname.split('/').filter(Boolean);
        let id;
        if (host === 'youtu.be' || host === 'www.youtu.be') {
            id = parts[0];
        } else if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
            'youtube-nocookie.com', 'www.youtube-nocookie.com'].includes(host)) {
            if (url.pathname === '/watch') id = url.searchParams.get('v');
            else if (['shorts', 'embed', 'live'].includes(parts[0])) id = parts[1];
        } else {
            return {file: href};
        }
        if (!/^[\w-]{11}$/.test(id || '')) return {error: 'Use a link to one YouTube video, such as a watch, Shorts, or share link.'};
        const embed = new URL('https://www.youtube-nocookie.com/embed/' + id);
        const start = url.searchParams.get('start') || url.searchParams.get('t') || '';
        const time = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(start);
        if (time) {
            const seconds = Number(time[1] || 0) * 3600 + Number(time[2] || 0) * 60 + Number(time[3] || 0);
            if (Number.isSafeInteger(seconds) && seconds > 0) embed.searchParams.set('start', String(seconds));
        }
        return {embed: embed.href, thumbnail: 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg'};
    }

    const restorePoster = new WeakMap();
    const playerSizes = new ResizeObserver(entries => {
        for (const {target, contentRect} of entries) {
            if (contentRect.width < 200 || contentRect.height < 200) restorePoster.get(target)?.();
        }
    });
    function stopWatchingPlayer(body) {
        playerSizes.unobserve(body);
        restorePoster.delete(body);
    }
    function videoPlayer(initial, onSource, legacyMessage) {
        const body = document.createElement('div');
        body.className = 'wall-video-body';
        let current = initial || '';

        function enterLink(message, focus) {
            stopWatchingPlayer(body);
            const entry = document.createElement('div');
            entry.className = 'wall-video-entry';
            const label = document.createElement('strong');
            label.textContent = 'Play a video here';
            const form = document.createElement('form');
            form.className = 'wall-entry-form';
            const input = document.createElement('input');
            input.type = 'text';
            input.inputMode = 'url';
            input.placeholder = 'YouTube or video file link';
            input.setAttribute('aria-label', input.placeholder);
            input.value = current;
            input.required = true;
            const submit = document.createElement('button');
            submit.type = 'submit';
            submit.textContent = 'Load';
            const hint = document.createElement('p');
            hint.className = 'wall-status';
            hint.setAttribute('role', 'status');
            hint.textContent = message || 'Paste a watch link, a Shorts link, or an MP4 address.';
            form.append(input, submit);
            entry.append(label, form, hint);
            body.replaceChildren(entry);
            if (focus) { input.focus(); input.select(); }
            form.onsubmit = event => {
                event.preventDefault();
                const value = input.value.trim();
                const src = videoSource(value);
                if (src.error) { hint.textContent = src.error; return; }
                current = value;
                onSource(value);
                showPlayer(src);
            };
        }

        function showPlayer(src) {
            if (src.embed) {
                stopWatchingPlayer(body);
                const poster = document.createElement('button');
                poster.type = 'button';
                poster.className = 'wall-video-poster';
                poster.style.backgroundImage = 'linear-gradient(0deg, #142b20bf, transparent 75%), url("' + src.thumbnail + '")';
                const caption = document.createElement('span');
                caption.textContent = 'Play YouTube video';
                poster.append(caption);
                body.replaceChildren(poster);
                poster.onclick = () => {
                    const box = body.closest('.wall-item');
                    // YouTube requires a visible player viewport of at least 200 by 200 CSS pixels.
                    if ((body.clientWidth < 200 || body.clientHeight < 200) && !box.classList.contains('wall-expanded')) {
                        box.querySelector('.wall-expand').click();
                    }
                    if (body.clientWidth < 200 || body.clientHeight < 200) {
                        caption.textContent = 'Enlarge the wall window to play';
                        return;
                    }
                    const player = document.createElement('iframe');
                    player.title = 'YouTube video player';
                    player.referrerPolicy = 'strict-origin-when-cross-origin';
                    player.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
                    player.allowFullscreen = true;
                    const address = new URL(src.embed);
                    address.searchParams.set('autoplay', '1');
                    player.src = address.href;
                    body.replaceChildren(player);
                    restorePoster.set(body, () => showPlayer(src));
                    playerSizes.observe(body);
                    player.focus();
                };
                return;
            }
            const player = document.createElement('video');
            player.controls = true;
            player.playsInline = true;
            player.preload = 'metadata';
            player.addEventListener('error', () => {
                if (body.contains(player)) enterLink('This file could not play. Check its address or paste a YouTube link.', false);
            }, {once: true});
            player.src = src.file;
            body.replaceChildren(player);
        }
        const source = videoSource(current);
        if (current && !source.error) showPlayer(source);
        else enterLink(legacyMessage || (current && source.error), false);
        return {body, edit: () => enterLink('', true)};
    }
    function game() {
        const board = document.createElement('div');
        board.className = 'wall-game';
        const result = document.createElement('strong');
        result.setAttribute('role', 'status');
        const grid = document.createElement('div');
        grid.className = 'wall-game-grid';
        const cells = [];
        const reset = document.createElement('button');
        reset.textContent = 'New game';
        let turn, over;
        function start() {
            turn = 'X';
            over = false;
            cells.forEach((cell, index) => {
                cell.textContent = '';
                delete cell.dataset.mark;
                cell.classList.remove('wall-winning-cell');
                cell.setAttribute('aria-label', 'Square ' + (index + 1) + ', empty');
            });
            result.textContent = 'X to play';
        }
        board.append(result, grid);
        for (let i = 0; i < 9; i++) {
            const cell = document.createElement('button');
            cell.setAttribute('aria-label', 'Square ' + (i + 1));
            cell.onclick = () => {
                if (over || cell.textContent) return;
                cell.textContent = turn;
                cell.dataset.mark = turn;
                cell.setAttribute('aria-label', 'Square ' + (i + 1) + ', ' + turn);
                const wins = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
                const winningLine = wins.find(line => line.every(index => cells[index].textContent === turn));
                winningLine?.forEach(index => cells[index].classList.add('wall-winning-cell'));
                over = !!winningLine || cells.every(button => button.textContent);
                result.textContent = winningLine ? turn + ' wins' : over ? 'Draw' : (turn === 'X' ? 'O' : 'X') + ' to play';
                turn = turn === 'X' ? 'O' : 'X';
            };
            cells.push(cell);
            grid.append(cell);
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
    function activityPanel(box, stage, item) {
        const panel = document.createElement('section');
        panel.className = 'wall-panel';
        const bar = document.createElement('header');
        bar.className = 'wall-panel-bar';
        const title = document.createElement('strong');
        title.className = 'wall-panel-title';
        title.textContent = names[item.kind];
        const tools = document.createElement('div');
        tools.className = 'wall-panel-tools';
        bar.append(title, tools);
        panel.append(bar);
        function action(label, handler) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.onclick = handler;
            tools.append(button);
            return button;
        }
        function editItem(kind, src) {
            // Draft changes are saved only by Admin. On the public wall they last for this session.
            item.kind = kind;
            if (src !== undefined) item.src = src;
            box.dataset.kind = kind;
            title.textContent = names[kind];
            box.dispatchEvent(new Event('wall-item-change', {bubbles: true}));
        }
        if (item.kind === 'search') {
            const engine = stage.dataset.searchEngineId;
            title.textContent = window.WallSearch.validEngineId(engine) ? 'Google Search' : 'Wikipedia Search';
            panel.append(window.WallSearch.create(engine));
        } else if (item.kind === 'video' || item.kind === 'netflix') {
            const legacy = item.kind === 'netflix' ? 'Netflix plays on its own site. Choose a YouTube video or a file to play here.' : '';
            const player = videoPlayer(item.src, value => editItem('video', value), legacy);
            panel.append(player.body);
            action('Edit link', player.edit);
        } else if (item.kind === 'game') {
            panel.append(game());
        } else if (item.kind === 'cricket') {
            const notice = document.createElement('div');
            notice.className = 'wall-video-entry';
            const message = document.createElement('p');
            message.textContent = 'Google hosts Doodle Cricket on its own site. Switch this space to a game you can play here.';
            const switchGame = document.createElement('button');
            switchGame.textContent = 'Use tic-tac-toe';
            switchGame.onclick = () => { editItem('game'); notice.replaceWith(game()); };
            notice.append(message, switchGame);
            panel.append(notice);
        } else {
            const content = document.createElement(item.kind === 'image' ? 'img' : 'audio');
            if (item.kind === 'image') content.alt = 'Wall image';
            else { content.controls = true; content.preload = 'metadata'; }
            const showError = () => {
                const message = document.createElement('p');
                message.className = 'wall-media-error';
                message.textContent = names[item.kind] + ' unavailable. Check that the file address is accessible on this display.';
                content.replaceWith(message);
            };
            panel.append(content);
            content.addEventListener('error', showError, {once: true});
            const url = mediaUrl(item.src);
            if (url) content.src = url; else showError();
        }
        const expand = action('Expand', () => {
            const opening = !box.classList.contains('wall-expanded');
            if (opening) stage.querySelector('.wall-expanded .wall-expand')?.click();
            box.classList.toggle('wall-expanded', opening);
            expand.setAttribute('aria-expanded', String(opening));
            expand.textContent = opening ? 'Restore' : 'Expand';
        });
        expand.className = 'wall-expand';
        expand.setAttribute('aria-expanded', 'false');
        return panel;
    }

    function mount(stage, item) {
        if (!item || !Object.hasOwn(names, item.kind)) return;
        const box = document.createElement('div');
        box.className = 'wall-item';
        box.dataset.kind = item.kind;
        position(box, item);
        let content;
        if (item.kind === 'pulse' || item.kind === 'tree') {
            content = document.createElement('iframe');
            content.className = 'wall-scene';
            content.title = names[item.kind];
            content.src = item.kind === 'pulse' ? '/pulse/' : '/tree/?tile=tree';
            fit.observe(box);
        } else {
            content = activityPanel(box, stage, item);
        }
        box.append(content);
        stage.append(box);
        return box;
    }
    function remove(box) {
        const video = box.querySelector('.wall-video-body');
        if (video) stopWatchingPlayer(video);
        fit.unobserve(box);
        box.remove();
    }
    function setSearchEngine(stage, value) {
        stage.dataset.searchEngineId = window.WallSearch.validEngineId(value) ? value : '';
        for (const box of stage.querySelectorAll('.wall-item[data-kind="search"]')) {
            box.classList.remove('wall-expanded');
            box.firstElementChild.replaceWith(activityPanel(box, stage, {kind: 'search'}));
        }
    }
    return {names, media, mediaUrl, clamp, position, mount, remove, setSearchEngine};
})();
