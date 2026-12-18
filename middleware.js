// Runs in front of /u/<file> and /s/<code>: counts visits, redirects short links,
// guards private files, shows text in a viewer and gives chat apps an embed page.
export const config = { matcher: ['/u/:file', '/s/:code'] };

const BOT = /bot\b|crawler|spider|facebookexternalhit|whatsapp|slack|telegram|embed|preview/i;
const PASS_SECONDS = 3600;
const VIEWER_LIMIT = 2 * 1048576;

function supabase(path, options = {}) {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    return fetch(process.env.SUPABASE_URL + path, {
        ...options,
        headers: { apikey: key, Authorization: `Bearer ${key}`, ...options.headers }
    });
}

async function rpc(name, args) {
    const r = await supabase(`/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args)
    });
    if (!r.ok) throw new Error(`${name}: ${r.status}`);
    return r.json();
}

// ---------- who is asking ----------

const isBot = request => BOT.test(request.headers.get('user-agent') || '');
const isPageLoad = request => request.method === 'GET' && request.headers.get('sec-fetch-dest') === 'document';

// Browsers send Sec-Fetch-*; scripts and link scanners mostly don't.
// Same-site loads are skipped: that's a video or text page fetching its own file.
function isVisit(request) {
    const h = request.headers;
    if (request.method !== 'GET' || isBot(request) || /prefetch/.test(h.get('sec-purpose') || '')) return false;
    const range = h.get('range');
    if (range && !range.startsWith('bytes=0-')) return false;
    return isPageLoad(request) || h.get('sec-fetch-site') === 'cross-site';
}

function country(request) {
    const code = request.headers.get('x-vercel-ip-country') || '';
    return /^[A-Z]{2}$/.test(code) ? code : '??';
}

// ---------- pages ----------

function escapeHtml(text) {
    return text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}

function html(content, status = 200, headers = {}) {
    return new Response(content, {
        status,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', ...headers }
    });
}

function messagePage(title, body, status) {
    return html(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title} // exophs</title>
<style>
body { display: grid; place-content: center; justify-items: center; gap: 14px; min-height: 100vh; margin: 0; padding: 20px; box-sizing: border-box; text-align: center; font: 14px ui-monospace, Consolas, monospace; background: #1e1e2e; color: #bac2de; }
h1 { margin: 0; font-size: 32px; color: #cba6f7; }
p { margin: 0; }
a { color: #89b4fa; }
form { display: grid; gap: 10px; width: 260px; }
input, button { font: inherit; padding: 11px 14px; border-radius: 4px; border: 1px solid #45475a; background: #313244; color: #cdd6f4; }
button { cursor: pointer; border-color: #cba6f7; }
.error { color: #f38ba8; }
</style>
</head>
<body><h1>${title}</h1>${body}</body>
</html>`, status);
}

const notFound = what => messagePage('404', `<p>this ${what} doesn't exist or was deleted.</p><a href="/">exophs.dev</a>`, 404);

function unlockPage(file, error = '', status = 200) {
    const limit = file.opens_left === null ? '' : `<p>it can be opened ${file.opens_left} more time${file.opens_left === 1 ? '' : 's'}.</p>`;
    const password = file.has_password ? '<input type="password" name="password" placeholder="password" aria-label="password" required autofocus>' : '';
    return messagePage('private file', `${limit}${error && `<p class="error" role="alert">${error}</p>`}<form method="post">${password}<button>open file</button></form>`, status);
}

// The highlighting happens in /uploads/view.js, which loads the file from ?raw=1.
function textPage(name, size) {
    const safe = escapeHtml(name);
    return html(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${safe}</title>
<link rel="stylesheet" href="/uploads/view.css">
<link rel="stylesheet" href="/uploads/highlight.css">
</head>
<body>
<header><strong>${safe}</strong><span>${formatSize(size)}</span><button id="wrap" aria-pressed="false">wrap</button><button id="copy">copy</button><a href="?raw=1">raw</a></header>
<main><pre id="lines" aria-hidden="true"></pre><pre id="code" tabindex="0"><code>loading...</code></pre></main>
<noscript>this viewer needs javascript. <a href="?raw=1">open the raw file</a></noscript>
<script src="https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.11.1/highlight.min.js" integrity="sha384-RH2xi4eIQ/gjtbs9fUXM68sLSi99C7ZWBRX1vDrVv6GQXRibxXLbwO2NGZB74MbU" crossorigin="anonymous"></script>
<script src="/uploads/view.js"></script>
</body>
</html>`);
}

function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
}

function embedPage(info, fileUrl) {
    const values = {
        name: info.original,
        size: formatSize(info.size),
        type: info.type.split(';')[0],
        date: new Date(info.created).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
    };
    const fill = text => text.replace(/\{(name|size|type|date)\}/g, (_, key) => values[key]);
    const tags = [
        ['og:site_name', 'exophs.dev'],
        ['og:title', fill(info.title) || info.original],
        ['og:description', fill(info.description)],
        ['theme-color', info.color]
    ];
    if (info.type.startsWith('image/')) {
        tags.push(['og:image', fileUrl], ['twitter:card', 'summary_large_image']);
    } else if (info.type.startsWith('video/')) {
        tags.push(['og:type', 'video.other'], ['og:video', fileUrl], ['og:video:secure_url', fileUrl],
            ['og:video:type', values.type], ['og:video:width', '1280'], ['og:video:height', '720']);
    }
    const meta = tags.filter(([, value]) => value).map(([key, value]) =>
        `<meta ${key.startsWith('og:') ? 'property' : 'name'}="${key}" content="${escapeHtml(value)}">`);
    return html(`<!DOCTYPE html><html><head><meta charset="utf-8">${meta.join('')}</head><body></body></html>`);
}

// ---------- private files ----------

// Unlocking sets a signed cookie for this one file, so reloading or seeking
// in a video doesn't ask again or use up another open.
async function sign(text) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(process.env.SUPABASE_SERVICE_ROLE_KEY),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`upload-pass|${text}`)));
    return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hasPass(request, name, file) {
    const match = /(?:^|;\s*)pass=(\d+)\.([0-9a-f]{64})/.exec(request.headers.get('cookie') || '');
    return !!match && Number(match[1]) > Date.now() / 1000 && match[2] === await sign(`${name}|${match[1]}|${file.stamp}`);
}

async function unlock(request, name, file) {
    const form = await request.formData().catch(() => null);
    const result = await rpc('upload_unlock', { file_name: name, attempt: String(form?.get('password') || ''), hit_country: country(request) });
    if (result === 'wrong') return unlockPage(file, 'wrong password.', 403);
    if (result === 'locked') return unlockPage(file, 'too many wrong passwords. try again in an hour.', 429);
    if (result !== 'ok') return notFound('file');
    const expires = Math.floor(Date.now() / 1000) + PASS_SECONDS;
    const pass = `${expires}.${await sign(`${name}|${expires}|${file.stamp}`)}`;
    return new Response(null, {
        status: 303,
        headers: {
            Location: `/u/${name}`,
            'Set-Cookie': `pass=${pass}; Path=/u/${name}; Max-Age=${PASS_SECONDS}; HttpOnly; Secure; SameSite=Lax`,
            'Cache-Control': 'no-store'
        }
    });
}

async function streamPrivate(request, name) {
    const range = request.headers.get('range');
    const r = await supabase(`/storage/v1/object/authenticated/site-uploads-private/${name}`, { headers: range ? { Range: range } : {} });
    if (!r.ok) return notFound('file');
    const headers = new Headers({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    const copied = ['content-type', 'content-range', 'accept-ranges'];
    if (!r.headers.has('content-encoding')) copied.push('content-length');
    for (const key of copied) if (r.headers.has(key)) headers.set(key, r.headers.get(key));
    return new Response(r.body, { status: r.status, headers });
}

// ---------- routing ----------

// Returning nothing lets the request carry on to the public file.
export default async function middleware(request) {
    const url = new URL(request.url);
    const [, section, id] = url.pathname.split('/');
    const isLink = section === 's';
    const raw = url.searchParams.has('raw');
    if (!/^[\w.-]{1,64}$/.test(id)) return notFound(isLink ? 'link' : 'file');

    try {
        const item = await rpc('upload_visit', {
            hit_kind: isLink ? 'link' : 'file',
            hit_id: id,
            hit_country: country(request),
            counted: !raw && isVisit(request)
        });
        if (!item) return notFound(isLink ? 'link' : 'file');
        if (isLink) return new Response(null, { status: 302, headers: { Location: item.url, 'Cache-Control': 'no-store' } });

        if (item.private && !await hasPass(request, id, item)) {
            if (item.opens_left === 0) return notFound('file');
            return request.method === 'POST' ? await unlock(request, id, item) : unlockPage(item);
        }
        if (!raw && !item.private && isBot(request)) {
            const info = await rpc('upload_embed', { file_name: id });
            if (info) return embedPage(info, `${url.origin}/u/${id}?raw=1`);
        }
        if (!raw && isPageLoad(request) && item.type.startsWith('text/') && item.size <= VIEWER_LIMIT) return textPage(id, item.size);
        if (item.private) return await streamPrivate(request, id);
    } catch (error) {
        console.error(error);
        // Public files don't need the database, so let them through.
        if (isLink) return new Response('short links are unavailable right now', { status: 503 });
    }
}
