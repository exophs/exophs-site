// Runs in front of /u/<file> and /s/<code>: counts visits, redirects short links
// and gives chat apps an embed page. People always get the raw file.
export const config = { matcher: ['/u/:file', '/s/:code'] };

const BOT = /bot\b|crawler|spider|facebookexternalhit|whatsapp|slack|telegram|embed|preview/i;

async function rpc(name, args) {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(args)
    });
    if (!r.ok) throw new Error(`${name}: ${r.status}`);
    return r.json();
}

// Browsers send Sec-Fetch-*; scripts and link scanners mostly don't.
// Same-site loads are skipped: those are the dashboard, or a video page fetching its own video.
function isVisit(request) {
    const h = request.headers;
    if (request.method !== 'GET' || BOT.test(h.get('user-agent') || '') || /prefetch/.test(h.get('sec-purpose') || '')) return false;
    const range = h.get('range');
    if (range && !range.startsWith('bytes=0-')) return false;
    return h.get('sec-fetch-dest') === 'document' || h.get('sec-fetch-site') === 'cross-site';
}

function country(request) {
    const code = request.headers.get('x-vercel-ip-country') || '';
    return /^[A-Z]{2}$/.test(code) ? code : '??';
}

function escapeHtml(text) {
    return text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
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
    return new Response(`<!DOCTYPE html><html><head><meta charset="utf-8">${meta.join('')}</head><body></body></html>`, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
    });
}

function notFound(what) {
    return new Response(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>not found // exophs</title>
<style>
body { display: grid; place-content: center; gap: 12px; min-height: 100vh; margin: 0; text-align: center; font: 14px ui-monospace, Consolas, monospace; background: #1e1e2e; color: #bac2de; }
h1 { margin: 0; font-size: 40px; color: #cba6f7; }
p { margin: 0; }
a { color: #89b4fa; }
</style>
</head>
<body><h1>404</h1><p>this ${what} doesn't exist or was deleted.</p><a href="/">exophs.dev</a></body>
</html>`, { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

// Returning nothing lets the request carry on to the file.
export default async function middleware(request) {
    const url = new URL(request.url);
    const [, section, id] = url.pathname.split('/');
    const isLink = section === 's';

    // ?raw is what embeds point at; same-origin loads are the dashboard's thumbnails.
    if (!isLink && (url.searchParams.has('raw') || request.headers.get('sec-fetch-site') === 'same-origin' && request.headers.get('sec-fetch-dest') !== 'document')) return;
    if (!/^[\w.-]{1,64}$/.test(id)) return notFound(isLink ? 'link' : 'file');

    let target;
    try {
        target = await rpc('upload_hit', { hit_kind: isLink ? 'link' : 'file', hit_id: id, hit_country: country(request), counted: isVisit(request) });
        if (target && !isLink && BOT.test(request.headers.get('user-agent') || '')) {
            const info = await rpc('upload_embed', { file_name: id });
            if (info) return embedPage(info, `${url.origin}/u/${id}?raw=1`);
        }
    } catch (error) {
        console.error(error);
        // Files don't need the database, so let them through.
        return isLink ? new Response('short links are unavailable right now', { status: 503 }) : undefined;
    }
    if (!target) return notFound(isLink ? 'link' : 'file');
    if (isLink) return new Response(null, { status: 302, headers: { Location: target, 'Cache-Control': 'no-store' } });
}
