const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZoeWJvc2hxcHBiZ3phcnlsbXV2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkxNTUzMzksImV4cCI6MjA5NDczMTMzOX0.ROc6E_HsMZOuRQB1C9Fj37QWA8PddcZwXxcrgv_kP0Q';
const sb = supabase.createClient('https://vhyboshqppbgzarylmuv.supabase.co', ANON_KEY);

const STORAGE_LIMIT = 1024 ** 3; // Supabase free plan
const $ = id => document.getElementById(id);

// ---------- helpers ----------

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}

function setStatus(text, isError = false) {
    $('status').textContent = text;
    $('status').classList.toggle('error', isError);
}

async function api(path, method = 'GET', body) {
    const { data: { session } } = await sb.auth.getSession();
    const r = await fetch(path, {
        method,
        headers: {
            Authorization: `Bearer ${session?.access_token || ''}`,
            ...(body && { 'Content-Type': 'application/json' })
        },
        body: body && JSON.stringify(body)
    });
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
        setStatus(error.message, true);
    } finally {
        if (button) button.disabled = false;
    }
}

function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MB';
    return (bytes / 1073741824).toFixed(2) + ' GB';
}

const count = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

async function copy(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}

function copyButton(text) {
    const button = el('button', { type: 'button', textContent: 'copy link' });
    button.onclick = async () => {
        button.textContent = await copy(text) ? 'copied' : 'copy failed';
        setTimeout(() => { button.textContent = 'copy link'; }, 1200);
    };
    return button;
}

// ---------- files ----------

let nextOffset = 0;
let listVersion = 0;
const selected = new Map(); // name -> url

function updateSelection() {
    $('selection').hidden = !selected.size;
    $('selected-count').textContent = `${selected.size} selected`;
}

function setAllSelected(on) {
    selected.clear();
    for (const box of $('file-grid').querySelectorAll('input')) {
        box.checked = on;
        if (on) selected.set(box.value, box.dataset.url);
    }
    updateSelection();
}

async function deleteFiles(names) {
    const what = names.length === 1 ? 'this file' : `these ${names.length} files`;
    if (!confirm(`Delete ${what}? The links will stop working, and this can't be undone.`)) return;
    for (let i = 0; i < names.length; i += 200) {
        await api('/api/upload', 'DELETE', { names: names.slice(i, i + 200) });
    }
    await loadFiles(true);
}

// Private files can't be opened by their normal link without unlocking them, so the
// dashboard asks for a temporary one.
async function openPrivate(name) {
    const tab = window.open('', '_blank'); // opened now, or the popup blocker steps in
    try {
        const { url } = await api(`/api/upload?open=${encodeURIComponent(name)}`);
        if (tab) tab.location = url;
        else location = url;
    } catch (error) {
        tab?.close();
        throw error;
    }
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

let editing;

function editFile(file) {
    editing = file;
    $('edit-original').value = file.original;
    $('edit-name').value = file.name;
    $('edit-ttl').value = '';
    $('edit-password').value = '';
    $('edit-password').placeholder = file.has_password ? 'unchanged' : 'none';
    $('edit-clear').checked = false;
    $('edit-clear-row').hidden = !file.has_password;
    $('edit-opens').value = file.opens_left ?? '';
    $('edit-error').textContent = '';
    $('edit').showModal();
}

$('edit-cancel').onclick = () => $('edit').close();
$('edit-form').onsubmit = async e => {
    e.preventDefault();
    const changes = { name: editing.name };
    const opens = $('edit-opens').value ? Number($('edit-opens').value) : null;
    if ($('edit-original').value !== editing.original) changes.original = $('edit-original').value;
    if ($('edit-name').value !== editing.name) changes.newName = $('edit-name').value;
    if ($('edit-ttl').value) changes.ttl = Number($('edit-ttl').value);
    if ($('edit-clear').checked) changes.password = '';
    else if ($('edit-password').value) changes.password = $('edit-password').value;
    if (opens !== editing.opens_left) changes.opens = opens;

    $('edit-save').disabled = true;
    try {
        if (Object.keys(changes).length > 1) await api('/api/upload', 'PATCH', changes);
        $('edit').close();
        await loadFiles(true);
    } catch (error) {
        $('edit-error').textContent = error.message;
    } finally {
        $('edit-save').disabled = false;
    }
};

function fileCard(file) {
    const box = el('input', { type: 'checkbox', value: file.name, ariaLabel: `select ${file.original}` });
    box.dataset.url = file.url;
    box.onchange = () => {
        if (box.checked) selected.set(file.name, file.url);
        else selected.delete(file.name);
        updateSelection();
    };

    const thumb = el('a', { className: 'thumb', href: file.url, target: '_blank', rel: 'noopener' });
    if (file.private) {
        thumb.textContent = '🔒';
        thumb.ariaLabel = `open ${file.original}`;
        thumb.onclick = e => { e.preventDefault(); run(null, () => openPrivate(file.name)); };
    } else if (file.type.startsWith('image/')) thumb.append(el('img', { src: file.thumb, alt: file.original, loading: 'lazy' }));
    else if (file.type.startsWith('video/')) thumb.append(el('video', { src: file.thumb, muted: true, preload: 'metadata' }));
    else thumb.textContent = '.' + (file.name.split('.')[1] || 'file');

    const edit = el('button', { textContent: 'edit' });
    edit.onclick = () => editFile(file);
    const remove = el('button', { textContent: 'delete', className: 'red' });
    remove.onclick = () => run(remove, () => deleteFiles([file.name]));

    return el('div', { className: 'file' }, thumb, box,
        el('div', { className: 'info' },
            el('div', { className: 'name', textContent: file.original, title: `${file.original}\n${file.url}` }),
            el('div', { className: 'muted', textContent: `${formatSize(file.size)} · ${count(file.views, 'view')} · ${new Date(file.created).toLocaleDateString()}` }),
            el('div', { className: 'notes', textContent: fileNotes(file) }),
            el('div', { className: 'actions' }, copyButton(file.url), edit, remove)));
}

async function loadFiles(reset = false) {
    const version = ++listVersion;
    const params = new URLSearchParams({ offset: reset ? 0 : nextOffset, q: $('search').value, sort: $('sort').value });
    const page = await api(`/api/upload?${params}`);
    if (version !== listVersion) return; // a newer search replaced this one
    if (reset) {
        $('file-grid').replaceChildren();
        selected.clear();
        updateSelection();
    }
    $('file-grid').append(...page.files.map(fileCard));
    nextOffset = page.next;
    $('more').hidden = !page.more;
    if ($('file-grid').children.length) setStatus('');
    else setStatus($('search').value ? 'nothing matches that search.' : 'no files yet.');
}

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
    const label = el('span', { className: 'label', textContent: file.name });
    const bar = el('progress', { max: 1, value: 0 });
    $('queue').prepend(el('div', { className: 'row' }, label, bar));
    try {
        const target = await api('/api/upload', 'POST', { name: file.name, type: file.type, ttl: Number($('upload-ttl').value) });
        await send(target, file, p => { bar.value = p; });
        label.replaceChildren(`${file.name} → `, el('a', { href: target.url, textContent: target.url, target: '_blank', rel: 'noopener' }));
        bar.remove();
        return target.url;
    } catch (error) {
        bar.replaceWith(el('span', { className: 'failed', textContent: error.message }));
        return null;
    }
}

function uploadAll(files) {
    if ($('tabs').hidden || !files.length) return;
    location.hash = 'files';
    run(null, async () => {
        const urls = [];
        for (const file of files) {
            const url = await uploadOne(file);
            if (url) urls.push(url);
        }
        if (!urls.length) return;
        const copied = await copy(urls.join('\n'));
        await loadFiles(true);
        if (copied) setStatus(urls.length > 1 ? 'links copied.' : 'link copied.');
    });
}

$('drop').onclick = () => $('picker').click();
$('picker').onchange = () => { uploadAll([...$('picker').files]); $('picker').value = ''; };
addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', e => {
    e.preventDefault();
    $('drop').classList.remove('over');
    uploadAll([...e.dataTransfer.files]);
});
addEventListener('paste', e => uploadAll([...e.clipboardData.files]));

let searchTimer;
$('search').oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => run(null, () => loadFiles(true)), 250);
};
$('sort').onchange = () => run(null, () => loadFiles(true));
$('more').onclick = () => run($('more'), () => loadFiles());
$('select-all').onclick = () => setAllSelected(true);
$('select-none').onclick = () => setAllSelected(false);
$('copy-selected').onclick = async () => {
    const ok = await copy([...selected.values()].join('\n'));
    setStatus(ok ? 'links copied.' : 'copy failed.', !ok);
};
$('delete-selected').onclick = () => run($('delete-selected'), () => deleteFiles([...selected.keys()]));

// ---------- links ----------

async function loadLinks() {
    const { links } = await api('/api/links');
    $('link-list').replaceChildren(...links.map(link => {
        const remove = el('button', { textContent: 'delete', className: 'red' });
        remove.onclick = () => run(remove, async () => {
            if (!confirm(`Delete /s/${link.code}? The link will stop working.`)) return;
            await api('/api/links', 'DELETE', { code: link.code });
            await loadLinks();
        });
        return el('div', { className: 'row' },
            el('div', { className: 'label' },
                el('a', { href: link.short, textContent: link.short.replace(/^https?:\/\/(www\.)?/, ''), target: '_blank', rel: 'noopener' }),
                el('span', { className: 'target', textContent: link.url, title: link.url })),
            el('span', { className: 'muted', textContent: count(link.clicks, 'click') }),
            copyButton(link.short), remove);
    }));
    setStatus(links.length ? '' : 'no short links yet.');
}

$('link-form').onsubmit = e => {
    e.preventDefault();
    run(e.submitter, async () => {
        const { url } = await api('/api/links', 'POST', { url: $('link-url').value, code: $('link-code').value });
        const copied = await copy(url);
        $('link-form').reset();
        await loadLinks();
        setStatus(copied ? `${url} copied.` : `created ${url}`);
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
    setStatus('saved. files you already uploaded keep their own expiry.');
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
        setStatus('saved. discord remembers links it has already shown, so test with a new one.');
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

async function showTab() {
    const tab = Object.hasOwn(loaders, location.hash.slice(1)) ? location.hash.slice(1) : 'files';
    hideTooltip();
    setStatus('loading...');
    try {
        await loaders[tab]();
    } catch (error) {
        if (error.status === 401) {
            $('status').replaceChildren('log in at ', el('a', { href: '/admin/', textContent: '/admin' }), ' first, then come back here.');
            return;
        }
        setStatus(error.message, true);
    }
    if ($('tabs').hidden) {
        // first load: start from the saved default expiry
        api('/api/settings').then(s => { $('upload-ttl').value = s.ttl; }).catch(() => {});
    }
    $('tabs').hidden = false;
    for (const name in loaders) $(`tab-${name}`).hidden = name !== tab;
    for (const link of $('tabs').children) {
        if (link.hash === `#${tab}`) link.ariaCurrent = 'page';
        else link.removeAttribute('aria-current');
    }
}

addEventListener('hashchange', showTab);
showTab();
