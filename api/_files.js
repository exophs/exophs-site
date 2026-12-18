import { db, rpc, storage } from './_lib.js';

// Public files are served straight from storage by vercel.json. Private ones
// (password or open limit) can only be reached through middleware.js.
export const PUBLIC = 'site-uploads';
export const PRIVATE = 'site-uploads-private';

// Creates the buckets the first time, so there is nothing to set up in Supabase.
let ready = false;
export async function ensureBuckets() {
    if (ready) return;
    const existing = (await storage('/bucket')).map(b => b.id);
    for (const id of [PUBLIC, PRIVATE]) {
        if (!existing.includes(id)) await storage('/bucket', 'POST', { id, name: id, public: id === PUBLIC });
    }
    ready = true;
}

export async function findFile(name) {
    const [file] = await db(`/upload_files?name=eq.${encodeURIComponent(name)}&select=name,type,private`);
    return file;
}

export function moveFile(from, sourceKey, to, destinationKey) {
    return storage('/object/move', 'POST', { bucketId: from, sourceKey, destinationBucket: to, destinationKey });
}

// View counts are kept, so the totals don't drop.
export async function removeFiles(names) {
    await ensureBuckets();
    for (const bucket of [PUBLIC, PRIVATE]) await storage(`/object/${bucket}`, 'DELETE', { prefixes: names });
    await rpc('upload_forget', { hit_kind: 'file', ids: names });
}

export async function removeExpired() {
    const names = await rpc('upload_expired');
    if (names.length) await removeFiles(names);
    return names.length;
}
