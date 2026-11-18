const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

function checkAuth(initData) {
  const p = new URLSearchParams(initData || '');
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const str = [...p.entries()].map(([k, v]) => k + '=' + v).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(process.env.BOT_TOKEN).digest();
  const h = crypto.createHmac('sha256', secret).update(str).digest('hex');
  if (h !== hash) return null;
  if (Date.now() / 1000 - Number(p.get('auth_date')) > 86400) return null;
  try { return JSON.parse(p.get('user')); } catch { return null; }
}

async function state(uid) {
  const [ch, bal] = await Promise.all([
    sb.from('channels').select('id,title,category,last_price,total_shares').eq('status', 'active').order('title'),
    sb.from('balances').select('asset,amount').eq('user_id', uid),
  ]);
  const usd = Number((bal.data || []).find(b => b.asset === 'DEMO_USD')?.amount || 0);
  const hold = {};
  (bal.data || []).forEach(b => { if (b.asset !== 'DEMO_USD' && Number(b.amount) > 0) hold[b.asset] = Number(b.amount); });
  return { usd, hold, channels: ch.data || [] };
}

module.exports = async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
    const b = req.body || {};
    const user = checkAuth(b.initData);
    if (!user) return res.status(401).json({ error: 'Откройте приложение из Telegram' });
    const r = await sb.rpc('register_user', { p_tg_id: user.id, p_username: user.username || null });
    if (r.error) return res.status(500).json({ error: r.error.message });
    const uid = r.data;

    if (b.action === 'trade') {
      const qty = Number(b.qty);
      if (!(qty > 0) || !['buy', 'sell'].includes(b.side) || !/^[0-9a-f-]{36}$/.test(b.channel))
        return res.status(400).json({ error: 'Неверные данные' });
      const t = await sb.rpc('trade_market', {
        p_idem: crypto.randomUUID(), p_user: uid, p_channel: b.channel, p_side: b.side, p_qty: qty,
      });
      if (t.error) {
        const m = t.error.message;
        const map = { 'insufficient funds': 'Недостаточно средств', 'insufficient shares': 'Недостаточно долей', 'not enough shares available': 'Нет столько долей в наличии' };
        return res.status(400).json({ error: map[m] || m });
      }
    }
    const s = await state(uid);
    s.name = user.first_name || user.username || 'Пользователь';
    return res.status(200).json(s);
  } catch (e) {
    return res.status(500).json({ error: 'Ошибка сервера' });
  }
};
