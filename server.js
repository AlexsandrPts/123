const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;

// АВТООПРЕДЕЛЕНИЕ: Если мы на Railway, используем папку /data. Если локально - папку проекта.
const IS_RAILWAY = !!process.env.RAILWAY_ENVIRONMENT;
const DATA_DIR = IS_RAILWAY ? '/data' : path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'database.json');
const UPLOAD_DIR = IS_RAILWAY ? '/data/uploads/toys' : path.join(ROOT, 'public', 'uploads', 'toys');
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;
const PHOTO_MAX_BYTES = 8 * 1024 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

function hashPin(pin, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return { salt, hash };
}
function verifyPin(pin, stored) {
  if (!stored || !stored.salt || !stored.hash) return false;
  const candidate = crypto.scryptSync(String(pin), stored.salt, 64);
  const original = Buffer.from(stored.hash, 'hex');
  return candidate.length === original.length && crypto.timingSafeEqual(candidate, original);
}
function defaultDb() {
  return {
    users: [
      { id: 'admin', name: 'Администратор', role: 'admin', pin: hashPin('2468') },
      { id: 'worker', name: 'Работник', role: 'worker', pin: hashPin('1357') }
    ],
    products: [],
    entries: []
  };
}

function migrateProducts(db) {
  let changed = false;
  for (const p of db.products) {
    if (p.photo === undefined) { p.photo = null; changed = true; }
    if (p.packaging === undefined) { p.packaging = ''; changed = true; }
    if (p.fastening === undefined) { p.fastening = ''; changed = true; }
  }
  return changed;
}

function loadDb() {
  if (!fs.existsSync(DB_FILE)) {
    const initial = defaultDb();
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
  let db;
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (e) {
    console.error('Не удалось прочитать database.json:', e.message);
    process.exit(1);
  }
  db.users ||= []; db.products ||= []; db.entries ||= [];
  const needsMigration = migrateProducts(db);
  if (needsMigration) {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const backupFile = path.join(DATA_DIR, `database.backup-${stamp}.json`);
      fs.copyFileSync(DB_FILE, backupFile);
      console.log('Создана резервная копия базы: ' + backupFile);
    } catch (e) {
      console.error('Не удалось создать резервную копию:', e.message);
    }
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
    console.log('База данных мигрирована: добавлены поля photo, packaging, fastening.');
  }
  return db;
}
let db = loadDb();

function saveDb() {
  const temp = DB_FILE + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(temp, DB_FILE);
}

const sessions = new Map();
function makeToken() { return crypto.randomBytes(32).toString('hex'); }
function cleanSessions() {
  const now = Date.now();
  for (const [token, s] of sessions) if (s.expires < now) sessions.delete(token);
}
setInterval(cleanSessions, 60 * 60 * 1000).unref();

app.use(express.json({ limit: '16mb' }));
app.use(express.static(path.join(ROOT, 'public')));

// Специальный маршрут для раздачи фото с Railway (из папки /data)
app.use('/uploads/toys', express.static(UPLOAD_DIR));

function auth(req, res, next) {
  const token = req.headers.cookie?.split(';').map(x => x.trim()).find(x => x.startsWith('toy_session='))?.slice('toy_session='.length);
  const session = token && sessions.get(token);
  if (!session || session.expires < Date.now()) {
    if (token) sessions.delete(token);
    return res.status(401).json({ error: 'Сначала войдите по PIN-коду.' });
  }
  const user = db.users.find(u => u.id === session.userId);
  if (!user) return res.status(401).json({ error: 'Пользователь не найден.' });
  req.user = user;
  req.token = token;
  next();
}
function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Недостаточно прав.' });
  next();
}
function safeUser(u) { return { id: u.id, name: u.name, role: u.role }; }
function validPin(pin) { return typeof pin === 'string' && /^\d{4,8}$/.test(pin); }
function id() { return crypto.randomUUID(); }

function savePhotoFromDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const m = dataUrl.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) return null;
  const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length === 0) return null;
  if (buf.length > PHOTO_MAX_BYTES) {
    const err = new Error('Фото слишком большое (максимум 8 МБ).');
    err.status = 400;
    throw err;
  }
  const filename = `${crypto.randomUUID()}.${ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), buf);
  return `/uploads/toys/${filename}`;
}
function deletePhotoIfLocal(photoPath) {
  if (!photoPath || typeof photoPath !== 'string') return;
  if (!photoPath.startsWith('/uploads/toys/')) return;
  const filename = path.basename(photoPath);
  const filepath = path.join(UPLOAD_DIR, filename);
  try {
    if (fs.existsSync(filepath)) fs.unlinkSync(filepath);
  } catch (e) {
    console.error('Не удалось удалить фото:', e.message);
  }
}

app.get('/api/status', (req, res) => res.json({ ok: true, app: 'Учёт игрушек' }));

app.post('/api/login', (req, res) => {
  const pin = String(req.body?.pin || '');
  const user = db.users.find(u => verifyPin(pin, u.pin));
  if (!user) return res.status(401).json({ error: 'Неверный PIN-код.' });
  const token = makeToken();
  sessions.set(token, { userId: user.id, expires: Date.now() + SESSION_TTL });
  res.setHeader('Set-Cookie', `toy_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL / 1000}`);
  res.json({ user: safeUser(user) });
});
app.post('/api/logout', auth, (req, res) => {
  sessions.delete(req.token);
  res.setHeader('Set-Cookie', 'toy_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});
app.get('/api/me', auth, (req, res) => res.json({ user: safeUser(req.user) }));

app.get('/api/data', auth, (req, res) => {
  const users = db.users.map(safeUser);
  const products = db.products.map(p => ({
    id: p.id, name: p.name, price: p.price, active: p.active,
    packaging: p.packaging || '', fastening: p.fastening || '', photo: p.photo || null
  }));
  const entries = db.entries.slice().sort((a, b) =>
    b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt))
  );
  res.json({ users, products, entries, currentUser: safeUser(req.user) });
});

app.post('/api/products', auth, adminOnly, (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const price = Number(req.body?.price);
    const packaging = String(req.body?.packaging || '').trim().slice(0, 100);
    const fastening = String(req.body?.fastening || '').trim().slice(0, 100);
    if (!name || name.length > 80 || !Number.isFinite(price) || price < 0 || price > 10000000) {
      return res.status(400).json({ error: 'Проверь название изделия и расценку.' });
    }
    let photo = null;
    if (req.body?.photo) {
      try {
        photo = savePhotoFromDataUrl(req.body.photo);
      } catch (e) {
        return res.status(400).json({ error: e.message });
      }
      if (photo === null) return res.status(400).json({ error: 'Некорректный формат фото.' });
    }
    const product = {
      id: id(), name,
      price: Math.round(price * 100) / 100,
      packaging, fastening, photo, active: true
    };
    db.products.push(product);
    saveDb();
    res.json({ product });
  } catch (e) {
    res.status(500).json({ error: 'Ошибка сервера: ' + e.message });
  }
});

app.patch('/api/products/:id', auth, adminOnly, (req, res) => {
  try {
    const product = db.products.find(p => p.id === req.params.id);
    if (!product) return res.status(404).json({ error: 'Изделие не найдено.' });
    const name = String(req.body?.name ?? product.name).trim();
    const price = Number(req.body?.price ?? product.price);
    const active = req.body?.active === undefined ? product.active : Boolean(req.body.active);
    const packaging = req.body?.packaging === undefined
      ? product.packaging
      : String(req.body.packaging).trim().slice(0, 100);
    const fastening = req.body?.fastening === undefined
      ? product.fastening
      : String(req.body.fastening).trim().slice(0, 100);
    if (!name || name.length > 80 || !Number.isFinite(price) || price < 0 || price > 10000000) {
      return res.status(400).json({ error: 'Проверь название изделия и расценку.' });
    }
    let newPhotoPath = undefined;
    if (req.body?.photo !== undefined) {
      if (req.body.photo === null || req.body.photo === '') {
        newPhotoPath = null;
      } else {
        try {
          newPhotoPath = savePhotoFromDataUrl(req.body.photo);
        } catch (e) {
          return res.status(400).json({ error: e.message });
        }
        if (newPhotoPath === null) {
          return res.status(400).json({ error: 'Некорректный формат фото.' });
        }
      }
    }
    product.name = name;
    product.price = Math.round(price * 100) / 100;
    product.packaging = packaging;
    product.fastening = fastening;
    product.active = active;
    if (newPhotoPath !== undefined) {
      deletePhotoIfLocal(product.photo);
      product.photo = newPhotoPath;
    }
    saveDb();
    res.json({ product });
  } catch (e) {
    res.status(500).json({ error: 'Ошибка сервера: ' + e.message });
  }
});

app.delete('/api/products/:id', auth, adminOnly, (req, res) => {
  const used = db.entries.some(e => e.productId === req.params.id);
  if (used) return res.status(400).json({ error: 'Это изделие уже есть в истории. Отключи его вместо удаления.' });
  const product = db.products.find(p => p.id === req.params.id);
  if (!product) return res.status(404).json({ error: 'Изделие не найдено.' });
  deletePhotoIfLocal(product.photo);
  db.products = db.products.filter(p => p.id !== req.params.id);
  saveDb();
  res.json({ ok: true });
});

app.post('/api/entries', auth, (req, res) => {
  const product = db.products.find(p => p.id === req.body?.productId && p.active);
  const qty = Number(req.body?.quantity);
  const date = String(req.body?.date || '');
  if (!product) return res.status(400).json({ error: 'Выбери действующее изделие.' });
  if (!Number.isInteger(qty) || qty < 1 || qty > 100000) {
    return res.status(400).json({ error: 'Количество должно быть целым числом от 1 до 100000.' });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
    return res.status(400).json({ error: 'Укажи дату.' });
  }
  const entry = {
    id: id(), userId: req.user.id, productId: product.id,
    productName: product.name,
    price: product.price,
    packaging: product.packaging || '',
    fastening: product.fastening || '',
    quantity: qty,
    total: Math.round(product.price * qty * 100) / 100,
    date,
    note: String(req.body?.note || '').trim().slice(0, 250),
    createdAt: new Date().toISOString()
  };
  db.entries.push(entry);
  saveDb();
  res.json({ entry });
});

app.delete('/api/entries/:id', auth, (req, res) => {
  const entry = db.entries.find(e => e.id === req.params.id);
  if (!entry) return res.status(404).json({ error: 'Запись не найдена.' });
  if (req.user.role !== 'admin' && entry.userId !== req.user.id) {
    return res.status(403).json({ error: 'Можно удалять только свои записи.' });
  }
  db.entries = db.entries.filter(e => e.id !== req.params.id);
  saveDb();
  res.json({ ok: true });
});

app.post('/api/change-pin', auth, (req, res) => {
  const oldPin = String(req.body?.oldPin || '');
  const newPin = String(req.body?.newPin || '');
  if (!verifyPin(oldPin, req.user.pin)) return res.status(400).json({ error: 'Старый PIN указан неверно.' });
  if (!validPin(newPin)) return res.status(400).json({ error: 'Новый PIN должен содержать от 4 до 8 цифр.' });
  if (db.users.some(u => u.id !== req.user.id && verifyPin(newPin, u.pin))) {
    return res.status(400).json({ error: 'У другого пользователя уже такой PIN. Выбери другой.' });
  }
  req.user.pin = hashPin(newPin);
  saveDb();
  res.json({ ok: true });
});
app.post('/api/admin/worker-pin', auth, adminOnly, (req, res) => {
  const pin = String(req.body?.pin || '');
  if (!validPin(pin)) return res.status(400).json({ error: 'PIN должен содержать от 4 до 8 цифр.' });
  const worker = db.users.find(u => u.role === 'worker');
  if (!worker) return res.status(404).json({ error: 'Работник не найден.' });
  if (verifyPin(pin, req.user.pin)) return res.status(400).json({ error: 'PIN работника должен отличаться от твоего.' });
  worker.pin = hashPin(pin);
  saveDb();
  res.json({ ok: true });
});

app.get('/api/export.csv', auth, (req, res) => {
  const rows = [['Дата', 'Работник', 'Изделие', 'Упаковка', 'Крепление', 'Количество', 'Цена за штуку', 'Сумма', 'Комментарий']];
  for (const e of db.entries.slice().sort((a, b) => a.date.localeCompare(b.date))) {
    const u = db.users.find(x => x.id === e.userId);
    rows.push([
      e.date,
      u?.name || 'Удалённый пользователь',
      e.productName,
      e.packaging || '',
      e.fastening || '',
      e.quantity,
      e.price,
      e.total,
      e.note || ''
    ]);
  }
  const csv = '\uFEFF' + rows.map(row =>
    row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')
  ).join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="uchet-igrushek.csv"');
  res.send(csv);
});

app.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('==============================================');
  console.log('  Сайт учёта игрушек запущен!');
  console.log(`  Порт: ${PORT}`);
  console.log(`  Режим: ${IS_RAILWAY ? 'Railway (Облако)' : 'Локальный'}`);
  console.log('==============================================');
  console.log('');
});