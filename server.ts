import crypto from "crypto";
import zlib from "zlib";
import { exec } from "child_process";
import { promisify } from "util";
const execAsync = promisify(exec);
import { GoogleGenAI } from "@google/genai";
import express from "express";
import compression from "compression";
import path from "path";
import fs from "fs";
import cookieParser from "cookie-parser";
import { initializeApp, getApp, cert } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

// Ініціалізація конфігурації адміністратора
const authorOwnerEmail = "ivanselivanov771994@gmail.com";
const adminEmailsList = (process.env.ADMIN_EMAIL || "ivanselivanov771994@gmail.com,www.johnsel771994@gmail.com,johnsel771994@gmail.com")
  .split(",")
  .map((e) => e.trim().toLowerCase());

let adminConfig: any = { projectId: "geneo-b8e63" };
if (process.env.FIREBASE_SERVICE_ACCOUNT) {
  try {
    let raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (raw.startsWith("'") && raw.endsWith("'")) raw = raw.slice(1, -1);
    const serviceAccount = JSON.parse(raw);
    if (serviceAccount.private_key) {
      serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, "\n");
    }
    adminConfig.credential = cert(serviceAccount);
    console.log("Using provided FIREBASE_SERVICE_ACCOUNT for credentials.");
  } catch (e: any) {
    console.error("Failed to parse FIREBASE_SERVICE_ACCOUNT.", e.message);
  }
}
initializeApp(adminConfig);
const fdb = getFirestore(getApp(), "ai-studio-63d48ced-44ea-42e9-9cf6-e86ae5746ff1");

// Перевірка чи файлова система доступна лише для читання (Vercel Serverless)
const IS_READONLY = (() => {
  try {
    const testFile = path.join(process.cwd(), ".write-test-" + Date.now());
    fs.writeFileSync(testFile, "1");
    fs.unlinkSync(testFile);
    return false;
  } catch {
    return true;
  }
})();

const ACTIVE_DATA_DIR = IS_READONLY
  ? path.join("/tmp", "genealogy_app_data", "data")
  : path.join(process.cwd(), "data");

process.env.ACTIVE_DATA_DIR = ACTIVE_DATA_DIR;

// Ініціалізація та наповнення робочої директорії
function initActiveDataDir() {
  if (IS_READONLY) {
    if (!fs.existsSync(ACTIVE_DATA_DIR)) {
      fs.mkdirSync(ACTIVE_DATA_DIR, { recursive: true });
    }
    const seedCandidates = [
      path.join(process.cwd(), "data"),
      path.join(process.cwd(), "dist", "data"),
    ];
    for (const src of seedCandidates) {
      if (fs.existsSync(src)) {
        try {
          fs.cpSync(src, ACTIVE_DATA_DIR, { recursive: true });
          console.log(`📁 Seeded writable data directory ${ACTIVE_DATA_DIR} from ${src}`);
          break;
        } catch (e) {
          console.warn(`Could not seed from ${src}:`, e);
        }
      }
    }
  }
}
initActiveDataDir();

let localSyncTimestamp = 0;
let lastFirestoreCheckTime = 0;
let isRestoring = false;

// Відновлення синхронізованих даних із Firestore
async function restoreSyncedDataFromFirestore() {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) return;
  try {
    const snap = await fdb.collection("synced_sheets").get();
    if (snap.empty) {
      console.log("ℹ️ No remote synced data in Firestore, using bundled database.");
      return;
    }
    console.log(`📦 Restoring ${snap.size} files from Firestore into ${ACTIVE_DATA_DIR}...`);
    for (const doc of snap.docs) {
      const data = doc.data();
      if (!data.relativePath || !data.content) continue;
      const targetPath = path.join(ACTIVE_DATA_DIR, data.relativePath);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      let fileBuf: Buffer;
      if (data.isCompressed) {
        fileBuf = zlib.inflateSync(Buffer.from(data.content, "base64"));
      } else {
        fileBuf = Buffer.from(data.content, "utf8");
      }
      fs.writeFileSync(targetPath, fileBuf);
    }

    try {
      const statusDoc = await fdb.collection("synced_meta").doc("status").get();
      if (statusDoc.exists) {
        localSyncTimestamp = statusDoc.data()?.lastSyncedTimestamp || Date.now();
      } else {
        const metaPath = path.join(ACTIVE_DATA_DIR, "db", "metadata.json");
        if (fs.existsSync(metaPath)) {
          const m = JSON.parse(fs.readFileSync(metaPath, "utf8"));
          localSyncTimestamp = m.timestamp || Date.now();
        }
      }
    } catch (e) {}

    console.log(`✅ Successfully restored latest database state from Firestore! Version: ${localSyncTimestamp}`);
  } catch (err) {
    console.warn("⚠️ Could not restore from Firestore:", err);
  }
}
restoreSyncedDataFromFirestore();

async function ensureLatestDataFromFirestore(force = false) {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) return;
  const now = Date.now();
  if (!force && (now - lastFirestoreCheckTime < 5000 || isRestoring)) {
    return;
  }
  lastFirestoreCheckTime = now;

  try {
    const statusDoc = await fdb.collection("synced_meta").doc("status").get();
    if (!statusDoc.exists) return;
    const remoteTimestamp = statusDoc.data()?.lastSyncedTimestamp || 0;
    if (remoteTimestamp > localSyncTimestamp) {
      console.log(`🔄 Remote data in Firestore is newer (${remoteTimestamp} > ${localSyncTimestamp}). Updating local files...`);
      isRestoring = true;
      await restoreSyncedDataFromFirestore();
      isRestoring = false;
    }
  } catch (err) {
    console.warn("⚠️ ensureLatestDataFromFirestore error:", err);
  }
}

// Збереження даних у Firestore для serverless інстанцій
async function persistSyncedDataToFirestore() {
  try {
    console.log("📦 Persisting synced database files to Firestore...");
    const filesToSync: string[] = [];

    const ukDir = path.join(ACTIVE_DATA_DIR, "db", "uk");
    if (fs.existsSync(ukDir)) {
      const csvFiles = fs.readdirSync(ukDir).filter((f) => f.endsWith(".csv"));
      for (const f of csvFiles) {
        filesToSync.push(path.join("db", "uk", f));
      }
    }
    if (fs.existsSync(path.join(ACTIVE_DATA_DIR, "db", "metadata.json"))) {
      filesToSync.push(path.join("db", "metadata.json"));
    }
    if (fs.existsSync(path.join(ACTIVE_DATA_DIR, "kinship.json"))) {
      filesToSync.push("kinship.json");
    }

    const batch = fdb.batch();
    for (const relPath of filesToSync) {
      const fullPath = path.join(ACTIVE_DATA_DIR, relPath);
      if (!fs.existsSync(fullPath)) continue;
      const rawContent = fs.readFileSync(fullPath);
      const compressedContent = zlib.deflateSync(rawContent).toString("base64");

      const docId = relPath.replace(/[/\\]/g, "_").replace(/[^a-zA-Z0-9_-]/g, "");
      const ref = fdb.collection("synced_sheets").doc(docId);
      batch.set(ref, {
        relativePath: relPath,
        content: compressedContent,
        isCompressed: true,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();

    let newTimestamp = Date.now();
    const metaPath = path.join(ACTIVE_DATA_DIR, "db", "metadata.json");
    if (fs.existsSync(metaPath)) {
      try {
        const m = JSON.parse(fs.readFileSync(metaPath, "utf8"));
        if (m.timestamp) newTimestamp = m.timestamp;
      } catch (e) {}
    }

    await fdb.collection("synced_meta").doc("status").set({
      lastSyncedTimestamp: newTimestamp,
      version: newTimestamp,
      updatedAt: FieldValue.serverTimestamp(),
    });
    localSyncTimestamp = newTimestamp;

    console.log(`✅ Saved ${filesToSync.length} database files and status to Firestore!`);
  } catch (err) {
    console.warn("⚠️ Failed to persist synced data to Firestore:", err);
  }
}

export const app = express();
app.use(compression());
const PORT = process.env.PORT || 3000;

// Допоміжна функція пошуку файлів у робочих каталогах
const resolveDataFile = (rel: string) => {
  const candidates = [
    path.join(ACTIVE_DATA_DIR, rel),
    path.join(process.cwd(), "dist", "data", rel),
    path.join(process.cwd(), "data", rel),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return path.join(ACTIVE_DATA_DIR, rel);
};

// Оптимізований повнотекстовий RAG-контекст для Gemini AI
let _aiDataCache: {
  basicMap: Map<string, any>;
  namesMap: Map<string, string>;
  datesMap: Map<string, any>;
  kinship: any;
  totalProfiles: number;
} | null = null;

function loadAiDataCache() {
  if (_aiDataCache) return _aiDataCache;
  try {
    const basicPath = resolveDataFile("db/uk/basic.csv");
    const namesPath = resolveDataFile("db/uk/names.csv");
    const birthPath = resolveDataFile("db/uk/birth.csv");
    const deathPath = resolveDataFile("db/uk/death.csv");
    const kinshipPath = resolveDataFile("kinship.json");

    if (!fs.existsSync(basicPath)) return null;

    const basicLines = fs.readFileSync(basicPath, "utf8").split("\n");
    const namesLines = fs.existsSync(namesPath) ? fs.readFileSync(namesPath, "utf8").split("\n") : [];
    const birthLines = fs.existsSync(birthPath) ? fs.readFileSync(birthPath, "utf8").split("\n") : [];
    const deathLines = fs.existsSync(deathPath) ? fs.readFileSync(deathPath, "utf8").split("\n") : [];
    
    let kinship: any = null;
    if (fs.existsSync(kinshipPath)) {
      try { kinship = JSON.parse(fs.readFileSync(kinshipPath, "utf8")); } catch (e) {}
    }

    const basicMap = new Map<string, any>();
    for (let i = 1; i < basicLines.length; i++) {
      const line = basicLines[i].trim();
      if (!line) continue;
      const parts = line.split(",");
      const id = parts[0]?.trim();
      if (id) {
        basicMap.set(id, {
          id,
          surname: parts[1]?.trim() || "",
          name: parts[2]?.trim() || "",
          patronymic: parts[3]?.trim() || "",
          gender: parts[4]?.trim() || "",
          raw: line
        });
      }
    }

    const namesMap = new Map<string, string>();
    for (let i = 1; i < namesLines.length; i++) {
      const line = namesLines[i].trim();
      if (!line) continue;
      const parts = line.split(",");
      const id = parts[0]?.trim();
      if (id) namesMap.set(id, line);
    }

    const datesMap = new Map<string, any>();
    for (let i = 1; i < birthLines.length; i++) {
      const parts = birthLines[i].trim().split(",");
      const id = parts[0]?.trim();
      const year = parts[7]?.trim();
      const place = parts[8]?.trim();
      if (id && year) {
        datesMap.set(id, { birthYear: year, birthPlace: place });
      }
    }
    for (let i = 1; i < deathLines.length; i++) {
      const parts = deathLines[i].trim().split(",");
      const id = parts[0]?.trim();
      const year = parts[6]?.trim();
      const cause = parts[7]?.trim();
      if (id) {
        const prev = datesMap.get(id) || {};
        if (year) prev.deathYear = year;
        if (cause) prev.deathCause = cause;
        datesMap.set(id, prev);
      }
    }

    _aiDataCache = {
      basicMap,
      namesMap,
      datesMap,
      kinship,
      totalProfiles: basicMap.size
    };
    return _aiDataCache;
  } catch (err) {
    console.error("loadAiDataCache error:", err);
    return null;
  }
}

function getAiContext(profileId?: string, query: string = ""): string {
  try {
    const cache = loadAiDataCache();
    if (!cache) return "";

    const { basicMap, namesMap, datesMap, kinship, totalProfiles } = cache;
    const matchedIds = new Set<string>();

    if (profileId && basicMap.has(String(profileId).trim())) {
      matchedIds.add(String(profileId).trim());
    }

    // Лексичний пошук персон за запитом користувача
    if (query && query.trim()) {
      const stopWords = new Set(["про", "і", "та", "в", "у", "на", "де", "як", "хто", "що", "пошукай", "знайди", "інформацію", "розкажи", "чи", "є", "був", "була", "його", "її", "мені", "яка", "який", "яке", "які"]);
      const rawTokens = query.toLowerCase()
        .replace(/[.,\/#!$%\^&\*;:{}=\-_`~()?"'«»]/g, " ")
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 3 && !stopWords.has(t));

      const stems: string[] = [];
      for (const tok of rawTokens) {
        const stem = tok.replace(/(ою|ею|ям|ем|ом|ів|их|им|ій|ої|их|ого|ему|ому|ами|ями|ах|ях|а|я|у|ю|е|є|и|і|о)$/, "");
        stems.push(stem.length >= 3 ? stem : tok);
        stems.push(tok);
      }

      for (const [id, p] of basicMap.entries()) {
        const fullName = `${p.surname} ${p.name} ${p.patronymic}`.toLowerCase();
        const altNames = (namesMap.get(id) || "").toLowerCase();
        const lNorm = (fullName + " " + altNames).replace(/і/g, "и").replace(/ія/g, "іа");

        const matches = stems.some((s) => {
          const sNorm = s.replace(/і/g, "и").replace(/ія/g, "іа");
          return fullName.includes(s) || altNames.includes(s) || lNorm.includes(sNorm);
        });

        if (matches) {
          matchedIds.add(id);
          if (matchedIds.size >= 15) break;
        }
      }
    }

    const outputSections: string[] = [];
    outputSections.push(`ЗАГАЛЬНА СТАТИСТИКА РОДОВОДУ: База містить ${totalProfiles} осіб, понад 1600 сімей. Документальні записи з XVI по XXI століття.`);

    if (matchedIds.size > 0) {
      outputSections.push(`\nРЕЛЕВАНТНІ ПЕРСОНИ ТА РОДИННІ ЗВ'ЯЗКИ З БАЗИ РОДОВОДУ (${matchedIds.size} осіб):`);
      for (const id of matchedIds) {
        const p = basicMap.get(id);
        if (!p) continue;
        const dates = datesMap.get(id) || {};
        const namesLine = namesMap.get(id);

        let relText = "";
        if (kinship && kinship[id]) {
          const k = kinship[id];
          const bioParents = (k.p?.bio || "").trim().split(/\s+/).filter(Boolean).map((pid: string) => {
            const par = basicMap.get(pid);
            return par ? `${par.surname} ${par.name} (ID: ${pid})` : `ID: ${pid}`;
          });
          const spouses = (k.m_map || []).map((m: any) => {
            const sp = basicMap.get(m.spouseId);
            return sp ? `${sp.surname} ${sp.name} (ID: ${m.spouseId})` : `ID: ${m.spouseId}`;
          });
          const grandparents = (k.gp?.f || "").trim().split(/\s+/).filter(Boolean).map((pid: string) => {
            const gp = basicMap.get(pid);
            return gp ? `${gp.surname} ${gp.name} (ID: ${pid})` : `ID: ${pid}`;
          });

          if (bioParents.length) relText += `\n   - Батьки: ${bioParents.join(", ")}`;
          if (grandparents.length) relText += `\n   - Дідусь/бабуся по батькові: ${grandparents.join(", ")}`;
          if (spouses.length) relText += `\n   - Подружжя: ${spouses.join(", ")}`;
        }

        outputSections.push(`
• Особа ID=${p.id}: ${p.surname} ${p.name} ${p.patronymic || ""} (${p.gender === "f" ? "жінка" : "чоловік"})
   - Роки життя: ${dates.birthYear || "?"} — ${dates.deathYear || "?"}${dates.deathCause ? ` (причина смерті: ${dates.deathCause})` : ""}
   - Місце народження: ${dates.birthPlace || "Не вказано"}${namesLine ? `\n   - Додаткові / дівочі імена: ${namesLine}` : ""}${relText}`);
      }
    } else {
      outputSections.push("\nТочних імен за запитом не виявлено. Використовуй загальний генеалогічний аналіз або підкажи користувачеві як уточнити запит.");
    }

    return outputSections.join("\n");
  } catch (e) {
    console.error("Error reading AI context:", e);
    return "";
  }
}

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Роздача /data зі статичним кешуванням
app.use("/data", async (req, res, next) => {
  // Захист родовідних даних автора від несанкціонованого доступу
  if (req.path.includes("/db/") || req.path.includes("kinship.json")) {
    const hasAccess = await canAccessAuthorTree(req);
    if (!hasAccess) {
      return res.status(403).json({ error: "Доступ до дерева автора обмежено або відкликано." });
    }
  }

  if (req.path.includes("metadata.json") || req.path.includes("basic.csv")) {
    await ensureLatestDataFromFirestore();
  }
  const activeFile = path.join(ACTIVE_DATA_DIR, req.path);
  const distFile = path.join(process.cwd(), "dist", "data", req.path);
  const cwdFile = path.join(process.cwd(), "data", req.path);

  const fileToSend = [activeFile, distFile, cwdFile].find(
    (f) => fs.existsSync(f) && fs.statSync(f).isFile()
  );

  if (fileToSend) {
    if (req.path.includes("metadata.json")) {
      res.setHeader("Cache-Control", "no-cache, must-revalidate");
    } else {
      res.setHeader("Cache-Control", "private, no-cache, no-store, must-revalidate");
    }
    return res.sendFile(fileToSend);
  }
  next();
});

// Ендпоінт індексу спорідненості
app.get("/api/data/kinship", async (req, res) => {
  const hasAccess = await canAccessAuthorTree(req);
  if (!hasAccess) {
    return res.status(403).json({ error: "Доступ до дерева автора обмежено або відкликано." });
  }

  await ensureLatestDataFromFirestore();
  const file = resolveDataFile("kinship.json");
  if (fs.existsSync(file)) {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "private, no-cache, no-store, must-revalidate");
    return res.sendFile(file);
  }
  res.status(404).json({ error: "Kinship index not found" });
});

const SESSION_SECRET = process.env.SESSION_SECRET || process.env.GEMINI_API_KEY || "geneo-secure-session-salt-2026";
const IS_STRICT_AUTH = () => process.env.NODE_ENV === "production" || process.env.STRICT_AUTH === "true";

function normalizeIdentifier(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw
    .replace(/[\u200B-\u200D\uFEFF\u00A0\r\n]/g, "")
    .toLowerCase()
    .trim();
  if (!trimmed) return "";
  if (trimmed.includes("@")) {
    return trimmed.replace(/\s+/g, "");
  }
  return trimmed.replace(/[\s\-\(\)]/g, "");
}

function canonicalIdentifierKey(raw: unknown): string {
  const norm = normalizeIdentifier(raw);
  if (!norm) return "";
  if (norm.includes("@")) {
    const atIdx = norm.lastIndexOf("@");
    const local = norm.slice(0, atIdx);
    const domain = norm.slice(atIdx + 1);
    if (domain === "gmail.com" || domain === "googlemail.com") {
      return `${local.replace(/\./g, "")}@gmail.com`;
    }
    return norm;
  }
  const digits = norm.replace(/\D/g, "");
  if (digits.length === 10 && digits.startsWith("0")) {
    return `38${digits}`;
  }
  if (digits.length >= 7) {
    return digits;
  }
  return norm;
}

function identifiersMatch(a: unknown, b: unknown): boolean {
  const ka = canonicalIdentifierKey(a);
  const kb = canonicalIdentifierKey(b);
  return !!ka && ka === kb;
}

function isAuthorOwnerEmail(email: string): boolean {
  const clean = normalizeIdentifier(email);
  return !!clean && clean === authorOwnerEmail.toLowerCase();
}

function isAdminEmail(email: string): boolean {
  const clean = normalizeIdentifier(email);
  return !!clean && adminEmailsList.includes(clean);
}

function createSessionToken(identifier: string): string {
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(identifier).digest("hex");
  return `${identifier}.${sig}`;
}

function verifySessionToken(token: string): string | null {
  if (!token) return null;
  const lastDot = token.lastIndexOf(".");
  if (lastDot === -1) {
    if (!IS_STRICT_AUTH()) return token;
    return null;
  }
  const identifier = token.substring(0, lastDot);
  const sig = token.substring(lastDot + 1);
  const expectedSig = crypto.createHmac("sha256", SESSION_SECRET).update(identifier).digest("hex");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf)) {
    return identifier;
  }
  return null;
}

function createInviteToken(shareId: string, email: string): string {
  const cleanEmail = normalizeIdentifier(email);
  const sig = crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(`invite:${shareId}:${cleanEmail}`)
    .digest("hex")
    .slice(0, 32);
  return `${shareId}.${sig}`;
}

function verifyInviteToken(token: string, shareId: string, email: string): boolean {
  if (!token || !shareId || !email) return false;
  const expected = createInviteToken(shareId, email);
  const tokBuf = Buffer.from(token);
  const expBuf = Buffer.from(expected);
  return tokBuf.length === expBuf.length && crypto.timingSafeEqual(tokBuf, expBuf);
}

// ----------------- USER AUTHENTICATION & STORE (STEP 2) -----------------
export interface StoredUser {
  id: string;
  email: string;
  displayName: string;
  avatar?: string;
  passwordHash?: string;
  salt?: string;
  authProvider: "password" | "google" | "guest";
  role: "admin" | "owner" | "guest";
  createdAt: number;
  lastLoginAt: number;
  workspaces?: string[];
  connectedDrive?: {
    connected: boolean;
    email?: string;
    folderId?: string;
    folderName?: string;
    updatedAt?: number;
  } | null;
}

function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const actualSalt = salt || crypto.randomBytes(16).toString("hex");
  const hash = crypto.pbkdf2Sync(password, actualSalt, 100000, 64, "sha512").toString("hex");
  return { hash, salt: actualSalt };
}

function verifyPassword(password: string, hash: string, salt: string): boolean {
  try {
    const check = crypto.pbkdf2Sync(password, salt, 100000, 64, "sha512").toString("hex");
    const checkBuf = Buffer.from(check);
    const hashBuf = Buffer.from(hash);
    if (checkBuf.length !== hashBuf.length) return false;
    return crypto.timingSafeEqual(checkBuf, hashBuf);
  } catch (e) {
    return false;
  }
}

const LOCAL_USERS_FILE = path.join(ACTIVE_DATA_DIR, "users_store.json");

function readLocalUsers(): Record<string, StoredUser> {
  try {
    if (fs.existsSync(LOCAL_USERS_FILE)) {
      return JSON.parse(fs.readFileSync(LOCAL_USERS_FILE, "utf8"));
    }
  } catch (e) {}
  return {};
}


const LOCAL_SHARES_FILE = path.join(ACTIVE_DATA_DIR, "shares_store.json");

interface StoredShare {
  id: string;
  email: string;
  canShare?: boolean;
  canSync?: boolean;
  hiddenProfiles?: string[];
  createdAt: number;
  status?: string;
  leftAt?: string | number;
}

function readLocalShares(): Record<string, StoredShare> {
  try {
    if (fs.existsSync(LOCAL_SHARES_FILE)) {
      return JSON.parse(fs.readFileSync(LOCAL_SHARES_FILE, "utf8"));
    }
  } catch (e) {}
  return {};
}

function writeLocalShares(shares: Record<string, StoredShare>) {
  try {
    fs.mkdirSync(path.dirname(LOCAL_SHARES_FILE), { recursive: true });
    fs.writeFileSync(LOCAL_SHARES_FILE, JSON.stringify(shares, null, 2), "utf8");
  } catch (e) {
    console.warn("Could not write local shares file:", e);
  }
}

function writeLocalUsers(users: Record<string, StoredUser>) {
  try {
    fs.mkdirSync(path.dirname(LOCAL_USERS_FILE), { recursive: true });
    fs.writeFileSync(LOCAL_USERS_FILE, JSON.stringify(users, null, 2), "utf8");
  } catch (e) {
    console.warn("Could not write local users file:", e);
  }
}

async function findActiveShare(identifier: string): Promise<StoredShare | null> {
  const cleanId = normalizeIdentifier(identifier);
  if (!cleanId) return null;

  // 1. Локальний кеш shares_store.json
  const localShares = readLocalShares();
  const localMatch = Object.values(localShares).find(
    (s) => s && identifiersMatch(s.email, cleanId) && s.status !== "left"
  );
  if (localMatch) return localMatch;

  // 2. Firestore shares (точний пошук за email / value + канонічний fallback для Gmail/телефонів)
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
      let snap = await fdb.collection("shares").where("email", "==", cleanId).get();
      let activeDoc = snap.docs.find((d) => d.data()?.status !== "left");
      if (!activeDoc) {
        snap = await fdb.collection("shares").where("value", "==", cleanId).get();
        activeDoc = snap.docs.find((d) => d.data()?.status !== "left");
      }
      if (!activeDoc) {
        const allSnap = await fdb.collection("shares").get();
        activeDoc = allSnap.docs.find((d) => {
          const data = d.data();
          if (data?.status === "left") return false;
          return identifiersMatch(data?.email || data?.value || "", cleanId);
        });
      }
      if (activeDoc) {
        const d = activeDoc.data();
        return {
          id: activeDoc.id,
          email: normalizeIdentifier(d?.email || d?.value || cleanId),
          canShare: !!d?.canShare,
          canSync: !!d?.canSync,
          hiddenProfiles: Array.isArray(d?.hiddenProfiles) ? d.hiddenProfiles : [],
          createdAt: typeof d?.createdAt === "number" ? d.createdAt : Date.now(),
          status: d?.status,
          leftAt: d?.leftAt,
        };
      }
    } catch (e) {
      console.error("findActiveShare Firestore error:", e);
    }
  }

  return null;
}

async function findActiveShareById(shareId: string): Promise<StoredShare | null> {
  const cleanShareId = String(shareId || "").trim();
  if (!cleanShareId) return null;

  const localShares = readLocalShares();
  const localMatch = localShares[cleanShareId];
  if (localMatch && localMatch.status !== "left") {
    return localMatch;
  }

  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
      const doc = await fdb.collection("shares").doc(cleanShareId).get();
      if (doc.exists) {
        const d = doc.data();
        if (d?.status !== "left") {
          return {
            id: doc.id,
            email: normalizeIdentifier(d?.email || d?.value || ""),
            canShare: !!d?.canShare,
            canSync: !!d?.canSync,
            hiddenProfiles: Array.isArray(d?.hiddenProfiles) ? d.hiddenProfiles : [],
            createdAt: typeof d?.createdAt === "number" ? d.createdAt : Date.now(),
            status: d?.status,
            leftAt: d?.leftAt,
          };
        }
      }
    } catch (e) {
      console.error("findActiveShareById Firestore error:", e);
    }
  }

  return null;
}

async function findUserByEmail(email: string): Promise<StoredUser | null> {
  const cleanEmail = normalizeIdentifier(email);
  if (!cleanEmail) return null;

  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
      const snap = await fdb.collection("users").where("email", "==", cleanEmail).limit(1).get();
      if (!snap.empty) {
        const doc = snap.docs[0];
        return { id: doc.id, ...doc.data() } as StoredUser;
      }
    } catch (e) {
      // Fallback to local
    }
  }

  const local = readLocalUsers();
  return local[cleanEmail] || null;
}

async function saveUser(user: StoredUser): Promise<void> {
  const cleanEmail = normalizeIdentifier(user.email);
  if (!cleanEmail) return;
  const userToSave: StoredUser = { ...user, id: cleanEmail, email: cleanEmail };
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
      await fdb.collection("users").doc(cleanEmail).set(userToSave, { merge: true });
    } catch (e) {
      // Fallback to local
    }
  }
  const local = readLocalUsers();
  local[cleanEmail] = { ...local[cleanEmail], ...userToSave };
  writeLocalUsers(local);
}

function isHttpsRequest(req: express.Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return proto === "https" || process.env.NODE_ENV === "production";
}

function getAuthCookieOptions(req: express.Request, httpOnly: boolean) {
  const https = isHttpsRequest(req);
  const opts: any = {
    httpOnly,
    path: "/",
    maxAge: 30 * 24 * 60 * 60 * 1000, // 30 днів
    sameSite: https ? "none" : "lax",
    secure: https,
  };
  if (https) {
    opts.partitioned = true;
  }
  return opts;
}

function setAuthSessionCookies(req: express.Request, res: express.Response, email: string, token: string) {
  res.cookie("auth_session", token, getAuthCookieOptions(req, true));
  res.cookie("auth_email", email, getAuthCookieOptions(req, true));
  res.cookie("auth_email_client", email, getAuthCookieOptions(req, false));
}

function clearAuthSessionCookies(req: express.Request, res: express.Response) {
  const https = isHttpsRequest(req);
  const clearOpts: any = {
    path: "/",
    sameSite: https ? "none" : "lax",
    secure: https,
  };
  if (https) clearOpts.partitioned = true;
  res.clearCookie("auth_session", clearOpts);
  res.clearCookie("auth_email", clearOpts);
  res.clearCookie("auth_email_client", clearOpts);
}
// ------------------------------------------------------------------------

function getAuthenticatedUser(req: express.Request): string | null {
  if (req.headers.authorization) {
    const parts = req.headers.authorization.split(" ");
    if (parts.length === 2 && parts[0] === "Bearer" && parts[1]) {
      const verified = verifySessionToken(parts[1]);
      if (verified) return normalizeIdentifier(verified);
    }
  }

  if (req.cookies && req.cookies.auth_session) {
    const verified = verifySessionToken(req.cookies.auth_session);
    if (verified) return normalizeIdentifier(verified);
  }

  if (!IS_STRICT_AUTH()) {
    if (req.cookies && req.cookies.auth_email) {
      return normalizeIdentifier(req.cookies.auth_email);
    }
    return "dev-local-user";
  }

  return null;
}

function checkCanSync(req: express.Request): boolean {
  const user = getAuthenticatedUser(req);
  if (!user) return false;
  if (isAdminEmail(user)) return true;
  return !IS_STRICT_AUTH();
}

async function canAccessAuthorTree(req: express.Request): Promise<boolean> {
  const user = getAuthenticatedUser(req);
  if (!user) {
    return false;
  }
  const cleanUser = normalizeIdentifier(user);
  if (!IS_STRICT_AUTH() && cleanUser === "dev-local-user") {
    return true;
  }
  // Первинний власник дерева завжди має повний доступ
  if (isAuthorOwnerEmail(cleanUser)) {
    return true;
  }
  const activeShare = await findActiveShare(cleanUser);
  return !!activeShare;
}

async function checkCanShare(req: express.Request): Promise<boolean> {
  const user = getAuthenticatedUser(req);
  if (!user) return false;
  if (!IS_STRICT_AUTH() && user === "dev-local-user") return true;
  // ТІЛЬКИ первинний автор/власник дерева (ivanselivanov771994@gmail.com) має право керувати доступами до дерева автора!
  return isAuthorOwnerEmail(user);
}

// In-memory rate limiting для AI консультанта та автентифікації
const aiRateLimitMap = new Map<string, { count: number; resetTime: number }>();
const authRateLimitMap = new Map<string, { count: number; resetTime: number }>();

function checkAiRateLimit(identifier: string): boolean {
  const now = Date.now();
  const windowMs = 60 * 1000; // 1 хвилина
  const maxRequests = 15; // максимум 15 запитів на хвилину

  const record = aiRateLimitMap.get(identifier);
  if (!record || now > record.resetTime) {
    aiRateLimitMap.set(identifier, { count: 1, resetTime: now + windowMs });
    return true;
  }
  if (record.count >= maxRequests) {
    return false;
  }
  record.count++;
  return true;
}

function checkAuthRateLimit(req: express.Request): boolean {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = forwarded || req.ip || "unknown";
  const now = Date.now();
  const windowMs = 60 * 1000;
  const maxRequests = 30;

  const record = authRateLimitMap.get(ip);
  if (!record || now > record.resetTime) {
    authRateLimitMap.set(ip, { count: 1, resetTime: now + windowMs });
    return true;
  }
  if (record.count >= maxRequests) {
    return false;
  }
  record.count++;
  return true;
}

if (typeof setInterval !== "undefined") {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, val] of aiRateLimitMap.entries()) {
      if (now > val.resetTime) aiRateLimitMap.delete(key);
    }
    for (const [key, val] of authRateLimitMap.entries()) {
      if (now > val.resetTime) authRateLimitMap.delete(key);
    }
  }, 5 * 60 * 1000);
  if (timer.unref) timer.unref();
}

app.get("/api/db-status", async (req, res) => {
  await ensureLatestDataFromFirestore();
  const metaPath = resolveDataFile("db/metadata.json");
  let meta = { lastUpdated: null, timestamp: 0, sheetsSynced: 0 };
  if (fs.existsSync(metaPath)) {
    try {
      meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    } catch (e) {}
  }

  let profileCount = 0;
  const basicPath = resolveDataFile("db/uk/basic.csv");
  if (fs.existsSync(basicPath)) {
    try {
      const lines = fs.readFileSync(basicPath, "utf8").split("\n").filter(Boolean);
      profileCount = Math.max(0, lines.length - 1);
    } catch (e) {}
  }

  res.json({
    lastUpdated: meta.lastUpdated,
    timestamp: meta.timestamp || localSyncTimestamp,
    sheetsSynced: meta.sheetsSynced || 29,
    profileCount,
    serverTime: Date.now(),
  });
});

let isSyncInProgress = false;

app.get("/api/sync-data", (req, res) => {
  res.json({ inProgress: isSyncInProgress });
});

app.post("/api/sync-data", async (req, res) => {
  if (!checkCanSync(req)) {
    return res.status(403).json({ error: "У вас немає прав для оновлення бази даних." });
  }

  if (isSyncInProgress) {
    return res.status(409).json({ error: "Синхронізація вже триває. Будь ласка, зачекайте..." });
  }

  isSyncInProgress = true;
  console.log("🔄 [API] User triggered database synchronization from Google Sheets...");

  try {
    const { stdout, stderr } = await execAsync(
      "node scripts/api-tasks/sync-data.js && node scripts/api-tasks/generate-kinship.js",
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          ACTIVE_DATA_DIR: ACTIVE_DATA_DIR,
        },
        timeout: 180000,
        maxBuffer: 10 * 1024 * 1024,
      }
    );

    console.log("✅ [API] Sync and kinship generation completed successfully.");
    if (stdout) console.log(stdout);
    if (stderr) console.warn(stderr);

    if (!IS_READONLY) {
      const distDataPath = path.join(process.cwd(), "dist", "data");
      if (fs.existsSync(distDataPath)) {
        try {
          fs.cpSync(ACTIVE_DATA_DIR, distDataPath, { recursive: true });
        } catch (cpErr) {}
      }
    }

    try {
      await persistSyncedDataToFirestore();
    } catch (persistErr) {}

    isSyncInProgress = false;
    res.json({
      success: true,
      message: "Таблиці та родинні зв'язки успішно оновлено!",
      timestamp: Date.now(),
    });
  } catch (error: any) {
    isSyncInProgress = false;
    console.error("❌ [API] Error during sync-data:", error);
    res.status(500).json({
      error: "Помилка під час синхронізації з Google Sheets",
      details: error.message || String(error),
    });
  }
});

app.get("/login", (req, res) => {
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  res.send(`
    <!DOCTYPE html>
    <html lang="uk">
    <head>
      <title>Geneo — Вхід до системи</title>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <link rel="icon" type="image/svg+xml" href="/assets/favicon.svg">
      <script>
        (function () {
          try {
            if (localStorage.getItem("appTheme") === "dark") {
              document.documentElement.classList.add("theme-dark");
            }
          } catch (e) {}
        })();
      </script>
      <style>
        :root {
          --primary: #2563eb;
          --primary-hover: #1d4ed8;
          --primary-soft: #eff6ff;
          --bg-start: #f1f5f9;
          --bg-end: #e2e8f0;
          --card-bg: #ffffff;
          --tab-bg: #f1f5f9;
          --input-bg: #ffffff;
          --text: #0f172a;
          --text-muted: #64748b;
          --border: #cbd5e1;
          --border-subtle: #e2e8f0;
          --danger: #dc2626;
          --danger-bg: #fef2f2;
          --danger-border: #fecaca;
          --info-text: #1e40af;
          --info-bg: #eff6ff;
          --info-border: #bfdbfe;
          --radius: 14px;
        }
        :root.theme-dark {
          --primary: #3b82f6;
          --primary-hover: #2563eb;
          --primary-soft: rgba(59, 130, 246, 0.16);
          --bg-start: #0b1120;
          --bg-end: #111827;
          --card-bg: #1e293b;
          --tab-bg: #0f172a;
          --input-bg: #0f172a;
          --text: #f8fafc;
          --text-muted: #94a3b8;
          --border: #475569;
          --border-subtle: #334155;
          --danger: #fca5a5;
          --danger-bg: rgba(239, 68, 68, 0.14);
          --danger-border: rgba(239, 68, 68, 0.35);
          --info-text: #bfdbfe;
          --info-bg: rgba(59, 130, 246, 0.14);
          --info-border: rgba(59, 130, 246, 0.35);
        }
        * { box-sizing: border-box; }
        body {
          display: flex;
          justify-content: center;
          align-items: center;
          min-height: 100vh;
          min-height: 100dvh;
          background: linear-gradient(135deg, var(--bg-start) 0%, var(--bg-end) 100%);
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
          line-height: 1.45;
          margin: 0;
          padding: 1.25rem;
          color: var(--text);
        }
        .auth-card {
          background: var(--card-bg);
          padding: 2rem;
          border-radius: var(--radius);
          box-shadow: 0 12px 28px -6px rgba(15, 23, 42, 0.12), 0 8px 12px -6px rgba(15, 23, 42, 0.06);
          width: 100%;
          max-width: 430px;
          border: 1px solid var(--border-subtle);
        }
        .auth-header {
          text-align: center;
          margin-bottom: 1.25rem;
        }
        .auth-logo {
          width: 48px;
          height: 48px;
          background: var(--primary-soft);
          color: var(--primary);
          border-radius: 50%;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          margin-bottom: 0.65rem;
        }
        .auth-logo svg {
          width: 30px;
          height: 30px;
        }
        .auth-header h1 {
          font-size: 1.5rem;
          font-weight: 700;
          margin: 0 0 0.25rem 0;
          color: var(--text);
        }
        .auth-header p {
          color: var(--text-muted);
          font-size: 0.875rem;
          margin: 0;
        }
        .invite-banner {
          display: flex;
          align-items: flex-start;
          gap: 10px;
          padding: 11px 13px;
          margin-bottom: 1.25rem;
          border-radius: 10px;
          background: var(--info-bg);
          border: 1px solid var(--info-border);
          color: var(--info-text);
          font-size: 0.85rem;
          line-height: 1.4;
        }
        .invite-banner svg {
          width: 18px;
          height: 18px;
          flex-shrink: 0;
          margin-top: 2px;
        }
        .auth-tabs {
          display: flex;
          background: var(--tab-bg);
          padding: 4px;
          border-radius: 10px;
          margin-bottom: 1.25rem;
        }
        .auth-tab {
          flex: 1;
          min-height: 40px;
          padding: 8px;
          text-align: center;
          font-size: 0.9rem;
          font-weight: 600;
          border-radius: 7px;
          cursor: pointer;
          border: none;
          background: transparent;
          color: var(--text-muted);
          transition: background 0.18s ease, color 0.18s ease, box-shadow 0.18s ease;
        }
        .auth-tab.active {
          background: var(--card-bg);
          color: var(--primary);
          box-shadow: 0 1px 3px rgba(0,0,0,0.12);
        }
        .auth-tab:focus-visible,
        .btn-submit:focus-visible,
        .btn-google:focus-visible,
        .btn-link:focus-visible,
        .password-toggle:focus-visible,
        .form-input:focus-visible {
          outline: 3px solid var(--primary);
          outline-offset: 2px;
        }
        .form-group {
          margin-bottom: 1rem;
          text-align: left;
        }
        .form-group[hidden] {
          display: none;
        }
        .form-group label {
          display: block;
          font-size: 0.875rem;
          font-weight: 600;
          color: var(--text);
          margin-bottom: 0.35rem;
        }
        .form-input {
          width: 100%;
          min-height: 48px;
          padding: 11px 13px;
          border: 1px solid var(--border);
          border-radius: 10px;
          font: inherit;
          font-size: max(1rem, 1em);
          background: var(--input-bg);
          color: var(--text);
          transition: border-color 0.15s, box-shadow 0.15s;
        }
        .form-input:focus {
          border-color: var(--primary);
          box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.18);
          outline: none;
        }
        .password-wrap {
          position: relative;
          display: flex;
          align-items: center;
        }
        .password-wrap .form-input {
          padding-right: 48px;
        }
        .password-toggle {
          position: absolute;
          right: 4px;
          top: 50%;
          transform: translateY(-50%);
          width: 40px;
          height: 40px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          background: transparent;
          border: none;
          border-radius: 8px;
          color: var(--text-muted);
          cursor: pointer;
        }
        .password-toggle:hover {
          color: var(--text);
          background: var(--tab-bg);
        }
        .field-hint {
          margin-top: 0.4rem;
          font-size: 0.8125rem;
          color: var(--text-muted);
        }
        .password-row-actions {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-top: 0.35rem;
        }
        .btn-link {
          background: transparent;
          border: none;
          padding: 4px 0;
          font: inherit;
          font-size: 0.8125rem;
          font-weight: 500;
          color: var(--primary);
          cursor: pointer;
          text-decoration: none;
        }
        .btn-link:hover {
          text-decoration: underline;
        }
        .btn-submit {
          width: 100%;
          min-height: 48px;
          padding: 12px 16px;
          background: var(--primary);
          color: #ffffff;
          border: none;
          border-radius: 10px;
          font: inherit;
          font-size: 1rem;
          font-weight: 600;
          cursor: pointer;
          transition: background 0.15s, opacity 0.15s;
          margin-top: 0.25rem;
        }
        .btn-submit:hover:not(:disabled) {
          background: var(--primary-hover);
        }
        .btn-submit:disabled {
          opacity: 0.65;
          cursor: wait;
        }
        .divider {
          display: flex;
          align-items: center;
          text-align: center;
          margin: 1.25rem 0;
          color: var(--text-muted);
          font-size: 0.8125rem;
        }
        .divider::before, .divider::after {
          content: '';
          flex: 1;
          border-bottom: 1px solid var(--border-subtle);
        }
        .divider span {
          padding: 0 10px;
        }
        .btn-google {
          width: 100%;
          min-height: 48px;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 10px;
          padding: 11px 14px;
          background: var(--input-bg);
          color: var(--text);
          border: 1px solid var(--border);
          border-radius: 10px;
          font: inherit;
          font-size: 0.95rem;
          font-weight: 500;
          cursor: pointer;
          transition: background 0.15s, border-color 0.15s;
        }
        .btn-google:hover:not(:disabled) {
          background: var(--tab-bg);
        }
        .btn-google:disabled {
          opacity: 0.65;
          cursor: wait;
        }
        .btn-google.highlight {
          border-color: var(--primary);
          box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.2);
        }
        .btn-guest {
          display: block;
          text-align: center;
          margin-top: 1.15rem;
          padding: 6px;
          color: var(--text-muted);
          font-size: 0.875rem;
          text-decoration: none;
          font-weight: 500;
        }
        .btn-guest:hover {
          color: var(--primary);
          text-decoration: underline;
        }
        .status-message {
          margin-top: 1rem;
          padding: 11px 13px;
          border-radius: 10px;
          font-size: 0.875rem;
          line-height: 1.4;
          text-align: left;
          display: none;
        }
        .status-message.is-error {
          display: block;
          background: var(--danger-bg);
          border: 1px solid var(--danger-border);
          color: var(--danger);
        }
        .status-message.is-info {
          display: block;
          background: var(--info-bg);
          border: 1px solid var(--info-border);
          color: var(--info-text);
        }
        .form-panel {
          display: none;
        }
        .form-panel.active {
          display: block;
        }
        @media (max-width: 480px) {
          .auth-card {
            padding: 1.5rem 1.25rem;
          }
        }
      </style>
    </head>
    <body>
      <main class="auth-card">
        <div class="auth-header">
          <div class="auth-logo" aria-hidden="true">
            <svg viewBox="0 0 256 256" fill="none">
              <path d="M128 64 V96 H64 V128 M128 96 H192 V128 M64 128 V160 H32 V192 M64 160 H96 V192 M192 128 V160 H160 V192 M192 160 H224 V192" stroke="#2563eb" stroke-width="14" stroke-linejoin="round"/>
              <circle cx="128" cy="64" r="24" fill="#2563eb"/>
              <circle cx="64" cy="128" r="24" fill="#2563eb"/>
              <circle cx="192" cy="128" r="24" fill="#2563eb"/>
              <circle cx="32" cy="192" r="18" fill="#3b82f6"/>
              <circle cx="96" cy="192" r="18" fill="#3b82f6"/>
              <circle cx="160" cy="192" r="18" fill="#3b82f6"/>
              <circle cx="224" cy="192" r="18" fill="#3b82f6"/>
            </svg>
          </div>
          <h1>Geneo</h1>
          <p>Родове дерево та архів генеалогії</p>
        </div>

        <div id="invite-banner" class="invite-banner">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="10"></circle>
            <line x1="12" y1="16" x2="12" y2="12"></line>
            <line x1="12" y1="8" x2="12.01" y2="8"></line>
          </svg>
          <span id="invite-banner-text">Маєте доступ до родинного дерева? Просто введіть ваш <strong>Email</strong> нижче — для запрошених гостей <strong>пароль не потрібен</strong>.</span>
        </div>

        <div class="auth-tabs" role="tablist" aria-label="Спосіб входу">
          <button type="button" class="auth-tab active" id="tab-login" role="tab" aria-selected="true" aria-controls="form-login">Вхід</button>
          <button type="button" class="auth-tab" id="tab-register" role="tab" aria-selected="false" aria-controls="form-register">Реєстрація</button>
        </div>

        <!-- ФОРМА ВХОДУ (Спершу Email — для запрошених миттєвий вхід без пароля) -->
        <form id="form-login" class="form-panel active" action="/api/auth-login" method="POST" aria-labelledby="tab-login">
          <div class="form-group">
            <label for="login-email">Електронна пошта або телефон</label>
            <input
              type="text"
              id="login-email"
              name="email"
              class="form-input"
              placeholder="name@example.com"
              inputmode="email"
              autocomplete="username"
              spellcheck="false"
              autocapitalize="none"
              autocorrect="off"
              enterkeyhint="go"
              required
            />
            <div class="password-row-actions">
              <button type="button" id="btn-toggle-password-mode" class="btn-link">Маєте пароль? Ввести пароль</button>
            </div>
          </div>

          <div class="form-group" id="password-group" hidden>
            <label for="login-password">Пароль</label>
            <div class="password-wrap">
              <input
                type="password"
                id="login-password"
                name="password"
                class="form-input"
                placeholder="Введіть пароль"
                autocomplete="current-password"
                enterkeyhint="done"
              />
              <button type="button" class="password-toggle" id="btn-show-login-pass" aria-pressed="false" aria-label="Показати пароль" title="Показати пароль">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                  <circle cx="12" cy="12" r="3"></circle>
                </svg>
              </button>
            </div>
          </div>

          <button type="submit" id="btn-login-submit" class="btn-submit">Увійти</button>
        </form>

        <!-- ФОРМА РЕЄСТРАЦІЇ -->
        <form id="form-register" class="form-panel" action="/api/auth-register" method="POST" aria-labelledby="tab-register">
          <div class="form-group">
            <label for="reg-name">Ваше ім'я та прізвище</label>
            <input type="text" id="reg-name" name="displayName" class="form-input" placeholder="Іван Селіванов" required autocomplete="name" enterkeyhint="next" />
          </div>
          <div class="form-group">
            <label for="reg-email">Електронна пошта (Email)</label>
            <input type="email" id="reg-email" name="email" class="form-input" placeholder="name@example.com" required autocomplete="email" spellcheck="false" autocapitalize="none" autocorrect="off" enterkeyhint="next" />
          </div>
          <div class="form-group">
            <label for="reg-password">Пароль (від 6 символів)</label>
            <div class="password-wrap">
              <input type="password" id="reg-password" name="password" class="form-input" placeholder="Мінімум 6 символів" required minlength="6" autocomplete="new-password" enterkeyhint="next" />
              <button type="button" class="password-toggle" id="btn-show-reg-pass" aria-pressed="false" aria-label="Показати пароль" title="Показати пароль">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                  <circle cx="12" cy="12" r="3"></circle>
                </svg>
              </button>
            </div>
          </div>
          <div class="form-group">
            <label for="reg-password-confirm">Підтвердження пароля</label>
            <input type="password" id="reg-password-confirm" name="passwordConfirm" class="form-input" placeholder="Повторіть пароль" required minlength="6" autocomplete="new-password" enterkeyhint="done" />
          </div>
          <button type="submit" id="btn-reg-submit" class="btn-submit">Створити акаунт</button>
        </form>

        <div id="auth-status" class="status-message" role="status" aria-live="polite"></div>

        <div class="divider"><span>або</span></div>

        <button id="googleLoginBtn" type="button" class="btn-google">
          <svg style="width:18px;height:18px;flex-shrink:0;" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
            <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
            <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
            <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
          </svg>
          <span>Увійти через Google</span>
        </button>

        <a href="/?guest=true" class="btn-guest">← Дослідити платформу без входу</a>
      </main>

      <script>
        (function () {
          const firebaseConfig = {
            projectId: "geneo-b8e63",
            appId: "1:241221120342:web:9575c2edf16c29ac81a6f7",
            apiKey: "AIzaSyASdK-k9JaA4FcjVkMuga6uigstkhxznVY",
            authDomain: "geneo-b8e63.firebaseapp.com"
          };

          let firebaseSession = null;
          async function loadFirebaseAuth() {
            if (firebaseSession) return firebaseSession;
            const [appMod, authMod] = await Promise.all([
              import("https://www.gstatic.com/firebasejs/10.9.0/firebase-app.js"),
              import("https://www.gstatic.com/firebasejs/10.9.0/firebase-auth.js"),
            ]);
            const fbApp = appMod.initializeApp(firebaseConfig);
            const auth = authMod.getAuth(fbApp);
            const provider = new authMod.GoogleAuthProvider();
            firebaseSession = { auth, provider, signInWithPopup: authMod.signInWithPopup };
            return firebaseSession;
          }

          const tabLogin = document.getElementById('tab-login');
          const tabRegister = document.getElementById('tab-register');
          const formLogin = document.getElementById('form-login');
          const formRegister = document.getElementById('form-register');
          const loginEmailInput = document.getElementById('login-email');
          const loginPassInput = document.getElementById('login-password');
          const passwordGroup = document.getElementById('password-group');
          const togglePassModeBtn = document.getElementById('btn-toggle-password-mode');
          const loginSubmitBtn = document.getElementById('btn-login-submit');
          const regSubmitBtn = document.getElementById('btn-reg-submit');
          const googleBtn = document.getElementById('googleLoginBtn');
          const statusDiv = document.getElementById('auth-status');

          const pageParams = new URLSearchParams(window.location.search);

          function getSafeRedirectUrl() {
            const raw = pageParams.get('redirect') || '';
            if (raw && raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/login') && !raw.startsWith('/api/')) {
              return raw;
            }
            return '/';
          }

          function showStatus(msg, type = 'error') {
            statusDiv.textContent = msg;
            statusDiv.className = 'status-message ' + (type === 'info' ? 'is-info' : 'is-error');
          }

          function hideStatus() {
            statusDiv.className = 'status-message';
            statusDiv.textContent = '';
            googleBtn.classList.remove('highlight');
          }

          function setPasswordVisibleMode(visible, shouldFocus = false) {
            passwordGroup.hidden = !visible;
            loginPassInput.required = visible;
            togglePassModeBtn.textContent = visible
              ? 'Увійти лише за поштою (без пароля)'
              : 'Маєте пароль? Ввести пароль';
            loginEmailInput.setAttribute('enterkeyhint', visible ? 'next' : 'go');
            if (visible && shouldFocus) {
              loginPassInput.focus();
            }
            if (!visible) {
              loginPassInput.value = '';
            }
          }

          function bindPasswordPeek(btnId, inputId) {
            const btn = document.getElementById(btnId);
            const input = document.getElementById(inputId);
            if (!btn || !input) return;
            btn.addEventListener('click', () => {
              const showing = input.type === 'text';
              input.type = showing ? 'password' : 'text';
              btn.setAttribute('aria-pressed', String(!showing));
              btn.setAttribute('aria-label', showing ? 'Показати пароль' : 'Сховати пароль');
            });
          }
          bindPasswordPeek('btn-show-login-pass', 'login-password');
          bindPasswordPeek('btn-show-reg-pass', 'reg-password');

          function saveSessionAndRedirect(data) {
            try {
              const prevUserRaw = localStorage.getItem('geneo_user');
              const prevEmail = prevUserRaw ? (JSON.parse(prevUserRaw)?.email || '').toLowerCase() : '';
              const nextEmail = (data.user?.email || '').toLowerCase();
              if (prevEmail && nextEmail && prevEmail !== nextEmail) {
                localStorage.removeItem('geneo_hidden_workspaces');
                localStorage.removeItem('geneo_active_ws_id');
              } else if (data.user?.hasAuthorTreeAccess) {
                const hiddenRaw = localStorage.getItem('geneo_hidden_workspaces');
                if (hiddenRaw) {
                  const filtered = JSON.parse(hiddenRaw).filter((w) => w !== 'bundled_author');
                  localStorage.setItem('geneo_hidden_workspaces', JSON.stringify(filtered));
                }
              }
              if (data.token) localStorage.setItem('auth_token', data.token);
              if (data.user) localStorage.setItem('geneo_user', JSON.stringify(data.user));
            } catch (e) {}
            window.location.href = getSafeRedirectUrl();
          }

          // Якщо передано email або помилку запрошення у URL
          const prefillEmail = pageParams.get('email');
          if (prefillEmail) {
            loginEmailInput.value = prefillEmail;
          }
          if (pageParams.get('require_password') === '1') {
            setPasswordVisibleMode(true, true);
            showStatus('Для цього облікового запису встановлено пароль. Введіть пароль для входу.', 'info');
          } else if (pageParams.get('invite_error') === '1') {
            showStatus('Посилання-запрошення недійсне або доступ було відкликано. Спробуйте увійти за вашою поштою або зверніться до власника дерева.', 'error');
          }

          togglePassModeBtn.addEventListener('click', () => {
            hideStatus();
            setPasswordVisibleMode(passwordGroup.hidden, true);
          });

          loginEmailInput.addEventListener('input', () => {
            hideStatus();
            if (!passwordGroup.hidden && !loginPassInput.value) {
              setPasswordVisibleMode(false, false);
            }
          });

          tabLogin.addEventListener('click', () => {
            tabLogin.classList.add('active');
            tabLogin.setAttribute('aria-selected', 'true');
            tabRegister.classList.remove('active');
            tabRegister.setAttribute('aria-selected', 'false');
            formLogin.classList.add('active');
            formRegister.classList.remove('active');
            hideStatus();
            loginEmailInput.focus();
          });

          tabRegister.addEventListener('click', () => {
            tabRegister.classList.add('active');
            tabRegister.setAttribute('aria-selected', 'true');
            tabLogin.classList.remove('active');
            tabLogin.setAttribute('aria-selected', 'false');
            formRegister.classList.add('active');
            formLogin.classList.remove('active');
            hideStatus();
            document.getElementById('reg-name').focus();
          });

          // Вхід: спершу email (миттєвий вхід для запрошених), за потреби — пароль
          formLogin.addEventListener('submit', async (e) => {
            e.preventDefault();
            hideStatus();
            const email = loginEmailInput.value.trim();
            const password = passwordGroup.hidden ? '' : loginPassInput.value;

            if (!email) {
              showStatus('Вкажіть вашу електронну пошту або телефон.', 'error');
              loginEmailInput.focus();
              return;
            }

            loginSubmitBtn.disabled = true;
            const prevLabel = loginSubmitBtn.textContent;
            loginSubmitBtn.textContent = 'Перевірка доступу...';

            try {
              const payload = password ? { email, password } : { email };
              const res = await fetch('/api/auth-login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
              });
              const data = await res.json().catch(() => ({}));

              if (res.ok && data.success) {
                saveSessionAndRedirect(data);
                return;
              }

              if (data.nextStep === 'password') {
                setPasswordVisibleMode(true, true);
                showStatus(data.message || 'Введіть пароль для цього облікового запису.', 'info');
              } else if (data.nextStep === 'passwordless_invited') {
                setPasswordVisibleMode(false, false);
                showStatus(data.error || 'Для цієї пошти пароль не потрібен — натисніть «Увійти».', 'info');
              } else if (data.nextStep === 'google') {
                googleBtn.classList.add('highlight');
                showStatus(data.message || data.error || 'Увійдіть через кнопку «Увійти через Google» нижче.', 'info');
              } else {
                showStatus(data.error || 'Помилка входу. Перевірте введені дані.', 'error');
              }
            } catch (err) {
              showStatus("Помилка з'єднання з сервером. Спробуйте ще раз.", 'error');
            } finally {
              loginSubmitBtn.disabled = false;
              loginSubmitBtn.textContent = prevLabel;
            }
          });

          // Реєстрація
          formRegister.addEventListener('submit', async (e) => {
            e.preventDefault();
            hideStatus();
            const name = document.getElementById('reg-name').value.trim();
            const email = document.getElementById('reg-email').value.trim();
            const password = document.getElementById('reg-password').value;
            const confirm = document.getElementById('reg-password-confirm').value;

            if (password !== confirm) {
              showStatus('Паролі не співпадають.', 'error');
              document.getElementById('reg-password-confirm').focus();
              return;
            }

            regSubmitBtn.disabled = true;
            const prevLabel = regSubmitBtn.textContent;
            regSubmitBtn.textContent = 'Створення акаунту...';

            try {
              const res = await fetch('/api/auth-register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ displayName: name, email, password })
              });
              const data = await res.json().catch(() => ({}));
              if (res.ok && data.success) {
                saveSessionAndRedirect(data);
                return;
              }
              showStatus(data.error || 'Помилка реєстрації.', 'error');
            } catch (err) {
              showStatus("Помилка з'єднання з сервером.", 'error');
            } finally {
              regSubmitBtn.disabled = false;
              regSubmitBtn.textContent = prevLabel;
            }
          });

          // Google OAuth (динамічне завантаження Firebase Auth, щоб CDN не блокував базовий вхід)
          const isInAppBrowser = /FBAN|FBAV|Instagram|Telegram|Viber|Line|WhatsApp|WebView|; wv/i.test(navigator.userAgent || '');

          googleBtn.addEventListener('click', async () => {
            hideStatus();
            googleBtn.disabled = true;
            try {
              const { auth, provider, signInWithPopup } = await loadFirebaseAuth();
              const result = await signInWithPopup(auth, provider);
              const idToken = await result.user.getIdToken();

              const res = await fetch('/api/auth-login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ idToken })
              });

              const data = await res.json().catch(() => ({}));
              if (res.ok && data.success) {
                saveSessionAndRedirect(data);
                return;
              }
              showStatus(data.error || 'Доступ заборонено.', 'error');
              auth.signOut().catch(() => {});
            } catch (error) {
              if (error?.code === 'auth/popup-closed-by-user' || error?.code === 'auth/cancelled-popup-request') {
                // Користувач сам закрив вікно
              } else if (
                isInAppBrowser ||
                error?.code === 'auth/popup-blocked' ||
                error?.code === 'auth/operation-not-supported-in-this-environment'
              ) {
                showStatus(
                  'Вбудований браузер месенджера обмежує вхід через Google. Якщо вас запросили до дерева — просто введіть ваш Email у полі вище (без пароля) або відкрийте посилання у Chrome чи Safari.',
                  'error'
                );
              } else {
                showStatus('Не вдалося виконати вхід через Google. Якщо вас запросили до дерева — просто введіть ваш Email у полі вище (пароль не потрібен).', 'error');
              }
            } finally {
              googleBtn.disabled = false;
            }
          });
        })();
      </script>
    </body>
    </html>
  `);
});

const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY || "AIzaSyASdK-k9JaA4FcjVkMuga6uigstkhxznVY";

async function verifyGoogleIdToken(idToken: string): Promise<string | null> {
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken }),
      }
    );

    if (res.ok) {
      const data: any = await res.json();
      if (data.users && data.users.length > 0 && data.users[0].email) {
        return data.users[0].email.toLowerCase().trim().replace(/[\r\n\s]/g, "");
      }
    }

    const oauthRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
    );
    if (oauthRes.ok) {
      const oauthData: any = await oauthRes.json();
      if (oauthData.email) {
        return oauthData.email.toLowerCase().trim().replace(/[\r\n\s]/g, "");
      }
    }
  } catch (err) {
    console.error("Error verifying Google ID token:", err);
  }
  return null;
}

// РЕЄСТРАЦІЯ НОВОГО КОРИСТУВАЧА (Email + Пароль)
app.post("/api/auth-register", async (req, res) => {
  if (!checkAuthRateLimit(req)) {
    return res.status(429).json({ error: "Забагато спроб. Будь ласка, зачекайте хвилину." });
  }

  const { email, password, displayName } = req.body || {};
  const cleanEmail = normalizeIdentifier(email);
  const cleanPass = (password && typeof password === "string") ? password : "";
  const name = (displayName && typeof displayName === "string" && displayName.trim()) ? displayName.trim().slice(0, 100) : cleanEmail.split("@")[0];

  if (!cleanEmail || !cleanEmail.includes("@")) {
    return res.status(400).json({ error: "Вкажіть коректну адресу електронної пошти (Email)." });
  }
  if (!cleanPass || cleanPass.length < 6) {
    return res.status(400).json({ error: "Пароль повинен містити щонайменше 6 символів." });
  }

  const existing = await findUserByEmail(cleanEmail);
  if (existing && (existing.passwordHash || existing.authProvider === "google")) {
    return res.status(409).json({ error: "Обліковий запис із цим Email вже існує. Будь ласка, увійдіть." });
  }

  const { hash, salt } = hashPassword(cleanPass);
  const isAuthorOwner = isAuthorOwnerEmail(cleanEmail);
  const isAdmin = isAdminEmail(cleanEmail);
  const activeShare = isAuthorOwner ? null : await findActiveShare(cleanEmail);
  const role: "admin" | "owner" = isAdmin ? "admin" : "owner";

  const newUser: StoredUser = {
    id: cleanEmail,
    email: cleanEmail,
    displayName: name,
    avatar: existing?.avatar,
    passwordHash: hash,
    salt: salt,
    authProvider: "password",
    role: role,
    createdAt: existing?.createdAt || Date.now(),
    lastLoginAt: Date.now(),
    workspaces: existing?.workspaces || [],
    connectedDrive: existing?.connectedDrive || null,
  };

  await saveUser(newUser);

  const sessionToken = createSessionToken(cleanEmail);
  setAuthSessionCookies(req, res, cleanEmail, sessionToken);

  return res.json({
    success: true,
    token: sessionToken,
    user: {
      email: cleanEmail,
      displayName: name,
      avatar: newUser.avatar || null,
      role: isAuthorOwner ? "owner" : (isAdmin ? "admin" : (activeShare ? "viewer" : "owner")),
      isMainAdmin: isAdmin,
      isAuthorOwner: isAuthorOwner,
      hasAuthorTreeAccess: isAuthorOwner || !!activeShare,
    },
  });
});

// АВТОРИЗАЦІЯ (Email за запрошенням без пароля, Логін + Пароль, або Google OAuth)
app.post("/api/auth-login", async (req, res) => {
  if (!checkAuthRateLimit(req)) {
    return res.status(429).json({ error: "Забагато спроб входу. Будь ласка, зачекайте хвилину." });
  }

  const { email, password, emailOrPhone, idToken } = req.body || {};

  let targetEmail = "";
  let isGoogleAuth = false;

  if (idToken) {
    const verifiedEmail = await verifyGoogleIdToken(idToken);
    if (!verifiedEmail) {
      return res.status(401).json({ error: "Недійсний токен авторизації Google." });
    }
    targetEmail = normalizeIdentifier(verifiedEmail);
    isGoogleAuth = true;
  } else if (email) {
    targetEmail = normalizeIdentifier(email);
  } else if (emailOrPhone) {
    targetEmail = normalizeIdentifier(emailOrPhone);
  }

  if (!targetEmail) {
    return res.status(400).json({ error: "Вкажіть вашу електронну пошту або скористайтеся входом через Google." });
  }

  const isAuthorOwner = isAuthorOwnerEmail(targetEmail);
  const isAdmin = isAdminEmail(targetEmail);
  let user = await findUserByEmail(targetEmail);

  // 1. Вхід через Google OAuth
  if (isGoogleAuth) {
    const activeShare = isAuthorOwner ? null : await findActiveShare(targetEmail);
    if (!user) {
      user = {
        id: targetEmail,
        email: targetEmail,
        displayName: targetEmail.split("@")[0],
        authProvider: "google",
        role: isAdmin ? "admin" : (activeShare ? "guest" : "owner"),
        createdAt: Date.now(),
        lastLoginAt: Date.now(),
        workspaces: [],
        connectedDrive: null,
      };
    } else {
      user.lastLoginAt = Date.now();
    }
    await saveUser(user);

    const sessionToken = createSessionToken(targetEmail);
    setAuthSessionCookies(req, res, targetEmail, sessionToken);

    return res.json({
      success: true,
      token: sessionToken,
      user: {
        email: user.email,
        displayName: user.displayName,
        avatar: user.avatar || null,
        role: isAuthorOwner ? "owner" : (isAdmin ? "admin" : (activeShare ? "viewer" : "guest")),
        isMainAdmin: isAdmin,
        isAuthorOwner: isAuthorOwner,
        hasAuthorTreeAccess: isAuthorOwner || !!activeShare,
      },
    });
  }

  // 2. Вхід за паролем (якщо користувач передав пароль)
  if (password && typeof password === "string" && password.length > 0) {
    if (!user) {
      if (isAdmin) {
        // Перша ініціалізація пароля для адміністратора
        const { hash, salt } = hashPassword(password);
        user = {
          id: targetEmail,
          email: targetEmail,
          displayName: isAuthorOwner ? "Іван Селіванов" : "Адміністратор",
          passwordHash: hash,
          salt: salt,
          authProvider: "password",
          role: "admin",
          createdAt: Date.now(),
          lastLoginAt: Date.now(),
          workspaces: [],
          connectedDrive: null,
        };
        await saveUser(user);
      } else {
        const activeShare = await findActiveShare(targetEmail);
        if (activeShare) {
          return res.status(200).json({
            success: false,
            nextStep: "passwordless_invited",
            error: "Для цієї пошти надано запрошення без пароля. Очистіть поле пароля та натисніть «Увійти».",
          });
        }
        return res.status(401).json({ error: "Користувача з такою електронною поштою не знайдено. Будь ласка, зареєструйтесь." });
      }
    } else {
      if (user.passwordHash && user.salt) {
        const isValid = verifyPassword(password, user.passwordHash, user.salt);
        if (!isValid) {
          return res.status(401).json({ error: "Невірний пароль. Спробуйте ще раз." });
        }
      } else if (user.authProvider === "google") {
        return res.status(403).json({
          nextStep: "google",
          error: "Цей обліковий запис зареєстровано через Google. Будь ласка, скористайтеся кнопкою «Увійти через Google».",
        });
      } else {
        // Гостьовий профіль без пароля
        const activeShare = isAuthorOwner ? null : await findActiveShare(targetEmail);
        if (!activeShare && !isAdmin) {
          return res.status(403).json({ error: "Доступ для цього облікового запису неактивний. Зверніться до власника дерева." });
        }
      }
      user.lastLoginAt = Date.now();
      await saveUser(user);
    }

    const activeShare = isAuthorOwner ? null : await findActiveShare(targetEmail);
    const sessionToken = createSessionToken(targetEmail);
    setAuthSessionCookies(req, res, targetEmail, sessionToken);

    return res.json({
      success: true,
      token: sessionToken,
      user: {
        email: user.email,
        displayName: user.displayName,
        avatar: user.avatar || null,
        role: isAuthorOwner ? "owner" : (isAdmin ? "admin" : (activeShare ? "viewer" : "guest")),
        isMainAdmin: isAdmin,
        isAuthorOwner: isAuthorOwner,
        hasAuthorTreeAccess: isAuthorOwner || !!activeShare,
      },
    });
  }

  // 3. Розумний вхід лише за поштою/телефоном (без пароля для запрошених гостей)
  // Адміністратори та власник дерева НІКОЛИ не можуть входити без пароля чи Google
  if (isAdmin || isAuthorOwner) {
    if (user?.authProvider === "google" && !user?.passwordHash) {
      return res.json({
        success: false,
        nextStep: "google",
        message: "Цей обліковий запис підключено через Google. Натисніть «Увійти через Google» нижче.",
      });
    }
    return res.json({
      success: false,
      nextStep: "password",
      message: "Введіть пароль для вашого облікового запису або скористайтеся кнопкою «Увійти через Google».",
    });
  }

  // Якщо користувач вже встановив власний пароль — вимагаємо пароль
  if (user?.passwordHash && user?.salt) {
    return res.json({
      success: false,
      nextStep: "password",
      message: "Цей обліковий запис захищено паролем. Введіть пароль, щоб увійти.",
    });
  }

  // Перевіряємо активне запрошення до дерева у локальному сховищі та Firestore
  try {
    const activeShare = await findActiveShare(targetEmail);
    if (activeShare) {
      if (user?.authProvider === "google" && user?.connectedDrive?.connected) {
        return res.json({
          success: false,
          nextStep: "google",
          message: "До цього акаунту підключено Google Диск. Увійдіть через Google.",
        });
      }

      if (!user) {
        user = {
          id: targetEmail,
          email: targetEmail,
          displayName: targetEmail.includes("@") ? targetEmail.split("@")[0] : targetEmail,
          authProvider: "guest",
          role: "guest",
          createdAt: Date.now(),
          lastLoginAt: Date.now(),
          workspaces: [],
          connectedDrive: null,
        };
      } else {
        user.lastLoginAt = Date.now();
      }
      await saveUser(user);

      const sessionToken = createSessionToken(targetEmail);
      setAuthSessionCookies(req, res, targetEmail, sessionToken);

      return res.json({
        success: true,
        token: sessionToken,
        user: {
          email: user.email,
          displayName: user.displayName,
          avatar: user.avatar || null,
          role: "viewer",
          isMainAdmin: false,
          isAuthorOwner: false,
          hasAuthorTreeAccess: true,
        },
      });
    }

    if (user?.authProvider === "google") {
      return res.json({
        success: false,
        nextStep: "google",
        message: "Цей обліковий запис підключено через Google. Натисніть «Увійти через Google» нижче.",
      });
    }

    return res.status(403).json({
      success: false,
      nextStep: "not_found",
      error: "Для цієї адреси не знайдено запрошення до дерева або зареєстрованого акаунту. Перевірте правильність пошти, зверніться до власника дерева або перейдіть на вкладку «Реєстрація».",
    });
  } catch (err: any) {
    console.error("Passwordless invite login error:", err);
    return res.status(500).json({ error: "Помилка перевірки доступу. Спробуйте ще раз." });
  }
});

// АВТОМАТИЧНИЙ ВХІД ЗА ПЕРСОНАЛЬНИМ ПОСИЛАННЯМ-ЗАПРОШЕННЯМ (?invite=...)
app.post("/api/auth-invite", async (req, res) => {
  if (!checkAuthRateLimit(req)) {
    return res.status(429).json({ error: "Забагато спроб. Будь ласка, зачекайте хвилину." });
  }

  const rawToken = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  const lastDot = rawToken.lastIndexOf(".");
  if (!rawToken || lastDot <= 0) {
    return res.status(403).json({ success: false, error: "Недійсне посилання-запрошення." });
  }

  const shareId = rawToken.substring(0, lastDot);
  const share = await findActiveShareById(shareId);
  if (!share || !share.email || share.status === "left") {
    return res.status(403).json({ success: false, error: "Посилання-запрошення більше не дійсне або доступ відкликано." });
  }

  const targetEmail = normalizeIdentifier(share.email);
  if (isAdminEmail(targetEmail) || isAuthorOwnerEmail(targetEmail)) {
    return res.status(403).json({ success: false, error: "Для цього облікового запису потрібна звичайна авторизація." });
  }

  if (!verifyInviteToken(rawToken, share.id, targetEmail)) {
    return res.status(403).json({ success: false, error: "Недійсний підпис посилання-запрошення." });
  }

  let user = await findUserByEmail(targetEmail);
  if (user?.passwordHash && user?.salt) {
    return res.status(200).json({
      success: false,
      nextStep: "password",
      email: targetEmail,
      error: "Для цього облікового запису встановлено пароль. Будь ласка, увійдіть із паролем.",
    });
  }

  if (!user) {
    user = {
      id: targetEmail,
      email: targetEmail,
      displayName: targetEmail.includes("@") ? targetEmail.split("@")[0] : targetEmail,
      authProvider: "guest",
      role: "guest",
      createdAt: Date.now(),
      lastLoginAt: Date.now(),
      workspaces: [],
      connectedDrive: null,
    };
  } else {
    user.lastLoginAt = Date.now();
  }
  await saveUser(user);

  const sessionToken = createSessionToken(targetEmail);
  setAuthSessionCookies(req, res, targetEmail, sessionToken);

  return res.json({
    success: true,
    token: sessionToken,
    user: {
      email: user.email,
      displayName: user.displayName,
      avatar: user.avatar || null,
      role: "viewer",
      isMainAdmin: false,
      isAuthorOwner: false,
      hasAuthorTreeAccess: true,
    },
  });
});

// ВИХІД З СИСТЕМИ (Logout)
app.post("/api/auth-logout", (req, res) => {
  clearAuthSessionCookies(req, res);
  res.json({ success: true, message: "Ви успішно вийшли з системи." });
});

// ДАНІ ПОТОЧНОЇ СЕСІЇ КОРИСТУВАЧА
app.get("/api/auth-me", async (req, res) => {
  const email = getAuthenticatedUser(req);
  if (!email) {
    if (!IS_STRICT_AUTH()) {
      return res.json({
        authenticated: true,
        user: {
          email: "dev-user@geneo.app",
          displayName: "Розробник (Локальний)",
          role: "admin",
          isMainAdmin: true,
          canShare: true,
          canSync: true,
          hasAuthorTreeAccess: true,
          connectedDrive: null,
          workspaces: [],
        },
      });
    }
    return res.json({ authenticated: false, user: null });
  }

  const cleanEmail = normalizeIdentifier(email);
  const isDevLocal = !IS_STRICT_AUTH() && cleanEmail === "dev-local-user";
  const isAuthorOwner = isDevLocal || isAuthorOwnerEmail(cleanEmail);
  const isAdmin = isDevLocal || isAdminEmail(cleanEmail);
  const user = await findUserByEmail(cleanEmail);
  const activeShare = isAuthorOwner ? null : await findActiveShare(cleanEmail);
  const hasAuthorTreeAccess = isAuthorOwner || !!activeShare;

  res.json({
    authenticated: true,
    user: {
      email: cleanEmail,
      displayName: user?.displayName || (isAuthorOwner ? "Іван Селіванов" : cleanEmail.split("@")[0]),
      avatar: user?.avatar || null,
      role: isAuthorOwner ? "owner" : (isAdmin ? "admin" : (hasAuthorTreeAccess ? "viewer" : "guest")),
      isMainAdmin: isAdmin,
      isAuthorOwner: isAuthorOwner,
      canShare: isAuthorOwner,
      canSync: isAdmin || isAuthorOwner,
      hasAuthorTreeAccess: hasAuthorTreeAccess,
      connectedDrive: user?.connectedDrive || null,
      workspaces: user?.workspaces || [],
    },
  });
});

// ОНОВЛЕННЯ СТАТУСУ GOOGLE DRIVE
app.post("/api/user/drive-status", async (req, res) => {
  const email = getAuthenticatedUser(req);
  if (!email) return res.status(401).json({ error: "Не авторизовано." });

  const driveInfo = req.body.driveInfo || null;
  const user = (await findUserByEmail(email)) || {
    id: email,
    email: email,
    displayName: email.split("@")[0],
    authProvider: "google" as const,
    role: "owner" as const,
    createdAt: Date.now(),
    lastLoginAt: Date.now(),
  };

  user.connectedDrive = driveInfo;
  await saveUser(user);

  res.json({ success: true, driveInfo });
});

// РОЗДАЧА GOOGLE APPS SCRIPT (GeneoAutoSync.gs)
app.get("/google-apps-script/GeneoAutoSync.gs", (_req, res) => {
  const localGas = path.join(process.cwd(), "google-apps-script", "GeneoAutoSync.gs");
  const distGas = path.join(process.cwd(), "dist", "google-apps-script", "GeneoAutoSync.gs");
  const targetPath = fs.existsSync(localGas) ? localGas : distGas;

  if (fs.existsSync(targetPath)) {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.sendFile(targetPath);
  } else {
    res.status(404).send("GeneoAutoSync.gs not found");
  }
});

// ОНОВЛЕННЯ ПРОФІЛЮ КОРИСТУВАЧА (Ім'я, Аватар)
app.post("/api/user/profile", async (req, res) => {
  const email = getAuthenticatedUser(req);
  if (!email) return res.status(401).json({ error: "Не авторизовано." });

  const { displayName, avatar } = req.body || {};
  let user = await findUserByEmail(email);
  const isAdmin = isAdminEmail(email);

  if (!user) {
    user = {
      id: email,
      email: email,
      displayName: email.split("@")[0],
      authProvider: "guest",
      role: isAdmin ? "admin" : "guest",
      createdAt: Date.now(),
      lastLoginAt: Date.now(),
    };
  }

  if (typeof displayName === "string" && displayName.trim()) {
    user.displayName = displayName.trim().slice(0, 100);
  }

  if (typeof avatar === "string") {
    // Дозволяємо data:image URL або https/http посилання
    if (avatar.startsWith("data:image/") || avatar.startsWith("http://") || avatar.startsWith("https://") || avatar === "") {
      user.avatar = avatar;
    }
  }

  await saveUser(user);

  res.json({
    success: true,
    user: {
      email: user.email,
      displayName: user.displayName,
      avatar: user.avatar || null,
      role: user.role,
      isMainAdmin: isAdmin,
    },
  });
});

// ВИДАЛЕННЯ КАБІНЕТУ КОРИСТУВАЧА
app.post("/api/user/delete-account", async (req, res) => {
  const email = getAuthenticatedUser(req);
  if (email) {
    try {
      const users = readLocalUsers();
      if (users[email]) {
        delete users[email];
        writeLocalUsers(users);
      }
    } catch (e) {}
  }
  clearAuthSessionCookies(req, res);
  res.json({ success: true, message: "Кабінет успішно видалено." });
});

app.post("/api/invite", async (req, res) => {
  if (!(await checkCanShare(req))) {
    return res.status(403).json({ error: "Немає прав для запрошення користувачів." });
  }

  const emailOrPhone = req.body.email || req.body.phone;
  if (!emailOrPhone) return res.status(400).json({ error: "Вкажіть email або телефон отримувача." });

  const val = normalizeIdentifier(emailOrPhone);
  if (!val) return res.status(400).json({ error: "Некоректний email або телефон." });

  const hiddenProfiles = Array.isArray(req.body.hiddenProfiles) ? req.body.hiddenProfiles : [];
  const localShares = readLocalShares();

  // Перевіряємо, чи вже існує запис для цього email (включаючи "left") — оновлюємо / реактивуємо замість дублювання
  let targetShareId = "";
  let reactivated = false;

  for (const [key, share] of Object.entries(localShares)) {
    if (share && identifiersMatch(share.email, val)) {
      targetShareId = key;
      reactivated = share.status === "left";
      break;
    }
  }

  if (!targetShareId && process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
      let snap = await fdb.collection("shares").where("email", "==", val).get();
      if (snap.empty) {
        snap = await fdb.collection("shares").where("value", "==", val).get();
      }
      let matchedDoc = !snap.empty ? snap.docs[0] : null;
      if (!matchedDoc) {
        const allSnap = await fdb.collection("shares").get();
        matchedDoc = allSnap.docs.find((d) => {
          const data = d.data();
          return identifiersMatch(data?.email || data?.value || "", val);
        }) || null;
      }
      if (matchedDoc) {
        targetShareId = matchedDoc.id;
        reactivated = matchedDoc.data()?.status === "left";
      }
    } catch (e: any) {
      console.warn("Firestore existing share lookup warning:", e.message);
    }
  }

  if (!targetShareId) {
    targetShareId = "share_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7);
  }

  // Зберігаємо локально (видаляючи старий статус "left", якщо був)
  localShares[targetShareId] = {
    id: targetShareId,
    email: val,
    canShare: false, // Тільки перегляд за специфікацією
    canSync: false,
    hiddenProfiles,
    createdAt: localShares[targetShareId]?.createdAt || Date.now(),
  };
  writeLocalShares(localShares);

  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
      await fdb.collection("shares").doc(targetShareId).set(
        {
          email: val,
          canShare: false,
          canSync: false,
          hiddenProfiles,
          status: FieldValue.delete(),
          leftAt: FieldValue.delete(),
          createdAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    } catch (e: any) {
      console.warn("Firestore invite error (saved locally):", e.message);
    }
  }

  const inviteToken = createInviteToken(targetShareId, val);
  res.json({ success: true, id: targetShareId, email: val, inviteToken, reactivated });
});

app.delete("/api/shares/:id", async (req, res) => {
  if (!(await checkCanShare(req))) {
    return res.status(403).json({ error: "Немає прав для видалення доступів." });
  }

  const shareId = req.params.id;
  const localShares = readLocalShares();
  let removedEmail = "";

  if (localShares[shareId]) {
    removedEmail = normalizeIdentifier(localShares[shareId].email);
    delete localShares[shareId];
    writeLocalShares(localShares);
  } else {
    const cleanTarget = normalizeIdentifier(shareId);
    for (const key of Object.keys(localShares)) {
      if (normalizeIdentifier(localShares[key].email) === cleanTarget) {
        removedEmail = cleanTarget;
        delete localShares[key];
      }
    }
    writeLocalShares(localShares);
  }

  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
      const docRef = fdb.collection("shares").doc(shareId);
      const docSnap = await docRef.get();
      if (docSnap.exists) {
        if (!removedEmail) {
          removedEmail = normalizeIdentifier(docSnap.data()?.email || docSnap.data()?.value || "");
        }
        await docRef.delete();
      }
      // Видаляємо можливі дублікати для тієї ж пошти, щоб відкликання доступу було 100% повним
      if (removedEmail) {
        const dupByEmail = await fdb.collection("shares").where("email", "==", removedEmail).get();
        for (const d of dupByEmail.docs) {
          await d.ref.delete();
        }
        const dupByVal = await fdb.collection("shares").where("value", "==", removedEmail).get();
        for (const d of dupByVal.docs) {
          await d.ref.delete();
        }
      }
    } catch (e: any) {
      console.warn("Firestore delete share error:", e.message);
    }
  }

  res.json({ success: true });
});

// Ендпоінт для гостя: добровільна відмова від перегляду чужого спільного дерева (Leave Shared Tree)
app.post("/api/shares/leave", async (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) {
    return res.status(401).json({ error: "Необхідна авторизація." });
  }

  const cleanUser = normalizeIdentifier(user);
  const localShares = readLocalShares();
  let found = false;

  for (const key of Object.keys(localShares)) {
    if (localShares[key].email && identifiersMatch(localShares[key].email, cleanUser)) {
      localShares[key].status = "left";
      localShares[key].leftAt = new Date().toISOString();
      found = true;
    }
  }

  if (found) {
    writeLocalShares(localShares);
  }

  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
      let snap = await fdb.collection("shares").where("email", "==", cleanUser).get();
      if (snap.empty) {
        snap = await fdb.collection("shares").where("value", "==", cleanUser).get();
      }
      let docsToUpdate = snap.docs;
      if (docsToUpdate.length === 0) {
        const allSnap = await fdb.collection("shares").get();
        docsToUpdate = allSnap.docs.filter((doc) => {
          const data = doc.data();
          return identifiersMatch(data?.email || data?.value || "", cleanUser);
        });
      }
      for (const doc of docsToUpdate) {
        await doc.ref.update({ status: "left", leftAt: new Date().toISOString() });
      }
    } catch (e: any) {
      console.warn("Firestore share leave error:", e.message);
    }
  }

  res.json({ success: true, message: "Ви успішно покинули спільне дерево." });
});

app.get("/api/shares", async (req, res) => {
  if (!(await checkCanShare(req))) {
    return res.status(403).json({ error: "Немає прав для перегляду списку доступів." });
  }

  const localShares = readLocalShares();
  const list = Object.values(localShares);
  const mergedMap = new Map<string, any>();
  list.forEach((s) => mergedMap.set(s.id, s));

  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
      const snap = await fdb.collection("shares").get();
      snap.docs.forEach((doc) => {
        const d = doc.data();
        mergedMap.set(doc.id, {
          id: doc.id,
          ...d,
          email: normalizeIdentifier(d.email || d.value || ""),
        });
      });
    } catch (e) {}
  }

  const enriched = Array.from(mergedMap.values())
    .filter((s) => s && s.email)
    .map((s) => {
      const cleanEmail = normalizeIdentifier(s.email);
      return {
        ...s,
        email: cleanEmail,
        inviteToken: s.status === "left" ? null : createInviteToken(s.id, cleanEmail),
      };
    });

  return res.json(enriched);
});

app.get("/api/config", async (req, res) => {
  const user = getAuthenticatedUser(req);
  if (user) {
    const cleanUser = normalizeIdentifier(user);
    const isDevLocal = !IS_STRICT_AUTH() && cleanUser === "dev-local-user";
    const isAuthorOwner = isDevLocal || isAuthorOwnerEmail(cleanUser);
    const isMainAdmin = isDevLocal || isAdminEmail(cleanUser);
    const userProfile = await findUserByEmail(cleanUser);

    // 1. Якщо це первинний власник дерева автора (ivanselivanov771994@gmail.com)
    if (isAuthorOwner) {
      res.json({
        authenticated: true,
        canShare: true,
        canSync: true,
        isMainAdmin: true,
        isAuthorOwner: true,
        hasAuthorTreeAccess: true,
        user: {
          email: isDevLocal ? "dev-user@geneo.app" : cleanUser,
          displayName: userProfile?.displayName || (isDevLocal ? "Розробник (Локальний)" : "Іван Селіванов"),
          role: "owner",
        },
      });
      return;
    }

    // 2. Для всіх інших (включно з адміністратором www.johnsel771994@gmail.com) перевіряємо наявність у списку shares
    const matchedShare = await findActiveShare(cleanUser);
    const hasShareAccess = !!matchedShare;
    const hiddenProfiles: string[] = matchedShare?.hiddenProfiles || [];

    res.json({
      authenticated: true,
      canShare: false, // Тільки первинний автор ділиться
      canSync: isMainAdmin && hasShareAccess,
      isMainAdmin: isMainAdmin,
      isAuthorOwner: false,
      hasAuthorTreeAccess: hasShareAccess, // ТІЛЬКИ якщо користувач явно є в списку запрошених!
      hiddenProfiles: hiddenProfiles,
      user: {
        email: cleanUser,
        displayName: userProfile?.displayName || cleanUser.split("@")[0],
        role: isMainAdmin ? "admin" : (hasShareAccess ? "viewer" : "guest"),
      },
    });
    return;
  } else if (!IS_STRICT_AUTH()) {
    res.json({
      authenticated: true,
      canShare: true,
      canSync: true,
      isMainAdmin: true,
      hasAuthorTreeAccess: true,
      user: {
        email: "dev-user@geneo.app",
        displayName: "Розробник (Локальний)",
        role: "admin",
      },
    });
    return;
  }
  res.status(401).json({ error: "Unauthorized" });
});

if (process.env.NODE_ENV !== "production") {
  const rootScriptsPath = path.join(process.cwd(), "scripts");
  app.use("/scripts", express.static(rootScriptsPath, { setHeaders: (res) => res.setHeader("Cache-Control", "no-store") }));
  const rootCssPath = path.join(process.cwd(), "css");
  app.use("/css", express.static(rootCssPath, { setHeaders: (res) => res.setHeader("Cache-Control", "no-store") }));
  const rootAssetsPath = path.join(process.cwd(), "assets");
  app.use("/assets", express.static(rootAssetsPath));
}

// AI Консультант з оптимізованим контекстом, автентифікацією, fallback моделей та лімітами
app.post("/api/gemini/chat", async (req, res) => {
  try {
    const user = getAuthenticatedUser(req);
    const clientApiKey = (req.headers["x-gemini-api-key"] as string) || (req.body.apiKey as string);

    // Дозволяємо доступ авторизованим користувачам або тим, хто надав власний ключ
    if (!user && !clientApiKey && process.env.NODE_ENV === "production") {
      return res.status(401).json({ error: "Потрібна авторизація для використання AI консультанта (або вкажіть власний безкоштовний API-ключ у ⚙️ Налаштуваннях AI)." });
    }

    if (user && !checkAiRateLimit(user) && !clientApiKey) {
      return res.status(429).json({ error: "Забагато запитів до AI. Будь ласка, зачекайте хвилину перед наступним запитом." });
    }

    const apiKey = clientApiKey || process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(400).json({
        error: "GEMINI_API_KEY не налаштовано на сервері. Будь ласка, додайте свій безкоштовний ключ у ⚙️ Налаштуваннях AI."
      });
    }

    const prompt = req.body.prompt;
    if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
      return res.status(400).json({ error: "Текст запиту не може бути порожнім." });
    }
    if (prompt.length > 3000) {
      return res.status(400).json({ error: "Запит занадто довгий (максимум 3000 символів)." });
    }

    const ai = new GoogleGenAI({
      apiKey: apiKey,
      httpOptions: { headers: { "User-Agent": "geneo-ai-assistant" } },
    });

    const rawHistory = Array.isArray(req.body.history) ? req.body.history.slice(-8) : [];
    const currentProfileId = req.body.currentProfileId && typeof req.body.currentProfileId === "string" ? req.body.currentProfileId : undefined;

    let contents: any[] = [];
    for (const msg of rawHistory) {
      if (msg && typeof msg.text === "string") {
        contents.push({ role: msg.role === "user" ? "user" : "model", parts: [{ text: msg.text.slice(0, 2500) }] });
      }
    }
    contents.push({ role: "user", parts: [{ text: prompt.trim() }] });

    // Отримуємо сфокусований контекст за запитом та поточною персоною
    const focusedContext = getAiContext(currentProfileId, prompt);

    const userModel = req.body.model || (req.headers["x-gemini-model"] as string) || process.env.GEMINI_MODEL || "gemini-2.5-flash";
    const modelsToTry = [
      userModel,
      "gemini-2.5-flash",
      "gemini-1.5-flash",
      "gemini-2.0-flash",
    ].filter((m, i, arr) => m && arr.indexOf(m) === i && m !== "gemini-3.8-flash");

    let response: any = null;
    let usedModel = modelsToTry[0];
    let lastError: any = null;

    for (const modelName of modelsToTry) {
      try {
        usedModel = modelName;
        response = await ai.models.generateContent({
          model: modelName,
          contents: contents,
          config: {
            systemInstruction:
              "You are a helpful Ukrainian genealogical AI assistant named Geneo AI. " +
              "Help the user discover their family tree, find ancestors, explain relationships, analyze surnames, and find historical archival evidence. " +
              "Answer informatively, politely, and structured in Ukrainian.\n\n" +
              (currentProfileId
                ? `Користувач зараз переглядає профіль персони з ID=${currentProfileId}. Враховуй це, якщо питання стосується 'цієї людини' або її родинних зв'язків.\n`
                : "") +
              (focusedContext ? `АРХІВНІ ДАНІ РОДИННОГО ДЕРЕВА:\n${focusedContext}` : ""),
          },
        });

        if (response && response.text) {
          break; // Успішно отримано відповідь
        }
      } catch (err: any) {
        lastError = err;
        console.warn(`[Gemini] Model ${modelName} returned error:`, err?.message || err);
        // Продовжуємо спробу з наступною моделлю при 503 / 429 / 404
        continue;
      }
    }

    if (!response || !response.text) {
      const errMsg = lastError?.message || (typeof lastError === "string" ? lastError : "Не вдалося отримати відповідь від AI моделі.");
      let cleanMsg = errMsg;
      try {
        const parsed = JSON.parse(errMsg);
        if (parsed?.error?.message) cleanMsg = parsed.error.message;
      } catch (e) {}
      return res.status(500).json({ error: cleanMsg });
    }

    res.json({
      text: response.text,
      model: usedModel,
      usage: response.usageMetadata
        ? {
            totalTokenCount: response.usageMetadata.totalTokenCount,
          }
        : null,
    });
  } catch (error: any) {
    console.error("Gemini API Error:", error);
    res.status(500).json({ error: error.message || "Помилка генерації відповіді AI" });
  }
});

// Продакшен роздача клієнтської статики з оптимізованим кешуванням
if (process.env.NODE_ENV !== "production") {
  (async () => {
    const viteName = "vi" + "te";
    const { createServer: createViteServer } = await import(/* @vite-ignore */ viteName);
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  })();
} else {
  const distPath = path.join(process.cwd(), "dist");
  app.use(
    express.static(distPath, {
      setHeaders: (res, filePath) => {
        // Хешовані JS/CSS бандли та іконки кешуємо на 1 рік в браузері та CDN
        if (filePath.includes("/assets/") || filePath.endsWith(".svg") || filePath.endsWith(".png")) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        } else {
          res.setHeader("Cache-Control", "no-cache, must-revalidate");
        }
      },
    })
  );

  app.get("*", (req, res) => {
    const p = req.path;
    if (p.startsWith("/api") || p.startsWith("/login")) {
      return res.status(404).end();
    }
    res.setHeader("Cache-Control", "no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.sendFile(path.join(distPath, "index.html"));
  });
}

if (process.env.NODE_ENV !== "test") {
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
}
