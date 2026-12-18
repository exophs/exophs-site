import { PRIVATE, PUBLIC, ensureBuckets, findFile, moveFile, removeExpired, removeFiles } from './_files.js';
import { HttpError, origin, randomId, readJson, requireAdmin, requireUploader, route, rpc, shareXConfig, storage } from './_lib.js';

const PAGE_SIZE = 60;

const FILTERS = {
    images: f => f.type.startsWith('image/'),
    videos: f => f.type.startsWith('video/'),
    text: f => f.type.startsWith('text/'),
    private: f => f.private,
    expiring: f => f.expires_at !== null
};

function randomName(original) {
    const ext = /\.([a-z0-9]{1,10})$/i.exec(original);
    return ext ? `${randomId(8)}.${ext[1].toLowerCase()}` : randomId(8);
}

const cleanName = name => name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255);

function checkTtl(ttl) {
    if (!Number.isInteger(ttl) || ttl < 0 || ttl > 31536000) throw new HttpError(400, 'invalid expiry');
    return ttl;
}

function checkName(name) {
    if (typeof name !== 'string' || !/^\w[\w.-]{0,63}$/.test(name)) throw new HttpError(400, 'link names can use letters, numbers, - _ and . (up to 64)');
    return name;
}

// Uploads share an origin with /admin, so anything that could run scripts
// (html, svg, xml...) is stored as plain text or a download instead.
function safeType(type) {
    const t = (type || '').split(';')[0].trim().toLowerCase();
    if (/^image\/(png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/.test(t)) return t;
    if (/^(video|audio)\/[a-z0-9.+-]+$/.test(t) || t === 'application/pdf') return t;
    if (t.startsWith('text/') || /^application\/(json|javascript|x-javascript|xml|x-sh|x-yaml|yaml|toml|sql)$/.test(t) || t === 'image/svg+xml') return 'text/plain; charset=utf-8';
    return 'application/octet-stream';
}

// supabase/functions/upload takes files past Vercel's 4.5 MB limit, if it's deployed.
async function shareXTarget(request) {
    const relay = `${process.env.SUPABASE_URL}/functions/v1/upload`;
    const info = await fetch(relay).then(r => r.json()).catch(() => null);
    if (info?.accepts === 'binary') return { RequestURL: relay, Parameters: { name: '{filename}' }, Body: 'Binary' };
    return { RequestURL: `${origin(request)}/api/upload`, Body: 'MultipartFormData', FileFormName: 'file' };
}

// Temporary links, so the dashboard can show private files without unlocking them.
async function signPrivate(names) {
    if (!names.length) return {};
    const signed = await storage(`/object/sign/${PRIVATE}`, 'POST', { expiresIn: 21600, paths: names });
    return Object.fromEntries(signed.filter(s => s.signedURL).map(s => [s.path, `${process.env.SUPABASE_URL}/storage/v1${s.signedURL}`]));
}

// GET ?offset=&q=&sort=&filter= lists files, ?sharex returns a ShareX uploader config.
export const GET = route(async request => {
    await requireAdmin(request);
    const params = new URL(request.url).searchParams;

    if (params.has('sharex')) {
        return shareXConfig(request, {
            Name: 'exophs.dev',
            DestinationType: 'ImageUploader, TextUploader, FileUploader',
            ...await shareXTarget(request)
        });
    }

    const offset = Math.max(0, parseInt(params.get('offset'), 10) || 0);
    if (!offset) await removeExpired().catch(error => console.error(error));
    const filter = Object.hasOwn(FILTERS, params.get('filter') || '') && FILTERS[params.get('filter')];
    let files = await rpc('upload_list', {
        q: (params.get('q') || '').trim().slice(0, 100),
        sort: params.get('sort') || 'newest',
        lim: filter ? 100000 : PAGE_SIZE,
        off: filter ? 0 : offset
    });
    if (filter) files = files.filter(filter).slice(offset, offset + PAGE_SIZE);
    const signed = await signPrivate(files.filter(f => f.private).map(f => f.name));
    return Response.json({
        more: files.length === PAGE_SIZE,
        next: offset + files.length,
        files: files.map(f => ({
            ...f,
            url: `${origin(request)}/u/${f.name}`,
            direct: f.private ? signed[f.name] : `${process.env.SUPABASE_URL}/storage/v1/object/public/${PUBLIC}/${f.name}`
        }))
    });
});

// JSON { name, type, ttl? } -> signed URL, so big files can go straight to storage.
// Multipart "file"          -> uploads it here. Vercel caps these requests at 4.5 MB.
export const POST = route(async request => {
    await requireUploader(request);

    if ((request.headers.get('content-type') || '').startsWith('application/json')) {
        const body = await readJson(request);
        const original = cleanName(String(body.name || ''));
        const ttl = body.ttl == null ? null : checkTtl(body.ttl);
        const name = randomName(original);
        await ensureBuckets();
        await rpc('upload_register', { file_name: name, original_name: original, ttl });
        const signed = await storage(`/object/upload/sign/${PUBLIC}/${name}`, 'POST', {});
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
    await ensureBuckets();
    await rpc('upload_register', { file_name: name, original_name: cleanName(file.name), ttl: null });
    await storage(`/object/${PUBLIC}/${name}`, 'POST', body, { 'x-upsert': 'false' });
    return Response.json({ url: `${origin(request)}/u/${name}` });
});

// PATCH { name, newName?, original?, ttl?, password?, opens? }
// password '' removes it, opens null removes the limit, ttl 0 means never expire.
export const PATCH = route(async request => {
    await requireAdmin(request);
    const body = await readJson(request);
    let name = checkName(body.name);
    const file = await findFile(name);
    if (!file) throw new HttpError(404, 'file not found');
    await ensureBuckets();
    let bucket = file.private ? PRIVATE : PUBLIC;

    const changes = {};
    if ('original' in body) changes.original = cleanName(String(body.original));
    if ('ttl' in body) changes.ttl = checkTtl(body.ttl);
    if ('password' in body) {
        changes.password = String(body.password);
        // bcrypt ignores everything past 72 bytes
        if (new TextEncoder().encode(changes.password).length > 72) throw new HttpError(400, 'password is too long');
    }
    if ('opens' in body) {
        if (body.opens !== null && !(Number.isInteger(body.opens) && body.opens > 0 && body.opens <= 100000)) throw new HttpError(400, 'invalid open limit');
        changes.opens = body.opens;
    }

    if (body.newName && body.newName !== name) {
        const newName = checkName(body.newName);
        if (await findFile(newName)) throw new HttpError(409, `"${newName}" is already taken`);
        await moveFile(bucket, name, bucket, newName);
        await rpc('upload_rename', { old_name: name, new_name: newName });
        name = newName;
    }
    if (Object.keys(changes).length) {
        const target = await rpc('upload_update', { file_name: name, changes }) ? PRIVATE : PUBLIC;
        if (target !== bucket) await moveFile(bucket, name, target, name);
    }
    return Response.json({ url: `${origin(request)}/u/${name}` });
});

// DELETE { names: [...] }
export const DELETE = route(async request => {
    await requireAdmin(request);
    const { names } = await readJson(request);
    if (!Array.isArray(names) || !names.length || names.length > 200) throw new HttpError(400, 'invalid names');
    names.forEach(checkName);
    await removeFiles(names);
    return Response.json({ success: true });
});
