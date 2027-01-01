import fs from "fs";
import path from "path";
import { execSync } from "child_process";

const SPREADSHEET_ID =
  process.env.GOOGLE_SPREADSHEET_ID ||
  "1kKCIXB1qmw2367eqfYT8BYaL3ilRBjdSSaBfCXMChYg";

// Відповідність локальних CSV-файлів назвам вкладок Google Таблиці та резервним gid.
// Актуальні gid автоматично визначаються за назвою вкладки під час кожного запуску,
// тому повторний імпорт/заміна таблиці не зламає синхронізацію.
const DATABASES = {
  uk: {
    "basic.csv": { sheetName: "Basic", gid: "1944574215" },
    "names.csv": { sheetName: "Names", gid: "790475592" },
    "birth.csv": { sheetName: "Births", gid: "1284225618" },
    "baptism.csv": { sheetName: "Baptisms", gid: "658892148" },
    "marriage.csv": { sheetName: "Marriages", gid: "219603594" },
    "death.csv": { sheetName: "Deaths", gid: "1903725930" },
    "funeral.csv": { sheetName: "Funerals", gid: "1202618353" },
    "familyList.csv": { sheetName: "Family_List", gid: "1765230187" },
    "familyRoles.csv": { sheetName: "Family_Roles", gid: "1873412725" },
    "families.csv": { sheetName: "Families", gid: "163493091" },
    "familyChildren.csv": { sheetName: "Family_Children", gid: "1689220940" },
    "events.csv": { sheetName: "Events", gid: "637217405" },
    "participants.csv": { sheetName: "Participants_List", gid: "1346953953" },
    "places.csv": { sheetName: "Places", gid: "183457554" },
    "churches.csv": { sheetName: "Churches", gid: "866980965" },
    "churchAdminHistory.csv": { sheetName: "Church_Admin_History", gid: "2144190272" },
    "cemeteries.csv": { sheetName: "Cemeteries", gid: "1000094264" },
    "coats.csv": { sheetName: "Coats", gid: "2126210117" },
    "records.csv": { sheetName: "Records", gid: "1675122222" },
    "archives.csv": { sheetName: "Archives", gid: "1623626490" },
    "placeNamesHistory.csv": { sheetName: "Place_Names_History", gid: "1764004606" },
    "flagsHistory.csv": { sheetName: "Flags_History", gid: "326103237" },
    "education.csv": { sheetName: "Education", gid: "1671102204" },
    "job.csv": { sheetName: "Job", gid: "1284389639" },
    "awards.csv": { sheetName: "Awards", gid: "1594483957" },
    "military.csv": { sheetName: "Military", gid: "1689138781" },
    "gallery.csv": { sheetName: "Gallery", gid: "1551716784" },
    "identity.csv": { sheetName: "Identity", gid: "1404625934" },
    "domicile.csv": { sheetName: "Domicile", gid: "1282062406" },
    "personal.csv": { sheetName: "Personal", gid: "1262048781" },
    "spiritualKinship.csv": { sheetName: "Spiritual_Kinship", gid: "2077360285" },
  },
};

export function getActiveDataDir() {
  if (process.env.ACTIVE_DATA_DIR) {
    return process.env.ACTIVE_DATA_DIR;
  }
  try {
    const testFile = path.join(process.cwd(), ".write-test-" + Date.now());
    fs.writeFileSync(testFile, "1");
    fs.unlinkSync(testFile);
    return path.join(process.cwd(), "data");
  } catch {
    return path.join("/tmp", "genealogy_app_data", "data");
  }
}

function isValidCsvResponse(txt) {
  if (!txt || !txt.trim()) return false;
  const head = txt.slice(0, 500).toLowerCase();
  if (head.includes("<!doctype") || head.includes("<html")) return false;
  return true;
}

async function fetchCsvWithRetry(url, maxRetries = 2) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (response.ok) {
        const txt = await response.text();
        if (isValidCsvResponse(txt)) {
          return txt;
        }
      } else if (response.status === 429 || response.status >= 500) {
        if (attempt < maxRetries) {
          const waitMs = 1000 * (attempt + 1);
          await new Promise((res) => setTimeout(res, waitMs));
          continue;
        }
      }
      return "";
    } catch {
      if (attempt < maxRetries) {
        await new Promise((res) => setTimeout(res, 1000 * (attempt + 1)));
      }
    }
  }
  return "";
}

/**
 * Автоматично отримує актуальні gid усіх вкладок Google Таблиці через публічний /htmlview.
 * Це гарантує, що після ручного імпорту/заміни таблиці (коли Google змінює всі gid)
 * скрипт сам знайде нові gid за назвою вкладки.
 */
async function discoverSheetGids(spreadsheetId) {
  const discovered = new Map();
  const url = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/htmlview?_cb=${Date.now()}`;
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) {
      console.warn(`[Sync] Could not fetch htmlview for GID discovery (HTTP ${response.status}).`);
      return discovered;
    }
    const html = await response.text();
    const regex = /name:\s*"((?:\\.|[^"\\])*)"[^}]*?gid:\s*"(\d+)"/g;
    let match;
    while ((match = regex.exec(html)) !== null) {
      const rawName = match[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\").trim();
      const gid = match[2];
      if (rawName && gid) {
        discovered.set(rawName.toLowerCase(), gid);
      }
    }
    console.log(`[Sync] Dynamically discovered ${discovered.size} sheet tab(s) from Google Sheets.`);
  } catch (err) {
    console.warn(`[Sync] GID auto-discovery failed, will use fallback GIDs: ${err.message}`);
  }
  return discovered;
}

export async function main() {
  console.log("📥 Starting database synchronization from Google Sheets...");
  const dataDir = getActiveDataDir();
  console.log("📂 Target data directory: " + dataDir);
  const metadataPath = path.join(dataDir, "db", "metadata.json");

  try {
    const discoveredGids = await discoverSheetGids(SPREADSHEET_ID);
    let downloadedCount = 0;
    let changedCount = 0;
    const failedSheets = [];

    // Завантажуємо файли послідовно з паузою, щоб уникнути блокування API (Error 429 Too Many Requests) від Google
    for (const [lang, tables] of Object.entries(DATABASES)) {
      const langDir = path.join(dataDir, "db", lang);
      if (!fs.existsSync(langDir)) {
        fs.mkdirSync(langDir, { recursive: true });
      }

      for (const [filename, config] of Object.entries(tables)) {
        const { sheetName, gid: fallbackGid } = config;
        const resolvedGid = discoveredGids.get(sheetName.toLowerCase()) || fallbackGid;
        console.log(`[Sync] Downloading ${lang}/${filename} (sheet: "${sheetName}", gid: ${resolvedGid})...`);

        let csvText = "";

        // 1. Основний спосіб: прямий export CSV за актуальним gid
        if (resolvedGid) {
          const directUrl = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/export?format=csv&gid=${resolvedGid}&_cb=${Date.now()}`;
          csvText = await fetchCsvWithRetry(directUrl);
        }

        // 2. Фолбек 1: якщо динамічний gid відрізнявся від резервного і не спрацював
        if (!csvText && fallbackGid && fallbackGid !== resolvedGid) {
          const fallbackUrl = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/export?format=csv&gid=${fallbackGid}&_cb=${Date.now()}`;
          console.log(`[Sync] Attempting fallback GID export for ${filename} (gid: ${fallbackGid})...`);
          csvText = await fetchCsvWithRetry(fallbackUrl);
        }

        // 3. Фолбек 2: gviz CSV-експорт за назвою вкладки
        if (!csvText) {
          const gvizUrl = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheetName)}&_cb=${Date.now()}`;
          console.log(`[Sync] Attempting gviz export for ${filename} (sheet: "${sheetName}")...`);
          csvText = await fetchCsvWithRetry(gvizUrl);
        }

        // 4. Фолбек 3: gsheets CLI (лише якщо утиліта доступна локально)
        if (!csvText) {
          try {
            const tempOut = path.join(langDir, `.${filename}.tmp`);
            console.log(`[Sync] Attempting gsheets CLI for ${filename} ("${sheetName}")...`);
            execSync(
              `gsheets readonly export ${SPREADSHEET_ID} "${tempOut}" --sheet "${sheetName}" --format csv`,
              { stdio: "pipe" },
            );
            const cliText = fs.readFileSync(tempOut, "utf8");
            fs.unlinkSync(tempOut);
            if (isValidCsvResponse(cliText)) {
              csvText = cliText;
            }
          } catch (cliErr) {
            console.warn(`[Sync] gsheets CLI unavailable for ${filename}: ${cliErr.message}`);
          }
        }

        if (!csvText) {
          console.error(`❌ [Sync] Failed to download ${lang}/${filename} (sheet: "${sheetName}", gid: ${resolvedGid}).`);
          failedSheets.push(`${lang}/${filename} (${sheetName})`);
          continue;
        }

        if (filename === "basic.csv") {
          csvText = csvText.replace(
            /^person_id,person_id,/i,
            "person_id,surname,",
          );
        }

        const filePath = path.join(langDir, filename);
        const prevContent = fs.existsSync(filePath)
          ? fs.readFileSync(filePath, "utf8")
          : null;
        if (prevContent !== csvText) {
          fs.writeFileSync(filePath, csvText, "utf8");
          changedCount++;
        }
        downloadedCount++;

        // Затримка 300мс між запитами до Google
        await new Promise((res) => setTimeout(res, 300));
      }
    }

    if (failedSheets.length > 0 || downloadedCount === 0) {
      throw new Error(
        `Sync incomplete: downloaded ${downloadedCount} sheet(s), failed ${failedSheets.length}: ${failedSheets.join(", ")}`,
      );
    }

    // Оновлюємо metadata.json лише якщо дані реально змінилися або метадані потребують оновлення
    const oldMeta = fs.existsSync(metadataPath)
      ? JSON.parse(fs.readFileSync(metadataPath, "utf8"))
      : null;

    const shouldUpdateMeta =
      changedCount > 0 ||
      !oldMeta ||
      oldMeta.sheetsSynced !== downloadedCount ||
      process.env.FORCE_METADATA_UPDATE === "1";

    if (shouldUpdateMeta) {
      const newMeta = {
        lastUpdated: new Date().toISOString(),
        timestamp: Date.now(),
        sheetsSynced: downloadedCount,
      };

      fs.mkdirSync(path.dirname(metadataPath), { recursive: true });
      fs.writeFileSync(metadataPath, JSON.stringify(newMeta, null, 2), "utf8");

      console.log(
        `[Metadata] Updated version timestamp: ${newMeta.timestamp}. Total sheets synced: ${newMeta.sheetsSynced} (changed files: ${changedCount})`,
      );
    } else {
      console.log(
        `[Metadata] No CSV changes detected across ${downloadedCount} sheets. Keeping existing metadata.json.`,
      );
    }

    console.log(`[Local] Verified local databases in /data/db/ as up-to-date.`);
    console.log("✅ Data sync (CSV download) completed successfully!");
  } catch (error) {
    console.error("❌ Data sync failed:", error);
    process.exitCode = 1;
    throw error;
  }
}

if (
  typeof process !== "undefined" &&
  process.argv &&
  process.argv[1] &&
  process.argv[1].includes("sync-data.js")
) {
  main().catch(() => {
    process.exit(1);
  });
}
