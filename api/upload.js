import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

// Files live in a public Supabase Storage bucket; vercel.json serves them at /u/<name>.
const BUCKET = 'site-uploads';
const PAGE_SIZE = 60;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

async function storage(path, method = 'GET', body, headers = {}) {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const isForm = body instanceof FormData;
    const r = await fetch(`${process.env.SUPABASE_URL}/storage/v1${path}`, {
        method,
        headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            ...(body && !isForm && { 'Content-Type': 'application/json' }),
            ...headers
        },
        body: isForm || !body ? body : JSON.stringify(body)
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new HttpError(502, `storage: ${data.message || r.status}`);
    return data;
}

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

function bearer(request) {
    return (request.headers.get('authorization') || '').replace(/^Bearer /, '');
}

function hasUploadToken(request) {
    const expected = process.env.UPLOAD_TOKEN;
    if (!expected) return false;
    const hash = s => createHash('sha256').update(s).digest();
    return timingSafeEqual(hash(bearer(request)), hash(expected));
}

async function requireAdmin(request) {
    const token = bearer(request);
    const { SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_EMAIL } = process.env;
    if (token && ADMIN_EMAIL) {
        const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
            headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` }
        });
        if (r.ok && (await r.json()).email === ADMIN_EMAIL) return;
    }
    throw new HttpError(401, 'unauthorized');
}

function randomName(original) {
    const ext = /\.([a-z0-9]{1,10})$/i.exec(original || '');
    let id = '';
    for (let i = 0; i < 8; i++) id += ALPHABET[randomInt(ALPHABET.length)];
    return ext ? `${id}.${ext[1].toLowerCase()}` : id;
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

function origin(request) {
    const url = new URL(request.url);
    const proto = request.headers.get('x-forwarded-proto') || url.protocol.slice(0, -1);
    return `${proto}://${request.headers.get('host') || url.host}`;
}

function route(handler) {
    return async request => {
        try {
            if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
                throw new HttpError(500, 'SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not set');
            }
            return await handler(request);
        } catch (error) {
            if (!error.status) console.error(error);
            return Response.json({ error: error.status ? error.message : 'upload failed' }, { status: error.status || 500 });
        }
    };
}

// GET ?offset=0 lists files, GET ?sharex returns a ShareX uploader config.
export const GET = route(async request => {
    await requireAdmin(request);
    const params = new URL(request.url).searchParams;

    if (params.has('sharex')) {
        if (!process.env.UPLOAD_TOKEN) throw new HttpError(500, 'UPLOAD_TOKEN is not set');
        return Response.json({
            Version: '15.0.0',
            Name: 'exophs.dev',
            DestinationType: 'ImageUploader, TextUploader, FileUploader',
            RequestMethod: 'POST',
            RequestURL: `${origin(request)}/api/upload`,
            Headers: { Authorization: `Bearer ${process.env.UPLOAD_TOKEN}` },
            Body: 'MultipartFormData',
            FileFormName: 'file',
            URL: '{json:url}',
            ErrorMessage: '{json:error}'
        });
    }

    await ensureBucket();
    const offset = Math.max(0, parseInt(params.get('offset'), 10) || 0);
    const items = await storage(`/object/list/${BUCKET}`, 'POST', {
        prefix: '',
        limit: PAGE_SIZE,
        offset,
        sortBy: { column: 'created_at', order: 'desc' }
    });
    return Response.json({
        more: items.length === PAGE_SIZE,
        next: offset + items.length,
        files: items.filter(f => f.id && !f.name.startsWith('.')).map(f => ({
            name: f.name,
            url: `${origin(request)}/u/${f.name}`,
            size: f.metadata?.size || 0,
            type: f.metadata?.mimetype || '',
            created: f.created_at
        }))
    });
});

// JSON { name, type }  -> signed URL, so the browser can send big files straight to storage.
// Multipart "file"     -> uploads it here (ShareX, curl). Vercel caps these requests at 4.5 MB.
export const POST = route(async request => {
    if (!hasUploadToken(request)) await requireAdmin(request);
    const isJson = (request.headers.get('content-type') || '').startsWith('application/json');

    if (isJson) {
        const body = await request.json().catch(() => null);
        if (!body) throw new HttpError(400, 'invalid json');
        await ensureBucket();
        const name = randomName(String(body.name || ''));
        const signed = await storage(`/object/upload/sign/${BUCKET}/${name}`, 'POST', {});
        return Response.json({
            url: `${origin(request)}/u/${name}`,
            uploadUrl: `${process.env.SUPABASE_URL}/storage/v1${signed.url}`,
            type: safeType(String(body.type || ''))
        });
    }

    const form = await request.formData().catch(() => null);
    const file = form?.get('file');
    if (!file || typeof file === 'string') throw new HttpError(400, 'send the file as multipart field "file"');
    await ensureBucket();
    const name = randomName(file.name);
    const body = new FormData();
    body.append('cacheControl', '3600');
    body.append('', new Blob([await file.arrayBuffer()], { type: safeType(file.type) }), name);
    await storage(`/object/${BUCKET}/${name}`, 'POST', body, { 'x-upsert': 'false' });
    return Response.json({ url: `${origin(request)}/u/${name}` });
});

export const DELETE = route(async request => {
    await requireAdmin(request);
    const name = new URL(request.url).searchParams.get('name') || '';
    if (!/^[\w.-]+$/.test(name)) throw new HttpError(400, 'invalid name');
    await storage(`/object/${BUCKET}`, 'DELETE', { prefixes: [name] });
    return Response.json({ success: true });
});
