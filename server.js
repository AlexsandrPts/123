const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;

const IS_RAILWAY = !!process.env.PORT;
const DATA_DIR = IS_RAILWAY ? '/data' : path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'database.json');
const UPLOAD_DIR = IS_RAILWAY ? '/data/uploads/toys' : path.join(ROOT, 'public', 'uploads', 'toys');
const BRAND_DIR = IS_RAILWAY ? '/data/uploads/brand' : path.join(ROOT, 'public', 'uploads', 'brand');
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;
const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
const MAX_PHOTOS = 10;
const WAREHOUSE_CATEGORIES = ['packaging', 'fastening', 'clicker', 'other'];

try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.mkdirSync(BRAND_DIR, { recursive: true });
} catch (e) {
  console.error('Ошибка создания папок:', e.message);
}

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
    entries: [],
    deposits: [],
    warehouse: [],
    branding: { banner: null, avatar: null }
  };
}

function normalizeKey(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[×]/g, 'x')
    .replace(/[х]/g, 'x')
    .replace(/[.,\-_/\\()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a, b) {
  a = String(a || ''); b = String(b || '');
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const v = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) v[j] = j;
  for (let i = 1; i <= a.length; i++) {
    let prev = v[0];
    v[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = v[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      v[j] = Math.min(v[j] + 1, v[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return v[b.length];
}

function matchWarehouseField(field, warehouseList) {
  const key = normalizeKey(field);
  if (!key || !Array.isArray(warehouseList) || !warehouseList.length) return null;

  for (const w of warehouseList) {
    if (normalizeKey(w.name) === key) return w;
  }

  const scored = [];
  for (const w of warehouseList) {
    const wk = normalizeKey(w.name);
    if (!wk) continue;
    const minLen = Math.min(wk.length, key.length);
    const maxLen = Math.max(wk.length, key.length);
    if (minLen >= 3 && (wk.includes(key) || key.includes(wk))) {
      scored.push({ w, score: Math.abs(wk.length - key.length) });
      continue;
    }
    if (minLen >= 4) {
      const d = levenshtein(wk, key);
      if (d <= 1) scored.push({ w, score: 10 + d });
      else if (maxLen >= 8 && d <= 2 && d <= maxLen * 0.25) scored.push({ w, score: 20 + d });
    }
  }
  if (!scored.length) return null;
  scored.sort((a, b) => a.score - b.score);
  if (scored.length > 1 && scored[0].score === scored[1].score) return null;
  return scored[0].w;
}

function calculateWarehouseUsage(warehouseList, entries) {
  const usage = {};
  for (const w of warehouseList) usage[w.id] = 0;
  for (const e of entries || []) {
    const qty = Number(e.quantity) || 0;
    if (qty <= 0) continue;
    const matchedIds = new Set();
    for (const field of [e.packaging, e.fastening, e.clicker]) {
      if (!field) continue;
      const w = matchWarehouseField(field, warehouseList);
      if (w) matchedIds.add(w.id);
    }
    for (const wid of matchedIds) {
      usage[wid] = (usage[wid] || 0) + qty;
    }
  }
  return usage;
}

function guessWarehouseCategory(name, products) {
  const key = normalizeKey(name);
  if (!key) return 'other';
  for (const p of products || []) {
    if (p.packaging && normalizeKey(p.packaging) === key) return 'packaging';
    if (p.fastening && normalizeKey(p.fastening) === key) return 'fastening';
    if (p.clicker && normalizeKey(p.clicker) === key) return 'clicker';
  }
  return 'other';
}

function migrateData(db) {
  let changed = false;

  if (!Array.isArray(db.users) || db.users.length < 2) {
    const def = defaultDb().users;
    for (const du of def) {
      if (!db.users.some(u => u.id === du.id || u.role === du.role)) {
        db.users.push(du);
        changed = true;
      }
    }
  }

  for (const u of db.users) {
    if (!u.pin || !u.pin.salt || !u.pin.hash) {
      u.pin = hashPin(u.role === 'admin' ? '2468' : '1357');
      changed = true;
    }
  }

  for (const p of db.products) {
    if (!Array.isArray(p.photos)) { p.photos = p.photo ? [p.photo] : []; changed = true; }
    if (p.photo === undefined) { p.photo = null; changed = true; }
    if (p.photo && !p.photos.includes(p.photo)) { p.photos.unshift(p.photo); changed = true; }
    if (!p.photo && p.photos.length > 0) { p.photo = p.photos[0]; changed = true; }
    if (p.packaging === undefined) { p.packaging = ''; changed = true; }
    if (p.fastening === undefined) { p.fastening = ''; changed = true; }
    if (p.clicker === undefined) { p.clicker = ''; changed = true; }
    if ('stockStatus' in p) { delete p.stockStatus; changed = true; }
  }

  for (const e of db.entries) {
    if ('paid' in e) { delete e.paid; changed = true; }
    if ('paidAt' in e) { delete e.paidAt; changed = true; }
    if (e.clicker === undefined) { e.clicker = ''; changed = true; }
  }

  if (!Array.isArray(db.deposits)) { db.deposits = []; changed = true; }
  if (!Array.isArray(db.warehouse)) { db.warehouse = []; changed = true; }

  for (const w of db.warehouse) {
    if (w.received === undefined) {
      w.received = Number(w.quantity !== undefined ? w.quantity : 0);
      changed = true;
    }
    if (w.minQty === undefined) { w.minQty = 10; changed = true; }
    if (!w.category || !WAREHOUSE_CATEGORIES.includes(w.category)) {
      w.category = guessWarehouseCategory(w.name, db.products);
      changed = true;
    }
    if ('quantity' in w) { delete w.quantity; changed = true; }
  }

  if (!db.branding || typeof db.branding !== 'object') {
    db.branding = { banner: null, avatar: null };
    changed = true;
  } else {
    if (db.branding.banner === undefined) { db.branding.banner = null; changed = true; }
    if (db.branding.avatar === undefined) { db.branding.avatar = null; changed = true; }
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
  db.users ||= []; db.products ||= []; db.entries ||= []; db.deposits ||= []; db.warehouse ||= [];
  const changed = migrateData(db);
  if (changed) {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const backupFile = path.join(DATA_DIR, `database.backup-${stamp}.json`);
      fs.copyFileSync(DB_FILE, backupFile);
    } catch (e) {}
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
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

app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(ROOT, 'public')));
app.use('/uploads/toys', express.static(UPLOAD_DIR));
app.use('/uploads/brand', express.static(BRAND_DIR));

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

function saveImageFromDataUrl(dataUrl, dir, urlPrefix) {
  if (typeof dataUrl !== 'string') return null;
  const m = dataUrl.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) return null;
  const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length === 0) return null;
  if (buf.length > PHOTO_MAX_BYTES) {
    const err = new Error('Изображение слишком большое (максимум 8 МБ).');
    err.status = 400;
    throw err;
  }
  const filename = `${crypto.randomUUID()}.${ext}`;
  fs.writeFileSync(path.join(dir, filename), buf);
  return `${urlPrefix}/${filename}`;
}
function deleteImageIfLocal(photoPath, dir, urlPrefix) {
  if (!photoPath || typeof photoPath !== 'string') return;
  if (!photoPath.startsWith(urlPrefix + '/')) return;
  const filename = path.basename(photoPath);
  const filepath = path.join(dir, filename);
  try { if (fs.existsSync(filepath)) fs.unlinkSync(filepath); } catch (e) {}
}
function savePhotoFromDataUrl(dataUrl) { return saveImageFromDataUrl(dataUrl, UPLOAD_DIR, '/uploads/toys'); }
function deletePhotoIfLocal(photoPath) { deleteImageIfLocal(photoPath, UPLOAD_DIR, '/uploads/toys'); }
function deleteBrandIfLocal(photoPath) { deleteImageIfLocal(photoPath, BRAND_DIR, '/uploads/brand'); }

function processPhotosInput(photosInput, coverIndexInput, coverPhotoInput) {
  if (!Array.isArray(photosInput)) return { error: 'Некорректный список фотографий.' };
  if (photosInput.length > MAX_PHOTOS) return { error: `Можно прикрепить не больше ${MAX_PHOTOS} фото к одной игрушке.` };
  const finalPhotos = [];
  const newlySaved = [];
  try {
    for (const item of photosInput) {
      if (typeof item !== 'string' || !item) return { error: 'Некорректный элемент списка фото.' };
      if (/^\/uploads\/toys\/[A-Za-z0-9._-]+$/.test(item)) {
        finalPhotos.push(item);
      } else if (/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(item)) {
        const saved = savePhotoFromDataUrl(item);
        if (!saved) return { error: 'Некорректный формат фото.' };
        finalPhotos.push(saved);
        newlySaved.push(saved);
      } else {
        return { error: 'Некорректный формат ссылки на фото.' };
      }
    }
  } catch (e) {
    for (const f of newlySaved) deletePhotoIfLocal(f);
    return { error: e.message || 'Ошибка сохранения фото.' };
  }

  let finalCover = null;
  if (finalPhotos.length > 0) {
    const ci = Number(coverIndexInput);
    if (coverIndexInput !== undefined && coverIndexInput !== null && Number.isInteger(ci) && ci >= 0 && ci < finalPhotos.length) {
      finalCover = finalPhotos[ci];
    } else if (typeof coverPhotoInput === 'string') {
      const idx = photosInput.indexOf(coverPhotoInput);
      if (idx >= 0 && idx < finalPhotos.length) finalCover = finalPhotos[idx];
      else if (finalPhotos.includes(coverPhotoInput)) finalCover = coverPhotoInput;
      else finalCover = finalPhotos[0];
    } else {
      finalCover = finalPhotos[0];
    }
  }
  return { photos: finalPhotos, photo: finalCover, newlySaved };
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
  const products = db.products.map(p => {
    const photos = Array.isArray(p.photos) && p.photos.length ? p.photos : (p.photo ? [p.photo] : []);
    const cover = p.photo || photos[0] || null;
    return {
      id: p.id, name: p.name, price: p.price, active: p.active,
      packaging: p.packaging || '', fastening: p.fastening || '',
      clicker: p.clicker || '',
      photos, photo: cover
    };
  });
  const entries = db.entries.slice().sort((a, b) =>
    b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt))
  );
  const deposits = (db.deposits || []).slice().sort((a, b) =>
    String(b.createdAt).localeCompare(String(a.createdAt))
  );

  const usage = calculateWarehouseUsage(db.warehouse, db.entries);
  const warehouse = (db.warehouse || []).map(w => {
    const received = Number(w.received ?? 0);
    const used = Number(usage[w.id] || 0);
    return {
      id: w.id,
      name: w.name,
      category: w.category || 'other',
      received: Math.round(received * 100) / 100,
      used: Math.round(used * 100) / 100,
      quantity: Math.round((received - used) * 100) / 100,
      minQty: Number(w.minQty ?? 10),
      createdAt: w.createdAt
    };
  });

  res.json({ users, products, entries, deposits, warehouse, branding: db.branding || { banner: null, avatar: null }, currentUser: safeUser(req.user) });
});

app.post('/api/products', auth, adminOnly, (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const price = Number(req.body?.price);
    const packaging = String(req.body?.packaging || '').trim().slice(0, 100);
    const fastening = String(req.body?.fastening || '').trim().slice(0, 100);
    const clicker = String(req.body?.clicker || '').trim().slice(0, 100);
    if (!name || name.length > 80 || !Number.isFinite(price) || price < 0 || price > 10000000) {
      return res.status(400).json({ error: 'Проверь название изделия и расценку.' });
    }
    let photosInput = [];
    if (Array.isArray(req.body?.photos)) photosInput = req.body.photos;
    else if (req.body?.photo) photosInput = [req.body.photo];
    const proc = processPhotosInput(photosInput, req.body?.coverIndex, req.body?.coverPhoto);
    if (proc.error) return res.status(400).json({ error: proc.error });
    const product = {
      id: id(), name,
      price: Math.round(price * 100) / 100,
      packaging, fastening, clicker,
      photos: proc.photos, photo: proc.photo, active: true
    };
    db.products.push(product);
    saveDb();
    res.json({ product });
  } catch (e) { res.status(500).json({ error: 'Ошибка сервера: ' + e.message }); }
});

app.patch('/api/products/:id', auth, adminOnly, (req, res) => {
  try {
    const product = db.products.find(p => p.id === req.params.id);
    if (!product) return res.status(404).json({ error: 'Изделие не найдено.' });
    const name = String(req.body?.name ?? product.name).trim();
    const price = Number(req.body?.price ?? product.price);
    const active = req.body?.active === undefined ? product.active : Boolean(req.body.active);
    const packaging = req.body?.packaging === undefined ? product.packaging : String(req.body.packaging).trim().slice(0, 100);
    const fastening = req.body?.fastening === undefined ? product.fastening : String(req.body.fastening).trim().slice(0, 100);
    const clicker = req.body?.clicker === undefined ? product.clicker : String(req.body.clicker).trim().slice(0, 100);
    if (!name || name.length > 80 || !Number.isFinite(price) || price < 0 || price > 10000000) {
      return res.status(400).json({ error: 'Проверь название изделия и расценку.' });
    }
    const oldPhotos = Array.isArray(product.photos) && product.photos.length ? product.photos.slice() : (product.photo ? [product.photo] : []);
    let finalPhotos = oldPhotos;
    let finalCover = product.photo || oldPhotos[0] || null;
    let photosChanged = false;
    if (Array.isArray(req.body?.photos)) {
      const proc = processPhotosInput(req.body.photos, req.body?.coverIndex, req.body?.coverPhoto);
      if (proc.error) return res.status(400).json({ error: proc.error });
      finalPhotos = proc.photos; finalCover = proc.photo; photosChanged = true;
    } else if (req.body?.photo !== undefined) {
      if (req.body.photo === null || req.body.photo === '') {
        finalPhotos = []; finalCover = null;
      } else {
        const proc = processPhotosInput([req.body.photo], 0, null);
        if (proc.error) return res.status(400).json({ error: proc.error });
        finalPhotos = proc.photos; finalCover = proc.photo;
      }
      photosChanged = true;
    } else if (req.body?.coverIndex !== undefined || req.body?.coverPhoto !== undefined) {
      if (finalPhotos.length > 0) {
        const ci = Number(req.body.coverIndex);
        if (req.body.coverIndex !== undefined && req.body.coverIndex !== null && Number.isInteger(ci) && ci >= 0 && ci < finalPhotos.length) finalCover = finalPhotos[ci];
        else if (typeof req.body.coverPhoto === 'string' && finalPhotos.includes(req.body.coverPhoto)) finalCover = req.body.coverPhoto;
      }
    }
    if (photosChanged) {
      const newSet = new Set(finalPhotos);
      for (const oldUrl of oldPhotos) if (!newSet.has(oldUrl)) deletePhotoIfLocal(oldUrl);
    }
    product.name = name; product.price = Math.round(price * 100) / 100;
    product.packaging = packaging; product.fastening = fastening; product.clicker = clicker;
    product.active = active; product.photos = finalPhotos; product.photo = finalCover;
    saveDb();
    res.json({ product });
  } catch (e) { res.status(500).json({ error: 'Ошибка сервера: ' + e.message }); }
});

app.delete('/api/products/:id', auth, adminOnly, (req, res) => {
  const used = db.entries.some(e => e.productId === req.params.id);
  if (used) return res.status(400).json({ error: 'Это изделие уже есть в истории. Отключи его вместо удаления.' });
  const product = db.products.find(p => p.id === req.params.id);
  if (!product) return res.status(404).json({ error: 'Изделие не найдено.' });
  const photosToDelete = Array.isArray(product.photos) && product.photos.length ? product.photos : (product.photo ? [product.photo] : []);
  for (const ph of photosToDelete) deletePhotoIfLocal(ph);
  db.products = db.products.filter(p => p.id !== req.params.id);
  saveDb();
  res.json({ ok: true });
});

app.post('/api/entries', auth, (req, res) => {
  const date = String(req.body?.date || '');
  const note = String(req.body?.note || '').trim().slice(0, 500);
  const items = req.body?.items;
  const createdAt = new Date().toISOString();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return res.status(400).json({ error: 'Укажи корректную дату.' });
  if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'Добавь хотя бы одно изделие.' });
  const newEntries = [];
  for (const item of items) {
    const product = db.products.find(p => p.id === item.productId && p.active);
    const qty = Number(item.quantity);
    if (!product) return res.status(400).json({ error: 'Выбрано недействительное изделие.' });
    if (!Number.isInteger(qty) || qty < 1 || qty > 100000) return res.status(400).json({ error: 'Количество должно быть целым числом от 1 до 100000.' });
    newEntries.push({
      id: id(), userId: req.user.id, productId: product.id,
      productName: product.name, price: product.price,
      packaging: product.packaging || '', fastening: product.fastening || '',
      clicker: product.clicker || '',
      quantity: qty, total: Math.round(product.price * qty * 100) / 100,
      date, note, createdAt
    });
  }
  db.entries.push(...newEntries);
  saveDb();
  res.json({ entries: newEntries });
});

app.post('/api/deposits', auth, adminOnly, (req, res) => {
  try {
    const amount = Number(req.body?.amount);
    const note = String(req.body?.note || '').trim().slice(0, 250);
    const date = String(req.body?.date || new Date().toLocaleDateString('en-CA'));
    if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 100000000) return res.status(400).json({ error: 'Введи корректную сумму (можно минус для списания).' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return res.status(400).json({ error: 'Укажи корректную дату.' });
    const deposit = { id: id(), amount: Math.round(amount * 100) / 100, note, date, createdAt: new Date().toISOString() };
    db.deposits.push(deposit);
    saveDb();
    res.json({ deposit });
  } catch (e) { res.status(500).json({ error: 'Ошибка сервера: ' + e.message }); }
});

app.delete('/api/deposits/:id', auth, adminOnly, (req, res) => {
  const exists = db.deposits.some(d => d.id === req.params.id);
  if (!exists) return res.status(404).json({ error: 'Запись депозита не найдена.' });
  db.deposits = db.deposits.filter(d => d.id !== req.params.id);
  saveDb();
  res.json({ ok: true });
});

app.post('/api/warehouse', auth, adminOnly, (req, res) => {
  try {
    const name = String(req.body?.name || '').trim().slice(0, 100);
    const quantityInput = Number(req.body?.quantity);
    const minQty = req.body?.minQty === undefined ? 10 : Number(req.body.minQty);
    const category = WAREHOUSE_CATEGORIES.includes(req.body?.category) ? req.body.category : 'packaging';
    if (!name) return res.status(400).json({ error: 'Укажи название расходника.' });
    if (!Number.isFinite(quantityInput)) return res.status(400).json({ error: 'Укажи корректное количество.' });
    if (!Number.isFinite(minQty) || minQty < 0) return res.status(400).json({ error: 'Укажи корректный порог "заканчивается".' });
    const exists = db.warehouse.some(w => normalizeKey(w.name) === normalizeKey(name));
    if (exists) return res.status(400).json({ error: 'Такой расходник уже есть на складе. Отредактируй его количество.' });
    const tempList = [{ id: 'temp', name }];
    const usageNow = calculateWarehouseUsage(tempList, db.entries);
    const alreadyUsed = usageNow['temp'] || 0;
    const item = {
      id: id(), name, category,
      received: Math.round((quantityInput + alreadyUsed) * 100) / 100,
      minQty: Math.round(minQty * 100) / 100,
      createdAt: new Date().toISOString()
    };
    db.warehouse.push(item);
    saveDb();
    res.json({ item });
  } catch (e) { res.status(500).json({ error: 'Ошибка сервера: ' + e.message }); }
});

app.patch('/api/warehouse/:id', auth, adminOnly, (req, res) => {
  try {
    const item = db.warehouse.find(w => w.id === req.params.id);
    if (!item) return res.status(404).json({ error: 'Расходник не найден.' });
    const name = req.body?.name === undefined ? item.name : String(req.body.name).trim().slice(0, 100);
    const minQty = req.body?.minQty === undefined ? item.minQty : Number(req.body.minQty);
    const category = req.body?.category === undefined
      ? (item.category || 'other')
      : (WAREHOUSE_CATEGORIES.includes(req.body.category) ? req.body.category : item.category || 'other');
    if (!name) return res.status(400).json({ error: 'Укажи название расходника.' });
    if (!Number.isFinite(minQty) || minQty < 0) return res.status(400).json({ error: 'Укажи корректный порог.' });
    const dup = db.warehouse.some(w => w.id !== item.id && normalizeKey(w.name) === normalizeKey(name));
    if (dup) return res.status(400).json({ error: 'Расходник с таким названием уже есть.' });
    const tempList = db.warehouse.map(w => w.id === item.id ? { ...w, name } : w);
    const usage = calculateWarehouseUsage(tempList, db.entries);
    const usedNow = usage[item.id] || 0;
    if (req.body?.quantity !== undefined) {
      const quantityInput = Number(req.body.quantity);
      if (!Number.isFinite(quantityInput)) return res.status(400).json({ error: 'Укажи корректное количество.' });
      item.received = Math.round((quantityInput + usedNow) * 100) / 100;
    }
    item.name = name;
    item.minQty = Math.round(minQty * 100) / 100;
    item.category = category;
    saveDb();
    res.json({ item });
  } catch (e) { res.status(500).json({ error: 'Ошибка сервера: ' + e.message }); }
});

app.post('/api/warehouse/:id/receive', auth, adminOnly, (req, res) => {
  try {
    const item = db.warehouse.find(w => w.id === req.params.id);
    if (!item) return res.status(404).json({ error: 'Расходник не найден.' });
    const add = Number(req.body?.add);
    if (!Number.isFinite(add) || add <= 0) return res.status(400).json({ error: 'Введи положительное число.' });
    item.received = Math.round(((Number(item.received) || 0) + add) * 100) / 100;
    saveDb();
    res.json({ item });
  } catch (e) { res.status(500).json({ error: 'Ошибка сервера: ' + e.message }); }
});

app.delete('/api/warehouse/:id', auth, adminOnly, (req, res) => {
  const exists = db.warehouse.some(w => w.id === req.params.id);
  if (!exists) return res.status(404).json({ error: 'Расходник не найден.' });
  db.warehouse = db.warehouse.filter(w => w.id !== req.params.id);
  saveDb();
  res.json({ ok: true });
});

app.post('/api/branding', auth, adminOnly, (req, res) => {
  try {
    if (!db.branding) db.branding = { banner: null, avatar: null };
    let changed = false;
    for (const key of ['banner', 'avatar']) {
      if (req.body && req.body[key] !== undefined) {
        const val = req.body[key];
        const old = db.branding[key];
        if (val === null || val === '') {
          if (old) deleteBrandIfLocal(old);
          db.branding[key] = null;
          changed = true;
        } else {
          const saved = saveImageFromDataUrl(val, BRAND_DIR, '/uploads/brand');
          if (!saved) return res.status(400).json({ error: 'Некорректный формат изображения.' });
          if (old) deleteBrandIfLocal(old);
          db.branding[key] = saved;
          changed = true;
        }
      }
    }
    if (changed) saveDb();
    res.json({ branding: db.branding });
  } catch (e) { res.status(500).json({ error: 'Ошибка сервера: ' + e.message }); }
});

app.delete('/api/entries/:id', auth, (req, res) => {
  const entry = db.entries.find(e => e.id === req.params.id);
  if (!entry) return res.status(404).json({ error: 'Запись не найдена.' });
  if (req.user.role !== 'admin' && entry.userId !== req.user.id) return res.status(403).json({ error: 'Можно удалять только свои записи.' });
  db.entries = db.entries.filter(e => e.id !== req.params.id);
  saveDb();
  res.json({ ok: true });
});

app.post('/api/change-pin', auth, (req, res) => {
  const oldPin = String(req.body?.oldPin || '');
  const newPin = String(req.body?.newPin || '');
  if (!verifyPin(oldPin, req.user.pin)) return res.status(400).json({ error: 'Старый PIN указан неверно.' });
  if (!validPin(newPin)) return res.status(400).json({ error: 'Новый PIN должен содержать от 4 до 8 цифр.' });
  if (db.users.some(u => u.id !== req.user.id && verifyPin(newPin, u.pin))) return res.status(400).json({ error: 'У другого пользователя уже такой PIN. Выбери другой.' });
  req.user.pin = hashPin(newPin); saveDb(); res.json({ ok: true });
});

app.post('/api/admin/worker-pin', auth, adminOnly, (req, res) => {
  const pin = String(req.body?.pin || '');
  if (!validPin(pin)) return res.status(400).json({ error: 'PIN должен содержать от 4 до 8 цифр.' });
  const worker = db.users.find(u => u.role === 'worker');
  if (!worker) return res.status(404).json({ error: 'Работник не найден.' });
  if (verifyPin(pin, req.user.pin)) return res.status(400).json({ error: 'PIN работника должен отличаться от твоего.' });
  worker.pin = hashPin(pin); saveDb(); res.json({ ok: true });
});

app.get('/api/export.csv', auth, (req, res) => {
  const rows = [['Дата', 'Работник', 'Изделие', 'Упаковка', 'Крепление', 'Кликер', 'Количество', 'Цена за штуку', 'Сумма', 'Комментарий']];
  for (const e of db.entries.slice().sort((a, b) => a.date.localeCompare(b.date))) {
    const u = db.users.find(x => x.id === e.userId);
    rows.push([
      e.date, u?.name || 'Удалённый пользователь', e.productName,
      e.packaging || '', e.fastening || '', e.clicker || '',
      e.quantity, e.price, e.total,
      e.note || ''
    ]);
  }
  const csv = '\uFEFF' + rows.map(row => row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="uchet-igrushek.csv"');
  res.send(csv);
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Сайт запущен на порту ${PORT}. Режим: ${IS_RAILWAY ? 'Railway' : 'Local'}`);
});
