// Hotel List Board API (Cloudflare Pages Functions). Bindings: DB (D1), IMAGES (R2).
// Cloudflare Access sits in front of the whole site; REQUIRE_ACCESS=1 makes the API refuse
// any request that did not come through Access.

const JSON_HEAD = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: JSON_HEAD });
const STATUS = ['booked', 'cfm', 'fully', 'cancel'];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MAX_IMAGE = 5 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const t = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const bump = (env) => env.DB.prepare("UPDATE meta SET v = v + 1 WHERE k = 'rev'");

function toClient(r, hist) {
    return {
        id: r.id, guest: r.guest, hotel: r.hotel, city: r.city, checkIn: r.check_in, checkOut: r.check_out,
        status: r.status, cfmNo: r.cfm_no, agent: r.agent, note: r.note, imageId: r.image_key,
        posted: r.posted_at ? { at: r.posted_at, sig: r.posted_sig || '' } : null,
        history: hist || [], review: r.review, chain: r.chain || '', createdAt: r.created_at, updatedAt: r.updated_at, version: r.version
    };
}

async function listBookings(env) {
    const rows = (await env.DB.prepare('SELECT * FROM bookings').all()).results || [];
    const hs = (await env.DB.prepare('SELECT booking_id, at, status FROM booking_history ORDER BY at, id').all()).results || [];
    const by = new Map();
    for (const h of hs) { if (!by.has(h.booking_id)) by.set(h.booking_id, []); by.get(h.booking_id).push({ t: h.at, s: h.status }); }
    return rows.map((r) => toClient(r, by.get(r.id)));
}

async function putBooking(env, id, body, email) {
    if (!body || typeof body !== 'object') return J({ error: 'Bad request' }, 400);
    const guest = t(body.guest, 120), hotel = t(body.hotel, 120);
    if (!guest || !hotel) return J({ error: 'Guest and hotel are required' }, 400);
    const status = STATUS.includes(body.status) ? body.status : 'booked';
    const checkIn = ISO.test(body.checkIn || '') ? body.checkIn : '';
    const checkOut = checkIn && ISO.test(body.checkOut || '') ? body.checkOut : '';
    const imageKey = body.imageId && ID.test(String(body.imageId)) ? String(body.imageId) : null;
    const posted = body.posted && typeof body.posted === 'object' && Number(body.posted.at) ? body.posted : null;
    const now = Date.now();
    const created = Number(body.createdAt) > 0 ? Number(body.createdAt) : now;
    const ver = Number(body.version) || 0;
    const f = [guest, hotel, t(body.city, 80), checkIn, checkOut, status, t(body.cfmNo, 60), t(body.agent, 80), t(body.note, 200),
        imageKey, posted ? Number(posted.at) : null, posted ? t(posted.sig, 2000) : null, t(body.review, 200),
        ID.test(String(body.chain || '')) ? String(body.chain) : ''];
    let newVer;
    if (ver === 0) {
        const r = await env.DB.prepare(
            'INSERT INTO bookings (guest, hotel, city, check_in, check_out, status, cfm_no, agent, note, image_key, posted_at, posted_sig, review, chain, id, created_by, updated_by, created_at, updated_at, version) ' +
            'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1) ON CONFLICT(id) DO NOTHING'
        ).bind(...f, id, email, email, created, now).run();
        if (!r.meta.changes) return J({ error: 'conflict' }, 409);
        newVer = 1;
    } else {
        const r = await env.DB.prepare(
            'UPDATE bookings SET guest=?, hotel=?, city=?, check_in=?, check_out=?, status=?, cfm_no=?, agent=?, note=?, image_key=?, posted_at=?, posted_sig=?, review=?, chain=?, ' +
            'updated_by=?, updated_at=?, version=version+1 WHERE id=? AND version=?'
        ).bind(...f, email, now, id, ver).run();
        if (!r.meta.changes) return J({ error: 'conflict' }, 409);
        newVer = ver + 1;
    }
    const hist = (Array.isArray(body.history) ? body.history : []).slice(-200)
        .map((h) => ({ at: Number(h && h.t) || 0, s: STATUS.includes(h && h.s) ? h.s : 'booked' }));
    await env.DB.batch([
        env.DB.prepare('DELETE FROM booking_history WHERE booking_id = ?').bind(id),
        ...hist.map((h) => env.DB.prepare('INSERT INTO booking_history (booking_id, at, status) VALUES (?,?,?)').bind(id, h.at, h.s)),
        bump(env)
    ]);
    return J({ ok: true, version: newVer });
}

async function deleteBooking(env, id) {
    const row = await env.DB.prepare('SELECT image_key FROM bookings WHERE id = ?').bind(id).first();
    await env.DB.batch([
        env.DB.prepare('DELETE FROM booking_history WHERE booking_id = ?').bind(id),
        env.DB.prepare('DELETE FROM bookings WHERE id = ?').bind(id),
        bump(env)
    ]);
    if (row && row.image_key) await env.IMAGES.delete('proofs/' + row.image_key);
    return J({ ok: true });
}

export async function onRequest({ request, env, params }) {
    const email = request.headers.get('Cf-Access-Authenticated-User-Email') || '';
    if (env.REQUIRE_ACCESS === '1' && !email) return J({ error: 'Not signed in' }, 401);
    const method = request.method;
    if (method !== 'GET' && method !== 'HEAD' && request.headers.get('Sec-Fetch-Site') === 'cross-site') return J({ error: 'Forbidden' }, 403);
    const p = Array.isArray(params.path) ? params.path : [params.path].filter(Boolean);
    const [area, id] = p;
    try {
        if (area === 'me' && method === 'GET') return J({ email });
        if (!env.DB) return J({ error: 'the D1 binding named DB is missing (Settings > Bindings), then deploy again' }, 500);
        if (!env.IMAGES && area === 'images') return J({ error: 'the R2 binding named IMAGES is missing (Settings > Bindings), then deploy again' }, 500);
        if (area === 'rev' && method === 'GET') { const r = await env.DB.prepare("SELECT v FROM meta WHERE k = 'rev'").first(); return J({ rev: r ? r.v : 0 }); }
        if (area === 'bookings' && !id && method === 'GET') return J(await listBookings(env));
        if (area === 'bookings' && id) {
            if (!ID.test(id)) return J({ error: 'Bad id' }, 400);
            if (method === 'PUT') { let b; try { b = await request.json(); } catch (e) { return J({ error: 'Bad JSON' }, 400); } return putBooking(env, id, b, email); }
            if (method === 'DELETE') return deleteBooking(env, id);
        }
        if (area === 'images' && id) {
            if (!ID.test(id)) return J({ error: 'Bad id' }, 400);
            const key = 'proofs/' + id;
            if (method === 'GET') {
                const o = await env.IMAGES.get(key); if (!o) return J({ error: 'Not found' }, 404);
                return new Response(o.body, { headers: { 'content-type': (o.httpMetadata && o.httpMetadata.contentType) || 'image/jpeg', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } });
            }
            if (method === 'PUT') {
                const type = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
                if (!IMAGE_TYPES.includes(type)) return J({ error: 'Only JPEG, PNG or WebP images' }, 415);
                const buf = await request.arrayBuffer();
                if (!buf.byteLength) return J({ error: 'Empty file' }, 400);
                if (buf.byteLength > MAX_IMAGE) return J({ error: 'Image is larger than 5 MB' }, 413);
                await env.IMAGES.put(key, buf, { httpMetadata: { contentType: type } });
                return J({ ok: true });
            }
            if (method === 'DELETE') { await env.IMAGES.delete(key); return J({ ok: true }); }
        }
        return J({ error: 'Not found' }, 404);
    } catch (e) {
        const m = String((e && e.message) || '');
        return J({ error: /no such table/i.test(m) ? 'the database tables are missing: run schema.sql in the D1 console' : 'Server error' }, 500);
    }
}
