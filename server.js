const express = require("express");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const initSqlJs = require("sql.js");
const fs = require("fs");
const path = require("path");

const CONFIG_PATH = path.join(__dirname, "config.json");
const config = fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) : {};

const app = express();
const PORT = process.env.PORT || config.PORT || 4000;
const JWT_SECRET = process.env.JWT_SECRET || config.JWT_SECRET || "zameen_secret_2026";
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || config.ADMIN_EMAIL || "admin@realestate.pk").toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || config.ADMIN_PASSWORD || "admin123";
const OWNER_EMAILS = (Array.isArray(config.OWNER_EMAILS) ? config.OWNER_EMAILS : ["ahmedkhan36366@gmail.com", ADMIN_EMAIL])
  .map(e => String(e || "").trim().toLowerCase());
const AUTO_APPROVE_ADS = config.AUTO_APPROVE_ADS !== false;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || config.GOOGLE_CLIENT_ID || "";
const FACEBOOK_APP_ID = process.env.FACEBOOK_APP_ID || config.FACEBOOK_APP_ID || "";

const DB_PATH = path.join(__dirname, "realestate.sqlite");
const ADS_IMG_DIR = path.join(__dirname, "images", "user_ads");
fs.mkdirSync(ADS_IMG_DIR, { recursive: true });

const AREAS = ["Defence", "Clifton", "Gulshan", "Johar", "Nazimabad", "PECHS", "Bahria Town", "Scheme 33"];
const CATEGORIES = ["Apartment", "Banglows", "Plots", "Portion", "Flats", "Shops", "Offices", "Mezzanine"];
const AMENITIES = ["Corner", "West Open", "Park Facing", "Parking", "Lift / Elevator", "Standby Generator", "24/7 Security", "Gas & Water"];

app.use(cors());
app.use(express.json({ limit: "120mb" }));
app.use(express.static(__dirname));
app.use("/images", express.static(path.join(__dirname, "images")));

let db = null;

function saveDb() {
  fs.writeFileSync(DB_PATH, Buffer.from(db.export()));
}

function queryAll(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function queryOne(sql, params = []) {
  const rows = queryAll(sql, params);
  return rows.length ? rows[0] : null;
}

function runSql(sql, params = []) {
  db.run(sql, params);
  saveDb();
  const row = queryOne("SELECT last_insert_rowid() AS id");
  return row ? row.id : null;
}

function saveBase64Image(base64Data, originalName) {
  if (!base64Data || !String(base64Data).startsWith("data:image/")) return "";
  const m = String(base64Data).match(/^data:image\/([a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!m) return "";
  let ext = m[1].toLowerCase();
  if (ext === "jpeg") ext = "jpg";
  if (ext === "svg+xml") ext = "svg";
  const safe = String(originalName || "prop").replace(/[^a-z0-9]/gi, "_").slice(0, 24);
  const filename = `${Date.now()}_${Math.floor(Math.random() * 9999)}_${safe}.${ext}`;
  fs.writeFileSync(path.join(ADS_IMG_DIR, filename), Buffer.from(m[2], "base64"));
  return `images/user_ads/${filename}`;
}


function extractVideoSrc(input) {
  const s = String(input || "").trim();
  if (!s) return "";
  if (s.includes("<")) {
    const m = s.match(/src=["']([^"']+)["']/i);
    if (m && m[1]) return m[1].trim();
  }
  return s;
}

function saveBase64Video(base64Data, originalName) {
  if (!base64Data) return "";
  const m = String(base64Data).match(/^data:[^;]+(?:;[^,]*)?;base64,(.+)$/);
  if (!m) return "";
  let ext = path.extname(String(originalName || "")).replace(".", "").toLowerCase();
  if (!["mp4", "webm", "mov", "m4v", "ogg", "mkv"].includes(ext)) ext = "mp4";
  const safe = String(originalName || "video").replace(/\.[^.]+$/, "").replace(/[^a-z0-9]/gi, "_").slice(0, 24) || "video";
  const filename = `${Date.now()}_${Math.floor(Math.random() * 9999)}_${safe}.${ext}`;
  fs.writeFileSync(path.join(ADS_IMG_DIR, filename), Buffer.from(m[1], "base64"));
  return `/images/user_ads/${filename}`;
}

function collectMediaImages(images, image_urls, fallbackTitle) {
  const out = [];
  if (Array.isArray(images) && images.length) {
    for (const item of images.slice(0, 6)) {
      const raw = item && item.data ? item.data : item;
      if (typeof raw === "string" && raw.startsWith("data:image/")) {
        const url = saveBase64Image(raw, (item && item.name) || fallbackTitle);
        if (url) out.push(url);
      } else if (typeof raw === "string" && raw.trim()) {
        out.push(raw.trim());
      }
    }
  }
  const urlList = Array.isArray(image_urls)
    ? image_urls
    : String(image_urls || "").split(/[\n,]+/).map(s => s.trim()).filter(Boolean);
  for (const u of urlList) {
    if (/^https?:\/\//i.test(u) || u.startsWith("images/")) {
      if (!out.includes(u)) out.push(u);
    }
  }
  return out.slice(0, 8);
}

function extractPhoneFromText(text) {
  const s = String(text || "");
  const m = s.match(/(?:\+?92|0092|0)[\s.-]*3\d{2}[\s.-]*\d{3,4}[\s.-]*\d{3,4}/);
  if (!m) return "";
  const digits = m[0].replace(/[^\d]/g, "");
  if (digits.length >= 10 && digits.length <= 14) return digits.startsWith("0092") ? "0" + digits.slice(4) : (digits.startsWith("92") && digits.length === 12 ? "0" + digits.slice(2) : digits);
  return "";
}

function normalizePhoneForWa(phone) {
  let digits = String(phone || "").replace(/[^\d]/g, "");
  if (!digits) return "";
  if (digits.startsWith("0092")) digits = digits.slice(2);
  if (digits.startsWith("0")) digits = "92" + digits.slice(1);
  if (!digits.startsWith("92") && digits.length === 10 && digits.startsWith("3")) digits = "92" + digits;
  return digits;
}

function formatPkrShort(num) {
  const n = Number(num || 0);
  if (!n || isNaN(n)) return "";
  if (n >= 10000000) return (n / 10000000).toFixed(2).replace(/\.00$/, "") + " Crore";
  if (n >= 100000) return (n / 100000).toFixed(2).replace(/\.00$/, "") + " Lakh";
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + " Thousand";
  return String(n);
}

function parsePriceNumber(priceStr, priceNum) {
  if (priceNum && !isNaN(Number(priceNum)) && Number(priceNum) > 0) return Number(priceNum);
  const s = String(priceStr || "").toLowerCase().replace(/,/g, "").trim();
  const m = s.match(/([\d.]+)/);
  if (!m) return 0;
  const val = parseFloat(m[1]);
  if (s.includes("arab")) return Math.round(val * 1000000000);
  if (s.includes("crore") || s.includes("cr")) return Math.round(val * 10000000);
  if (s.includes("lakh") || s.includes("lac")) return Math.round(val * 100000);
  if (s.includes("thousand") || s.includes("k")) return Math.round(val * 1000);
  return Math.round(val);
}

function decodeJwtPayload(token) {
  try {
    const parts = String(token).split(".");
    if (parts.length < 2) return null;
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

function formatProperty(row) {
  let images = [];
  try { images = JSON.parse(row.images_json || "[]"); } catch {}
  if (!images.length && row.image_url) images = [row.image_url];

  let amenities = [];
  try { amenities = JSON.parse(row.amenities_json || "[]"); } catch {}

  const displayPrice = (row.price && row.price !== "Call for Price") ? row.price : (formatPkrShort(row.price_num) || "");
  const effectivePhone = String(row.phone || "").trim() || extractPhoneFromText(`${row.title || ""} ${row.description || ""}`);
  const waNum = normalizePhoneForWa(effectivePhone);
  const priceSnippet = displayPrice ? `, PKR ${displayPrice}` : "";
  return {
    ...row,
    phone: effectivePhone,
    images,
    image_url: images[0] || row.image_url || "",
    amenities,
    display_price: displayPrice,
    wa_link: waNum ? `https://wa.me/${waNum}?text=${encodeURIComponent(`Assalam o Alaikum, I am interested in your property: ${row.title} (${row.area} - ${row.category}${priceSnippet})`)}` : "",
    tel_link: waNum ? `tel:+${waNum}` : ""
  };
}

function upsertOAuthUser({ provider, provider_id, name, email, avatar, account_type, agency_name, phone }) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  let user = queryOne("SELECT * FROM users WHERE email = ? OR (provider = ? AND provider_id = ?)", [
    cleanEmail,
    provider,
    String(provider_id || "")
  ]);
  if (!user) {
    const id = runSql(
      `INSERT INTO users (name, email, avatar, provider, provider_id, account_type, agency_name, phone)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name || "Property Dealer",
        cleanEmail,
        avatar || "",
        provider,
        String(provider_id || cleanEmail),
        account_type || "dealer",
        agency_name || "",
        phone || ""
      ]
    );
    user = queryOne("SELECT * FROM users WHERE id = ?", [id]);
  } else {
    runSql(
      "UPDATE users SET name = ?, avatar = ?, agency_name = COALESCE(NULLIF(?, ''), agency_name), phone = COALESCE(NULLIF(?, ''), phone) WHERE id = ?",
      [name || user.name, avatar || user.avatar, agency_name || "", phone || "", user.id]
    );
    user = queryOne("SELECT * FROM users WHERE id = ?", [user.id]);
  }
  const isAdmin = OWNER_EMAILS.includes(cleanEmail);
  const token = jwt.sign(
    { id: user.id, name: user.name, email: user.email, role: isAdmin ? "admin" : "user" },
    JWT_SECRET,
    { expiresIn: "30d" }
  );
  return { token, user: { ...user, is_admin: isAdmin } };
}

function requireUser(req, res, next) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Please login first." });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: "Session expired. Please login again." });
  }
}

function requireAdmin(req, res, next) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Admin login required." });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.role !== "admin") return res.status(403).json({ error: "Admin access only." });
    req.admin = decoded;
    next();
  } catch {
    res.status(401).json({ error: "Admin session expired." });
  }
}

function safeAlter(sql) {
  try { db.run(sql); } catch (e) {}
}

async function initDb() {
  const SQL = await initSqlJs();
  db = fs.existsSync(DB_PATH) ? new SQL.Database(fs.readFileSync(DB_PATH)) : new SQL.Database();

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      avatar TEXT DEFAULT '',
      provider TEXT NOT NULL,
      provider_id TEXT DEFAULT '',
      account_type TEXT DEFAULT 'dealer',
      agency_name TEXT DEFAULT '',
      is_verified INTEGER DEFAULT 0,
      phone TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS ads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      area TEXT NOT NULL,
      category TEXT NOT NULL,
      purpose TEXT DEFAULT 'For Sale',
      title TEXT NOT NULL,
      price TEXT NOT NULL,
      price_num INTEGER DEFAULT 0,
      size TEXT DEFAULT '',
      size_unit TEXT DEFAULT 'Sq. Yd.',
      bedrooms TEXT DEFAULT '',
      bathrooms TEXT DEFAULT '',
      location_detail TEXT DEFAULT '',
      phone TEXT NOT NULL,
      description TEXT DEFAULT '',
      image_url TEXT NOT NULL,
      images_json TEXT DEFAULT '[]',
      amenities_json TEXT DEFAULT '[]',
      badge TEXT DEFAULT '',
      video_url TEXT DEFAULT '',
      status TEXT DEFAULT 'active',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS favorites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      ad_id INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, ad_id)
    );
    CREATE TABLE IF NOT EXISTS inquiries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ad_id INTEGER NOT NULL,
      seller_id INTEGER NOT NULL,
      buyer_name TEXT NOT NULL,
      buyer_phone TEXT NOT NULL,
      message TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS sponsored_ads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      area TEXT NOT NULL,
      category TEXT NOT NULL,
      image TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Safe migrations if upgrading from v1 realestate.sqlite
  safeAlter("ALTER TABLE users ADD COLUMN account_type TEXT DEFAULT 'dealer'");
  safeAlter("ALTER TABLE users ADD COLUMN agency_name TEXT DEFAULT ''");
  safeAlter("ALTER TABLE users ADD COLUMN is_verified INTEGER DEFAULT 0");
  safeAlter("ALTER TABLE ads ADD COLUMN price_num INTEGER DEFAULT 0");
  safeAlter("ALTER TABLE ads ADD COLUMN size_unit TEXT DEFAULT 'Sq. Yd.'");
  safeAlter("ALTER TABLE ads ADD COLUMN bedrooms TEXT DEFAULT ''");
  safeAlter("ALTER TABLE ads ADD COLUMN bathrooms TEXT DEFAULT ''");
  safeAlter("ALTER TABLE ads ADD COLUMN images_json TEXT DEFAULT '[]'");
  safeAlter("ALTER TABLE ads ADD COLUMN amenities_json TEXT DEFAULT '[]'");
  safeAlter("ALTER TABLE ads ADD COLUMN badge TEXT DEFAULT ''");
  safeAlter("ALTER TABLE ads ADD COLUMN video_url TEXT DEFAULT ''");
  saveDb();
}

// ==================== PUBLIC CONFIG & AUTH ====================

app.get("/api/config", (req, res) => {
  res.json({
    googleClientId: GOOGLE_CLIENT_ID,
    facebookAppId: FACEBOOK_APP_ID,
    areas: AREAS,
    categories: CATEGORIES,
    amenities: AMENITIES
  });
});

app.post("/api/auth/google", async (req, res) => {
  try {
    const { credential, name, email, avatar, account_type, agency_name, phone } = req.body || {};
    if (credential) {
      const payload = decodeJwtPayload(credential);
      if (!payload || !payload.email) return res.status(400).json({ error: "Invalid Google credential" });
      return res.json(upsertOAuthUser({
        provider: "google",
        provider_id: payload.sub,
        name: payload.name || payload.email.split("@")[0],
        email: payload.email,
        avatar: payload.picture || ""
      }));
    }
    if (!email) return res.status(400).json({ error: "Email is required" });
    return res.json(upsertOAuthUser({
      provider: "google",
      provider_id: "google_" + email.toLowerCase(),
      name: (name || email.split("@")[0]).trim(),
      email: email.trim(),
      avatar: avatar || "",
      account_type,
      agency_name,
      phone
    }));
  } catch {
    res.status(500).json({ error: "Google login failed" });
  }
});

app.post("/api/auth/facebook", async (req, res) => {
  try {
    const { accessToken, userID, name, email, avatar, account_type, agency_name, phone } = req.body || {};
    if (accessToken && FACEBOOK_APP_ID && typeof fetch === "function") {
      try {
        const fbRes = await fetch(`https://graph.facebook.com/me?fields=id,name,email,picture&access_token=${encodeURIComponent(accessToken)}`);
        const fbData = await fbRes.json();
        if (fbData && fbData.id) {
          return res.json(upsertOAuthUser({
            provider: "facebook",
            provider_id: fbData.id,
            name: fbData.name || "Facebook User",
            email: fbData.email || `${fbData.id}@facebook.local`,
            avatar: fbData.picture && fbData.picture.data ? fbData.picture.data.url : ""
          }));
        }
      } catch (e) {}
    }
    const finalEmail = (email || (userID ? `${userID}@facebook.local` : "")).trim();
    if (!finalEmail) return res.status(400).json({ error: "Email or Facebook account required" });
    return res.json(upsertOAuthUser({
      provider: "facebook",
      provider_id: userID || "fb_" + finalEmail.toLowerCase(),
      name: (name || finalEmail.split("@")[0]).trim(),
      email: finalEmail,
      avatar: avatar || "",
      account_type,
      agency_name,
      phone
    }));
  } catch {
    res.status(500).json({ error: "Facebook login failed" });
  }
});

app.get("/api/auth/me", requireUser, (req, res) => {
  const user = queryOne("SELECT id, name, email, avatar, provider, account_type, agency_name, is_verified, phone FROM users WHERE id = ?", [req.user.id]);
  if (!user) return res.status(404).json({ error: "User not found" });
  res.json({ user: { ...user, is_admin: OWNER_EMAILS.includes(String(user.email || "").toLowerCase()) } });
});

// ==================== ZAMEEN PROPERTIES API ====================

app.get("/api/ads", (req, res) => {
  const { area, category, purpose, beds, min_price, max_price, sort, q } = req.query;
  let sql = `
    SELECT a.*, u.name AS seller_name, u.agency_name, u.is_verified AS seller_verified
    FROM ads a
    LEFT JOIN users u ON a.user_id = u.id
    WHERE a.status = 'active'
  `;
  const params = [];
  if (area && area !== "All") { sql += " AND LOWER(a.area) = LOWER(?)"; params.push(area.trim()); }
  if (category && category !== "All") { sql += " AND LOWER(a.category) = LOWER(?)"; params.push(category.trim()); }
  if (purpose && purpose !== "All") { sql += " AND LOWER(a.purpose) = LOWER(?)"; params.push(purpose.trim()); }
  if (beds && beds !== "All") { sql += " AND a.bedrooms = ?"; params.push(String(beds)); }
  if (min_price && Number(min_price) > 0) { sql += " AND a.price_num >= ?"; params.push(Number(min_price)); }
  if (max_price && Number(max_price) > 0) { sql += " AND a.price_num <= ?"; params.push(Number(max_price)); }
  if (q && q.trim()) {
    sql += " AND (a.title LIKE ? OR a.location_detail LIKE ? OR a.description LIKE ? OR u.agency_name LIKE ?)";
    const like = `%${q.trim()}%`;
    params.push(like, like, like, like);
  }

  if (sort === "price_asc") sql += " ORDER BY a.price_num ASC, a.id DESC";
  else if (sort === "price_desc") sql += " ORDER BY a.price_num DESC, a.id DESC";
  else sql += " ORDER BY CASE a.badge WHEN 'SUPER HOT' THEN 1 WHEN 'HOT' THEN 2 ELSE 3 END, a.id DESC";

  res.json(queryAll(sql, params).map(formatProperty));
});

app.get("/api/ads/:id", (req, res) => {
  const row = queryOne(`
    SELECT a.*, u.name AS seller_name, u.agency_name, u.is_verified AS seller_verified
    FROM ads a LEFT JOIN users u ON a.user_id = u.id WHERE a.id = ?
  `, [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: "Property not found" });
  res.json(formatProperty(row));
});

app.post("/api/ads", requireUser, (req, res) => {
  const {
    area, category, purpose, title, price, price_num,
    size, size_unit, bedrooms, bathrooms, location_detail,
    phone, description, images, image_data, image_name, amenities
  } = req.body || {};

  const cleanArea = String(area || "Karachi").trim();
  const cleanCat = String(category || "Property").trim();
  const cleanTitle = String(title || "").trim() || `${cleanArea} ${cleanCat}`;
  const cleanPhone = String(phone || "").trim() || extractPhoneFromText(`${cleanTitle} ${description || ""}`);

  const savedImages = [];
  if (Array.isArray(images) && images.length) {
    for (const item of images.slice(0, 6)) {
      const url = saveBase64Image(item.data || item, item.name || cleanTitle);
      if (url) savedImages.push(url);
    }
  } else if (image_data) {
    const url = saveBase64Image(image_data, image_name || cleanTitle);
    if (url) savedImages.push(url);
  }

  const pNum = parsePriceNumber(price, price_num);
  const pText = (price && String(price).trim()) ? String(price).trim() : (formatPkrShort(pNum) || "");
  const status = AUTO_APPROVE_ADS ? "active" : "pending";

  const id = runSql(
    `INSERT INTO ads (
      user_id, area, category, purpose, title, price, price_num,
      size, size_unit, bedrooms, bathrooms, location_detail, phone,
      description, image_url, images_json, amenities_json, badge, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`,
    [
      req.user.id,
      cleanArea,
      cleanCat,
      (purpose || "For Sale").trim(),
      cleanTitle,
      pText,
      pNum,
      String(size || "").trim(),
      String(size_unit || "Sq. Yd.").trim(),
      String(bedrooms || "").trim(),
      String(bathrooms || "").trim(),
      String(location_detail || "").trim(),
      cleanPhone,
      String(description || "").trim(),
      savedImages[0] || "",
      JSON.stringify(savedImages),
      JSON.stringify(Array.isArray(amenities) ? amenities : []),
      status
    ]
  );

  res.json({ ok: true, id, status, images: savedImages });
});


app.put("/api/ads/:id", requireUser, (req, res) => {
  const id = Number(req.params.id);
  const ad = queryOne("SELECT * FROM ads WHERE id = ?", [id]);
  if (!ad) return res.status(404).json({ error: "Ad not found" });
  if (ad.user_id !== req.user.id && req.user.role !== "admin") {
    return res.status(403).json({ error: "You can only edit your own ads." });
  }

  const {
    area, category, purpose, title, price, price_num,
    size, size_unit, bedrooms, bathrooms, location_detail,
    phone, description, images, amenities
  } = req.body || {};

  const cleanArea = String(area !== undefined ? area : ad.area).trim() || ad.area;
  const cleanCat = String(category !== undefined ? category : ad.category).trim() || ad.category;
  const cleanTitle = String(title !== undefined ? title : ad.title).trim() || `${cleanArea} ${cleanCat}`;
  const cleanPhone = String(phone !== undefined ? phone : ad.phone).trim() || extractPhoneFromText(`${cleanTitle} ${description !== undefined ? description : ad.description}`);

  let finalImages = [];
  try { finalImages = JSON.parse(ad.images_json || "[]"); } catch {}
  if (!finalImages.length && ad.image_url) finalImages = [ad.image_url];

  if (Array.isArray(images) && images.length) {
    const uploaded = [];
    for (const item of images.slice(0, 6)) {
      const raw = item && item.data ? item.data : item;
      if (typeof raw === "string" && raw.startsWith("data:image/")) {
        const url = saveBase64Image(raw, (item && item.name) || cleanTitle);
        if (url) uploaded.push(url);
      } else if (typeof raw === "string" && raw.trim()) {
        uploaded.push(raw.trim());
      }
    }
    if (uploaded.length) finalImages = uploaded;
  }

  const pNum = parsePriceNumber(price !== undefined ? price : ad.price, price_num);
  const pText = (price !== undefined && String(price).trim())
    ? String(price).trim()
    : (price === "" ? "" : (formatPkrShort(pNum) || ""));

  const finalAmenities = Array.isArray(amenities) ? JSON.stringify(amenities) : (ad.amenities_json || "[]");

  runSql(
    `UPDATE ads SET
      area = ?, category = ?, purpose = ?, title = ?, price = ?, price_num = ?,
      size = ?, size_unit = ?, bedrooms = ?, bathrooms = ?, location_detail = ?,
      phone = ?, description = ?, image_url = ?, images_json = ?, amenities_json = ?
     WHERE id = ?`,
    [
      cleanArea,
      cleanCat,
      String(purpose !== undefined ? purpose : ad.purpose).trim() || "For Sale",
      cleanTitle,
      pText,
      pNum,
      String(size !== undefined ? size : ad.size).trim(),
      String(size_unit !== undefined ? size_unit : ad.size_unit).trim() || "Sq. Yd.",
      String(bedrooms !== undefined ? bedrooms : ad.bedrooms).trim(),
      String(bathrooms !== undefined ? bathrooms : ad.bathrooms).trim(),
      String(location_detail !== undefined ? location_detail : ad.location_detail).trim(),
      cleanPhone,
      String(description !== undefined ? description : ad.description).trim(),
      finalImages[0] || "",
      JSON.stringify(finalImages),
      finalAmenities,
      id
    ]
  );

  res.json({ ok: true, id, images: finalImages });
});

app.delete("/api/ads/:id", requireUser, (req, res) => {
  const ad = queryOne("SELECT * FROM ads WHERE id = ?", [Number(req.params.id)]);
  if (!ad) return res.status(404).json({ error: "Ad not found" });
  if (ad.user_id !== req.user.id) return res.status(403).json({ error: "You can only delete your own ads." });
  runSql("DELETE FROM ads WHERE id = ?", [ad.id]);
  res.json({ ok: true });
});

// ==================== DEALER DASHBOARD (MY ADS & LEADS) ====================

app.get("/api/my-ads", requireUser, (req, res) => {
  const rows = queryAll("SELECT * FROM ads WHERE user_id = ? ORDER BY id DESC", [req.user.id]);
  res.json(rows.map(formatProperty));
});

app.get("/api/my-leads", requireUser, (req, res) => {
  const rows = queryAll(`
    SELECT i.*, a.title AS ad_title, a.area, a.category
    FROM inquiries i
    LEFT JOIN ads a ON i.ad_id = a.id
    WHERE i.seller_id = ?
    ORDER BY i.id DESC
  `, [req.user.id]);
  res.json(rows);
});

// ==================== SAVED / FAVORITES & INQUIRIES ====================

app.get("/api/favorites", requireUser, (req, res) => {
  const rows = queryAll(`
    SELECT a.*, u.name AS seller_name, u.agency_name, u.is_verified AS seller_verified
    FROM favorites f
    JOIN ads a ON f.ad_id = a.id
    LEFT JOIN users u ON a.user_id = u.id
    WHERE f.user_id = ?
    ORDER BY f.id DESC
  `, [req.user.id]);
  res.json(rows.map(formatProperty));
});

app.post("/api/favorites/:adId", requireUser, (req, res) => {
  const adId = Number(req.params.adId);
  const exists = queryOne("SELECT id FROM favorites WHERE user_id = ? AND ad_id = ?", [req.user.id, adId]);
  if (exists) {
    runSql("DELETE FROM favorites WHERE id = ?", [exists.id]);
    return res.json({ saved: false });
  }
  runSql("INSERT OR IGNORE INTO favorites (user_id, ad_id) VALUES (?, ?)", [req.user.id, adId]);
  res.json({ saved: true });
});

app.post("/api/inquiries", (req, res) => {
  const { ad_id, buyer_name, buyer_phone, message } = req.body || {};
  if (!ad_id || !buyer_name || !buyer_phone) {
    return res.status(400).json({ error: "Name and phone number are required." });
  }
  const ad = queryOne("SELECT id, user_id FROM ads WHERE id = ?", [Number(ad_id)]);
  if (!ad) return res.status(404).json({ error: "Property not found." });
  const id = runSql(
    "INSERT INTO inquiries (ad_id, seller_id, buyer_name, buyer_phone, message) VALUES (?, ?, ?, ?, ?)",
    [ad.id, ad.user_id, buyer_name.trim(), buyer_phone.trim(), String(message || "").trim()]
  );
  res.json({ ok: true, id });
});

// ==================== SUPER ADMIN MODERATION API ====================

app.post("/api/admin/login", (req, res) => {
  const { email, password } = req.body || {};
  if (String(email || "").trim().toLowerCase() !== ADMIN_EMAIL || String(password || "") !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: "Invalid admin email or password." });
  }
  const token = jwt.sign({ role: "admin", email: ADMIN_EMAIL }, JWT_SECRET, { expiresIn: "7d" });
  res.json({ token, email: ADMIN_EMAIL });
});

app.get("/api/admin/overview", requireAdmin, (req, res) => {
  res.json({
    stats: {
      total_ads: queryOne("SELECT COUNT(*) AS c FROM ads").c,
      active_ads: queryOne("SELECT COUNT(*) AS c FROM ads WHERE status = 'active'").c,
      pending_ads: queryOne("SELECT COUNT(*) AS c FROM ads WHERE status = 'pending'").c,
      dealers: queryOne("SELECT COUNT(*) AS c FROM users").c,
      inquiries: queryOne("SELECT COUNT(*) AS c FROM inquiries").c
    },
    ads: queryAll(`
      SELECT a.*, u.name AS seller_name, u.agency_name, u.email AS seller_email, u.is_verified AS seller_verified
      FROM ads a LEFT JOIN users u ON a.user_id = u.id ORDER BY a.id DESC
    `).map(formatProperty),
    users: queryAll("SELECT id, name, email, provider, account_type, agency_name, is_verified, phone, created_at FROM users ORDER BY id DESC"),
    inquiries: queryAll(`
      SELECT i.*, a.title AS ad_title, a.area, a.category
      FROM inquiries i LEFT JOIN ads a ON i.ad_id = a.id ORDER BY i.id DESC LIMIT 100
    `)
  });
});



app.post("/api/admin/upload-video", requireAdmin, express.raw({ type: "*/*", limit: "250mb" }), (req, res) => {
  try {
    if (!req.body || !req.body.length) return res.status(400).json({ error: "Empty video file." });
    const origName = String(req.query.name || "video.mp4");
    let ext = path.extname(origName).replace(".", "").toLowerCase();
    if (!["mp4", "webm", "mov", "m4v", "ogg", "mkv"].includes(ext)) ext = "mp4";
    const safe = origName.replace(/\.[^.]+$/, "").replace(/[^a-z0-9]/gi, "_").slice(0, 28) || "video";
    const filename = `${Date.now()}_${Math.floor(Math.random() * 9999)}_${safe}.${ext}`;
    fs.writeFileSync(path.join(ADS_IMG_DIR, filename), req.body);
    res.json({ ok: true, video_url: `/images/user_ads/${filename}` });
  } catch (e) {
    res.status(500).json({ error: "Video upload failed: " + e.message });
  }
});

app.post("/api/admin/ads", requireAdmin, (req, res) => {
  const {
    area, category, purpose, title, price, price_num,
    size, size_unit, bedrooms, bathrooms, location_detail,
    phone, description, images, image_urls, video_url, video_data, video_name, badge
  } = req.body || {};

  const cleanArea = String(area || "Karachi").trim();
  const cleanCat = String(category || "Property").trim();
  const cleanTitle = String(title || "").trim() || `${cleanArea} ${cleanCat}`;
  const cleanPhone = String(phone || "").trim() || extractPhoneFromText(`${cleanTitle} ${description || ""}`);

  const savedImages = collectMediaImages(images, image_urls, cleanTitle);
  let finalVideo = extractVideoSrc(video_url);
  if (video_data) {
    const savedVid = saveBase64Video(video_data, video_name || cleanTitle);
    if (savedVid) finalVideo = savedVid;
  }

  const adminEmail = String(req.admin.email || ADMIN_EMAIL).toLowerCase();
  let owner = queryOne("SELECT id FROM users WHERE email = ?", [adminEmail]);
  if (!owner) {
    const uid = runSql(
      "INSERT INTO users (name, email, provider, account_type, agency_name, is_verified, phone) VALUES (?, ?, 'admin', 'agency', 'Official Admin', 1, ?)",
      ["Admin", adminEmail, cleanPhone]
    );
    owner = { id: uid };
  }

  const pNum = parsePriceNumber(price, price_num);
  const pText = (price && String(price).trim()) ? String(price).trim() : (formatPkrShort(pNum) || "");

  const id = runSql(
    `INSERT INTO ads (
      user_id, area, category, purpose, title, price, price_num,
      size, size_unit, bedrooms, bathrooms, location_detail, phone,
      description, image_url, images_json, amenities_json, badge, video_url, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, 'active')`,
    [
      owner.id,
      cleanArea,
      cleanCat,
      (purpose || "For Sale").trim(),
      cleanTitle,
      pText,
      pNum,
      String(size || "").trim(),
      String(size_unit || "Sq. Yd.").trim(),
      String(bedrooms || "").trim(),
      String(bathrooms || "").trim(),
      String(location_detail || "").trim(),
      cleanPhone,
      String(description || "").trim(),
      savedImages[0] || "",
      JSON.stringify(savedImages),
      String(badge || "").trim(),
      finalVideo
    ]
  );

  res.json({ ok: true, id, images: savedImages, video_url: finalVideo });
});


app.put("/api/admin/ads/:id", requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const ad = queryOne("SELECT * FROM ads WHERE id = ?", [id]);
  if (!ad) return res.status(404).json({ error: "Ad not found" });

  const {
    area, category, purpose, title, price, price_num,
    size, size_unit, bedrooms, bathrooms, location_detail,
    phone, description, images, image_urls, video_url, video_data, video_name, badge
  } = req.body || {};

  const cleanArea = String(area !== undefined ? area : ad.area).trim() || ad.area;
  const cleanCat = String(category !== undefined ? category : ad.category).trim() || ad.category;
  const cleanTitle = String(title !== undefined ? title : ad.title).trim() || `${cleanArea} ${cleanCat}`;
  const cleanPhone = String(phone !== undefined ? phone : ad.phone).trim() || extractPhoneFromText(`${cleanTitle} ${description !== undefined ? description : ad.description}`);

  let finalImages = [];
  try { finalImages = JSON.parse(ad.images_json || "[]"); } catch {}
  if (!finalImages.length && ad.image_url) finalImages = [ad.image_url];

  const incoming = collectMediaImages(images, image_urls, cleanTitle);
  if (incoming.length) finalImages = incoming;

  let finalVideo = video_url !== undefined ? extractVideoSrc(video_url) : String(ad.video_url || "");
  if (video_data) {
    const savedVid = saveBase64Video(video_data, video_name || cleanTitle);
    if (savedVid) finalVideo = savedVid;
  }

  const pNum = parsePriceNumber(price !== undefined ? price : ad.price, price_num);
  const pText = (price !== undefined && String(price).trim())
    ? String(price).trim()
    : (price === "" ? "" : (formatPkrShort(pNum) || ""));

  runSql(
    `UPDATE ads SET
      area = ?, category = ?, purpose = ?, title = ?, price = ?, price_num = ?,
      size = ?, size_unit = ?, bedrooms = ?, bathrooms = ?, location_detail = ?,
      phone = ?, description = ?, image_url = ?, images_json = ?, badge = ?, video_url = ?
     WHERE id = ?`,
    [
      cleanArea,
      cleanCat,
      String(purpose !== undefined ? purpose : ad.purpose).trim() || "For Sale",
      cleanTitle,
      pText,
      pNum,
      String(size !== undefined ? size : ad.size).trim(),
      String(size_unit !== undefined ? size_unit : ad.size_unit).trim() || "Sq. Yd.",
      String(bedrooms !== undefined ? bedrooms : ad.bedrooms).trim(),
      String(bathrooms !== undefined ? bathrooms : ad.bathrooms).trim(),
      String(location_detail !== undefined ? location_detail : ad.location_detail).trim(),
      cleanPhone,
      String(description !== undefined ? description : ad.description).trim(),
      finalImages[0] || "",
      JSON.stringify(finalImages),
      String(badge !== undefined ? badge : ad.badge).trim(),
      finalVideo,
      id
    ]
  );

  res.json({ ok: true, id, images: finalImages, video_url: finalVideo });
});

app.patch("/api/admin/ads/:id", requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const { status, badge } = req.body || {};
  if (status !== undefined) runSql("UPDATE ads SET status = ? WHERE id = ?", [status, id]);
  if (badge !== undefined) runSql("UPDATE ads SET badge = ? WHERE id = ?", [badge, id]);
  res.json({ ok: true });
});

app.delete("/api/admin/ads/:id", requireAdmin, (req, res) => {
  runSql("DELETE FROM ads WHERE id = ?", [Number(req.params.id)]);
  res.json({ ok: true });
});

app.patch("/api/admin/users/:id/verify", requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const { is_verified } = req.body || {};
  runSql("UPDATE users SET is_verified = ? WHERE id = ?", [is_verified ? 1 : 0, id]);
  res.json({ ok: true });
});


// ==================== SPONSORED DISPLAY ADS API ====================

app.get("/api/sponsored", (req, res) => {
  const { area, category } = req.query;
  let sql = "SELECT * FROM sponsored_ads WHERE 1=1";
  const params = [];
  if (area && area !== "All") { sql += " AND LOWER(area) = LOWER(?)"; params.push(area.trim()); }
  if (category) { sql += " AND LOWER(category) = LOWER(?)"; params.push(category.trim()); }
  sql += " ORDER BY id DESC";
  res.json(queryAll(sql, params));
});

app.get("/api/admin/sponsored", requireAdmin, (req, res) => {
  res.json(queryAll("SELECT * FROM sponsored_ads ORDER BY id DESC"));
});

app.post("/api/admin/sponsored", requireAdmin, (req, res) => {
  const { area, category, image_data, image_name, image_url } = req.body || {};
  const cleanArea = String(area || "Defence").trim();
  const cleanCat = String(category || "All").trim();
  let finalImg = String(image_url || "").trim();
  if (image_data && String(image_data).startsWith("data:image/")) {
    const saved = saveBase64Image(image_data, image_name || "sponsored");
    if (saved) finalImg = saved;
  }
  if (!finalImg) return res.status(400).json({ error: "Please upload an image or paste an image path/URL." });
  const id = runSql(
    "INSERT INTO sponsored_ads (area, category, image) VALUES (?, ?, ?)",
    [cleanArea, cleanCat, finalImg]
  );
  res.json({ ok: true, id, area: cleanArea, category: cleanCat, image: finalImg });
});

app.delete("/api/admin/sponsored/:id", requireAdmin, (req, res) => {
  runSql("DELETE FROM sponsored_ads WHERE id = ?", [Number(req.params.id)]);
  res.json({ ok: true });
});


// ==================== DATA.JS (WHATSAPP / FB COPY-PASTE ADS) API ====================

const DATA_JS_PATH = path.join(__dirname, "data.js");

const vm = require("vm");

function readDataJs() {
  if (!fs.existsSync(DATA_JS_PATH)) return [];
  try {
    const raw = fs.readFileSync(DATA_JS_PATH, "utf8");
    const sandbox = {};
    vm.runInNewContext(raw + "\n;__out = typeof propertiesData !== 'undefined' ? propertiesData : [];", sandbox);
    return Array.isArray(sandbox.__out) ? sandbox.__out : [];
  } catch (e) {
    console.error("Failed to parse data.js:", e.message);
    return [];
  }
}

function writeDataJs(arr) {
  const content = "const propertiesData = " + JSON.stringify(arr, null, 2) + ";\n";
  fs.writeFileSync(DATA_JS_PATH, content, "utf8");
}

function todayShortDate() {
  const d = new Date();
  return `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(-2)}`;
}

app.get("/api/admin/data-ads", requireAdmin, (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  const area = String(req.query.area || "").trim().toLowerCase();
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(10, parseInt(req.query.limit, 10) || 30));

  const all = readDataJs();
  const indexed = all.map((item, idx) => ({ ...item, _index: idx }));

  const filtered = indexed.filter(item => {
    if (area && area !== "all" && String(item.area || "").toLowerCase() !== area) return false;
    if (!q) return true;
    const hay = `${item.title || ""} ${item.area || ""} ${item.category || ""} ${item.location || ""} ${item.details || ""} ${item.price || ""} ${item.contact || ""} ${item.date || ""}`.toLowerCase();
    return hay.includes(q);
  });

  const total = filtered.length;
  const start = (page - 1) * limit;
  const items = filtered.slice(start, start + limit);
  res.json({ total, total_all: all.length, page, limit, items });
});

app.post("/api/admin/data-ads", requireAdmin, (req, res) => {
  const b = req.body || {};
  const area = String(b.area || "Defence").trim();
  const category = String(b.category || "Plot").trim();
  const purpose = String(b.purpose || "Sale").trim();
  const details = String(b.details || "").trim();
  const title = String(b.title || "").trim() || `${area} ${category} (${purpose})`;
  const location = String(b.location || "").trim() || `${area}, Karachi`;
  const size = String(b.size || "").trim() || "Check Details";
  const price = String(b.price || "").trim() || "Demand on Call";
  const contact = String(b.contact || "").trim() || extractPhoneFromText(`${title} ${details}`) || "Contact Dealer";
  const date = String(b.date || "").trim() || todayShortDate();

  const all = readDataJs();
  const newItem = { date, area, category, purpose, title, location, size, details, price, contact };
  all.unshift(newItem);
  writeDataJs(all);
  res.json({ ok: true, item: { ...newItem, _index: 0 }, total: all.length });
});

app.put("/api/admin/data-ads/:index", requireAdmin, (req, res) => {
  const idx = parseInt(req.params.index, 10);
  const all = readDataJs();
  if (isNaN(idx) || idx < 0 || idx >= all.length) {
    return res.status(404).json({ error: "Ad not found in data.js" });
  }
  const b = req.body || {};
  const prev = all[idx];
  all[idx] = {
    date: String(b.date !== undefined ? b.date : prev.date || todayShortDate()).trim(),
    area: String(b.area !== undefined ? b.area : prev.area || "Defence").trim(),
    category: String(b.category !== undefined ? b.category : prev.category || "Plot").trim(),
    purpose: String(b.purpose !== undefined ? b.purpose : prev.purpose || "Sale").trim(),
    title: String(b.title !== undefined ? b.title : prev.title || "").trim(),
    location: String(b.location !== undefined ? b.location : prev.location || "").trim(),
    size: String(b.size !== undefined ? b.size : prev.size || "").trim(),
    details: String(b.details !== undefined ? b.details : prev.details || "").trim(),
    price: String(b.price !== undefined ? b.price : prev.price || "").trim(),
    contact: String(b.contact !== undefined ? b.contact : prev.contact || "").trim()
  };
  writeDataJs(all);
  res.json({ ok: true, item: { ...all[idx], _index: idx } });
});

app.delete("/api/admin/data-ads/:index", requireAdmin, (req, res) => {
  const idx = parseInt(req.params.index, 10);
  const all = readDataJs();
  if (isNaN(idx) || idx < 0 || idx >= all.length) {
    return res.status(404).json({ error: "Ad not found in data.js" });
  }
  all.splice(idx, 1);
  writeDataJs(all);
  res.json({ ok: true, total: all.length });
});



// ==================== SMART KARACHI AREA & CATEGORY DETECTOR (133+ AREAS) ====================
const AREA_PATTERNS = [
  ["DHA City", /\b(dha\s*city|dck)\b/i],
  ["Bahria Town", /\b(bahria\s*town|btk|precinct\s*\d|quaid\s*villa|ali\s*block|aliblock)\b/i],
  ["Karachi Admin Society", /\b(karachi\s*admin|kaechs|admin\s*society)\b/i],
  ["North Nazimabad", /\b(north\s*nazimabad|hyderi|block\s*[a-w]\s*north\s*nazimabad)\b/i],
  ["Naya Nazimabad", /\b(naya\s*nazimabad)\b/i],
  ["Nazimabad", /\b(nazimabad)\b/i],
  ["Federal B Area", /\b(federal\s*b\s*area|f\.?\s*b\.?\s*area|fb\s*area|water\s*pump)\b/i],
  ["North Karachi", /\b(north\s*karachi|power\s*house|nagan)\b/i],
  ["New Karachi", /\b(new\s*karachi|up\s*more)\b/i],
  ["Gulshan-e-Maymar", /\b(gulshan[\s-]*e[\s-]*maymar|maymar|meymar)\b/i],
  ["Gulshan-e-Jamal", /\b(gulshan[\s-]*e[\s-]*jamal)\b/i],
  ["Gulshan-e-Hadeed", /\b(gulshan[\s-]*e[\s-]*hadeed)\b/i],
  ["Gulshan", /\b(gulshan[\s-]*e[\s-]*iqbal|gulshan\s*block|disco\s*bakery|rashid\s*minhas)\b/i],
  ["Johar", /\b(gulistan[\s-]*e[\s-]*(johar|jauhar)|gulestane[\s-]*johar|johar\s*block|jauhar\s*block|kamran\s*chowrangi|safoora|saffora|johar\s*chowrangi|jauhar\s*chowrangi)\b/i],
  ["Saadi Town", /\b(saadi\s*town)\b/i],
  ["Saadi Garden", /\b(saadi\s*garden)\b/i],
  ["Kaneez Fatima Society", /\b(kaneez\s*fatima)\b/i],
  ["Gulzar-e-Hijri", /\b(gulzar[\s-]*e[\s-]*hijri)\b/i],
  ["Scheme 33", /\b(scheme[\s-]*33|scheeme[\s-]*33|capital\s*society|sadaf\s*cooperative|rim\s*jhim|al\s*hira\s*new\s*city)\b/i],
  ["Model Colony", /\b(model\s*colony|kazimabad|jannat[\s-]*ul[\s-]*barkat)\b/i],
  ["Malir Cantt", /\b(malir\s*cantt)\b/i],
  ["Malir", /\b(malir|jamia\s*millia|kala\s*board|malir\s*halt)\b/i],
  ["Shah Faisal Colony", /\b(shah\s*faisal\s*colony|drigh\s*road)\b/i],
  ["PECHS", /\b(p\.?\s*e\.?\s*c\.?\s*h\.?\s*s\.?|pechs)\b/i],
  ["Bahadurabad", /\b(bahadurabad|bahdurabad)\b/i],
  ["Tariq Road", /\b(tariq\s*road)\b/i],
  ["Shaheed-e-Millat", /\b(shaheed[\s-]*e[\s-]*millat)\b/i],
  ["Shahrah-e-Faisal", /\b(shahrah[\s-]*e[\s-]*faisal|shahrah\s*faisal|fortune\s*tower|paf\s*base\s*faisal|airport\s*residency)\b/i],
  ["Shahrah-e-Quaideen", /\b(shahrah[\s-]*e[\s-]*quaideen)\b/i],
  ["Airport", /\b(star\s*gate|caa\s*colony|karachi\s*airport)\b/i],
  ["BMCHS", /\b(bmchs|bihar\s*muslim)\b/i],
  ["SMCHS", /\b(smchs|sindhi\s*muslim)\b/i],
  ["MACHS", /\b(machs|muhammad\s*ali\s*society)\b/i],
  ["KCHS", /\b(kchs)\b/i],
  ["DMCHS", /\b(dmchs|delhi\s*mercantile)\b/i],
  ["CP & Berar Society", /\b(cp\s*&?\s*berar|cp\s*berar|amir\s*khusro)\b/i],
  ["Adamjee Nagar", /\b(adamjee\s*nagar)\b/i],
  ["Kokan Society", /\b(kokan\s*society)\b/i],
  ["Al-Hamra Society", /\b(al[\s-]*hamra\s*society)\b/i],
  ["Banglore Town", /\b(banglore\s*town)\b/i],
  ["Overseas Society", /\b(overseas\s*coop|overseas\s*society)\b/i],
  ["KDA Scheme 1-A", /\b(kda\s*scheme\s*1[\s-]*a)\b/i],
  ["KDA Scheme 1", /\b(kda\s*scheme\s*1)\b/i],
  ["Karsaz", /\b(karsaz)\b/i],
  ["Navy Housing Scheme", /\b(navy\s*housing|nhs)\b/i],
  ["Falcon Complex", /\b(falcon\s*complex)\b/i],
  ["Nursery", /\b(nursery)\b/i],
  ["Dhoraji", /\b(dhoraji)\b/i],
  ["Sharfabad", /\b(sharfabad)\b/i],
  ["Baloch Colony Society", /\b(baloch\s*colony\s*society)\b/i],
  ["Baloch Colony", /\b(baloch\s*colony)\b/i],
  ["Hill Park", /\b(hill\s*park)\b/i],
  ["Tipu Sultan Road", /\b(tipu\s*sultan\s*road)\b/i],
  ["Khalid Bin Waleed Road", /\b(khalid\s*bin\s*waleed)\b/i],
  ["Dalmia", /\b(dalmia|shanti\s*nagar)\b/i],
  ["University Road", /\b(university\s*road)\b/i],
  ["Abul Hasan Isphahani Road", /\b(isphahani\s*road|abul\s*hasan)\b/i],
  ["Sachal Goth", /\b(sachal\s*goth)\b/i],
  ["Pehlwan Goth", /\b(pehlwan\s*goth)\b/i],
  ["Mosamiyat", /\b(mosamiyat)\b/i],
  ["Surjani Town", /\b(surjani\s*town|surjani)\b/i],
  ["Taiser Town", /\b(taiser\s*town)\b/i],
  ["Ahsanabad", /\b(ahsanabad)\b/i],
  ["Buffer Zone", /\b(buffer\s*zone|bufferzone)\b/i],
  ["Shadman Town", /\b(shadman\s*town)\b/i],
  ["Sakhi Hassan", /\b(sakhi\s*hassan)\b/i],
  ["Gulberg", /\b(gulberg)\b/i],
  ["Ancholi", /\b(ancholi)\b/i],
  ["Azizabad", /\b(azizabad)\b/i],
  ["Karimabad", /\b(karimabad)\b/i],
  ["Ayesha Manzil", /\b(ayesha\s*manzil)\b/i],
  ["Sohrab Goth", /\b(sohrab\s*goth)\b/i],
  ["Liaquatabad", /\b(liaquatabad)\b/i],
  ["Paposh Nagar", /\b(paposh\s*nagar)\b/i],
  ["Gulbahar", /\b(gulbahar|golimar)\b/i],
  ["Rizvia Society", /\b(rizvia\s*society)\b/i],
  ["PIB Colony", /\b(pib\s*colony)\b/i],
  ["Jamshed Road", /\b(jamshed\s*road|jamshed\s*quarters|newtown\s*masjid)\b/i],
  ["Martin Quarters", /\b(martin\s*quarters)\b/i],
  ["Teen Hatti", /\b(teen\s*hatti)\b/i],
  ["Lasbela", /\b(lasbela)\b/i],
  ["Patel Para", /\b(patel\s*para)\b/i],
  ["Soldier Bazar", /\b(soldier\s*bazar|soldier\s*bazaar)\b/i],
  ["Garden", /\b(garden\s*west|garden\s*east|ali\s*bhai\s*auditorium)\b/i],
  ["Numaish", /\b(numaish)\b/i],
  ["Saddar", /\b(saddar|reno\s*center)\b/i],
  ["Burns Road", /\b(burns\s*road)\b/i],
  ["Civil Lines", /\b(civil\s*lines)\b/i],
  ["Bath Island", /\b(bath\s*island|bath\s*i\s*land|bathisland)\b/i],
  ["Frere Town", /\b(frere\s*town|ferer\s*town)\b/i],
  ["Gizri", /\b(gizri)\b/i],
  ["Delhi Colony", /\b(delhi\s*colony)\b/i],
  ["Punjab Colony", /\b(punjab\s*colony)\b/i],
  ["Boat Basin", /\b(boat\s*basin)\b/i],
  ["I.I. Chundrigar Road", /\b(chundrigar\s*road)\b/i],
  ["Bolton Market", /\b(bolton\s*market|jodia\s*bazar)\b/i],
  ["Kharadar", /\b(kharadar)\b/i],
  ["Mithadar", /\b(mithadar)\b/i],
  ["Ranchore Line", /\b(ranchore\s*line)\b/i],
  ["Lyari", /\b(lyari)\b/i],
  ["Kemari", /\b(kemari)\b/i],
  ["Hawksbay", /\b(hawksbay|mauripur)\b/i],
  ["Shershah", /\b(shershah)\b/i],
  ["SITE Area", /\b(site\s*area|site\s*town)\b/i],
  ["Metroville", /\b(metroville)\b/i],
  ["Orangi Town", /\b(orangi\s*town)\b/i],
  ["Baldia Town", /\b(baldia\s*town)\b/i],
  ["Manghopir", /\b(manghopir)\b/i],
  ["Gadap Town", /\b(gadap\s*town)\b/i],
  ["Saudabad", /\b(saudabad)\b/i],
  ["Khokhrapar", /\b(khokhrapar)\b/i],
  ["Quaidabad", /\b(quaidabad)\b/i],
  ["Korangi Industrial Area", /\b(korangi\s*industrial)\b/i],
  ["Korangi", /\b(korangi)\b/i],
  ["Mehran Town", /\b(mehran\s*town)\b/i],
  ["Landhi", /\b(landhi)\b/i],
  ["Shah Latif Town", /\b(shah\s*latif\s*town)\b/i],
  ["Bin Qasim", /\b(bin\s*qasim|steel\s*town)\b/i],
  ["Port Qasim", /\b(port\s*qasim)\b/i],
  ["Ibrahim Hyderi", /\b(ibrahim\s*hyderi)\b/i],
  ["Qayyumabad", /\b(qayyumabad)\b/i],
  ["Defence View", /\b(defence\s*view)\b/i],
  ["Mehmoodabad", /\b(mehmoodabad)\b/i],
  ["Akhtar Colony", /\b(akhtar\s*colony)\b/i],
  ["Manzoor Colony", /\b(manzoor\s*colony)\b/i],
  ["Azam Basti", /\b(azam\s*basti)\b/i],
  ["Askari", /\b(askari\s*[1-5]|askari\s*iv|askari\s*v)\b/i],
  ["ASF City", /\b(asf\s*city)\b/i],
  ["Commander City", /\b(commander\s*city)\b/i],
  ["Super Highway", /\b(super\s*highway|m-9)\b/i],
  ["Clifton", /\b(clifton|cliffton|ocean\s*mall|mohatta\s*palace|chapal\s*luxury|sea\s*view)\b/i],
  ["Defence", /\b(dha|defence|phase\s*[1-8]|phase\s*v|phase\s*vi|phase\s*vii|phase\s*viii|bukhari|bokhari|zulfiqar|zuliqar|murtaza|murtuza|badar|sehar|rahat|ittehad|sahil|khyber|muhafiz|mahafiz|shamsheer|shujaat|qasim|nishat|nishad|khalid\s*comm|tariq\s*comm|muslim\s*comm|peninsula|pensula|emaar|emmar|creek\s*vista|zamzama|d[\s-]*cutting|coastal|khadda\s*market|zafar\s*shaheed|akram\s*shaheed|ayubi|ayyubia|darakshan|badban|tanzeem|arafat|florida\s*homes)\b/i]
];

function detectKarachiArea(text) {
  const s = String(text || "");
  for (const [areaName, regex] of AREA_PATTERNS) {
    if (regex.test(s)) return areaName;
  }
  return "Defence";
}

function detectKarachiCategory(text) {
  const s = String(text || "");
  const low = s.toLowerCase();
  const firstLines = s.split(/\r?\n|\|/).slice(0, 3).join(" ").toLowerCase();

  // Only mark as Requirement if it's actually a buyer/tenant requirement, NOT "family required" or "offer required"
  const isRealRequirement = (
    /\b(urgent\s*requirement|plot\s*required|bungalow\s*required|flat\s*required|house\s*required|office\s*required|shop\s*required|required\s*for\s*rent|required\s*to\s*purchase|required\s*\d+\s*(yd|yard|sq)|require\s*\d+\s*(yd|yard|sq)|looking\s*for\s*a\s*(flat|house|plot|bungalow|portion|office|shop))\b/i.test(firstLines)
  ) && !/\b(family\s*required|offer\s*required|covering\s*required)\b/i.test(firstLines);

  if (isRealRequirement) return "Requirement";
  if (/\b(portion|upper\s*portion|ground\s*floor\s*for\s*rent|first\s*floor\s*for\s*rent|ground\s*floor\s*cottage)\b/i.test(low)) return "Portion";
  if (/\b(mezzanine)\b/i.test(low)) return "Mezzanine";
  if (/\b(office|offices|fortune\s*tower|al-tijarah|business\s*center)\b/i.test(low) && !/\b(flat|apartment|bungalow|house)\b/i.test(firstLines)) return "Office";
  if (/\b(shop|shops|showroom|show\s*room)\b/i.test(firstLines)) return "Shop";
  if (/\b(apartment|appartment|flat|flats|penthouse|pent\s*house|studio|emaar|emmar|creek\s*vista|residency|sky\s*rise|heaven\s*pride)\b/i.test(low)) return "Apartment";
  if (/\b(bungalow|banglow|house|villa|cottage)\b/i.test(low)) return "Bungalow";
  if (/\b(commercial|comm|building|petrol\s*pump)\b/i.test(low) && !/\bplot\b/i.test(low)) return "Commercial for Sale";
  return "Plot";
}

app.post("/api/admin/import-whatsapp", requireAdmin, (req, res) => {
  try {
    const rawChat = String((req.body && req.body.text) || "");
    if (!rawChat.trim()) return res.status(400).json({ error: "Empty WhatsApp chat text." });

    const msgRegex = /^\[(\d{1,2}\/\d{1,2}\/\d{2}),\s*[^\]]+\]\s*([^:]+):\s*(.*)$/;
    const messages = [];
    let current = null;
    for (const line of rawChat.split(/\r?\n/)) {
      const m = line.match(msgRegex);
      if (m) {
        if (current) messages.push(current);
        current = { date: m[1].trim(), sender: m[2].trim(), text: m[3].trim() };
      } else if (current) {
        current.text += "\n" + line;
      }
    }
    if (current) messages.push(current);

    const existing = readDataJs();
    const seen = new Set(existing.map(a => String(a.details || a.title || "").toLowerCase().replace(/\s+/g, " ").slice(0, 120)));

    const reKeywords = [
      "plot","yard","yd","sqft","sq.ft","sq ft","bungalow","banglow","house","flat",
      "apartment","appartment","office","shop","showroom","mezzanine","portion",
      "commercial","comm","dha","clifton","bahria","scheme 33","johar","jauhar","gulshan",
      "sector","precinct","demand","rent","sale","sell","required","require","building",
      "penthouse","pent house","emaar","villa","floor","model colony","nazimabad","malir",
      "pechs","saddar","garden","jamshed","kaechs","cottage"
    ];
    const junkPhrases = [
      "security code changed","waiting for this message","heartiest congratulations",
      "number and price","islamabad cda plot","جمعہ کے دن کا درود"
    ];

    const newAds = [];
    for (const msg of messages) {
      let txt = msg.text
        .replace(/\[Forwarded\]\s*/gi, "")
        .replace(/<(image|video) omitted>\s*/gi, "")
        .replace(/<album message>\s*/gi, "")
        .replace(/@⁨all⁩|@all/gi, "")
        .trim();

      if (!txt || txt.length < 15) continue;
      if (txt.startsWith("/9j/") || txt.slice(0, 40).toLowerCase().includes("base64")) continue;
      const low = txt.toLowerCase();
      if ((low.startsWith("http://") || low.startsWith("https://")) && txt.split(/\s+/).length <= 2) continue;
      if (junkPhrases.some(jp => low.includes(jp))) continue;
      if (!reKeywords.some(k => low.includes(k))) continue;

      const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      const details = lines.join(" | ");
      const key = details.toLowerCase().replace(/\s+/g, " ").slice(0, 120);
      if (seen.has(key)) continue;
      seen.add(key);

      let title = (lines[0] || "Karachi Property").slice(0, 95);
      if (title.toLowerCase().startsWith("(bismillah") && lines.length > 1) title = lines[1].slice(0, 95);

      const fullSearchText = `${msg.sender} ${txt}`;
      const area = detectKarachiArea(fullSearchText);
      const category = detectKarachiCategory(txt);
      const purpose = category === "Requirement" ? "Required"
        : ((low.includes("for rent") || low.includes("4 rent") || low.includes("rent demand") || /\brent\s*[:=]?\s*\d/i.test(low)) && !low.includes("for sale") ? "Rent" : "Sale");

      const sizeM = txt.match(/\b(\d{2,5}(?:\s*\+\s*\d{2,5})?(?:\.\d+)?\s*(?:sq\.?\s*y(?:ar)?ds?|sq\.?\s*yds?|yards?|yrds?|yds?|yrd|sq\.?\s*ft\.?|sqft|sqrfit|marla|kanal|gaz))\b/i);
      const size = sizeM ? sizeM[1].trim() : "Check Details";

      const priceM = txt.match(/(?:demand|dem|price|asking|rent|budget)\s*[:=@-]?\s*([^\n|]{2,35})/i);
      let price = "Demand on Call";
      if (priceM) {
        const v = priceM[1].trim().replace(/^[ .:-?!*]+|[ .:-?!*]+$/g, "");
        if (v && !v.toLowerCase().startsWith("on call")) price = v;
      }

      const contact = extractPhoneFromText(txt) || msg.sender;
      newAds.push({ date: msg.date, area, category, purpose, title, location: `${area}, Karachi`, size, details, price, contact });
    }

    newAds.reverse();
    const merged = [...newAds, ...existing];
    writeDataJs(merged);
    res.json({ ok: true, added: newAds.length, previous: existing.length, total: merged.length });
  } catch (e) {
    res.status(500).json({ error: "Import failed: " + e.message });
  }
});

// 1-Click Auto-Fix All Existing Ads' Areas & Categories in data.js
app.post("/api/admin/refix-data-areas", requireAdmin, (req, res) => {
  try {
    const all = readDataJs();
    let fixedCount = 0;
    for (let i = 0; i < all.length; i++) {
      const it = all[i];
      const text = `${it.title || ""} ${it.details || ""}`;
      const newArea = detectKarachiArea(text);
      const newCat = detectKarachiCategory(text);
      const low = text.toLowerCase();
      const newPurpose = newCat === "Requirement" ? "Required"
        : ((low.includes("for rent") || low.includes("4 rent") || low.includes("rent demand") || /\brent\s*[:=]?\s*\d/i.test(low)) && !low.includes("for sale") ? "Rent" : (it.purpose || "Sale"));

      if (it.area !== newArea || it.category !== newCat || it.purpose !== newPurpose) {
        it.area = newArea;
        it.location = `${newArea}, Karachi`;
        it.category = newCat;
        it.purpose = newPurpose;
        fixedCount++;
      }
    }
    writeDataJs(all);
    res.json({ ok: true, fixed: fixedCount, total: all.length });
  } catch (e) {
    res.status(500).json({ error: "Auto-fix failed: " + e.message });
  }
});


// ==================== FACEBOOK CSV IMPORTER (TEXT + PERMANENT LOCAL PHOTOS) ====================
const httpMod = require("http");
const httpsMod = require("https");

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const s = String(text || "").replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(field);
        field = "";
      } else if (ch === "\r") {
        if (s[i + 1] === "\n") i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
      } else if (ch === "\n") {
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function downloadImageToLocal(url, prefix = "fb", redirects = 0) {
  return new Promise((resolve) => {
    try {
      const cleanUrl = String(url || "").trim();
      if (!/^https?:\/\//i.test(cleanUrl) || redirects > 4) return resolve("");
      const client = cleanUrl.startsWith("https") ? httpsMod : httpMod;
      const req = client.get(cleanUrl, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
        timeout: 12000
      }, (resp) => {
        if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location) {
          resp.resume();
          return resolve(downloadImageToLocal(resp.headers.location, prefix, redirects + 1));
        }
        if (resp.statusCode !== 200) {
          resp.resume();
          return resolve("");
        }
        const ct = String(resp.headers["content-type"] || "").toLowerCase();
        if (!ct.startsWith("image/")) {
          resp.resume();
          return resolve("");
        }
        let ext = "jpg";
        if (ct.includes("png")) ext = "png";
        else if (ct.includes("webp")) ext = "webp";
        else if (ct.includes("gif")) ext = "gif";

        const chunks = [];
        let totalBytes = 0;
        resp.on("data", (c) => {
          totalBytes += c.length;
          if (totalBytes <= 10 * 1024 * 1024) chunks.push(c);
        });
        resp.on("end", () => {
          if (!chunks.length || totalBytes > 10 * 1024 * 1024) return resolve("");
          const safe = String(prefix || "fb").replace(/[^a-z0-9]/gi, "_").slice(0, 18);
          const filename = `${Date.now()}_${Math.floor(Math.random() * 99999)}_${safe}.${ext}`;
          fs.writeFileSync(path.join(ADS_IMG_DIR, filename), Buffer.concat(chunks));
          resolve(`images/user_ads/${filename}`);
        });
        resp.on("error", () => resolve(""));
      });
      req.on("timeout", () => { req.destroy(); resolve(""); });
      req.on("error", () => resolve(""));
    } catch {
      resolve("");
    }
  });
}

function cleanFbPostText(raw) {
  const lines = [];
  for (const line of String(raw || "").split(/\r?\n/)) {
    let l = line.trim();
    if (!l) continue;
    const words = l.split(/\s+/);
    const hashWords = words.filter(w => w.startsWith("#"));
    if (words.length && hashWords.length / words.length >= 0.5) continue;
    l = l.replace(/(\s+#\S+)+$/g, "").replace(/—\s*feeling\s+.*$/i, "").trim();
    if (l) lines.push(l);
  }
  return lines;
}

function parseFbTimestampToShortDate(ts) {
  const s = String(ts || "").toLowerCase();
  const d = new Date();
  if (s.includes("day")) {
    const m = s.match(/(\d+)\s*day/);
    const days = m ? parseInt(m[1], 10) : 1;
    d.setDate(d.getDate() - days);
  } else if (s.includes("week")) {
    const m = s.match(/(\d+)\s*week/);
    const wks = m ? parseInt(m[1], 10) : 1;
    d.setDate(d.getDate() - wks * 7);
  }
  return `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(-2)}`;
}

app.post("/api/admin/import-facebook-csv", requireAdmin, async (req, res) => {
  try {
    const rawCsv = String((req.body && req.body.csv) || "");
    if (!rawCsv.trim()) return res.status(400).json({ error: "Empty CSV file." });

    const rows = parseCsvRows(rawCsv);
    if (rows.length < 2) return res.status(400).json({ error: "CSV mein koi posts nahi milein." });

    const headers = rows[0].map(h => String(h || "").trim().toLowerCase());
    const idxAuthor = headers.indexOf("author");
    const idxText = headers.indexOf("text");
    const idxTime = headers.indexOf("timestamp");
    const idxImages = headers.indexOf("imageurls");
    const idxVideo = headers.indexOf("videourl");

    if (idxText === -1) {
      return res.status(400).json({ error: "CSV mein 'text' column nahi mila. Sahi Facebook Exporter CSV upload karein." });
    }

    const existing = readDataJs();
    const seen = new Set(existing.map(a => String(a.details || a.title || "").normalize("NFKD").toLowerCase().replace(/\s+/g, " ").slice(0, 120)));

    const spamTerms = [
      "pylontech", "lithium battery", "sofa cleaning", "swimming pool",
      "water tanker", "security & it solutions", "jaaydaad.com",
      "larkana", "lahore", "islamabad", "rawalpindi", "multan",
      "ehtiat krein", "turning property dreams into reality",
      "come today, get yours today"
    ];

    const newAds = [];
    let photosSaved = 0;
    let skippedCount = 0;

    for (let r = 1; r < rows.length; r++) {
      const cols = rows[r];
      const author = idxAuthor >= 0 ? String(cols[idxAuthor] || "").trim() : "Dealer";
      const rawText = String(cols[idxText] || "").trim();
      const ts = idxTime >= 0 ? String(cols[idxTime] || "").trim() : "";
      const rawImgStr = idxImages >= 0 ? String(cols[idxImages] || "").trim() : "";
      const rawVidUrl = idxVideo >= 0 ? String(cols[idxVideo] || "").trim() : "";

      if (!rawText) { skippedCount++; continue; }
      const normText = rawText.normalize("NFKD");
      const low = normText.toLowerCase();

      if (spamTerms.some(st => low.includes(st))) { skippedCount++; continue; }
      const noTags = normText.replace(/#\S+/g, "").trim();
      if (noTags.length < 35) { skippedCount++; continue; }

      const phone = extractPhoneFromText(normText);
      if (!phone) { skippedCount++; continue; }

      const lines = cleanFbPostText(rawText);
      if (!lines.length) { skippedCount++; continue; }

      const details = lines.join(" | ");
      const key = details.normalize("NFKD").toLowerCase().replace(/\s+/g, " ").slice(0, 120);
      if (seen.has(key)) { skippedCount++; continue; }
      seen.add(key);

      let title = (lines[0] || "Karachi Property").slice(0, 95);
      if (title.toLowerCase().startsWith("(bismillah") && lines.length > 1) title = lines[1].slice(0, 95);

      const fullSearchText = `${author} ${normText}`;
      const area = detectKarachiArea(fullSearchText);
      const category = detectKarachiCategory(normText);
      const purpose = category === "Requirement" ? "Required"
        : ((low.includes("for rent") || low.includes("4 rent") || low.includes("rent demand") || /\brent\s*[:=]?\s*\d/i.test(low)) && !low.includes("for sale") ? "Rent" : "Sale");

      const sizeM = normText.match(/\b(\d{2,5}(?:\s*\+\s*\d{2,5})?(?:\.\d+)?\s*(?:sq\.?\s*y(?:ar)?ds?|sq\.?\s*yds?|yards?|yrds?|yds?|yrd|sq\.?\s*ft\.?|sqft|sqrfit|marla|kanal|gaz))\b/i);
      const size = sizeM ? sizeM[1].trim() : "Check Details";

      const priceM = normText.match(/(?:demand|dem|price|asking|rent|budget)\s*[:=@-]?\s*([^\n|]{2,35})/i);
      let price = "Demand on Call";
      if (priceM) {
        const v = priceM[1].trim().replace(/^[ .:-?!*]+|[ .:-?!*]+$/g, "");
        if (v && !v.toLowerCase().startsWith("on call")) price = v;
      }

      // Download up to 6 Facebook images permanently to local images/user_ads/
      const imgUrls = rawImgStr
        ? rawImgStr.split(/[\s,;|]+/).map(u => u.trim()).filter(u => /^https?:\/\//i.test(u)).slice(0, 6)
        : [];
      const localImages = [];
      for (const u of imgUrls) {
        const savedPath = await downloadImageToLocal(u, `fb_${r}`);
        if (savedPath) {
          localImages.push(savedPath);
          photosSaved++;
        }
      }

      const adObj = {
        date: parseFbTimestampToShortDate(ts),
        area,
        category,
        purpose,
        title,
        location: `${area}, Karachi`,
        size,
        details,
        price,
        contact: phone
      };
      if (localImages.length) {
        adObj.image_url = localImages[0];
        adObj.images = localImages;
      }
      if (/^https?:\/\//i.test(rawVidUrl)) {
        adObj.video_url = rawVidUrl;
      }

      newAds.push(adObj);
    }

    const merged = [...newAds, ...existing];
    writeDataJs(merged);
    res.json({ ok: true, added: newAds.length, photos_saved: photosSaved, skipped: skippedCount, total: merged.length });
  } catch (e) {
    res.status(500).json({ error: "Facebook CSV import failed: " + e.message });
  }
});

initDb().then(() => {
  app.listen(PORT, () => {
    console.log(`\n=======================================================`);
    console.log(` Zameen.com-Style Real Estate Backend Running!`);
    console.log(` Live Website : http://localhost:${PORT}`);
    console.log(` Super Admin  : http://localhost:${PORT}/admin-realestate.html`);
    console.log(`=======================================================\n`);
  });
}).catch(err => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
