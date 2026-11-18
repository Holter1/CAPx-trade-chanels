import { createClient } from '@supabase/supabase-js';

const enc = new TextEncoder();

async function hmac(key, data) {
  const k = await crypto.subtle.importKey(
    'raw', typeof key === 'string' ? enc.encode(key) : key,
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}
const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');

async function checkAuth(initData, token) {
  const p = new URLSearchParams(initData || '');
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const str = [...p.entries()].map(([k, v]) => k + '=' + v).sort().join('\n');
  const secret = await hmac('WebAppData', token);
  const h = hex(await hmac(secret, str));
  if (h !== hash) return null;
  if (Date.now() / 1000 - Number(p.get('auth_date')) > 86400) return null;
  try { return JSON.parse(p.get('user')); } catch { return null; }
}

async function state(sb, uid) {
  const [ch, bal] = await Promise.all([
    sb.from('channels').select('id,title,category,last_price,total_shares').eq('status', 'active').order('title'),
    sb.from('balances').select('asset,amount').eq('user_id', uid),
  ]);
  const usd = Number((bal.data || []).find(b => b.asset === 'DEMO_USD')?.amount || 0);
  const hold = {};
  (bal.data || []).forEach(b => {
    if (b.asset !== 'DEMO_USD' && Number(b.amount) > 0) hold[b.asset] = Number(b.amount);
  });
  return { usd, hold, channels: ch.data || [] };
}

const json = (o, s = 200) => new Response(JSON.stringify(o), {
  status: s, headers: { 'Content-Type': 'application/json' }
});

async function handle(request, env) {
  try {
    const sb = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_KEY);
    const b = await request.json();
    const user = await checkAuth(b.initData, env.BOT_TOKEN);
    if (!user) return json({ error: 'Откройте приложение из Telegram' }, 401);

    const r = await sb.rpc('register_user', { p_tg_id: user.id, p_username: user.username || null });
    if (r.error) return json({ error: r.error.message }, 500);
    const uid = r.data;

    if (b.action === 'trade') {
      const qty = Number(b.qty);
      if (!(qty > 0) || !['buy', 'sell'].includes(b.side) || !/^[0-9a-f-]{36}$/.test(b.channel))
        return json({ error: 'Неверные данные' }, 400);
      const t = await sb.rpc('trade_market', {
        p_idem: crypto.randomUUID(), p_user: uid, p_channel: b.channel, p_side: b.side, p_qty: qty,
      });
      if (t.error) {
        const map = {
          'insufficient funds': 'Недостаточно средств',
          'insufficient shares': 'Недостаточно долей',
          'not enough shares available': 'Нет столько долей в наличии',
        };
        return json({ error: map[t.error.message] || t.error.message }, 400);
      }
    }
    const s = await state(sb, uid);
    s.name = user.first_name || user.username || 'Пользователь';
    return json(s);
  } catch (e) {
    return json({ error: 'Ошибка сервера' }, 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/app' && request.method === 'POST') return handle(request, env);
    return env.ASSETS.fetch(request);
  },
};
