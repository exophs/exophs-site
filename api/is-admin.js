export default async function handler(req, res) {
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!token) return res.status(401).json({ admin: false });

    const r = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
        headers: { apikey: process.env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` }
    });
    if (!r.ok) return res.status(401).json({ admin: false });

    const user = await r.json();
    res.json({ admin: user.email === process.env.ADMIN_EMAIL });
}
