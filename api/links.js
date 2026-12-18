import { HttpError, db, origin, randomId, readJson, requireAdmin, requireUploader, route, rpc, shareXConfig } from './_lib.js';

// Short links. middleware.js redirects /s/<code>.

export const GET = route(async request => {
    await requireAdmin(request);
    if (new URL(request.url).searchParams.has('sharex')) {
        return shareXConfig(request, {
            Name: 'exophs.dev links',
            DestinationType: 'URLShortener',
            RequestURL: `${origin(request)}/api/links`,
            Body: 'JSON',
            Data: '{"url":"{input}"}'
        });
    }
    const links = await rpc('upload_links');
    return Response.json({ links: links.map(l => ({ ...l, short: `${origin(request)}/s/${l.code}` })) });
});

// POST { url, code? }
export const POST = route(async request => {
    await requireUploader(request);
    const body = await readJson(request);
    const raw = String(body.url || '').trim();
    const custom = String(body.code || '').trim();

    const url = URL.canParse(raw) ? new URL(raw) : null;
    if (!url || !/^https?:$/.test(url.protocol) || url.href.length > 4000) {
        throw new HttpError(400, 'enter a full http:// or https:// link');
    }
    if (custom && !/^[\w-]{1,32}$/.test(custom)) {
        throw new HttpError(400, 'custom names can use letters, numbers, - and _ (up to 32)');
    }

    const code = custom || randomId(6);
    try {
        await db('/short_links', 'POST', { code, url: url.href });
    } catch (error) {
        if (error.code === '23505') throw new HttpError(409, `"${code}" is already taken`);
        throw error;
    }
    return Response.json({ url: `${origin(request)}/s/${code}` });
});

export const DELETE = route(async request => {
    await requireAdmin(request);
    const { code } = await readJson(request);
    if (!/^[\w-]{1,32}$/.test(code)) throw new HttpError(400, 'invalid code');
    await rpc('upload_forget', { hit_kind: 'link', ids: [code] });
    return Response.json({ success: true });
});
