// StahLB API (Cloudflare Pages Functions). Bindings: DB (D1), IMAGES (R2).
// Own login: users + sessions live in D1. Secret SETUP_KEY is needed once, to create the first admin.
// Optional variable PBKDF2_ITER (default 40000, max 100000): password hashing cost. Raise it on a paid plan.

const JSON_HEAD = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: JSON_HEAD });
const STATUS = ['booked', 'cfm', 'fully', 'cancel'];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MAX_IMAGE = 5 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const t = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const iterOf = (env) => Math.min(100000, Math.max(10000, Number(env.PBKDF2_ITER) || 40000));
async function pbkdf2(password, saltBytes, iter) {
    const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    return b64u(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: iter }, key, 256));
}
const sha256 = async (s) => b64u(await crypto.subtle.digest('SHA-256', enc.encode(s)));
function same(a, b) { a = String(a); b = String(b); if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const USER = /^[a-z0-9._-]{3,32}$/;
const SESSION_MS = 30 * 24 * 3600 * 1000, LOCK_MS = 10 * 60 * 1000, MAX_FAILS = 5;
const cookieOf = (req, name) => { const m = (req.headers.get('cookie') || '').split(/;\s*/).find((x) => x.startsWith(name + '=')); return m ? m.slice(name.length + 1) : ''; };
function goodPass(p) {
    if (typeof p !== 'string' || p.length > 200) return false;
    if (/^\d+$/.test(p)) {   // a PIN: 6-12 digits, not all the same digit and not a straight run
        if (p.length < 6 || p.length > 12) return false;
        if (/^(\d)\1+$/.test(p)) return false;
        if ('0123456789012345'.includes(p) || '9876543210987654'.includes(p)) return false;
        return true;
    }
    return p.length >= 10;
}
const PASS_RULE = 'Use a PIN of 6-12 digits (not 123456 or 111111) or a password of 10+ characters';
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

async function hashPassword(env, password) {
    const salt = rand(16), iter = iterOf(env);
    return { salt: b64u(salt), hash: await pbkdf2(password, salt, iter), iter };
}
async function newSession(env, request, username) {
    const token = b64u(rand(32)), now = Date.now();
    await env.DB.batch([
        env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
        env.DB.prepare('INSERT INTO sessions (token_hash, username, created_at, expires_at) VALUES (?,?,?,?)').bind(await sha256(token), username, now, now + SESSION_MS)
    ]);
    const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
    return 'lb_session=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + Math.floor(SESSION_MS / 1000) + secure;
}
const pub = (u) => ({ username: u.username, name: u.name, role: u.role });
async function sessionOf(env, request) {
    const tok = cookieOf(request, 'lb_session'); if (!tok) return null;
    const row = await env.DB.prepare('SELECT s.token_hash, s.expires_at, u.username, u.name, u.role, u.active FROM sessions s JOIN users u ON u.username = s.username WHERE s.token_hash = ?').bind(await sha256(tok)).first();
    if (!row || row.expires_at < Date.now() || !row.active) return null;
    return { user: pub(row), tokenHash: row.token_hash };
}
async function login(env, request, body) {
    const username = String(body.username || '').trim().toLowerCase(), password = String(body.password || '');
    const u = USER.test(username) ? await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(username).first() : null;
    const now = Date.now();
    if (u && u.locked_until > now) return J({ error: 'Too many wrong passwords. Try again in ' + Math.ceil((u.locked_until - now) / 60000) + ' minutes.' }, 429);
    const h = await pbkdf2(password.slice(0, 200), u ? unb64u(u.salt) : enc.encode('no-such-user-salt'), u ? u.iter : iterOf(env));
    if (!u || !u.active || !same(h, u.hash)) {
        if (u) { const f = u.fails + 1; await env.DB.prepare('UPDATE users SET fails = ?, locked_until = ? WHERE username = ?').bind(f >= MAX_FAILS ? 0 : f, f >= MAX_FAILS ? now + LOCK_MS : 0, username).run(); }
        return J({ error: 'Wrong username or password' }, 401);
    }
    await env.DB.prepare('UPDATE users SET fails = 0, locked_until = 0 WHERE username = ?').bind(username).run();
    const res = J({ ok: true, user: pub(u) });
    res.headers.append('set-cookie', await newSession(env, request, username));
    return res;
}
async function setup(env, request, body) {
    if (!env.SETUP_KEY) return J({ error: 'The secret variable SETUP_KEY is not set in Cloudflare (Settings > Variables and secrets)' }, 500);
    const n = (await env.DB.prepare('SELECT COUNT(*) AS c FROM users').first()).c;
    if (n > 0) return J({ error: 'Setup is already done' }, 403);
    if (!same(String(body.key || ''), env.SETUP_KEY)) return J({ error: 'Wrong setup key' }, 403);
    const username = String(body.username || '').trim().toLowerCase(), name = t(body.name, 60) || username;
    if (!USER.test(username)) return J({ error: 'Username: 3-32 characters, letters, digits, . _ -' }, 400);
    if (!goodPass(body.password)) return J({ error: PASS_RULE }, 400);
    const p = await hashPassword(env, body.password);
    await env.DB.prepare("INSERT INTO users (username, name, role, salt, hash, iter, active, fails, locked_until, created_at) VALUES (?,?,'admin',?,?,?,1,0,0,?)").bind(username, name, p.salt, p.hash, p.iter, Date.now()).run();
    const res = J({ ok: true, user: { username, name, role: 'admin' } });
    res.headers.append('set-cookie', await newSession(env, request, username));
    return res;
}
async function otherAdmins(env, username) {
    return (await env.DB.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND active = 1 AND username != ?").bind(username).first()).c;
}
async function usersApi(env, me, method, id, body) {
    if (me.role !== 'admin') return J({ error: 'Admins only' }, 403);
    if (method === 'GET' && !id) {
        const rows = (await env.DB.prepare('SELECT username, name, role, active, created_at FROM users ORDER BY created_at').all()).results || [];
        return J(rows.map((u) => ({ username: u.username, name: u.name, role: u.role, active: !!u.active, createdAt: u.created_at })));
    }
    if (method === 'POST' && !id) {
        const username = String(body.username || '').trim().toLowerCase(), name = t(body.name, 60) || username, role = body.role === 'admin' ? 'admin' : 'user';
        if (!USER.test(username)) return J({ error: 'Username: 3-32 characters, letters, digits, . _ -' }, 400);
        if (!goodPass(body.password)) return J({ error: PASS_RULE }, 400);
        const p = await hashPassword(env, body.password);
        const r = await env.DB.prepare('INSERT INTO users (username, name, role, salt, hash, iter, active, fails, locked_until, created_at) VALUES (?,?,?,?,?,?,1,0,0,?) ON CONFLICT(username) DO NOTHING').bind(username, name, role, p.salt, p.hash, p.iter, Date.now()).run();
        return r.meta.changes ? J({ ok: true }) : J({ error: 'That username already exists' }, 409);
    }
    if (!id || !USER.test(id)) return J({ error: 'Bad username' }, 400);
    const u = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(id).first();
    if (!u) return J({ error: 'No such user' }, 404);
    if (method === 'DELETE') {
        if (id === me.username) return J({ error: 'You cannot delete your own account' }, 400);
        if (u.role === 'admin' && u.active && !(await otherAdmins(env, id))) return J({ error: 'This is the last admin' }, 400);
        await env.DB.batch([env.DB.prepare('DELETE FROM sessions WHERE username = ?').bind(id), env.DB.prepare('DELETE FROM users WHERE username = ?').bind(id)]);
        return J({ ok: true });
    }
    if (method === 'PUT') {
        const role = body.role === 'admin' || body.role === 'user' ? body.role : u.role;
        const active = typeof body.active === 'boolean' ? (body.active ? 1 : 0) : u.active;
        if (id === me.username && (!active || role !== 'admin')) return J({ error: 'You cannot disable or demote your own account' }, 400);
        if (u.role === 'admin' && u.active && (role !== 'admin' || !active) && !(await otherAdmins(env, id))) return J({ error: 'This is the last admin' }, 400);
        const name = body.name !== undefined ? (t(body.name, 60) || u.name) : u.name;
        const st = [env.DB.prepare('UPDATE users SET name = ?, role = ?, active = ?, fails = 0, locked_until = 0 WHERE username = ?').bind(name, role, active, id)];
        if (body.password !== undefined) {
            if (!goodPass(body.password)) return J({ error: PASS_RULE }, 400);
            const p = await hashPassword(env, body.password);
            st.push(env.DB.prepare('UPDATE users SET salt = ?, hash = ?, iter = ? WHERE username = ?').bind(p.salt, p.hash, p.iter, id));
        }
        if (!active || body.password !== undefined) st.push(env.DB.prepare('DELETE FROM sessions WHERE username = ?').bind(id));
        await env.DB.batch(st);
        return J({ ok: true });
    }
    return J({ error: 'Not found' }, 404);
}
async function changePassword(env, me, tokenHash, body) {
    const u = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(me.username).first();
    const h = await pbkdf2(String(body.current || '').slice(0, 200), unb64u(u.salt), u.iter);
    if (!same(h, u.hash)) return J({ error: 'Current password is wrong' }, 403);
    if (!goodPass(body.next)) return J({ error: PASS_RULE }, 400);
    const p = await hashPassword(env, body.next);
    await env.DB.batch([
        env.DB.prepare('UPDATE users SET salt = ?, hash = ?, iter = ? WHERE username = ?').bind(p.salt, p.hash, p.iter, me.username),
        env.DB.prepare('DELETE FROM sessions WHERE username = ? AND token_hash != ?').bind(me.username, tokenHash)
    ]);
    return J({ ok: true });
}

export async function onRequest({ request, env, params }) {
    const method = request.method;
    if (method !== 'GET' && method !== 'HEAD' && request.headers.get('Sec-Fetch-Site') === 'cross-site') return J({ error: 'Forbidden' }, 403);
    const p = Array.isArray(params.path) ? params.path : [params.path].filter(Boolean);
    const [area, id] = p;
    try {
        if (!env.DB) return J({ error: 'the D1 binding named DB is missing (Settings > Bindings), then deploy again' }, 500);
        if (area === 'login' && method === 'POST') { let b; try { b = await request.json(); } catch (e) { return J({ error: 'Bad JSON' }, 400); } return login(env, request, b); }
        if (area === 'setup' && method === 'POST') { let b; try { b = await request.json(); } catch (e) { return J({ error: 'Bad JSON' }, 400); } return setup(env, request, b); }
        const sess = await sessionOf(env, request);
        if (area === 'logout' && method === 'POST') {
            if (sess) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(sess.tokenHash).run();
            const res = J({ ok: true }); res.headers.append('set-cookie', 'lb_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'); return res;
        }
        if (!sess) {
            const n = (await env.DB.prepare('SELECT COUNT(*) AS c FROM users').first()).c;
            return J({ error: 'Not signed in', needsSetup: n === 0 }, 401);
        }
        const email = sess.user.username;
        if (area === 'me' && method === 'GET') return J({ user: sess.user });
        if (area === 'password' && method === 'POST') { let b; try { b = await request.json(); } catch (e) { return J({ error: 'Bad JSON' }, 400); } return changePassword(env, sess.user, sess.tokenHash, b); }
        if (area === 'users') { let b = {}; if (method === 'POST' || method === 'PUT') { try { b = await request.json(); } catch (e) { return J({ error: 'Bad JSON' }, 400); } } return usersApi(env, sess.user, method, id, b); }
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
