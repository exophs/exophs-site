import { HttpError, db, readJson, requireAdmin, route } from './_lib.js';

export const GET = route(async request => {
    await requireAdmin(request);
    const [s] = await db('/upload_settings?id=eq.1');
    return Response.json({ enabled: s.embed_enabled, title: s.embed_title, description: s.embed_description, color: s.embed_color, ttl: s.default_ttl });
});

// PUT { enabled, title, description, color } and/or { ttl }
export const PUT = route(async request => {
    await requireAdmin(request);
    const body = await readJson(request);
    const changes = {};
    if ('ttl' in body) {
        if (!Number.isInteger(body.ttl) || body.ttl < 0 || body.ttl > 31536000) throw new HttpError(400, 'invalid expiry');
        changes.default_ttl = body.ttl;
    }
    if ('color' in body) {
        if (!/^#[0-9a-f]{6}$/i.test(body.color)) throw new HttpError(400, 'invalid color');
        Object.assign(changes, {
            embed_enabled: body.enabled === true,
            embed_title: String(body.title || '').slice(0, 200),
            embed_description: String(body.description || '').slice(0, 500),
            embed_color: body.color
        });
    }
    if (!Object.keys(changes).length) throw new HttpError(400, 'nothing to change');
    await db('/upload_settings?id=eq.1', 'PATCH', changes);
    return Response.json({ success: true });
});
