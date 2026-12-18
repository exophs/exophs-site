import { removeExpired } from './_files.js';
import { route } from './_lib.js';

// Run daily by the cron in vercel.json. It needs no login: all it can do is
// delete files that have already expired.
export const GET = route(async () => Response.json({ deleted: await removeExpired() }));
