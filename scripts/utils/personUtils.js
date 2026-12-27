// ./scripts/utils/personUtils.js

import { COLUMNS } from "../core/dbSchema.js";
import { PATHS } from "../core/appConfig.js";
import { i18n } from "../core/i18n.js";
import { splitString, convertDriveLink } from "./helpers.js";
import { normalizeGender } from "./genderUtils.js";

function extractBaseId(exactId) {
	const idx = exactId.lastIndexOf("::");
	return idx !== -1 ? exactId.substring(idx + 2) : exactId;
}

const extractYear = (dateStr) => {
	if (
		!dateStr ||
		String(dateStr).trim() === "null" ||
		String(dateStr).trim() === "undefined"
	)
		return "";
	const match = String(dateStr).match(/\b(1[56789]\d{2}|20\d{2})\b/);
	return match ? match[0] : String(dateStr).trim();
};

const calculateLifeCycle = (bStr, dStr, vStatus, hasDeathRecord = false) => {
	const actualBYear = extractYear(bStr);
	const actualDYear = extractYear(dStr);

	// 🔥 Ліквідовано аномалію воскресіння мертвих
	let isAlive = !actualDYear;
	if (actualDYear === "?" || hasDeathRecord) {
		isAlive = false;
	} else if (actualBYear) {
		const currentYear = new Date().getFullYear();
		if (currentYear - parseInt(actualBYear, 10) > 120) {
			isAlive = false;
		}
	}

	if (
		vStatus !== undefined &&
		vStatus !== null &&
		String(vStatus).trim() !== "" &&
		String(vStatus).trim() !== "null"
	) {
		const v = String(vStatus).trim().toLowerCase();
		if (v === "1" || v === "true" || v === "+") isAlive = true;
		if (v === "0" || v === "false" || v === "-") isAlive = false;
	}

	let lifeYears = "";
	if (isAlive) {
		if (actualBYear) lifeYears = `* ${actualBYear}`;
	} else {
		if (actualBYear || actualDYear) {
			lifeYears = `${actualBYear || "?"} – ${actualDYear || "?"}`;
		}
	}

	return {
		birth_year: actualBYear,
		death_year: actualDYear,
		lifeYears: lifeYears,
		isAlive: isAlive,
	};
};

/**
 * Розбиває рядок документальних підтверджень на окремі записи
 * Підтримує перенесення рядків (\n), крапку з комою (;) та коми
 * @param {string} text
 * @returns {string[]}
 */
export function parseConfirmations(text) {
	if (!text) return [];
	return String(text)
		.split(/[\r\n;,]+/)
		.map((s) => s.trim())
		.filter(Boolean);
}

/**
 * Визначає рівень підтвердження зв'язку:
 * 1. "confirmed" (пряме документальне підтвердження) — статус 1
 * 2. "indirect" (опосередковане / побічне підтвердження) — статус 2
 * 3. "hypothetical" (непідтверджений / гіпотетичний зв'язок) — статус 3 або 0
 * Пробанд (Індекс 1) завжди підтверджений за замовчуванням.
 * @param {string|number} rawStatus
 * @param {string} rawConfirmations
 * @param {boolean} isProband
 * @returns {"confirmed"|"indirect"|"hypothetical"}
 */
export function resolveStatus(rawStatus, rawConfirmations = "", isProband = false) {
	if (isProband) {
		return "confirmed";
	}

	const s = String(rawStatus ?? "").trim().toLowerCase();
	const confStr = String(rawConfirmations ?? "").trim().toLowerCase();

	// 1. Гіпотетичний зв'язок (статус 3, 0 або ключові слова)
	if (
		s === "3" ||
		s === "0" ||
		s === "hypothetical" ||
		s === "гіпотеза" ||
		s === "припущення" ||
		s === "непідтверджено" ||
		s === "false" ||
		confStr === "гіпотеза" ||
		confStr.startsWith("гіпотеза") ||
		confStr.includes("припущення")
	) {
		return "hypothetical";
	}

	// 2. Опосередковане / побічне підтвердження (статус 2 або непрямі джерела/підстави)
	if (
		s === "2" ||
		s === "indirect" ||
		s === "побічно" ||
		s === "опосередковано" ||
		confStr === "побічно" ||
		confStr.startsWith("побічно") ||
		confStr.includes("опосередковано") ||
		confStr.includes("indirect") ||
		confStr.includes("спогади") ||
		confStr.includes("патронім") ||
		confStr.includes("по батькові") ||
		confStr.includes("реконструкція") ||
		confStr.includes("переказ")
	) {
		return "indirect";
	}

	// 3. Пряме документальне підтвердження (статус 1)
	if (
		s === "1" ||
		s === "true" ||
		s === "+" ||
		s === "confirmed" ||
		s === "так" ||
		s === "direct"
	) {
		return "confirmed";
	}

	// 4. За замовчуванням: усі предки в базі є підтвердженими (confirmed = 1),
	// винятками є лише явні позначки 2 (непряме) або 3 (гіпотеза).
	return "confirmed";
}

let effectiveStatusCache = null;
let effectiveStatusRoot = null;

export function clearEffectiveStatusCache() {
	effectiveStatusCache = null;
	effectiveStatusRoot = null;
}

/**
 * Будує мапу каскадного успадкування статусів для всіх предків Пробанда.
 * Принцип: "Ланцюг не міцніший за найслабшу ланку". Якщо нащадок має статус 2 або 3,
 * усі його предки автоматично успадковують цей статус відносно Пробанда.
 */
export function getEffectiveStatusMap(allData, rootId = "1") {
	const strRoot = String(rootId || "1").trim();
	if (effectiveStatusCache && effectiveStatusRoot === strRoot) {
		return effectiveStatusCache;
	}

	const DB = allData?.db || allData || {};
	const kinship = allData?.kinship || allData?._kinship || {};
	const basicList = DB?.basic || [];

	const bMap = new Map();
	if (Array.isArray(basicList)) {
		basicList.forEach((p) => {
			const id = String(p.person_id || p.id || "").trim();
			if (id) bMap.set(id, p);
		});
	}

	const getLocal = (id) => {
		if (id === strRoot) return "confirmed";
		const p = bMap.get(id);
		const s = p ? (p.status !== undefined ? p.status : p[COLUMNS.basic?.status || "status"]) : "";
		const c = p ? (p.sources || p.confirmations || p.grounds || p["підстави"] || p["джерела"] || "") : "";
		return resolveStatus(s, c, false);
	};

	const STATUS_RANK = { confirmed: 1, indirect: 2, hypothetical: 3 };
	const statusMap = new Map();
	statusMap.set(strRoot, { status: "confirmed", weakest: null, weakestName: null });

	const queue = [strRoot];
	while (queue.length > 0) {
		const currId = queue.shift();
		const currEff = statusMap.get(currId);
		const parentsStr = kinship[currId]?.p?.bio || "";
		const parents = parentsStr.split(" ").map((s) => s.trim()).filter(Boolean);

		for (const pId of parents) {
			const pLocal = getLocal(pId);
			let pEff = "confirmed";
			let pWeakest = null;
			let pWeakestName = null;

			if (currEff.status === "hypothetical" || pLocal === "hypothetical") {
				pEff = "hypothetical";
				pWeakest = currEff.status === "hypothetical" ? currEff.weakest : pId;
			} else if (currEff.status === "indirect" || pLocal === "indirect") {
				pEff = "indirect";
				pWeakest = currEff.status === "indirect" ? currEff.weakest : pId;
			} else {
				pEff = "confirmed";
			}

			if (pWeakest) {
				const wp = bMap.get(pWeakest);
				if (wp) {
					pWeakestName = [wp.surname, wp.name, wp.patronymic].filter(Boolean).join(" ");
				}
			}

			const existing = statusMap.get(pId);
			// При редукції (кілька гілок до одного пращура) перемагає вищий рівень підтвердження (1 > 2 > 3)
			if (!existing || STATUS_RANK[pEff] < STATUS_RANK[existing.status]) {
				statusMap.set(pId, { status: pEff, weakest: pWeakest, weakestName: pWeakestName });
				queue.push(pId);
			}
		}
	}

	effectiveStatusCache = statusMap;
	effectiveStatusRoot = strRoot;
	return statusMap;
}

/**
 * Повертає ефективний статус особи з урахуванням каскадного успадкування від Пробанда.
 */
export function getEffectivePersonStatus(personId, allData, rootId = "1") {
	const strId = String(personId || "").trim();
	const strRoot = String(rootId || "1").trim();
	if (strId === strRoot) return { status: "confirmed", weakest: null, weakestName: null };

	const map = getEffectiveStatusMap(allData, strRoot);
	if (map && map.has(strId)) {
		return map.get(strId);
	}

	// Фолбек: якщо особа не в прямому родоводі Пробанда
	const DB = allData?.db || allData || {};
	const p = DB?.basic?.find?.((r) => String(r.person_id || r.id) === strId);
	let s = "";
	let c = "";
	if (p) {
		s = p.status;
		c = p.sources || p.confirmations || p.grounds || "";
	} else if (Array.isArray(DB?.familyList)) {
		const fp = DB.familyList.find((r) => String(r.fam_id || r.id) === strId);
		if (fp) {
			s = fp.fam_status !== undefined ? fp.fam_status : fp.status;
			c = fp.fam_confirmations || fp.fam_sources || fp.confirmations || "";
		}
	}
	return { status: resolveStatus(s, c, false), weakest: null, weakestName: null };
}

/**
 * Форматує відображення імені особи за правилом:
 * - якщо є прізвище та ім'я (+ по батькові): "Ім'я ПРІЗВИЩЕ" (прізвище всіма великими літерами)
 * - якщо тільки ім'я та по батькові: "Ім'я По-батькові"
 * - якщо тільки ім'я: "Ім'я"
 * - якщо тільки прізвище: "ПРІЗВИЩЕ"
 * - якщо тільки по батькові: "По-батькові"
 * @param {Object|string} personObj - Об'єкт особи або ім'я (якщо рядок)
 * @param {string} [surnameArg] - Прізвище (якщо першим аргументом передано ім'я)
 * @param {string} [patronymicArg] - По батькові
 * @returns {string}
 */
export function formatPersonDisplay(personObj, surnameArg, patronymicArg) {
	if (!personObj) return "";
	let s = "";
	let n = "";
	let p = "";

	if (typeof personObj === "string") {
		n = personObj.trim();
		s = String(surnameArg || "").trim();
		p = String(patronymicArg || "").trim();
	} else if (typeof personObj === "object") {
		s = String(personObj.surname || personObj.fam_surname || personObj[COLUMNS?.basic?.surname || "surname"] || "").trim();
		n = String(personObj.name || personObj.fam_first_name || personObj.firstName || personObj[COLUMNS?.basic?.name || "name"] || "").trim();
		p = String(personObj.patronymic || personObj.fam_patronymic || personObj[COLUMNS?.basic?.patronymic || "patronymic"] || "").trim();

		const isFem = personObj.gender === "f" || personObj.gender === "ж" || personObj.fam_gender === "f" || personObj.fam_gender === "ж";
		if (isFem && personObj.maidenName) {
			const cleanMaiden = String(personObj.maidenName).trim();
			if (cleanMaiden) s = cleanMaiden;
		}
	}

	if (s) {
		return n ? `${n} ${s.toUpperCase()}` : s.toUpperCase();
	}
	if (p) {
		return n ? `${n} ${p}` : p;
	}
	return n;
}

export function resolveRealId(queryId, ctx) {
	if (!queryId) return null;
	const exactId = String(queryId).trim();
	const baseId = extractBaseId(exactId);

	const DB = ctx?.db || ctx;
	if (!DB || !Array.isArray(DB.basic)) return baseId;

	const idCol = COLUMNS.basic?.id || "id";
	const slugCol = COLUMNS.basic?.slug || "slug";
	const baseLower = baseId.toLowerCase();

	const slugsIndex = ctx?._indexes?.slugs;
	if (slugsIndex) {
		const indexedSlugRow = slugsIndex.get(baseId) || slugsIndex.get(baseLower);
		if (indexedSlugRow) {
			return String(indexedSlugRow[idCol] || indexedSlugRow.id || baseId).trim();
		}
		return baseId;
	}

	for (let i = 0; i < DB.basic.length; i++) {
		const row = DB.basic[i];
		const rowSlug = String(row[slugCol] || row.profile_slug || row.slug || "").trim();
		if (rowSlug && (rowSlug === baseId || rowSlug.toLowerCase() === baseLower)) {
			return String(row[idCol] || row.id || baseId).trim();
		}
	}

	return baseId;
}

/**
 * Повертає канонічний URL-ідентифікатор персони (profile_slug за наявності, інакше person_id).
 */
export function getUrlIdentifier(personId, ctx) {
	if (!personId) return "";
	const exactId = String(personId).trim();
	if (exactId.startsWith("p::") || exactId.startsWith("f::")) {
		return exactId;
	}

	const baseId = extractBaseId(exactId);
	const DB = ctx?.db || ctx;
	if (!DB || !Array.isArray(DB.basic)) return baseId;

	const idCol = COLUMNS.basic?.id || "id";
	const slugCol = COLUMNS.basic?.slug || "slug";
	const realId = resolveRealId(exactId, ctx) || baseId;

	const basicIndex = ctx?._indexes?.basic;
	let personRow = basicIndex ? basicIndex.get(realId) : null;

	if (!personRow && !basicIndex) {
		for (let i = 0; i < DB.basic.length; i++) {
			const rowId = String(DB.basic[i][idCol] || DB.basic[i].id || "").trim();
			if (rowId === realId) {
				personRow = DB.basic[i];
				break;
			}
		}
	}

	if (personRow) {
		const slug = String(personRow[slugCol] || personRow.profile_slug || personRow.slug || "").trim();
		if (slug !== "") return slug;
	}

	return baseId;
}

export function getProfileUrl(personId, ctx) {
	if (!personId) return "#";
	const identifier = getUrlIdentifier(personId, ctx);
	const viewParam = ctx?.view ? `&view=${ctx.view}` : "";
	return `?id=${identifier}${viewParam}`;
}

export function getFullName(personObj) {
	if (!personObj) return "";

	// Оптимізація пам'яті: відмова від шаблонних рядків для усунення подвійних пробілів
	const s =
		personObj[COLUMNS.basic?.surname || "surname"] || personObj.surname || personObj.fam_surname || "";
	const n = personObj[COLUMNS.basic?.name || "name"] || personObj.name || personObj.fam_first_name || "";
	const p =
		personObj[COLUMNS.basic?.patronymic || "patronymic"] ||
		personObj.patronymic ||
		personObj.fam_patronymic ||
		"";

	let res = "";
	if (s) res += s;
	if (n) res += (res ? " " : "") + n;
	if (p) res += (res ? " " : "") + p;

	return res;
}

export function getInitials(name = "", surname = "") {
	let n = "";
	let s = "";

	if (typeof name === "object" && name !== null) {
		const p = name;
		n = p.name || p.first_name || p.fam_first_name || "";
		s = p.surname || p.last_name || p.fam_surname || "";
		if (!n && !s) {
			n = p.fullName || getFullName(p) || "";
		}
	} else {
		n = String(name || "").trim();
		s = String(surname || "").trim();
	}

	if (n && s) {
		const f = n.charAt(0);
		const l = s.charAt(0);
		return (f + l).toUpperCase();
	}

	const single = n || s;
	if (!single) return "?";

	const clean = single.replace(/[()\[\]"']/g, "").trim();
	const parts = clean.split(/\s+/).filter(Boolean);
	if (parts.length >= 2) {
		return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
	}
	if (parts.length === 1) {
		return parts[0].charAt(0).toUpperCase();
	}
	return "?";
}

export function generateInitialsAvatar(name = "", surname = "", isFem = false) {
	let pName = name;
	let pSurname = surname;

	if (typeof name === "object" && name !== null) {
		const p = name;
		pName = p.name || p.first_name || p.fam_first_name || "";
		pSurname = p.surname || p.last_name || p.fam_surname || "";
		if (!pName && !pSurname) {
			pName = p.fullName || getFullName(p) || "";
		}
	}

	const initials = getInitials(pName, pSurname);
	let bg = "#64748b";
	if (initials !== "?") {
		bg = isFem ? "#e11d48" : "#2563eb";
	}
	// font-family без одинарних лапок, щоб не ламати inline onerror атрибути
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><rect width="64" height="64" rx="32" fill="${bg}"/><text x="50%" y="54%" text-anchor="middle" dominant-baseline="middle" fill="#ffffff" font-family="-apple-system, BlinkMacSystemFont, Roboto, sans-serif" font-size="24" font-weight="700">${initials}</text></svg>`;
	return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function getAvatarUrl(identifier, genderParam, name = "", surname = "") {
	let isFem = false;
	if (typeof genderParam === "boolean") {
		isFem = genderParam;
	} else {
		const normalized = normalizeGender(genderParam);
		if (normalized === "f") isFem = true;
	}

	let pName = name;
	let pSurname = surname;
	if (typeof name === "object" && name !== null) {
		const p = name;
		pName = p.name || p.first_name || p.fam_first_name || "";
		pSurname = p.surname || p.last_name || p.fam_surname || "";
		if (!pName && !pSurname) {
			pName = p.fullName || getFullName(p) || "";
		}
	}

	const fallbackSrc = generateInitialsAvatar(pName, pSurname, isFem);

	if (!identifier || String(identifier).trim() === "") {
		return fallbackSrc;
	}

	const exactId = String(identifier).trim();

	// Якщо це старі заглушки або placeholder — одразу повертаємо генеровані ініціали
	if (
		exactId.includes("male.png") ||
		exactId.includes("female.png") ||
		exactId.includes("avatar-") ||
		exactId.includes("placeholder")
	) {
		return fallbackSrc;
	}

	if (exactId.includes("google.com")) {
		return convertDriveLink(exactId);
	}

	const baseId = extractBaseId(exactId);

	if (baseId.includes("/")) return baseId;
	if (baseId.includes(".")) return `${PATHS.portraits}${baseId}`;

	return `${PATHS.portraits}${baseId}.png`;
}

export function getGenitiveName(item) {
	if (!item) return "";
	const mapKey = `genitiveNames.${item.personId}`;
	const dictName = i18n.t(mapKey);
	const hasTranslation = dictName && dictName !== mapKey;

	const fallbackName =
		`${item.personName || ""} ${item.personPatronymic || ""}`.trim();
	return hasTranslation ? dictName : fallbackName;
}

function processSecondarySource(rawRow, C, sourceName, exactId, engineData) {
	const rawPhotoVal =
		rawRow[C?.photo || "photo"] || rawRow.photo || rawRow.fam_photo || null;
	const rawPhoto = rawPhotoVal && String(rawPhotoVal).includes("google.com")
		? convertDriveLink(rawPhotoVal)
		: rawPhotoVal;

	let bDate =
		rawRow[C?.birthDate || "birthDate"] ||
		rawRow.birthDate ||
		rawRow.birth_date ||
		rawRow.fam_birth_date ||
		"";
	let dDate =
		rawRow[C?.deathDate || "deathDate"] ||
		rawRow.deathDate ||
		rawRow.death_date ||
		rawRow.fam_death_date ||
		"";
	let vStatus =
		rawRow[C?.vitalStatus || "vitalStatus"] ||
		rawRow.vitalStatus ||
		rawRow.vital_status ||
		rawRow.fam_vital_status;

	let hasDeathRecord = false;

	if (engineData?._indexes) {
		const cleanId = extractBaseId(exactId);
		if (!bDate && engineData._indexes.birth?.has(cleanId)) {
			const bRecords = engineData._indexes.birth.get(cleanId);
			if (bRecords && bRecords[0])
				bDate =
					bRecords[0][COLUMNS.birth?.year || "year"] ||
					bRecords[0].fam_year ||
					bDate;
		}
		if (engineData._indexes.death?.has(cleanId)) {
			hasDeathRecord = true;
			if (!dDate) {
				const dRecords = engineData._indexes.death.get(cleanId);
				if (dRecords && dRecords[0])
					dDate =
						dRecords[0][COLUMNS.death?.year || "year"] ||
						dRecords[0].fam_year ||
						dDate;
			}
		}
	}

	const statusKey = C?.status || "status";
	const rawStatus =
		rawRow[statusKey] !== undefined
			? rawRow[statusKey]
			: rawRow.status !== undefined
				? rawRow.status
				: rawRow.fam_status;

	const confKey = C?.sources || C?.confirmations || "sources";
	const rawConfirmations =
		rawRow[confKey] !== undefined
			? rawRow[confKey]
			: (rawRow.sources || rawRow.confirmations || rawRow.grounds || rawRow.confirmation || rawRow.proofs || rawRow.evidence || rawRow.documents || rawRow["підтвердження"] || rawRow["документальні підтвердження"] || rawRow["джерела"] || rawRow["документи"] || rawRow["підстави"] || rawRow["підстави зв'язку"] || "");

	const confirmationsList = parseConfirmations(rawConfirmations);
	const isProband1 = String(exactId).trim() === "1";
	const safeStatus = resolveStatus(rawStatus, rawConfirmations, isProband1);
	const lifeCycle = calculateLifeCycle(bDate, dDate, vStatus, hasDeathRecord);

	return {
		source: sourceName,
		id: exactId,
		name:
			rawRow[C?.firstName || "firstName"] ||
			rawRow.firstName ||
			rawRow.fam_first_name ||
			"",
		surname:
			rawRow[C?.surname || "surname"] ||
			rawRow.surname ||
			rawRow.fam_surname ||
			"",
		patronymic:
			rawRow[C?.patronymic || "patronymic"] ||
			rawRow.patronymic ||
			rawRow.fam_patronymic ||
			"",
		gender: normalizeGender(
			rawRow[C?.gender || "gender"] || rawRow.gender || rawRow.fam_gender,
		),
		title: rawRow[C?.title || "title"] || rawRow.title || "",
		photo: rawPhoto,
		bioUrl: rawRow[C?.bioUrl || "bioUrl"] || rawRow.bioUrl || "",
		birthDate: bDate,
		deathDate: dDate,
		birth_year: lifeCycle.birth_year,
		death_year: lifeCycle.death_year,
		lifeYears: lifeCycle.lifeYears,
		isAlive: lifeCycle.isAlive,
		birthPlace:
			rawRow[C?.birthPlace || "birthPlace"] || rawRow.birthPlace || "",
		deathPlace:
			rawRow[C?.deathPlace || "deathPlace"] || rawRow.deathPlace || "",
		origin: rawRow[C?.origin || "origin"] || rawRow.origin || "",
		nobleNickname:
			rawRow[C?.nobleNickname || "nobleNickname"] || rawRow.nobleNickname || "",
		coatOfArms:
			rawRow[C?.coatOfArms || "coatOfArms"] || rawRow.coatOfArms || "",
		socialStatus:
			rawRow[C?.socialStatus || "socialStatus"] || rawRow.socialStatus || "",
		religion: rawRow[C?.religion || "religion"] || rawRow.religion || "",
		maritalStatus:
			rawRow[C?.maritalStatus || "maritalStatus"] || rawRow.maritalStatus || "",
		kinship: rawRow[C?.note || "note"] || rawRow.note || "",
		status: safeStatus,
		rawStatus,
		confirmations: rawConfirmations,
		confirmationsList,
		hasProfile: false,
		_engine: engineData,
	};
}

function buildBasicPersonObj(basicPerson, nameInfo, exactId, allData) {
	const rawPhotoVal =
		basicPerson[COLUMNS.basic?.photo || "photo"] || basicPerson.photo || null;
	const rawPhoto = rawPhotoVal && String(rawPhotoVal).includes("google.com")
		? convertDriveLink(rawPhotoVal)
		: rawPhotoVal;

	let bDate =
		basicPerson[COLUMNS.basic?.birthDate || "birthDate"] ||
		basicPerson.birthDate ||
		basicPerson.birth_date ||
		"";
	let dDate =
		basicPerson[COLUMNS.basic?.deathDate || "deathDate"] ||
		basicPerson.deathDate ||
		basicPerson.death_date ||
		"";
	let vStatus =
		basicPerson[COLUMNS.basic?.vitalStatus || "vitalStatus"] ||
		basicPerson.vitalStatus ||
		basicPerson.vital_status;

	let hasDeathRecord = false;

	if (allData?._indexes) {
		const cleanId = extractBaseId(exactId);
		if (!bDate && allData._indexes.birth?.has(cleanId)) {
			const bRecords = allData._indexes.birth.get(cleanId);
			if (bRecords && bRecords[0])
				bDate =
					bRecords[0][COLUMNS.birth?.year || "year"] ||
					bRecords[0].fam_year ||
					bDate;
		}
		if (allData._indexes.death?.has(cleanId)) {
			hasDeathRecord = true;
			if (!dDate) {
				const dRecords = allData._indexes.death.get(cleanId);
				if (dRecords && dRecords[0])
					dDate =
						dRecords[0][COLUMNS.death?.year || "year"] ||
						dRecords[0].fam_year ||
						dDate;
			}
		}
	}

	const statusKey = COLUMNS.basic?.status || "status";
	const rawStatus =
		basicPerson[statusKey] !== undefined
			? basicPerson[statusKey]
			: basicPerson.status;

	const confKey = COLUMNS.basic?.sources || COLUMNS.basic?.confirmations || "sources";
	const rawConfirmations =
		basicPerson[confKey] !== undefined
			? basicPerson[confKey]
			: (basicPerson.sources || basicPerson.confirmations || basicPerson.grounds || basicPerson.confirmation || basicPerson.proofs || basicPerson.evidence || basicPerson.documents || basicPerson["підтвердження"] || basicPerson["документальні підтвердження"] || basicPerson["джерела"] || basicPerson["документи"] || basicPerson["підстави"] || basicPerson["підстави зв'язку"] || "");

	const confirmationsList = parseConfirmations(rawConfirmations);
	const isProband1 = String(exactId).trim() === "1";
	const safeStatus = resolveStatus(rawStatus, rawConfirmations, isProband1);
	const lifeCycle = calculateLifeCycle(bDate, dDate, vStatus, hasDeathRecord);

	return {
		source: "basic",
		id: exactId,
		photo: rawPhoto,
		name: basicPerson[COLUMNS.basic?.name || "name"] || basicPerson.name || "",
		surname:
			basicPerson[COLUMNS.basic?.surname || "surname"] ||
			basicPerson.surname ||
			"",
		slug: basicPerson[COLUMNS.basic?.slug || "slug"] || basicPerson.slug || "",
		patronymic:
			basicPerson[COLUMNS.basic?.patronymic || "patronymic"] ||
			basicPerson.patronymic ||
			"",
		gender: normalizeGender(
			basicPerson[COLUMNS.basic?.gender || "gender"] || basicPerson.gender,
		),
		status: safeStatus,
		rawStatus,
		confirmations: rawConfirmations,
		confirmationsList,
		vitalStatus: vStatus,
		maidenName:
			nameInfo?.[COLUMNS.names?.bSurname || "bSurname"] ||
			nameInfo?.bSurname ||
			nameInfo?.b_surname ||
			nameInfo?.b_surnames ||
			"",
		marriedName:
			nameInfo?.[COLUMNS.names?.mSurname || "mSurname"] ||
			nameInfo?.mSurname ||
			nameInfo?.m_surname ||
			"",
		title: nameInfo?.[COLUMNS.names?.title || "title"] || nameInfo?.title || "",
		job: nameInfo?.job || "",
		religion: nameInfo?.religion || "",
		marital: nameInfo?.marital_status || "",
		kinship: nameInfo?.kinship_degree || "",
		nobleNickname: nameInfo?.noble_nickname || "",
		origin: nameInfo?.origin || "",
		coatOfArms: nameInfo?.coat_of_arms || "",
		birth_year: lifeCycle.birth_year,
		death_year: lifeCycle.death_year,
		lifeYears: lifeCycle.lifeYears,
		isAlive: lifeCycle.isAlive,
		lifePlaces: basicPerson.life_places || "",
		bioUrl:
			basicPerson[COLUMNS.basic?.bioUrl || "bioUrl"] ||
			basicPerson.bio_url ||
			"",
		birthDate: bDate,
		deathDate: dDate,
		hasProfile: true,
		_engine: allData,
	};
}

export function findPersonDetails(personId, allData) {
	if (!personId) {
		return {
			id: null,
			name: "",
			surname: "",
			hasProfile: false,
			source: "unknown",
		};
	}

	const exactId = String(personId).trim();
	const dbSearchId = extractBaseId(exactId);

	const DB = allData?.db || allData || {};
	const indexes = allData?._indexes || {};

	if (DB.basic) {
		const dbSearchLower = dbSearchId.toLowerCase();
		let basicPerson =
			indexes.basic?.get(dbSearchId) ||
			indexes.slugs?.get(dbSearchId) ||
			indexes.slugs?.get(dbSearchLower) ||
			null;

		if (!basicPerson && Array.isArray(DB.basic)) {
			const idCol = COLUMNS.basic?.id || "id";
			const slugCol = COLUMNS.basic?.slug || "slug";

			for (let i = 0; i < DB.basic.length; i++) {
				const rowId = String(DB.basic[i][idCol] || DB.basic[i].id || "").trim();
				const rowSlug = String(DB.basic[i][slugCol] || DB.basic[i].profile_slug || DB.basic[i].slug || "").trim();
				if (
					rowId === dbSearchId ||
					(rowSlug && (rowSlug === dbSearchId || rowSlug.toLowerCase() === dbSearchLower))
				) {
					basicPerson = DB.basic[i];
					break;
				}
			}
		}

		if (basicPerson) {
			const idCol = COLUMNS.basic?.id || "id";
			const actualId = String(basicPerson[idCol] || basicPerson.id).trim();
			let nameInfo = indexes.names ? indexes.names.get(actualId) : null;

			if (!nameInfo && Array.isArray(DB.names)) {
				const nameIdCol = COLUMNS.names?.personId || "personId";
				for (let i = 0; i < DB.names.length; i++) {
					if (
						String(DB.names[i][nameIdCol] || DB.names[i].personId).trim() ===
						actualId
					) {
						nameInfo = DB.names[i];
						break;
					}
				}
			}

			return buildBasicPersonObj(basicPerson, nameInfo, exactId, allData);
		}
	}

	if (DB.familyList) {
		const famIndex = indexes.family || indexes.familyList;
		let rawRow = famIndex ? famIndex.get(dbSearchId) : null;

		if (!rawRow && Array.isArray(DB.familyList)) {
			const famIdCol = COLUMNS.familyList?.id || "id";
			for (let i = 0; i < DB.familyList.length; i++) {
				const r = DB.familyList[i];
				if (String(r[famIdCol] || r.fam_id || r.id).trim() === dbSearchId) {
					rawRow = r;
					break;
				}
			}
		}

		if (rawRow) {
			return processSecondarySource(
				rawRow,
				COLUMNS.familyList || {},
				"family_list",
				exactId,
				allData,
			);
		}
	}

	if (DB.participants) {
		let rawRow = indexes.participants
			? indexes.participants.get(dbSearchId)
			: null;

		if (!rawRow && Array.isArray(DB.participants)) {
			const partIdCol = COLUMNS.participants?.id || "id";
			for (let i = 0; i < DB.participants.length; i++) {
				const r = DB.participants[i];
				if (String(r[partIdCol] || r.id).trim() === dbSearchId) {
					rawRow = r;
					break;
				}
			}
		}

		if (rawRow) {
			return processSecondarySource(
				rawRow,
				COLUMNS.participants || {},
				"participants",
				exactId,
				allData,
			);
		}
	}

	return {
		id: exactId,
		name: "",
		surname: "",
		hasProfile: false,
		source: "unknown",
	};
}

export function getList(idsString, allData) {
	if (!idsString) return [];
	const ids = splitString(idsString);
	const result = new Array(ids.length);
	for (let i = 0; i < ids.length; i++) {
		result[i] = findPersonDetails(ids[i], allData);
	}
	return result;
}

export function getGroupedList(idsString, allData) {
	if (!idsString) return [];

	const map = new Map();
	const pairs = splitString(idsString);

	for (let i = 0; i < pairs.length; i++) {
		const pair = pairs[i];
		const colonIdx = pair.indexOf(":");

		if (colonIdx !== -1) {
			const parentId = pair.substring(0, colonIdx).trim();
			const childId = pair.substring(colonIdx + 1).trim();

			if (parentId && childId) {
				let kidsList = map.get(parentId);
				if (!kidsList) {
					kidsList = [];
					map.set(parentId, kidsList);
				}
				kidsList.push(findPersonDetails(childId, allData));
			}
		}
	}

	const result = new Array(map.size);
	let index = 0;
	const iterator = map.entries();
	let step = iterator.next();

	while (!step.done) {
		const [pId, kids] = step.value;
		result[index++] = {
			parent: findPersonDetails(pId, allData),
			kids: kids,
		};
		step = iterator.next();
	}

	return result;
}
