// Optional Supabase Edge Function that lets ShareX send files over 4.5 MB.
// Deploy it as "upload" with "Verify JWT" turned off: the site checks the upload token.
// The file is the raw request body, so it can be passed on without being unpacked.
// Functions only get 2 seconds of CPU time, which parsing a big form would use up.
const SITE = 'https://www.exophs.dev';

Deno.serve(async request => {
    // /api/upload checks this before pointing ShareX here.
    if (request.method !== 'POST') return Response.json({ accepts: 'binary' });
    const authorization = request.headers.get('authorization');
    if (!authorization) return Response.json({ error: 'unauthorized' }, { status: 401 });

    const name = new URL(request.url).searchParams.get('name');
    if (!name || !request.body) return Response.json({ error: 'download the sharex config again from the uploads settings' }, { status: 400 });

    // The site checks the token, picks the name and returns a one-time upload URL.
    const signed = await fetch(`${SITE}/api/upload`, {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ name, type: request.headers.get('content-type') })
    });
    const target = await signed.json().catch(() => ({ error: `site error ${signed.status}` }));
    if (!signed.ok) return Response.json(target, { status: signed.status });

    const stored = await fetch(target.uploadUrl, {
        method: 'PUT',
        headers: { 'content-type': target.type, 'cache-control': 'max-age=0', 'x-upsert': 'false' },
        body: request.body,
        duplex: 'half'
    } as RequestInit);
    if (!stored.ok) {
        const { message } = await stored.json().catch(() => ({}));
        return Response.json({ error: message || `storage error ${stored.status}` }, { status: 502 });
    }
    return Response.json({ url: target.url });
});
