const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const { Pool } = require('pg');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

const app = express();
const sessionSecret = process.env.SESSION_SECRET || crypto.createHash('sha256').update(String(process.env.ADMIN_PASSWORD || '') + '|' + String(process.env.DATABASE_URL || '')).digest('hex');
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '3mb' }));
app.use(express.urlencoded({ extended: false }));
app.use(express.static(path.join(__dirname, 'public')));
// Private administration entry; never linked from the public storefront.
app.get('/mk-admin-7f3c9', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : undefined,
  max: 8,
  idleTimeoutMillis: 30000
});

app.use(session({
  store: new PgSession({ pool, tableName: 'user_sessions', createTableIfMissing: true }),
  name: 'kh.sid',
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', maxAge: 8 * 60 * 60 * 1000 }
}));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1.5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^image\/(jpeg|png|webp)$/.test(file.mimetype))
});
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: true, legacyHeaders: false });
const orderLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 12, standardHeaders: true, legacyHeaders: false });

const categories = [
  ['dairy', 'ألبان وأجبان'], ['bakery', 'مخبوزات'], ['produce', 'خضروات وفواكه'],
  ['cleaning', 'منظفات'], ['drinks', 'عصائر ومشروبات'], ['grocery', 'مواد غذائية']
];

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS categories (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS products (
      id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '',
      category_id TEXT REFERENCES categories(id), sale_type TEXT NOT NULL CHECK (sale_type IN ('unit','weight')),
      price NUMERIC(12,2) NOT NULL CHECK (price >= 0), image_data TEXT DEFAULT '',
      active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS orders (
      id BIGSERIAL PRIMARY KEY, order_code TEXT UNIQUE NOT NULL, customer_name TEXT NOT NULL,
      phone TEXT NOT NULL, address TEXT NOT NULL, notes TEXT DEFAULT '',
      total NUMERIC(12,2) NOT NULL, status TEXT NOT NULL DEFAULT 'new',
      items JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS admin_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS admin_otps (
      phone TEXT PRIMARY KEY, otp_hash TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  const existingAdminPassword = await pool.query("SELECT value FROM admin_settings WHERE key='password_hash'");
  if (!existingAdminPassword.rowCount) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = await scrypt(String(process.env.ADMIN_PHONE || '01115248771'), salt, 64);
    await pool.query("INSERT INTO admin_settings(key,value) VALUES('password_hash',$1) ON CONFLICT(key) DO NOTHING", [salt + ':' + hash.toString('hex')]);
  }
  for (const [id, name] of categories) {
    await pool.query('INSERT INTO categories(id,name) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name', [id, name]);
  }
}

function adminOnly(req, res, next) {
  if (!req.session || req.session.admin !== true) return res.status(401).json({ error: 'يلزم تسجيل دخول الإدارة' });
  next();
}
function sameOrigin(req, res, next) {
  const origin = req.get('origin');
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'طلب غير مسموح' });
    } catch { return res.status(403).json({ error: 'طلب غير مسموح' }); }
  }
  next();
}
function safeEqual(a, b) {
  const aa = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function makeOrderCode(id) { return 'KH-' + String(1000 + Number(id)); }
async function getAdminPasswordHash() {
  const r = await pool.query("SELECT value FROM admin_settings WHERE key='password_hash'");
  return r.rows[0] && r.rows[0].value;
}
async function verifyAdminPassword(password) {
  const stored = await getAdminPasswordHash();
  if (!stored) return false;
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const actual = await scrypt(String(password || ''), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
}
async function saveAdminPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await scrypt(String(password), salt, 64);
  await pool.query("INSERT INTO admin_settings(key,value) VALUES('password_hash',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [salt + ':' + hash.toString('hex')]);
}

app.get('/health', async (_req, res) => {
  try { await pool.query('SELECT 1'); res.json({ ok: true, service: 'khaled-hassan-store' }); }
  catch { res.status(503).json({ ok: false }); }
});

app.get('/api/store', async (_req, res) => {
  try {
    const [cats, products] = await Promise.all([
      pool.query('SELECT id,name FROM categories ORDER BY name'),
      pool.query('SELECT id,name,description,category_id,sale_type,price,image_data FROM products WHERE active=TRUE ORDER BY id DESC')
    ]);
    res.json({ categories: cats.rows, products: products.rows });
  } catch { res.status(500).json({ error: 'تعذر تحميل المنتجات' }); }
});

app.post('/api/orders', orderLimiter, async (req, res) => {
  const { customerName, phone, address, notes = '', items } = req.body || {};
  if (!customerName || !phone || !address || !Array.isArray(items) || !items.length || items.length > 40) {
    return res.status(400).json({ error: 'راجع بيانات الطلب' });
  }
  try {
    const ids = [...new Set(items.map(x => Number(x.productId)).filter(Number.isInteger))];
    if (!ids.length) return res.status(400).json({ error: 'السلة فارغة' });
    const result = await pool.query('SELECT id,name,sale_type,price FROM products WHERE active=TRUE AND id = ANY($1::bigint[])', [ids]);
    const byId = new Map(result.rows.map(p => [String(p.id), p]));
    const calculated = [];
    let total = 0;
    for (const line of items) {
      const p = byId.get(String(Number(line.productId)));
      if (!p) return res.status(400).json({ error: 'أحد المنتجات لم يعد متاحاً' });
      let quantity, grams = null, lineTotal;
      if (p.sale_type === 'weight') {
        if (line.amountEGP != null && Number(line.amountEGP) > 0) {
          lineTotal = Math.round(Number(line.amountEGP) * 100) / 100;
          grams = Math.round((lineTotal / Number(p.price)) * 1000);
        } else {
          grams = Math.round(Number(line.grams));
          if (!Number.isFinite(grams) || grams <= 0 || grams > 50000) return res.status(400).json({ error: 'وزن غير صحيح' });
          lineTotal = Math.round((grams / 1000) * Number(p.price) * 100) / 100;
        }
        quantity = grams / 1000;
      } else {
        quantity = Math.floor(Number(line.quantity));
        if (!Number.isFinite(quantity) || quantity < 1 || quantity > 100) return res.status(400).json({ error: 'كمية غير صحيحة' });
        lineTotal = Math.round(quantity * Number(p.price) * 100) / 100;
      }
      total += lineTotal;
      calculated.push({ productId: Number(p.id), name: p.name, saleType: p.sale_type, quantity, grams, unitPrice: Number(p.price), lineTotal });
    }
    total = Math.round(total * 100) / 100;
    const inserted = await pool.query(
      'INSERT INTO orders(order_code,customer_name,phone,address,notes,total,items) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING id',
      ['pending-' + crypto.randomUUID(), String(customerName).slice(0,100), String(phone).slice(0,30), String(address).slice(0,500), String(notes).slice(0,500), total, JSON.stringify(calculated)]
    );
    const id = inserted.rows[0].id;
    const orderCode = makeOrderCode(id);
    await pool.query('UPDATE orders SET order_code=$1 WHERE id=$2', [orderCode, id]);
    res.status(201).json({ ok: true, orderCode, total });
  } catch (e) { console.error('order error', e.message); res.status(500).json({ error: 'تعذر حفظ الطلب' }); }
});

const otpLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 3, standardHeaders: true, legacyHeaders: false });
function normalizeEgyptPhone(value) {
  let n = String(value || '').replace(/[\s()-]/g, '');
  if (n.startsWith('+')) n = n.slice(1);
  if (n.startsWith('0')) n = '2' + n;
  if (/^1[0125]\d{8}$/.test(n)) n = '20' + n;
  return n;
}
function adminPhone() { return normalizeEgyptPhone(process.env.ADMIN_PHONE || '01115248771'); }
function hashOtp(phone, otp) {
  return crypto.createHmac('sha256', sessionSecret).update(phone + ':' + otp).digest('hex');
}

app.post('/api/auth/request-otp', otpLimiter, sameOrigin, async (req, res) => {
  const phone = normalizeEgyptPhone(req.body && req.body.phone);
  if (!phone || phone !== adminPhone()) return res.status(403).json({ error: 'رقم الهاتف غير مصرح له' });
  const { SMS_MISR_USERNAME, SMS_MISR_PASSWORD, SMS_MISR_SENDER, SMS_MISR_TEMPLATE } = process.env;
  if (!SMS_MISR_USERNAME || !SMS_MISR_PASSWORD || !SMS_MISR_SENDER || !SMS_MISR_TEMPLATE) {
    return res.status(503).json({ error: 'خدمة الرسائل لم تُربط بعد. أضف بيانات SMS Misr في إعدادات السيرفر.' });
  }
  try {
    const otp = String(crypto.randomInt(100000, 1000000));
    const form = new URLSearchParams({
      environment: process.env.SMS_MISR_ENV === '1' ? '1' : '2',
      username: SMS_MISR_USERNAME,
      password: SMS_MISR_PASSWORD,
      sender: SMS_MISR_SENDER,
      mobile: phone,
      template: SMS_MISR_TEMPLATE,
      otp
    });
    const response = await fetch('https://smsmisr.com/api/OTP/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: AbortSignal.timeout(15000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || String(result.code || '') !== '1901') {
      console.error('SMS Misr OTP rejected:', response.status, result.code || 'no-code');
      return res.status(502).json({ error: 'مزود الرسائل لم يقبل إرسال الرمز. راجع اعتماد القالب ورصيد الحساب.' });
    }
    await pool.query(
      `INSERT INTO admin_otps(phone,otp_hash,expires_at,attempts,sent_at)
       VALUES($1,$2,NOW()+INTERVAL '5 minutes',0,NOW())
       ON CONFLICT(phone) DO UPDATE SET otp_hash=EXCLUDED.otp_hash,expires_at=EXCLUDED.expires_at,attempts=0,sent_at=NOW()`,
      [phone, hashOtp(phone, otp)]
    );
    res.json({ ok: true, message: 'تم إرسال رمز التحقق إلى هاتف الإدارة.' });
  } catch (e) {
    console.error('OTP send error:', e.message);
    res.status(502).json({ error: 'تعذر الاتصال بخدمة الرسائل حالياً.' });
  }
});

app.post('/api/admin/login', loginLimiter, sameOrigin, async (req, res) => {
  const username = String(req.body && req.body.username || '').trim();
  const password = String(req.body && req.body.password || '');
  if (!safeEqual(username, 'محمد خالد')) return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
  if (!(await verifyAdminPassword(password))) return res.status(401).json({ error: 'رقم الهاتف أو كلمة المرور غير صحيحة' });
  try {
    await new Promise((resolve, reject) => req.session.regenerate(err => err ? reject(err) : resolve()));
    req.session.admin = true;
    res.json({ ok: true });
  } catch (e) {
    console.error('Admin login error:', e.message);
    res.status(500).json({ error: 'تعذر إتمام تسجيل الدخول' });
  }
});
app.get('/api/admin/me', (req, res) => res.json({ authenticated: !!(req.session && req.session.admin) }));
app.post('/api/admin/change-password', adminOnly, loginLimiter, sameOrigin, async (req, res) => {
  const currentPassword = String(req.body && req.body.currentPassword || '');
  const newPassword = String(req.body && req.body.newPassword || '');
  if (!(await verifyAdminPassword(currentPassword))) return res.status(401).json({ error: 'كلمة المرور الحالية غير صحيحة' });
  if (newPassword.length < 8 || newPassword.length > 128) return res.status(400).json({ error: 'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل' });
  if (newPassword === String(process.env.ADMIN_PHONE || '01115248771')) return res.status(400).json({ error: 'اختار كلمة مرور مختلفة عن رقم الهاتف' });
  await saveAdminPassword(newPassword);
  res.json({ ok: true, message: 'تم تغيير كلمة المرور بنجاح' });
});
app.post('/api/admin/logout', sameOrigin, (req, res) => req.session.destroy(() => res.json({ ok: true })));

app.get('/api/admin/products', adminOnly, async (_req, res) => {
  const r = await pool.query('SELECT * FROM products ORDER BY id DESC');
  res.json(r.rows);
});
app.post('/api/admin/products', adminOnly, sameOrigin, async (req, res) => {
  const { name, description = '', categoryId, saleType, price, imageData = '' } = req.body || {};
  if (!name || !categoryId || !['unit','weight'].includes(saleType) || !Number.isFinite(Number(price)) || Number(price) < 0) return res.status(400).json({ error: 'بيانات المنتج غير مكتملة' });
  if (imageData && (!/^data:image\/(jpeg|png|webp);base64,/.test(imageData) || imageData.length > 2100000)) return res.status(400).json({ error: 'الصورة غير صالحة أو أكبر من المسموح' });
  const r = await pool.query('INSERT INTO products(name,description,category_id,sale_type,price,image_data) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',
    [String(name).slice(0,120), String(description).slice(0,500), categoryId, saleType, Number(price), imageData]);
  res.status(201).json(r.rows[0]);
});
app.patch('/api/admin/products/:id', adminOnly, sameOrigin, async (req, res) => {
  const { name, description = '', categoryId, saleType, price, imageData } = req.body || {};
  if (!name || !categoryId || !['unit','weight'].includes(saleType) || !Number.isFinite(Number(price)) || Number(price) < 0) return res.status(400).json({ error: 'بيانات المنتج غير صحيحة' });
  const r = await pool.query('UPDATE products SET name=$1,description=$2,category_id=$3,sale_type=$4,price=$5,image_data=COALESCE($6,image_data) WHERE id=$7 RETURNING *',
    [String(name).slice(0,120), String(description).slice(0,500), categoryId, saleType, Number(price), imageData || null, req.params.id]);
  if (!r.rowCount) return res.status(404).json({ error: 'المنتج غير موجود' });
  res.json(r.rows[0]);
});
app.delete('/api/admin/products/:id', adminOnly, sameOrigin, async (req, res) => {
  await pool.query('DELETE FROM products WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});
app.get('/api/admin/orders', adminOnly, async (_req, res) => {
  const r = await pool.query('SELECT id,order_code,customer_name,phone,address,notes,total,status,items,created_at FROM orders ORDER BY created_at DESC LIMIT 200');
  res.json(r.rows);
});
app.patch('/api/admin/orders/:id/status', adminOnly, sameOrigin, async (req, res) => {
  const allowed = ['new','preparing','out_for_delivery','delivered','cancelled'];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ error: 'حالة غير صحيحة' });
  const r = await pool.query('UPDATE orders SET status=$1 WHERE id=$2 RETURNING id,order_code,status', [req.body.status, req.params.id]);
  if (!r.rowCount) return res.status(404).json({ error: 'الطلب غير موجود' });
  res.json(r.rows[0]);
});
app.get('/api/admin/stats', adminOnly, async (_req, res) => {
  const r = await pool.query(`SELECT (SELECT COUNT(*) FROM orders) AS orders,
    (SELECT COUNT(*) FROM products WHERE active=TRUE) AS products,
    (SELECT COUNT(*) FROM orders WHERE status='new') AS new_orders,
    (SELECT COALESCE(SUM(total),0) FROM orders WHERE status <> 'cancelled') AS revenue`);
  res.json(r.rows[0]);
});

const port = Number(process.env.PORT || 3000);
initDb().then(() => app.listen(port, '0.0.0.0', () => console.log('Khaled Hassan store listening on ' + port)))
  .catch(err => { console.error('Database initialization failed:', err.message); process.exit(1); });
