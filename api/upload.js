import { HttpError, db, origin, randomId, readJson, requireAdmin, requireUploader, route, rpc, shareXConfig, storage } from './_lib.js';

// Files live in a public Supabase Storage bucket; vercel.json serves them at /u/<name>.
const BUCKET = 'site-uploads';
const PAGE_SIZE = 60;

// Creates the bucket the first time, so there is nothing to set up in Supabase.
let bucketReady = false;
async function ensureBucket() {
    if (bucketReady) return;
    const buckets = await storage('/bucket');
    if (!buckets.some(b => b.id === BUCKET)) {
        await storage('/bucket', 'POST', { id: BUCKET, name: BUCKET, public: true });
    }
    bucketReady = true;
}

function randomName(original) {
    const ext = /\.([a-z0-9]{1,10})$/i.exec(original);
    return ext ? `${randomId(8)}.${ext[1].toLowerCase()}` : randomId(8);
}

// Losing the original name shouldn't fail an upload.
async function saveOriginal(name, original) {
    const clean = original.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255);
    if (!clean) return;
    try {
        await db('/upload_info', 'POST', { name, original: clean });
    } catch (error) {
        console.error('could not save original name:', error.message);
    }
}

// Uploads share an origin with /admin, so anything that could run scripts
// (html, svg, xml...) is stored as plain text or a download instead.
function safeType(type) {
    const t = (type || '').split(';')[0].trim().toLowerCase();
    if (/^image\/(png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/.test(t)) return t;
    if (/^(video|audio)\/[a-z0-9.+-]+$/.test(t) || t === 'application/pdf') return t;
    if (t.startsWith('text/') || t === 'application/json' || t === 'image/svg+xml') return 'text/plain; charset=utf-8';
    return 'application/octet-stream';
}

// GET ?offset=&q=&sort= lists files, GET ?sharex returns a ShareX uploader config.
export const GET = route(async request => {
    await requireAdmin(request);
    const params = new URL(request.url).searchParams;

    if (params.has('sharex')) {
        return shareXConfig(request, {
            Name: 'exophs.dev',
            DestinationType: 'ImageUploader, TextUploader, FileUploader',
            RequestURL: `${origin(request)}/api/upload`,
            Body: 'MultipartFormData',
            FileFormName: 'file'
        });
    }

    const offset = Math.max(0, parseInt(params.get('offset'), 10) || 0);
    const files = await rpc('upload_list', {
        q: (params.get('q') || '').trim().slice(0, 100),
        sort: params.get('sort') || 'newest',
        lim: PAGE_SIZE,
        off: offset
    });
    return Response.json({
        more: files.length === PAGE_SIZE,
        next: offset + files.length,
        files: files.map(f => ({ ...f, url: `${origin(request)}/u/${f.name}` }))
    });
});

// JSON { name, type }  -> signed URL, so the browser can send big files straight to storage.
// Multipart "file"     -> uploads it here (ShareX, curl). Vercel caps these requests at 4.5 MB.
export const POST = route(async request => {
    await requireUploader(request);

    if ((request.headers.get('content-type') || '').startsWith('application/json')) {
        const body = await readJson(request);
        const original = String(body.name || '');
        const name = randomName(original);
        await ensureBucket();
        const signed = await storage(`/object/upload/sign/${BUCKET}/${name}`, 'POST', {});
        await saveOriginal(name, original);
        return Response.json({
            url: `${origin(request)}/u/${name}`,
            uploadUrl: `${process.env.SUPABASE_URL}/storage/v1${signed.url}`,
            type: safeType(String(body.type || ''))
        });
    }

    const form = await request.formData().catch(() => null);
    const file = form?.get('file');
    if (!file || typeof file === 'string') throw new HttpError(400, 'send the file as multipart field "file"');
    const name = randomName(file.name);
    const body = new FormData();
    body.append('cacheControl', '0'); // always recheck, so deleted files stop opening
    body.append('', new Blob([await file.arrayBuffer()], { type: safeType(file.type) }), name);
    await ensureBucket();
    await storage(`/object/${BUCKET}/${name}`, 'POST', body, { 'x-upsert': 'false' });
    await saveOriginal(name, file.name);
    return Response.json({ url: `${origin(request)}/u/${name}` });
});

// DELETE { names: [...] }. View history is kept so the totals don't drop.
export const DELETE = route(async request => {
    await requireAdmin(request);
    const { names } = await readJson(request);
    if (!Array.isArray(names) || !names.length || names.length > 200 || !names.every(n => /^[\w.-]+$/.test(n))) {
        throw new HttpError(400, 'invalid names');
    }
    await storage(`/object/${BUCKET}`, 'DELETE', { prefixes: names });
    await db(`/upload_info?name=in.(${names.map(n => `"${n}"`).join(',')})`, 'DELETE');
    return Response.json({ success: true });
});
