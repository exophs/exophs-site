// Optional Supabase Edge Function that lets ShareX send files over 4.5 MB.
// Deploy it as "upload" with "Verify JWT" turned off: the site checks the upload token.
const SITE = 'https://www.exophs.dev';

Deno.serve(async request => {
    if (request.method !== 'POST') return Response.json({ ok: true });
    const authorization = request.headers.get('authorization');
    if (!authorization) return Response.json({ error: 'unauthorized' }, { status: 401 });

    const file = (await request.formData().catch(() => null))?.get('file');
    if (!(file instanceof File)) return Response.json({ error: 'send the file as multipart field "file"' }, { status: 400 });

    // The site checks the token, picks the name and returns a one-time upload URL.
    const signed = await fetch(`${SITE}/api/upload`, {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ name: file.name, type: file.type })
    });
    const target = await signed.json().catch(() => ({ error: `site error ${signed.status}` }));
    if (!signed.ok) return Response.json(target, { status: signed.status });

    const stored = await fetch(target.uploadUrl, {
        method: 'PUT',
        headers: { 'content-type': target.type, 'cache-control': 'max-age=0', 'x-upsert': 'false' },
        body: file
    });
    if (!stored.ok) {
        const { message } = await stored.json().catch(() => ({}));
        return Response.json({ error: message || `storage error ${stored.status}` }, { status: 502 });
    }
    return Response.json({ url: target.url });
});
