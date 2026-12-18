import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

export class HttpError extends Error {
    constructor(status, message, code) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

async function supabase(path, method, body, headers) {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const isForm = body instanceof FormData;
    const r = await fetch(process.env.SUPABASE_URL + path, {
        method,
        headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            ...(body && !isForm && { 'Content-Type': 'application/json' }),
            ...headers
        },
        body: isForm || !body ? body : JSON.stringify(body)
    });
    const data = await r.json().catch(() => null);
    if (r.ok) return data;
    // Missing table or function: the SQL hasn't been run yet.
    if (['PGRST202', 'PGRST205', '42P01'].includes(data?.code)) {
        throw new HttpError(503, 'database not set up: run supabase/uploads.sql in the Supabase SQL editor', data.code);
    }
    throw new HttpError(502, `supabase: ${data?.message || r.status}`, data?.code);
}

export const storage = (path, method = 'GET', body, headers) => supabase(`/storage/v1${path}`, method, body, headers);
export const db = (path, method = 'GET', body, headers) => supabase(`/rest/v1${path}`, method, body, headers);
export const rpc = (name, args = {}) => db(`/rpc/${name}`, 'POST', args);

function bearer(request) {
    return (request.headers.get('authorization') || '').replace(/^Bearer /, '');
}

function hasUploadToken(request) {
    const expected = process.env.UPLOAD_TOKEN;
    if (!expected) return false;
    const hash = s => createHash('sha256').update(s).digest();
    return timingSafeEqual(hash(bearer(request)), hash(expected));
}

export async function requireAdmin(request) {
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

// ShareX holds UPLOAD_TOKEN, which can only create things.
export async function requireUploader(request) {
    if (!hasUploadToken(request)) await requireAdmin(request);
}

export function randomId(length) {
    let id = '';
    for (let i = 0; i < length; i++) id += ALPHABET[randomInt(ALPHABET.length)];
    return id;
}

export function origin(request) {
    const url = new URL(request.url);
    const proto = request.headers.get('x-forwarded-proto') || url.protocol.slice(0, -1);
    return `${proto}://${request.headers.get('host') || url.host}`;
}

export async function readJson(request) {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') throw new HttpError(400, 'invalid json');
    return body;
}

export function shareXConfig(request, settings) {
    if (!process.env.UPLOAD_TOKEN) throw new HttpError(500, 'UPLOAD_TOKEN is not set');
    return Response.json({
        Version: '15.0.0',
        RequestMethod: 'POST',
        Headers: { Authorization: `Bearer ${process.env.UPLOAD_TOKEN}` },
        URL: '{json:url}',
        ErrorMessage: '{json:error}',
        ...settings
    });
}

export function route(handler) {
    return async request => {
        try {
            if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
                throw new HttpError(500, 'SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not set');
            }
            return await handler(request);
        } catch (error) {
            if (!error.status) console.error(error);
            return Response.json({ error: error.status ? error.message : 'something went wrong' }, { status: error.status || 500 });
        }
    };
}
