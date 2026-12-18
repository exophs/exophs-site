import { HttpError, db, readJson, requireAdmin, route } from './_lib.js';

// Settings for the embeds middleware.js shows to chat apps.

export const GET = route(async request => {
    await requireAdmin(request);
    const [s] = await db('/upload_settings?id=eq.1');
    return Response.json({ enabled: s.embed_enabled, title: s.embed_title, description: s.embed_description, color: s.embed_color });
});

export const PUT = route(async request => {
    await requireAdmin(request);
    const body = await readJson(request);
    const color = String(body.color || '');
    if (!/^#[0-9a-f]{6}$/i.test(color)) throw new HttpError(400, 'invalid color');
    await db('/upload_settings?id=eq.1', 'PATCH', {
        embed_enabled: body.enabled === true,
        embed_title: String(body.title || '').slice(0, 200),
        embed_description: String(body.description || '').slice(0, 500),
        embed_color: color
    });
    return Response.json({ success: true });
});
