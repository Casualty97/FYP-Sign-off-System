/* Each search box owns its query and results. Only the public engine ID is saved. */
window.WallSearch = (() => {
    function validEngineId(value) {
        return typeof value === 'string' && /^[a-z\d_-]{1,64}(?::[a-z\d_-]{1,64})?$/i.test(value);
    }

    function create(engineId) {
        const google = validEngineId(engineId);
        const body = document.createElement('div');
        body.className = 'wall-search-body';
        const form = document.createElement('form');
        form.className = 'wall-entry-form';
        form.setAttribute('role', 'search');
        const input = document.createElement('input');
        input.type = 'search';
        input.maxLength = 300;
        input.required = true;
        input.placeholder = google ? 'Search your Google sites' : 'Search Wikipedia';
        input.setAttribute('aria-label', input.placeholder);
        const button = document.createElement('button');
        button.type = 'submit';
        button.textContent = 'Search';
        form.append(input, button);

        const results = document.createElement('div');
        results.className = 'wall-search-results';
        const status = document.createElement('p');
        status.className = 'wall-status';
        status.setAttribute('role', 'status');
        status.textContent = google ? 'Search the sites selected by your centre.' : '';
        const topics = document.createElement('div');
        topics.className = 'wall-search-topics';
        for (const topic of ['Mangroves', 'Solar energy', 'Circular economy']) {
            const suggestion = document.createElement('button');
            suggestion.type = 'button';
            suggestion.textContent = topic;
            suggestion.onclick = () => { input.value = topic; form.requestSubmit(); };
            topics.append(suggestion);
        }
        results.append(topics);
        body.append(form, status, results);

        let requestNumber = 0;
        form.onsubmit = async event => {
            event.preventDefault();
            const query = input.value.trim();
            if (!query) { input.focus(); return; }
            const request = ++requestNumber;
            results.replaceChildren();
            if (google) {
                const frame = document.createElement('iframe');
                frame.title = 'Google results for ' + query;
                // Keep provider scripts and result navigation inside this individual panel.
                frame.setAttribute('sandbox', 'allow-forms allow-scripts');
                frame.src = '/tree/google-results.html?' + new URLSearchParams({cx: engineId, q: query});
                status.textContent = '';
                results.append(frame);
                return;
            }

            status.textContent = 'Searching Wikipedia…';
            try {
                const params = new URLSearchParams({
                    action: 'query', generator: 'search', gsrsearch: query, gsrlimit: 5,
                    prop: 'extracts', exintro: 1, explaintext: 1, exchars: 900, exlimit: 5,
                    format: 'json', formatversion: 2, origin: '*'
                });
                const response = await fetch('https://en.wikipedia.org/w/api.php?' + params, {
                    credentials: 'omit', signal: AbortSignal.timeout(12000)
                });
                if (!response.ok) throw Error('Search unavailable');
                const data = await response.json();
                if (data.error) throw Error('Search failed');
                if (request !== requestNumber || !body.isConnected) return;
                const pages = (data.query?.pages || []).sort((a, b) => a.index - b.index);
                status.textContent = pages.length ? 'Wikipedia · Select an article to read its introduction.' : 'No articles found. Try another search.';
                for (const page of pages) {
                    const article = document.createElement('details');
                    const title = document.createElement('summary');
                    title.textContent = page.title;
                    const intro = document.createElement('p');
                    intro.textContent = page.extract || 'This article has no introduction.';
                    article.append(title, intro);
                    results.append(article);
                }
            } catch {
                if (request === requestNumber) status.textContent = 'Wikipedia could not be reached. Check the internet connection and search again.';
            }
        };
        return body;
    }
    return {create, validEngineId};
})();
