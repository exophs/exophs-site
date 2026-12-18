import { requireAdmin, route, rpc } from './_lib.js';

export const GET = route(async request => {
    await requireAdmin(request);
    const days = Number(new URL(request.url).searchParams.get('days'));
    return Response.json(await rpc('upload_stats', { days: [7, 30, 90].includes(days) ? days : 30 }));
});
