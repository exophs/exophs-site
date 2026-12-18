const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZoeWJvc2hxcHBiZ3phcnlsbXV2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkxNTUzMzksImV4cCI6MjA5NDczMTMzOX0.ROc6E_HsMZOuRQB1C9Fj37QWA8PddcZwXxcrgv_kP0Q';
const sb = supabase.createClient('https://vhyboshqppbgzarylmuv.supabase.co', ANON_KEY);

const STORAGE_LIMIT = 1024 ** 3; // Supabase free plan
const UNDO_MS = 6000;
const $ = id => document.getElementById(id);

// ---------- helpers ----------

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}

const ICONS = {
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
    edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
    trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
    qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 18v2',
    open: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
    lock: 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3',
    play: 'M8 5l11 7-11 7z',
    left: 'M15 5l-7 7 7 7',
    right: 'M9 5l7 7-7 7',
    close: 'M6 6l12 12M18 6L6 18'
};

function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', ICONS[name]);
    svg.append(path);
    return svg;
}

function iconButton(name, label, onclick) {
    return el('button', { type: 'button', className: 'icon', title: label, ariaLabel: label, onclick }, icon(name));
}

function setStatus(text, isError = false) {
    $('status').textContent = text;
    $('status').classList.toggle('error', isError);
}

// Only what's inside an open dialog can be seen and clicked, so toasts move into it.
function placeToasts() {
    const home = [...document.querySelectorAll('dialog[open]')].at(-1) || document.body;
    if ($('toasts').parentNode !== home) home.append($('toasts'));
}
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('close', placeToasts);

function openDialog(id) {
    $(id).showModal();
    placeToasts();
}

// Shows a message at the bottom of the screen and returns a function that closes it.
function toast(text, { error = false, action, ms = error ? 7000 : 2500 } = {}) {
    const box = el('div', { className: error ? 'toast error' : 'toast' }, el('span', { textContent: text }));
    const close = () => box.remove();
    if (action) box.append(el('button', { type: 'button', textContent: action.label, onclick() { close(); action.run(); } }));
    placeToasts();
    $('toasts').append(box);
    setTimeout(close, ms);
    return close;
}

// Waits before doing something permanent, so it can be undone. Leaving the page does it right away.
const waiting = new Set();

function undoable(text, commit, undo) {
    const stop = () => {
        clearTimeout(timer);
        close();
        waiting.delete(finish);
    };
    const finish = leaving => {
        stop();
        commit(leaving);
    };
    const timer = setTimeout(finish, UNDO_MS, false);
    const close = toast(text, { ms: UNDO_MS, action: { label: 'undo', run() { stop(); undo(); } } });
    waiting.add(finish);
}
addEventListener('pagehide', () => { for (const finish of [...waiting]) finish(true); });

let accessToken = '';

function request(path, method, body, keepalive = false) {
    return fetch(path, {
        method,
        keepalive,
        headers: {
            Authorization: `Bearer ${accessToken}`,
            ...(body && { 'Content-Type': 'application/json' })
        },
        body: body && JSON.stringify(body)
    });
}

async function api(path, method = 'GET', body) {
    const { data: { session } } = await sb.auth.getSession();
    accessToken = session?.access_token || '';
    const r = await request(path, method, body);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || `error ${r.status}`), { status: r.status });
    return data;
}

// Runs an action with its button disabled, and shows any error.
async function run(button, action) {
    if (button) button.disabled = true;
    try {
        await action();
    } catch (error) {
        toast(error.message, { error: true });
    } finally {
        if (button) button.disabled = false;
    }
}

const scripts = {};

// Libraries only some actions need are loaded the first time they're used.
function loadScript(src, integrity) {
    return scripts[src] ||= new Promise((resolve, reject) => {
        const onerror = () => {
            delete scripts[src];
            reject(new Error('could not load a library. check your connection.'));
        };
        document.head.append(el('script', { src, integrity, crossOrigin: 'anonymous', onload: resolve, onerror }));
    });
}

function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MB';
    return (bytes / 1073741824).toFixed(2) + ' GB';
}

const count = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

function timeAgo(date) {
    const minutes = Math.floor((Date.now() - new Date(date)) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    if (minutes < 1440) return `${count(Math.floor(minutes / 60), 'hour')} ago`;
    if (minutes < 43200) return `${count(Math.floor(minutes / 1440), 'day')} ago`;
    return new Date(date).toLocaleDateString();
}

// Browsers can refuse to copy without a fresh click, so offer one.
async function copy(text, message = 'link copied') {
    try {
        await navigator.clipboard.writeText(text);
        toast(message);
    } catch {
        toast('your browser blocked copying', { ms: 10000, action: { label: 'copy', run: () => copy(text, message) } });
    }
}

const copyButton = text => iconButton('copy', 'copy link', () => copy(text));

async function showQr(url) {
    await loadScript('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js', 'sha384-8FWZA6BGMXhsfO+BLtrJK0We6gg5o1JyO8xQm6peWDEUs17ACA5ziE/NIAkl9z2k');
    const code = qrcode(0, 'M');
    code.addData(url);
    code.make();
    $('qr-code').innerHTML = code.createSvgTag({ scalable: true, margin: 0 });
    $('qr-link').textContent = url;
    openDialog('qr');
}

// ---------- files ----------

const files = []; // in the order shown
const cards = new Map(); // name -> element
const selected = new Set(); // names
const deleting = new Set(); // names hidden while a delete can still be undone
let nextOffset = 0;
let listVersion = 0;
let lastPicked;
let filter = '';

const position = name => files.findIndex(f => f.name === name);
const chosen = () => files.filter(f => selected.has(f.name));
const extension = file => (/\.([^.]+)$/.exec(file.name)?.[1] || 'file').toLowerCase();

function fileKind(file) {
    const type = /^(image|video|audio|text)\//.exec(file.type)?.[1];
    if (type) return type;
    if (/^(zip|rar|7z|gz|tar|xz|bz2)$/.test(extension(file))) return 'archive';
    return extension(file) === 'pdf' ? 'pdf' : 'other';
}

function updateSelection() {
    $('selection').hidden = !selected.size;
    $('selected-count').textContent = `${selected.size} selected`;
    $('file-grid').classList.toggle('selecting', selected.size > 0);
}

function setSelected(file, on) {
    if (on) selected.add(file.name);
    else selected.delete(file.name);
    cards.get(file.name).querySelector('input').checked = on;
}

function selectAll(on) {
    for (const file of files) setSelected(file, on);
    updateSelection();
}

// With shift, also takes everything between the last one picked and this one.
function pick(file, on, range) {
    const from = range ? position(lastPicked) : -1;
    const to = position(file.name);
    const picked = from < 0 ? [file] : files.slice(Math.min(from, to), Math.max(from, to) + 1);
    for (const f of picked) setSelected(f, on);
    lastPicked = file.name;
    updateSelection();
}

function timeLeft(date) {
    const minutes = Math.max(1, Math.round((new Date(date) - Date.now()) / 60000));
    if (minutes < 60) return minutes + 'm';
    if (minutes < 2880) return Math.round(minutes / 60) + 'h';
    return Math.round(minutes / 1440) + 'd';
}

function fileNotes(file) {
    const notes = [];
    if (file.has_password) notes.push('password');
    if (file.opens_left !== null) notes.push(`${count(file.opens_left, 'open')} left`);
    if (file.expires_at) notes.push(`expires in ${timeLeft(file.expires_at)}`);
    return notes.join(' · ');
}

const fileDetails = file => `${formatSize(file.size)} · ${count(file.views, 'view')} · ${timeAgo(file.created)}`;
const fileSheet = file => el('span', { className: `sheet ${fileKind(file)}`, textContent: extension(file).slice(0, 5) });

function deleteFiles(list) {
    const names = list.map(f => f.name);
    const restore = () => {
        names.forEach(name => deleting.delete(name));
        run(null, () => loadFiles(true));
    };
    const commit = async leaving => {
        try {
            for (let i = 0; i < names.length; i += 200) {
                const body = { names: names.slice(i, i + 200) };
                if (leaving) request('/api/upload', 'DELETE', body, true);
                else await api('/api/upload', 'DELETE', body);
            }
        } catch (error) {
            toast(`not deleted: ${error.message}`, { error: true });
            return restore();
        }
        if (leaving) return;
        nextOffset = Math.max(0, nextOffset - names.length);
        names.forEach(name => deleting.delete(name));
        loadSpace();
    };

    for (const name of names) {
        deleting.add(name);
        selected.delete(name);
        cards.get(name)?.remove();
        cards.delete(name);
        files.splice(position(name), 1);
    }
    updateSelection();
    showEmpty();
    undoable(names.length === 1 ? `deleted ${list[0].original}` : `deleted ${names.length} files`, commit, restore);
}

// Shows the first lines of text files once they scroll into view.
const snippets = new IntersectionObserver(entries => {
    for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        snippets.unobserve(target);
        fetch(target.dataset.src, { headers: { Range: 'bytes=0-799' } })
            .then(r => r.ok ? r.text() : '')
            .then(text => { if (text.trim()) target.querySelector('.sheet').replaceWith(el('pre', { textContent: text.slice(0, 800) })); })
            .catch(() => {}); // keeps the icon
    }
}, { rootMargin: '200px' });

function fileThumb(file) {
    const kind = fileKind(file);
    const thumb = el('a', {
        className: 'thumb', href: file.private ? file.direct : file.url, target: '_blank', rel: 'noopener',
        draggable: false, ariaLabel: `preview ${file.original}`
    });
    thumb.onclick = e => {
        if (e.ctrlKey || e.metaKey) return; // new tab, as usual
        e.preventDefault();
        if (e.shiftKey) pick(file, true, true);
        else view(file);
    };
    if (kind === 'image') {
        const image = el('img', { src: file.direct, alt: '', loading: 'lazy', draggable: false });
        image.onerror = () => image.replaceWith(fileSheet(file));
        thumb.append(image);
    } else if (kind === 'video') {
        thumb.append(el('video', { src: `${file.direct}#t=0.1`, muted: true, preload: 'metadata', tabIndex: -1 }),
            el('span', { className: 'play' }, icon('play')));
    } else {
        thumb.append(fileSheet(file));
        if (kind === 'text') {
            thumb.dataset.src = file.direct;
            snippets.observe(thumb);
        }
    }
    if (file.private) thumb.append(el('span', { className: 'lock', title: 'private' }, icon('lock')));
    return thumb;
}

function fileCard(file) {
    const box = el('input', { type: 'checkbox', ariaLabel: `select ${file.original}` });
    box.onclick = e => pick(file, box.checked, e.shiftKey);
    const card = el('div', { className: 'file' }, fileThumb(file), box,
        el('div', { className: 'tools' },
            copyButton(file.url),
            iconButton('edit', 'edit', () => editFiles([file])),
            iconButton('trash', 'delete', () => deleteFiles([file]))),
        el('div', { className: 'info' },
            el('div', { className: 'name', textContent: file.original, title: `${file.original}\n${file.url}` }),
            el('div', { className: 'muted', textContent: fileDetails(file), title: new Date(file.created).toLocaleString() }),
            el('div', { className: 'notes', textContent: fileNotes(file) })));
    cards.set(file.name, card);
    return card;
}

function showEmpty() {
    const narrowed = Boolean($('search').value || filter);
    $('empty').hidden = files.length > 0 || !$('more').hidden;
    $('empty-title').textContent = narrowed ? 'nothing matches' : 'nothing here yet';
    $('empty-text').textContent = narrowed ? 'try another search or filter.' : 'drop a file anywhere on this page, paste a screenshot, or share some text.';
    $('show-all').hidden = !narrowed;
}

async function loadFiles(reset = false) {
    const version = ++listVersion;
    const params = new URLSearchParams({ offset: reset ? 0 : nextOffset, q: $('search').value, sort: $('sort').value, filter });
    if (reset && !files.length) {
        $('empty').hidden = true;
        $('file-grid').replaceChildren(...Array.from({ length: 8 }, () => el('div', { className: 'file skeleton' })));
    }
    $('file-grid').classList.toggle('loading', reset && files.length > 0);
    let page;
    try {
        page = await api(`/api/upload?${params}`);
    } catch (error) {
        if (version === listVersion) {
            $('file-grid').classList.remove('loading');
            if (!files.length) $('file-grid').replaceChildren();
        }
        throw error;
    }
    if (version !== listVersion) return; // a newer search replaced this one
    $('file-grid').classList.remove('loading');
    if (reset) {
        files.length = 0;
        cards.clear();
        selected.clear();
        $('file-grid').replaceChildren();
    }
    const added = page.files.filter(f => !deleting.has(f.name) && !cards.has(f.name));
    files.push(...added);
    $('file-grid').append(...added.map((file, i) => {
        const card = fileCard(file);
        card.style.animationDelay = `${Math.min(i, 12) * 25}ms`;
        return card;
    }));
    nextOffset = page.next;
    $('more').hidden = !page.more;
    updateSelection();
    showEmpty();
}

function setFilter(name) {
    filter = name;
    for (const button of $('filters').children) button.ariaPressed = String(button.dataset.filter === name);
    run(null, () => loadFiles(true));
}
for (const button of $('filters').children) button.onclick = () => setFilter(button.dataset.filter);
$('show-all').onclick = () => {
    $('search').value = '';
    setFilter('');
};

// Just a hint, so it stays hidden if it can't load.
async function loadSpace() {
    const stats = await api('/api/stats?days=7').catch(() => null);
    if (!stats) return;
    const percent = Math.min(100, stats.project_bytes / STORAGE_LIMIT * 100);
    $('space').hidden = false;
    $('space').classList.toggle('warn', percent >= 80);
    $('space').querySelector('span').textContent = `${formatSize(Math.max(0, STORAGE_LIMIT - stats.project_bytes))} free`;
    $('space').querySelector('b').style.width = `${percent}%`;
}

// ---------- editing ----------

let editing = [];

function editFiles(list) {
    const [file] = list;
    const one = list.length === 1;
    editing = list;
    $('edit-title').textContent = one ? 'edit file' : `edit ${list.length} files`;
    for (const row of $('edit').querySelectorAll('.single')) row.hidden = !one;
    $('edit-original').value = file.original;
    $('edit-name').value = file.name;
    $('edit-ttl').value = '';
    $('edit-password').value = '';
    $('edit-password').placeholder = one && !file.has_password ? 'none' : 'unchanged';
    $('edit-clear').checked = false;
    $('edit-clear-row').hidden = !list.some(f => f.has_password);
    $('edit-opens').value = one ? file.opens_left || '' : '';
    $('edit-opens').placeholder = one ? 'no limit' : 'unchanged';
    $('edit-error').textContent = '';
    openDialog('edit');
}

function editChanges() {
    const changes = {};
    const opens = Number($('edit-opens').value) || null;
    if ($('edit-ttl').value) changes.ttl = Number($('edit-ttl').value);
    if ($('edit-clear').checked) changes.password = '';
    else if ($('edit-password').value) changes.password = $('edit-password').value;
    if (editing.length > 1) {
        if (opens) changes.opens = opens;
        return changes;
    }
    const [file] = editing;
    if ($('edit-original').value !== file.original) changes.original = $('edit-original').value;
    if ($('edit-name').value !== file.name) changes.newName = $('edit-name').value;
    if (opens !== (file.opens_left || null)) changes.opens = opens;
    return changes;
}

$('edit-cancel').onclick = () => $('edit').close();
$('edit-form').onsubmit = async e => {
    e.preventDefault();
    const changes = editChanges();
    if (!Object.keys(changes).length) return $('edit').close();
    const save = $('edit-save');
    save.disabled = true;
    $('edit-error').textContent = '';
    let saved = 0;
    let name;
    try {
        for (const file of editing) {
            if (editing.length > 1) save.textContent = `saving ${saved + 1} of ${editing.length}`;
            const { url } = await api('/api/upload', 'PATCH', { name: file.name, ...changes });
            name = url.split('/').pop();
            saved++;
        }
        $('edit').close();
        toast(saved > 1 ? `saved ${saved} files` : 'saved');
    } catch (error) {
        $('edit-error').textContent = saved ? `saved ${saved} of ${editing.length}, then: ${error.message}` : error.message;
    }
    save.disabled = false;
    save.textContent = 'save';
    if (!saved) return;
    await run(null, () => loadFiles(true));
    if (!$('viewer').open) return;
    const file = files[position(name)];
    if (file) view(file);
    else $('viewer').close();
};

// ---------- viewer ----------

const TEXT_LIMIT = 2 * 1048576;
let viewing;

$('viewer-prev').append(icon('left'));
$('viewer-next').append(icon('right'));

async function showText(file) {
    const r = await fetch(file.direct);
    if (!r.ok) throw new Error(`error ${r.status}`);
    const code = el('code', { textContent: await r.text() });
    if (viewing !== file) return;
    $('viewer-body').replaceChildren(el('pre', { tabIndex: 0 }, code));
    await loadScript('https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.11.1/highlight.min.js', 'sha384-RH2xi4eIQ/gjtbs9fUXM68sLSi99C7ZWBRX1vDrVv6GQXRibxXLbwO2NGZB74MbU').catch(() => {});
    const language = extension(file);
    if (window.hljs?.getLanguage(language) && file.size < 500000) {
        code.innerHTML = hljs.highlight(code.textContent, { language, ignoreIllegals: true }).value; // hljs escapes the text
    }
}

function view(file) {
    const kind = fileKind(file);
    const index = position(file.name);
    const address = file.private ? file.direct : file.url;
    const body = $('viewer-body');
    const other = text => body.replaceChildren(el('div', { className: 'other' }, fileSheet(file), el('span', { textContent: text }),
        el('a', { className: 'btn', href: address, target: '_blank', rel: 'noopener', textContent: 'open file' })));
    const failed = () => { if (viewing === file) other("this file can't be previewed here."); };

    viewing = file;
    $('viewer-name').textContent = file.original;
    $('viewer-info').textContent = [fileDetails(file), fileNotes(file)].filter(Boolean).join(' · ');
    $('viewer-prev').disabled = index <= 0;
    $('viewer-next').disabled = index === files.length - 1 && $('more').hidden;
    $('viewer-actions').replaceChildren(
        copyButton(file.url),
        iconButton('qr', 'show qr code', () => run(null, () => showQr(file.url))),
        iconButton('edit', 'edit', () => editFiles([file])),
        iconButton('trash', 'delete', () => {
            const next = files[index + 1] || files[index - 1];
            deleteFiles([file]);
            if (next) view(next);
            else $('viewer').close();
        }),
        iconButton('open', 'open in a new tab', () => window.open(address, '_blank', 'noopener')),
        iconButton('close', 'close', () => $('viewer').close()));

    if (kind === 'image') body.replaceChildren(el('img', { src: file.direct, alt: file.original, onerror: failed }));
    else if (kind === 'video' || kind === 'audio') body.replaceChildren(el(kind, { src: file.direct, controls: true, onerror: failed }));
    else if (kind === 'text' && file.size <= TEXT_LIMIT) {
        body.replaceChildren(el('span', { className: 'muted', textContent: 'loading...' }));
        showText(file).catch(failed);
    } else other('no preview for this kind of file.');

    if (!$('viewer').open) openDialog('viewer');
}

async function step(by) {
    const index = position(viewing.name) + by;
    if (index === files.length && !$('more').hidden) await run(null, () => loadFiles());
    if (viewing && files[index]) view(files[index]);
}

$('viewer-prev').onclick = () => step(-1);
$('viewer-next').onclick = () => step(1);
$('viewer').onkeydown = e => {
    if (e.target.closest('video, audio, pre')) return; // arrows seek or scroll there
    if (e.key === 'ArrowLeft') step(-1);
    if (e.key === 'ArrowRight') step(1);
};
$('viewer').onclose = () => {
    const card = cards.get(viewing.name);
    viewing = null;
    $('viewer-body').replaceChildren(); // stops videos
    card?.querySelector('.thumb').focus({ preventScroll: true });
    card?.scrollIntoView({ block: 'nearest' });
};

// ---------- uploading ----------

// Goes straight to storage, so Vercel's 4.5 MB request limit doesn't apply.
function send(target, file, onProgress) {
    return new Promise((resolve, reject) => {
        const form = new FormData();
        form.append('cacheControl', '0'); // always recheck, so deleted files stop opening
        form.append('', new Blob([file], { type: target.type }));
        const xhr = new XMLHttpRequest();
        xhr.open('PUT', target.uploadUrl);
        xhr.setRequestHeader('apikey', ANON_KEY);
        xhr.setRequestHeader('x-upsert', 'false');
        xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
        xhr.onerror = () => reject(new Error('network error'));
        xhr.onload = () => {
            if (xhr.status < 300) return resolve();
            let message = `error ${xhr.status}`;
            try { message = JSON.parse(xhr.responseText).message || message; } catch {}
            reject(new Error(message));
        };
        xhr.send(form);
    });
}

async function uploadOne(file) {
    const bar = el('progress', { max: 1, value: 0 });
    const row = el('div', { className: 'row' }, el('span', { className: 'label', textContent: file.name }), bar);
    $('queue').append(row);
    try {
        const target = await api('/api/upload', 'POST', { name: file.name, type: file.type, ttl: Number($('upload-ttl').value) });
        await send(target, file, p => { bar.value = p; });
        row.remove();
        return target.url;
    } catch (error) {
        bar.replaceWith(el('span', { className: 'failed', textContent: error.message }), iconButton('close', 'dismiss', () => row.remove()));
        return null;
    }
}

function uploadAll(list) {
    if ($('tabs').hidden || !list.length) return;
    if (currentTab() !== 'files') location.hash = 'files';
    run(null, async () => {
        const urls = [];
        for (const file of list) {
            const url = await uploadOne(file);
            if (url) urls.push(url);
        }
        if (!urls.length) return;
        await copy(urls.join('\n'), urls.length > 1 ? `uploaded ${urls.length} files, links copied` : 'uploaded, link copied');
        loadSpace();
        await loadFiles(true);
    });
}

$('drop').onclick = () => $('picker').click();
$('picker').onchange = () => { uploadAll([...$('picker').files]); $('picker').value = ''; };

addEventListener('dragover', e => {
    e.preventDefault();
    $('drop-hint').hidden = $('tabs').hidden || !e.dataTransfer.types.includes('Files');
});
addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop-hint').hidden = true; });
addEventListener('drop', e => {
    e.preventDefault();
    $('drop-hint').hidden = true;
    uploadAll([...e.dataTransfer.files]);
});

// True while keys and pastes belong to a field or an open dialog.
const isBusy = e => document.querySelector('dialog[open]') || e.target.closest?.('input:not([type=checkbox]), textarea, select');

addEventListener('paste', e => {
    if (e.clipboardData.files.length) return uploadAll([...e.clipboardData.files]);
    const text = e.clipboardData.getData('text/plain');
    if (text && !isBusy(e) && !$('tab-files').hidden) pasteText(text);
});

function pasteText(text) {
    $('paste-text').value = text;
    $('paste-name').value = 'paste.txt';
    openDialog('paste');
    $(text ? 'paste-name' : 'paste-text').select();
}
$('paste-open').onclick = () => pasteText('');
$('paste-cancel').onclick = () => $('paste').close();
$('paste-form').onsubmit = () => uploadAll([new File([$('paste-text').value], $('paste-name').value, { type: 'text/plain' })]);

addEventListener('keydown', e => {
    if ($('tab-files').hidden || isBusy(e)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && files.length) {
        e.preventDefault();
        selectAll(true);
    }
    if (e.key === 'Escape') selectAll(false);
    if (e.key === 'Delete' && selected.size) deleteFiles(chosen());
});

let searchTimer;
$('search').oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => run(null, () => loadFiles(true)), 250);
};
$('sort').onchange = () => run(null, () => loadFiles(true));
$('more').onclick = () => run($('more'), () => loadFiles());
$('select-all').onclick = () => selectAll(true);
$('select-none').onclick = () => selectAll(false);
$('copy-selected').onclick = () => copy(chosen().map(f => f.url).join('\n'), selected.size > 1 ? 'links copied' : 'link copied');
$('edit-selected').onclick = () => editFiles(chosen());
$('delete-selected').onclick = () => deleteFiles(chosen());

// ---------- links ----------

async function loadLinks() {
    const { links } = await api('/api/links');
    $('link-list').replaceChildren(...links.map(link => {
        const remove = iconButton('trash', 'delete', () => {
            const refresh = () => { if (currentTab() === 'links') run(null, loadLinks); };
            row.hidden = true;
            undoable(`deleted /s/${link.code}`, leaving => {
                if (leaving) return request('/api/links', 'DELETE', { code: link.code }, true);
                run(null, () => api('/api/links', 'DELETE', { code: link.code })).then(refresh);
            }, refresh);
        });
        const row = el('div', { className: 'row' },
            el('div', { className: 'label' },
                el('a', { href: link.short, textContent: link.short.replace(/^https?:\/\/(www\.)?/, ''), target: '_blank', rel: 'noopener' }),
                el('span', { className: 'target', textContent: link.url, title: link.url })),
            el('span', { className: 'muted', textContent: count(link.clicks, 'click') }),
            copyButton(link.short),
            iconButton('qr', 'show qr code', () => run(null, () => showQr(link.short))), remove);
        return row;
    }));
    setStatus(links.length ? '' : 'no short links yet.');
}

$('link-form').onsubmit = e => {
    e.preventDefault();
    run(e.submitter, async () => {
        const { url } = await api('/api/links', 'POST', { url: $('link-url').value, code: $('link-code').value });
        $('link-form').reset();
        await copy(url, `${url} copied`);
        await loadLinks();
    });
};

// ---------- stats ----------

let stats;

function rankList(id, items, format = n => n.toLocaleString()) {
    const max = Math.max(...items.map(i => i.value));
    $(id).replaceChildren(...items.map(item => {
        const fill = el('div', { className: 'fill' });
        fill.style.width = `${max ? item.value / max * 100 : 0}%`;
        return el('div', { className: 'rank', title: item.label },
            el('div', { className: 'text' }, el('span', { textContent: item.label }), el('span', { textContent: format(item.value) })), fill);
    }));
    if (!items.length) $(id).append(el('p', { className: 'muted', textContent: 'nothing yet.' }));
}

function countryName(code) {
    if (code === '??') return 'unknown';
    try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code); } catch { return code; }
}

// Smallest of 2, 4, 6, 8, 10, 20, 40... that fits, so the halfway gridline is a whole number.
function axisMax(value) {
    for (let step = 1; ; step *= 10) {
        for (const n of [2, 4, 6, 8, 10]) if (n * step >= value) return n * step;
    }
}

const dayLabel = day => new Date(day + 'T00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

function showTooltip(target, text) {
    const tip = $('tooltip');
    tip.textContent = text;
    tip.hidden = false;
    const box = target.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(box.left + box.width / 2 - tip.offsetWidth / 2, innerWidth - tip.offsetWidth - 8))}px`;
    tip.style.top = `${Math.max(8, box.top - tip.offsetHeight - 6)}px`;
}
const hideTooltip = () => { $('tooltip').hidden = true; };

function drawChart() {
    const metric = $('metric').value;
    const { daily } = stats;
    const total = daily.reduce((sum, d) => sum + d[metric], 0);
    const max = axisMax(Math.max(...daily.map(d => d[metric])));
    $('chart-title').textContent = `${$('metric').selectedOptions[0].text} per day · ${total.toLocaleString()} in the ${$('days').selectedOptions[0].text}`;

    const days = daily.map((d, i) => {
        const bar = el('div');
        bar.style.height = `${d[metric] / max * 100}%`;
        const text = `${dayLabel(d.day)}\n${count(d[metric], metric.slice(0, -1))}`;
        const day = el('div', { className: 'day', tabIndex: i === daily.length - 1 ? 0 : -1, role: 'img', ariaLabel: text.replace('\n', ': ') }, bar);
        day.onpointerenter = day.onfocus = () => showTooltip(day, text);
        day.onpointerleave = day.onblur = hideTooltip;
        day.onkeydown = e => {
            const next = e.key === 'ArrowLeft' ? day.previousSibling : e.key === 'ArrowRight' ? day.nextSibling : null;
            if (!next) return;
            e.preventDefault();
            day.tabIndex = -1;
            next.tabIndex = 0;
            next.focus();
        };
        return day;
    });
    $('chart').replaceChildren(
        el('div', { className: 'axis' }, ...[max, max / 2, 0].map(n => el('span', { textContent: n.toLocaleString() }))),
        el('div', { className: 'plot' }, ...days),
        el('div', { className: 'dates' }, ...[daily[0], daily[Math.floor(daily.length / 2)], daily.at(-1)].map(d => el('span', { textContent: dayLabel(d.day) }))));

    $('chart-table').replaceChildren(...daily.toReversed().map(d =>
        el('tr', {}, ...[dayLabel(d.day), d.views, d.clicks, d.uploads].map(v => el('td', { textContent: v.toLocaleString() })))));
}

async function loadStats() {
    stats = await api(`/api/stats?days=${$('days').value}`);
    $('stat-files').textContent = stats.files.toLocaleString();
    $('stat-views').textContent = stats.views_total.toLocaleString();
    $('stat-links').textContent = stats.links.toLocaleString();
    $('stat-clicks').textContent = stats.clicks_total.toLocaleString();

    const percent = Math.min(100, stats.project_bytes / STORAGE_LIMIT * 100);
    $('meter').firstElementChild.style.width = `${percent}%`;
    $('meter').ariaValueNow = percent.toFixed(1);
    $('meter').classList.toggle('warn', percent >= 80);
    const elsewhere = stats.project_bytes - stats.bytes;
    $('meter-text').textContent = `${percent >= 80 ? '⚠ almost full: ' : ''}${formatSize(stats.project_bytes)} of 1 GB used`
        + (elsewhere ? ` (${formatSize(elsewhere)} of it outside uploads)` : '');

    rankList('types', stats.types.map(t => ({ label: `${t.label} (${t.files})`, value: t.bytes })), formatSize);
    rankList('top-files', stats.top_files.map(f => ({ label: f.label, value: f.count })));
    rankList('top-links', stats.top_links.map(l => ({ label: `/s/${l.label}`, value: l.count })));
    rankList('countries', stats.countries.map(c => ({ label: countryName(c.label), value: c.count })));
    drawChart();
    setStatus('');
}

$('metric').onchange = drawChart;
$('days').onchange = () => run($('days'), loadStats);

// ---------- settings ----------

function previewEmbed() {
    const sample = { name: 'screenshot.png', size: '39.2 KB', type: 'image/png', date: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) };
    const fill = text => text.replace(/\{(name|size|type|date)\}/g, (_, key) => sample[key]);
    const [title, description] = $('embed-preview').children;
    title.textContent = fill($('embed-title').value) || sample.name;
    description.textContent = fill($('embed-description').value);
    $('embed-preview').style.borderColor = $('embed-color').value;
}

async function loadSettings() {
    const embed = await api('/api/settings');
    $('default-ttl').value = embed.ttl;
    $('embed-enabled').checked = embed.enabled;
    $('embed-title').value = embed.title;
    $('embed-description').value = embed.description;
    $('embed-color').value = embed.color;
    previewEmbed();
    setStatus('');
}

$('default-ttl').onchange = () => run($('default-ttl'), async () => {
    const ttl = Number($('default-ttl').value);
    await api('/api/settings', 'PUT', { ttl });
    $('upload-ttl').value = ttl;
    toast('saved. files you already uploaded keep their own expiry.', { ms: 5000 });
});

$('embed-form').oninput = previewEmbed;
$('embed-form').onsubmit = e => {
    e.preventDefault();
    run(e.submitter, async () => {
        await api('/api/settings', 'PUT', {
            enabled: $('embed-enabled').checked,
            title: $('embed-title').value,
            description: $('embed-description').value,
            color: $('embed-color').value
        });
        toast('saved. discord remembers links it has already shown, so test with a new one.', { ms: 6000 });
    });
};

for (const button of document.querySelectorAll('[data-sharex]')) {
    button.onclick = () => run(button, async () => {
        const config = await api(`${button.dataset.sharex}?sharex`);
        const url = URL.createObjectURL(new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' }));
        el('a', { href: url, download: button.dataset.file }).click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (button.dataset.sharex === '/api/upload') {
            $('sharex-limit').textContent = config.RequestURL.includes('/functions/')
                ? 'this config takes files up to 50 MB.'
                : 'this config takes files up to 4.5 MB. deploy supabase/functions/upload and download it again for bigger ones.';
        }
    });
}

// ---------- tabs ----------

const loaders = { files: () => loadFiles(true), links: loadLinks, stats: loadStats, settings: loadSettings };

const currentTab = () => Object.hasOwn(loaders, location.hash.slice(1)) ? location.hash.slice(1) : 'files';

// Shows one tab, or none when logged out.
function revealTab(tab) {
    $('tabs').hidden = !tab;
    for (const name in loaders) $(`tab-${name}`).hidden = name !== tab;
    for (const link of $('tabs').children) {
        if (link.hash === `#${tab}`) link.ariaCurrent = 'page';
        else link.removeAttribute('aria-current');
    }
}

let started = false;

async function showTab() {
    const tab = currentTab();
    hideTooltip();
    setStatus(tab === 'files' ? '' : 'loading...');
    if ((await sb.auth.getSession()).data.session) revealTab(tab);
    try {
        await loaders[tab]();
    } catch (error) {
        if (tab !== currentTab()) return;
        if (error.status !== 401) return setStatus(error.message, true);
        revealTab(null);
        $('status').replaceChildren('log in at ', el('a', { href: '/admin/', textContent: '/admin' }), ' first, then come back here.');
        return;
    }
    if (tab === 'files') loadSpace();
    if (started) return;
    started = true;
    // start from the saved default expiry
    api('/api/settings').then(s => { $('upload-ttl').value = s.ttl; }).catch(() => {});
}

// Same background as the homepage.
if (window.particlesJS && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    particlesJS('particles', {
        particles: {
            number: { value: 60 },
            color: { value: '#cba6f7' },
            shape: { type: 'circle' },
            opacity: { value: 0.18, random: true },
            size: { value: 1.5, random: true },
            line_linked: { enable: true, distance: 160, color: '#cba6f7', opacity: 0.06, width: 1 },
            move: { enable: true, speed: 0.4, direction: 'none', random: true, straight: false, out_mode: 'out' }
        },
        interactivity: { events: { onhover: { enable: false }, onclick: { enable: false }, resize: true } }
    });
}

addEventListener('hashchange', showTab);
showTab();
