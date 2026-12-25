// ./scripts/components/table/tableViewManager.js

import { COLUMNS } from "../../core/dbSchema.js";
import { i18n } from "../../core/i18n.js";
import { escapeHtml } from "../../utils/helpers.js";
import { normalizeGender } from "../../utils/genderUtils.js";
import { getEffectiveStatusMap, getUrlIdentifier, resolveStatus } from "../../utils/personUtils.js";
import { ensureIndexes } from "../../utils/profileUtils.js";

const CYRILLIC_COLLATOR = new Intl.Collator("uk", {
	sensitivity: "base",
	numeric: true,
});

const NATURAL_INDEX_COLLATOR = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: "base",
});

/**
 * Безпечне переміщення наявних DOM-вузлів (moveBefore з фолбеком на append).
 * Зберігає стан вузлів без перестворення через innerHTML.
 * @param {HTMLElement} container
 * @param {Node[]} orderedNodes
 */
function reorderNodes(container, orderedNodes) {
	const canMoveBefore = Object.hasOwn(Element.prototype, "moveBefore");

	for (let i = 0; i < orderedNodes.length; i++) {
		const node = orderedNodes[i];
		if (canMoveBefore && node.isConnected && container.isConnected) {
			container.moveBefore(node, null);
		} else {
			container.append(node);
		}
	}
}

/**
 * Перевіряє, чи є значення значущим (не порожній рядок / "null" / "undefined" / "?").
 */
function cleanValue(val) {
	if (val === undefined || val === null) return "";
	const s = String(val).trim();
	if (!s || s === "null" || s === "undefined" || s === "?") return "";
	return s;
}

/**
 * Форматує дату з окремих полів day/month/year або date_sort.
 */
function formatEventDate(event, isBirth) {
	if (!event) return "";
	const day = cleanValue(isBirth ? event[COLUMNS.birth?.day || "b_day"] ?? event.b_day : event[COLUMNS.death?.day || "d_day"] ?? event.d_day);
	const month = cleanValue(isBirth ? event[COLUMNS.birth?.month || "b_month"] ?? event.b_month : event[COLUMNS.death?.month || "d_month"] ?? event.d_month);
	const year = cleanValue(isBirth ? event[COLUMNS.birth?.year || "b_year"] ?? event.b_year : event[COLUMNS.death?.year || "d_year"] ?? event.d_year);

	if (day && month && year && /^\d{1,2}$/.test(day) && /^\d{1,2}$/.test(month)) {
		return `${day.padStart(2, "0")}.${month.padStart(2, "0")}.${year}`;
	}
	if (month && year && /^\d{1,2}$/.test(month)) {
		return `${month.padStart(2, "0")}.${year}`;
	}
	if (year) {
		return year;
	}

	const dateSort = cleanValue(event.date_sort);
	if (dateSort && !dateSort.endsWith("-00")) {
		const m = dateSort.match(/^(\d{4})-(\d{2})-(\d{2})$/);
		if (m) return `${m[3]}.${m[2]}.${m[1]}`;
		return dateSort;
	}
	if (dateSort && dateSort.length >= 4) {
		return dateSort.slice(0, 4);
	}
	return "";
}

/**
 * Витягує компактну назву місця з події (birth/death) та карти places.
 */
function formatEventPlace(event, isBirth, placesMap) {
	if (!event) return "";
	const placeId = cleanValue(event[isBirth ? COLUMNS.birth?.placeId || "place_id" : COLUMNS.death?.placeId || "place_id"] ?? event.place_id);
	if (placeId && placesMap.has(placeId)) {
		return placesMap.get(placeId);
	}

	const details = cleanValue(isBirth ? event[COLUMNS.birth?.details || "b_place_details"] ?? event.b_place_details : event[COLUMNS.death?.details || "d_place_details"] ?? event.d_place_details);
	if (details) return details;

	const admin = cleanValue(isBirth ? event[COLUMNS.birth?.adminDivision || "b_admin_division"] ?? event.b_admin_division : event[COLUMNS.death?.adminDivision || "d_admin_division"] ?? event.d_admin_division);
	if (admin) {
		return admin.split("/")[0].trim();
	}
	return "";
}

/**
 * Об'єднує дату та місце в один компактний рядок.
 */
function combineDateAndPlace(dateStr, placeStr) {
	if (dateStr && placeStr) return `${dateStr}, ${placeStr}`;
	return dateStr || placeStr || "";
}

/**
 * Порівнює два генеалогічні індекси (числові Sosa ID йдуть першими за зростанням, далі складені ID натурально).
 */
function compareGenealogicalIndex(a, b) {
	const aIsNum = /^\d+$/.test(a);
	const bIsNum = /^\d+$/.test(b);
	if (aIsNum && bIsNum) {
		if (a.length !== b.length) return a.length - b.length;
		if (a === b) return 0;
		return a < b ? -1 : 1;
	}
	if (aIsNum !== bIsNum) {
		return aIsNum ? -1 : 1;
	}
	return NATURAL_INDEX_COLLATOR.compare(a, b);
}

/**
 * Оцінює покоління за числовим або складеним індексом (фолбек для вузлів без шляху в графі).
 * @param {string} id
 * @returns {number|null}
 */
function deduceGenerationFromId(id) {
	if (!id) return null;
	const s = String(id).trim();
	if (/^\d+$/.test(s)) {
		const n = Number(s);
		if (Number.isFinite(n) && n >= 1) {
			return Math.floor(Math.log2(n));
		}
		// Для дуже великих цілих (> 2^53) через BigInt bit-length
		try {
			const big = BigInt(s);
			if (big >= 1n) return big.toString(2).length - 1;
		} catch (_) {}
		return null;
	}

	const famMatch = s.match(/^f?(\d+)(?:-\d+)?((?:\.\d+)*)$/i);
	if (famMatch) {
		const baseNum = Number(famMatch[1]);
		if (Number.isFinite(baseNum) && baseNum >= 1) {
			const baseGen = Math.floor(Math.log2(baseNum));
			const dots = famMatch[2] ? famMatch[2].split(".").filter(Boolean).length : 0;
			return baseGen - dots;
		}
	}
	return null;
}

/**
 * Повертає локалізований заголовок покоління (напр. "Покоління 3 · Прадіди та прабабусі").
 * @param {number|null} gen
 * @returns {string}
 */
function formatGenerationHeaderLabel(gen) {
	const t = (key, fallback) => {
		const v = i18n.t(key);
		return v && v !== key ? v : fallback;
	};

	if (gen === null || gen === undefined || Number.isNaN(gen)) {
		return t("table.unknownGeneration", "Покоління не визначено");
	}

	const genPrefix = t("table.generationPrefix", "Покоління");
	let roleLabel = "";

	if (gen === 0) {
		roleLabel = t("table.proband", "Пробанд");
	} else if (gen === 1) {
		roleLabel = t("table.parents", "Батьки");
	} else if (gen === 2) {
		roleLabel = t("table.grandparents", "Дідусі та бабусі");
	} else if (gen === 3) {
		roleLabel = t("table.greatGrandparents", "Прадіди та прабабусі");
	} else if (gen > 3) {
		const n = gen - 2;
		roleLabel = i18n.lang === "en" ? `${n}x Great-grandparents` : `Пра(${n})дідусі`;
	} else {
		roleLabel = t("table.descendants", "Нащадки");
	}

	return `${genPrefix} ${gen} · ${roleLabel}`;
}

export class TableViewManager {
	/**
	 * @param {object} engine - FamilyEngine
	 * @param {object} callbacks - { getRootId?: () => string, getLineage?: () => object }
	 */
	constructor(engine, callbacks = {}) {
		this.engine = engine;
		this.callbacks = callbacks;

		this.container = document.getElementById("table-view");
		this.sortMode = "generations"; // "generations" (default) | "alphabetical"
		this.lineageMode = "all";
		this._datasetSignature = null;
		this._records = [];
		this._genOrder = [];
		this._alphaOrder = [];
		this._rowMap = new Map();
		this._genHeaderMap = new Map();
		this._isDomBuilt = false;

		this._handleSortClick = this._handleSortClick.bind(this);
		this._handleLanguageChange = this._handleLanguageChange.bind(this);

		document.addEventListener("i18n:languageChanged", this._handleLanguageChange);
		this._buildShell();
	}

	_t(key, fallback, params) {
		const val = i18n.t(key, params);
		return val && val !== key ? val : fallback;
	}

	_buildShell() {
		if (!this.container) return;

		const titleText = this._t("table.title", "Таблиця роду");
		const captionText = this._t("table.caption", "Таблиця всіх осіб родоводу");
		const colIndex = this._t("table.colIndex", "Індекс");
		const colFullName = this._t("table.colFullName", "Прізвище, ім'я, по батькові");
		const colBirthDeath = this._t("table.colBirthDeath", "Дати та місця народження і смерті");
		const sortGenLabel = this._t("table.sortByGeneration", "За поколіннями");
		const sortAlphaLabel = this._t("table.sortAlphabetical", "За алфавітом");

		this.container.innerHTML = `
			<div class="table-view-inner">
				<header class="table-view-toolbar">
					<div class="table-view-heading">
						<h2 class="table-view-title" id="table-view-heading-title">${escapeHtml(titleText)}</h2>
						<span class="table-view-count" id="table-view-count">0</span>
					</div>
					<div class="table-sort-toggle" role="group" aria-label="${escapeHtml(titleText)}">
						<button type="button"
							class="table-sort-btn ${this.sortMode === "generations" ? "active" : ""}"
							data-sort="generations"
							aria-pressed="${this.sortMode === "generations" ? "true" : "false"}">
							<i class="ri-stack-line" aria-hidden="true"></i>
							<span>${escapeHtml(sortGenLabel)}</span>
						</button>
						<button type="button"
							class="table-sort-btn ${this.sortMode === "alphabetical" ? "active" : ""}"
							data-sort="alphabetical"
							aria-pressed="${this.sortMode === "alphabetical" ? "true" : "false"}">
							<i class="ri-sort-asc" aria-hidden="true"></i>
							<span>${escapeHtml(sortAlphaLabel)}</span>
						</button>
					</div>
				</header>

				<p id="table-sort-status" role="status" class="table-visually-hidden"></p>

				<div tabindex="0" role="region" aria-labelledby="table-view-caption" class="geneo-table-wrapper">
					<table class="geneo-table" id="geneo-people-table">
						<caption id="table-view-caption" class="table-visually-hidden">${escapeHtml(captionText)}</caption>
						<thead>
							<tr>
								<th scope="col" class="table-col-index">${escapeHtml(colIndex)}</th>
								<th scope="col" class="table-col-name">${escapeHtml(colFullName)}</th>
								<th scope="col" class="table-col-vitals">${escapeHtml(colBirthDeath)}</th>
							</tr>
						</thead>
						<tbody id="geneo-table-body"></tbody>
					</table>
				</div>
			</div>
		`;

		this.titleEl = this.container.querySelector("#table-view-heading-title");
		this.countEl = this.container.querySelector("#table-view-count");
		this.statusEl = this.container.querySelector("#table-sort-status");
		this.tableEl = this.container.querySelector("#geneo-people-table");
		this.captionEl = this.container.querySelector("#table-view-caption");
		this.tbodyEl = this.container.querySelector("#geneo-table-body");
		this.sortToggleEl = this.container.querySelector(".table-sort-toggle");

		this._syncResponsiveLabels();

		if (this.sortToggleEl) {
			this.sortToggleEl.addEventListener("click", this._handleSortClick);
		}
		this._isDomBuilt = true;
	}

	_syncResponsiveLabels() {
		if (!this.tableEl) return;
		const colIndex = this._t("table.colIndex", "Індекс");
		const colFullName = this._t("table.colFullName", "Прізвище, ім'я, по батькові");
		const colBirthDeath = this._t("table.colBirthDeath", "Дати та місця народження і смерті");
		this.tableEl.style.setProperty("--label-index", JSON.stringify(colIndex));
		this.tableEl.style.setProperty("--label-name", JSON.stringify(colFullName));
		this.tableEl.style.setProperty("--label-vitals", JSON.stringify(colBirthDeath));
	}

	_handleSortClick(e) {
		const btn = e.target.closest(".table-sort-btn");
		if (!btn) return;
		const nextMode = btn.getAttribute("data-sort");
		if (nextMode !== "generations" && nextMode !== "alphabetical") return;
		if (nextMode === this.sortMode) return;

		this.setSortMode(nextMode, true);
	}

	_handleLanguageChange() {
		this._datasetSignature = null;
		this._buildShell();
		if (this.container && !this.container.classList.contains("hidden")) {
			this.render(this.lineageMode);
		}
	}

	setLineageMode(mode) {
		const normalized = mode || "all";
		if (this.lineageMode === normalized) return;
		this.lineageMode = normalized;
		this._datasetSignature = null;
		if (this.container && !this.container.classList.contains("hidden")) {
			this.render(this.lineageMode);
		}
	}

	onStatusFilterChange() {
		// Рядки таблиці використовують data-status, що обробляється CSS-правилами status-filter.css
	}

	invalidateCache() {
		this._datasetSignature = null;
	}

	setSortMode(mode, announce = false) {
		if (mode !== "generations" && mode !== "alphabetical") return;
		this.sortMode = mode;

		if (this.sortToggleEl) {
			this.sortToggleEl.querySelectorAll(".table-sort-btn").forEach((btn) => {
				const isActive = btn.getAttribute("data-sort") === mode;
				btn.classList.toggle("active", isActive);
				btn.setAttribute("aria-pressed", isActive ? "true" : "false");
			});
		}

		this._applyCurrentOrder(announce);
	}

	/**
	 * Будує мапу поколінь відносно rootPersonId (0 = пробанд, +1 = батьки, -1 = діти, 0 = подружжя)
	 * з фолбеком на Sosa/складений індекс для ізольованих вузлів.
	 */
	_computeGenerations(rootId, allIds) {
		const parentsOf = new Map();
		const childrenOf = new Map();
		const spousesOf = new Map();

		const addParent = (child, parent) => {
			if (!child || !parent || child === parent) return;
			if (!parentsOf.has(child)) parentsOf.set(child, new Set());
			parentsOf.get(child).add(parent);
			if (!childrenOf.has(parent)) childrenOf.set(parent, new Set());
			childrenOf.get(parent).add(child);
		};

		const addSpouse = (a, b) => {
			if (!a || !b || a === b) return;
			if (!spousesOf.has(a)) spousesOf.set(a, new Set());
			spousesOf.get(a).add(b);
			if (!spousesOf.has(b)) spousesOf.set(b, new Set());
			spousesOf.get(b).add(a);
		};

		if (this.engine?.people instanceof Map) {
			this.engine.people.forEach((person, id) => {
				const pid = String(id).trim();
				if (Array.isArray(person.parents)) {
					for (let i = 0; i < person.parents.length; i++) {
						const parentId = cleanValue(person.parents[i]);
						if (parentId) addParent(pid, parentId);
					}
				}
				if (Array.isArray(person.spouses)) {
					for (let i = 0; i < person.spouses.length; i++) {
						const spId = cleanValue(person.spouses[i]);
						if (spId) addSpouse(pid, spId);
					}
				}
			});
		}

		const roles = this.engine?.db?.familyRoles || [];
		for (let i = 0; i < roles.length; i++) {
			const r = roles[i];
			const pid = cleanValue(r[COLUMNS.familyRoles?.personId || "person_id"] ?? r.person_id);
			if (!pid) continue;
			const rawParents = cleanValue(r[COLUMNS.familyRoles?.parentsBio || "parents_bio"] ?? r.parents_bio);
			if (rawParents) {
				rawParents.split(/[;,]+/).forEach((p) => {
					const cp = cleanValue(p);
					if (cp) addParent(pid, cp);
				});
			}
			const rawSpouses = cleanValue(r[COLUMNS.familyRoles?.spouses || "spouses"] ?? r.spouses);
			if (rawSpouses) {
				rawSpouses.split(/[;,]+/).forEach((s) => {
					const cs = cleanValue(s);
					if (cs) addSpouse(pid, cs);
				});
			}
		}

		const famList = this.engine?.db?.familyList || [];
		for (let i = 0; i < famList.length; i++) {
			const f = famList[i];
			const fid = cleanValue(f[COLUMNS.familyList?.id || "fam_id"] ?? f.fam_id ?? f.id);
			if (!fid) continue;
			const rawP = cleanValue(f[COLUMNS.familyList?.parents || "fam_parents"] ?? f.fam_parents);
			if (rawP) {
				rawP.split(/[;,]+/).forEach((p) => {
					const cp = cleanValue(p);
					if (cp) addParent(fid, cp);
				});
			}
		}

		const genMap = new Map();
		const startId = cleanValue(rootId) || (allIds.length > 0 ? allIds[0] : "");
		if (startId) {
			genMap.set(startId, 0);
			const queue = [startId];
			let head = 0;
			while (head < queue.length) {
				const cur = queue[head++];
				const g = genMap.get(cur);

				const ps = parentsOf.get(cur);
				if (ps) {
					ps.forEach((p) => {
						if (!genMap.has(p)) {
							genMap.set(p, g + 1);
							queue.push(p);
						}
					});
				}

				const cs = childrenOf.get(cur);
				if (cs) {
					cs.forEach((c) => {
						if (!genMap.has(c)) {
							genMap.set(c, g - 1);
							queue.push(c);
						}
					});
				}

				const sps = spousesOf.get(cur);
				if (sps) {
					sps.forEach((s) => {
						if (!genMap.has(s)) {
							genMap.set(s, g);
							queue.push(s);
						}
					});
				}
			}
		}

		// Фолбек за Sosa/складеним індексом для будь-яких незв'язаних записів
		for (let i = 0; i < allIds.length; i++) {
			const id = allIds[i];
			if (!genMap.has(id)) {
				const deduced = deduceGenerationFromId(id);
				if (deduced !== null) {
					genMap.set(id, deduced);
				}
			}
		}

		return genMap;
	}

	/**
	 * Збирає повний набір даних по всіх особах усіх поколінь без обмежень 5/7 поколінь.
	 */
	_buildDataset() {
		const engine = this.engine;
		if (!engine) return [];

		ensureIndexes(engine);
		const db = engine.db || {};
		const rootId = String(
			(typeof this.callbacks?.getRootId === "function" ? this.callbacks.getRootId() : null) ||
			engine.rootPersonId ||
			"1"
		).trim();

		// 1. Індексація допоміжних таблиць (places, birth, death, names)
		const placesMap = new Map();
		const rawPlaces = db.places || [];
		for (let i = 0; i < rawPlaces.length; i++) {
			const pl = rawPlaces[i];
			const plId = cleanValue(pl.place_id ?? pl.id);
			const plName = cleanValue(pl.name_current ?? pl.name);
			if (plId && plName) placesMap.set(plId, plName);
		}

		const birthMap = new Map();
		const rawBirth = db.birth || [];
		const bPidCol = COLUMNS.birth?.personId || "person_id";
		const bTypeCol = COLUMNS.birth?.type || "record_type";
		for (let i = 0; i < rawBirth.length; i++) {
			const row = rawBirth[i];
			const pid = cleanValue(row[bPidCol] ?? row.person_id ?? row.id);
			if (!pid) continue;
			const existing = birthMap.get(pid);
			const recType = String(row[bTypeCol] || "").toLowerCase();
			if (!existing || recType.includes("факт")) {
				birthMap.set(pid, row);
			}
		}

		const deathMap = new Map();
		const rawDeath = db.death || db.deaths || [];
		const dPidCol = COLUMNS.death?.personId || "person_id";
		for (let i = 0; i < rawDeath.length; i++) {
			const row = rawDeath[i];
			const pid = cleanValue(row[dPidCol] ?? row.person_id ?? row.id);
			if (pid && !deathMap.has(pid)) {
				deathMap.set(pid, row);
			}
		}

		const namesFallbackSurname = new Map();
		const rawNames = db.names || [];
		const nPidCol = COLUMNS.names?.personId || "person_id";
		const nBSurCol = COLUMNS.names?.bSurname || "b_surname";
		const nMSurCol = COLUMNS.names?.mSurname || "m_surname";
		for (let i = 0; i < rawNames.length; i++) {
			const row = rawNames[i];
			const pid = cleanValue(row[nPidCol] ?? row.person_id);
			if (!pid || namesFallbackSurname.has(pid)) continue;
			const fallback = cleanValue(row[nBSurCol]) || cleanValue(row[nMSurCol]);
			if (fallback) namesFallbackSurname.set(pid, fallback);
		}

		const effectiveStatusMap = getEffectiveStatusMap(engine, rootId);

		// 2. Фільтр гілки роду (якщо обрано конкретну гілку, а не "all")
		let allowedBranchIds = null;
		const lineage = typeof this.callbacks?.getLineage === "function" ? this.callbacks.getLineage() : null;
		if (this.lineageMode && this.lineageMode !== "all" && Array.isArray(lineage?.queue) && lineage.queue.length > 0) {
			allowedBranchIds = new Set(lineage.queue.map((x) => String(x).trim()));
		}

		// 3. Збір усіх унікальних осіб із basic.csv та familyList.csv
		const seenIds = new Set();
		const items = [];

		const rawBasic = Array.isArray(db.basic) ? db.basic : [];
		const cId = COLUMNS.basic?.id || "person_id";
		const cSur = COLUMNS.basic?.surname || "surname";
		const cName = COLUMNS.basic?.name || "name";
		const cPat = COLUMNS.basic?.patronymic || "patronymic";
		const cGen = COLUMNS.basic?.gender || "gender";
		const cStat = COLUMNS.basic?.status || "status";

		for (let i = 0; i < rawBasic.length; i++) {
			const row = rawBasic[i];
			const id = cleanValue(row[cId] ?? row.person_id ?? row.id);
			if (id && seenIds.has(id)) continue;
			if (allowedBranchIds && id && !allowedBranchIds.has(id)) continue;
			if (id) seenIds.add(id);

			const surname = cleanValue(row[cSur] ?? row.surname) || (id ? namesFallbackSurname.get(id) || "" : "");
			const name = cleanValue(row[cName] ?? row.name);
			const patronymic = cleanValue(row[cPat] ?? row.patronymic);
			const gender = normalizeGender(row[cGen] ?? row.gender);

			const bRow = id ? birthMap.get(id) : null;
			const dRow = id ? deathMap.get(id) : null;
			const birthText = combineDateAndPlace(
				formatEventDate(bRow, true),
				formatEventPlace(bRow, true, placesMap),
			);
			const deathText = combineDateAndPlace(
				formatEventDate(dRow, false),
				formatEventPlace(dRow, false, placesMap),
			);

			const eff = id ? effectiveStatusMap?.get(id) : null;
			const status = eff
				? eff.status
				: resolveStatus(
					row[cStat] ?? row.status,
					row.sources || row.confirmations || row.grounds || "",
					id === rootId,
				);

			const isProfileAllowed = Boolean(id && !id.includes(".") && !id.toLowerCase().startsWith("f"));
			const urlIdentifier = isProfileAllowed ? (getUrlIdentifier(id, engine) || id) : id;

			items.push({
				key: id || `row_${items.length + 1}`,
				id,
				indexDisplay: id || String(items.length + 1),
				hasExplicitIndex: Boolean(id),
				surname,
				name,
				patronymic,
				gender,
				birthText,
				deathText,
				status,
				source: "basic",
				isProfileAllowed,
				urlIdentifier,
				generation: null,
			});
		}

		const rawFamilyList = Array.isArray(db.familyList) ? db.familyList : [];
		const fIdCol = COLUMNS.familyList?.id || "fam_id";
		const fSurCol = COLUMNS.familyList?.surname || "fam_surname";
		const fNameCol = COLUMNS.familyList?.firstName || "fam_first_name";
		const fPatCol = COLUMNS.familyList?.patronymic || "fam_patronymic";
		const fGenCol = COLUMNS.familyList?.gender || "fam_gender";
		const fBDateCol = COLUMNS.familyList?.birthDate || "fam_birth_date";
		const fBPlaceCol = COLUMNS.familyList?.birthPlace || "fam_birth_place";
		const fDDateCol = COLUMNS.familyList?.deathDate || "fam_death_date";
		const fDPlaceCol = COLUMNS.familyList?.deathPlace || "fam_death_place";
		const fParentsCol = COLUMNS.familyList?.parents || "fam_parents";
		const fStatCol = COLUMNS.familyList?.status || "fam_status";

		for (let i = 0; i < rawFamilyList.length; i++) {
			const row = rawFamilyList[i];
			const id = cleanValue(row[fIdCol] ?? row.fam_id ?? row.id);
			if (id && seenIds.has(id)) continue;

			if (allowedBranchIds) {
				const parentIds = cleanValue(row[fParentsCol] ?? row.fam_parents)
					.split(/[;,]+/)
					.map((s) => s.trim())
					.filter(Boolean);
				const baseMatch = id.match(/^f?(\d+)/i);
				const inBranch =
					(id && allowedBranchIds.has(id)) ||
					parentIds.some((p) => allowedBranchIds.has(p)) ||
					(baseMatch && allowedBranchIds.has(baseMatch[1]));
				if (!inBranch) continue;
			}
			if (id) seenIds.add(id);

			const surname = cleanValue(row[fSurCol] ?? row.fam_surname ?? row.surname);
			const name = cleanValue(row[fNameCol] ?? row.fam_first_name ?? row.name);
			const patronymic = cleanValue(row[fPatCol] ?? row.fam_patronymic ?? row.patronymic);
			const gender = normalizeGender(row[fGenCol] ?? row.fam_gender ?? row.gender);

			const birthText = combineDateAndPlace(
				cleanValue(row[fBDateCol] ?? row.fam_birth_date),
				cleanValue(row[fBPlaceCol] ?? row.fam_birth_place),
			);
			const deathText = combineDateAndPlace(
				cleanValue(row[fDDateCol] ?? row.fam_death_date),
				cleanValue(row[fDPlaceCol] ?? row.fam_death_place),
			);

			const status = resolveStatus(
				row[fStatCol] ?? row.fam_status ?? row.status,
				row.fam_confirmations || row.fam_sources || "",
				false,
			);

			items.push({
				key: id || `row_${items.length + 1}`,
				id,
				indexDisplay: id || String(items.length + 1),
				hasExplicitIndex: Boolean(id),
				surname,
				name,
				patronymic,
				gender,
				birthText,
				deathText,
				status,
				source: "familyList",
				isProfileAllowed: false,
				urlIdentifier: id,
				generation: null,
			});
		}

		// 4. Присвоєння покоління кожній особі
		const allIds = items.map((item) => item.id).filter(Boolean);
		const genMap = this._computeGenerations(rootId, allIds);
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			item.generation = item.id && genMap.has(item.id) ? genMap.get(item.id) : null;
		}

		return items;
	}

	_createPersonRowElement(item) {
		const tr = document.createElement("tr");
		tr.className = "table-person-row";
		tr.dataset.key = item.key;
		tr.dataset.status = item.status || "confirmed";
		if (!item.hasExplicitIndex) {
			tr.dataset.fallbackIndex = "1";
		}
		if (item.generation !== null) {
			tr.dataset.generation = String(item.generation);
		}

		const tdIndex = document.createElement("td");
		tdIndex.className = "table-cell-index";
		tdIndex.textContent = item.indexDisplay;

		const thName = document.createElement("th");
		thName.scope = "row";
		thName.className = "table-cell-name";

		const genderCode = item.gender === "f" ? "f" : item.gender === "m" ? "m" : "u";
		const givenParts = [item.name, item.patronymic].filter(Boolean).join(" ");
		const unknownLabel = this._t("common.unknown", "Невідомо");

		let nameInnerHtml = `<span class="table-gender-dot table-gender-dot--${genderCode}" aria-hidden="true"></span>`;
		if (item.surname && givenParts) {
			nameInnerHtml += `<span class="table-person-surname">${escapeHtml(item.surname)}</span> <span class="table-person-given">${escapeHtml(givenParts)}</span>`;
		} else if (item.surname) {
			nameInnerHtml += `<span class="table-person-surname">${escapeHtml(item.surname)}</span>`;
		} else if (givenParts) {
			nameInnerHtml += `<span class="table-person-given">${escapeHtml(givenParts)}</span>`;
		} else {
			nameInnerHtml += `<span class="table-person-given">${escapeHtml(unknownLabel)}</span>`;
		}

		if (item.id && item.isProfileAllowed) {
			const link = document.createElement("a");
			link.className = "table-person-link";
			link.href = `?id=${encodeURIComponent(item.urlIdentifier)}&view=profile`;
			link.innerHTML = nameInnerHtml;
			thName.appendChild(link);
		} else if (item.id) {
			const btn = document.createElement("a");
			btn.className = "table-person-link js-open-person-popup";
			btn.href = "#";
			btn.dataset.id = item.id;
			btn.dataset.source = item.source;
			btn.addEventListener("click", (ev) => ev.preventDefault());
			btn.innerHTML = nameInnerHtml;
			thName.appendChild(btn);
		} else {
			const span = document.createElement("span");
			span.className = "table-person-link";
			span.innerHTML = nameInnerHtml;
			thName.appendChild(span);
		}

		const tdVitals = document.createElement("td");
		tdVitals.className = "table-cell-vitals";
		const bornShort = this._t("table.bornShort", "н.");
		const diedShort = this._t("table.diedShort", "п.");
		const birthTitle = this._t("events.birth", "Народження");
		const deathTitle = this._t("events.death", "Смерть");

		if (item.birthText || item.deathText) {
			const lines = [];
			if (item.birthText) {
				lines.push(
					`<div class="table-vital-line"><span class="table-vital-mark" title="${escapeHtml(birthTitle)}">${escapeHtml(bornShort)}</span><span class="table-vital-text">${escapeHtml(item.birthText)}</span></div>`
				);
			}
			if (item.deathText) {
				lines.push(
					`<div class="table-vital-line"><span class="table-vital-mark" title="${escapeHtml(deathTitle)}">${escapeHtml(diedShort)}</span><span class="table-vital-text">${escapeHtml(item.deathText)}</span></div>`
				);
			}
			tdVitals.innerHTML = `<div class="table-vitals">${lines.join("")}</div>`;
		} else {
			tdVitals.innerHTML = `<span class="table-vital-empty" aria-label="${escapeHtml(unknownLabel)}">—</span>`;
		}

		tr.append(tdIndex, thName, tdVitals);
		return tr;
	}

	_createGenHeaderRowElement(gen, count) {
		const tr = document.createElement("tr");
		tr.className = "table-gen-header-row";
		tr.dataset.genGroup = gen === null ? "unknown" : String(gen);

		const th = document.createElement("th");
		th.colSpan = 3;
		th.scope = "colgroup";
		const label = formatGenerationHeaderLabel(gen);
		th.innerHTML = `
			<div class="table-gen-header-content">
				<span class="table-gen-header-title">
					<span class="table-gen-header-dot" aria-hidden="true"></span>
					<span>${escapeHtml(label)}</span>
				</span>
				<span class="table-gen-header-count">${count}</span>
			</div>
		`;

		tr.appendChild(th);
		return tr;
	}

	_prepareRowsAndOrders() {
		this._records = this._buildDataset();
		this._rowMap.clear();
		this._genHeaderMap.clear();
		this._hasFallbackIndex = false;

		// 1. Попередньо створюємо DOM-рядки для кожної особи
		for (let i = 0; i < this._records.length; i++) {
			const item = this._records[i];
			if (!item.hasExplicitIndex) this._hasFallbackIndex = true;
			this._rowMap.set(item.key, this._createPersonRowElement(item));
		}

		// 2. Порядок за поколіннями (від найдавніших до найновіших)
		const groupsMap = new Map();
		for (let i = 0; i < this._records.length; i++) {
			const item = this._records[i];
			const gKey = item.generation === null ? null : item.generation;
			if (!groupsMap.has(gKey)) groupsMap.set(gKey, []);
			groupsMap.get(gKey).push(item);
		}

		const sortedGenKeys = Array.from(groupsMap.keys()).sort((a, b) => {
			if (a === null && b === null) return 0;
			if (a === null) return 1;
			if (b === null) return -1;
			return b - a; // Найбільше число покоління = найдавніші предки -> до найновіших (0, -1...)
		});

		this._genOrder = [];
		for (let g = 0; g < sortedGenKeys.length; g++) {
			const genKey = sortedGenKeys[g];
			const groupItems = groupsMap.get(genKey);
			groupItems.sort((a, b) => compareGenealogicalIndex(a.indexDisplay, b.indexDisplay));

			const headerRow = this._createGenHeaderRowElement(genKey, groupItems.length);
			this._genHeaderMap.set(genKey, headerRow);
			this._genOrder.push(headerRow);

			for (let j = 0; j < groupItems.length; j++) {
				this._genOrder.push(this._rowMap.get(groupItems[j].key));
			}
		}

		// 3. Плоский алфавітний порядок за прізвищем (locale-aware кириличне сортування)
		const alphaItems = [...this._records].sort((a, b) => {
			const aHasSur = Boolean(a.surname);
			const bHasSur = Boolean(b.surname);
			if (aHasSur !== bHasSur) return aHasSur ? -1 : 1;

			if (aHasSur && bHasSur) {
				const surCmp = CYRILLIC_COLLATOR.compare(a.surname, b.surname);
				if (surCmp !== 0) return surCmp;
			}

			const nameCmp = CYRILLIC_COLLATOR.compare(a.name || "", b.name || "");
			if (nameCmp !== 0) return nameCmp;

			const patCmp = CYRILLIC_COLLATOR.compare(a.patronymic || "", b.patronymic || "");
			if (patCmp !== 0) return patCmp;

			return compareGenealogicalIndex(a.indexDisplay, b.indexDisplay);
		});

		this._alphaOrder = new Array(alphaItems.length);
		for (let i = 0; i < alphaItems.length; i++) {
			this._alphaOrder[i] = this._rowMap.get(alphaItems[i].key);
		}
	}

	_applyCurrentOrder(announce = false) {
		if (!this.tbodyEl) return;

		if (this._records.length === 0) {
			const emptyText = this._t("table.empty", "Немає записів для відображення");
			this.tbodyEl.innerHTML = `<tr><td colspan="3" class="table-empty-state">${escapeHtml(emptyText)}</td></tr>`;
			if (this.countEl) this.countEl.textContent = "0";
			return;
		}

		if (this.countEl) {
			this.countEl.textContent = String(this._records.length);
		}

		if (this.sortMode === "alphabetical") {
			// Видаляємо заголовки поколінь із tbody, а рядки осіб переставляємо наявними вузлами
			this._genHeaderMap.forEach((headerRow) => {
				if (headerRow.parentNode === this.tbodyEl) {
					headerRow.remove();
				}
			});
			reorderNodes(this.tbodyEl, this._alphaOrder);

			if (this._hasFallbackIndex) {
				for (let i = 0; i < this._alphaOrder.length; i++) {
					const row = this._alphaOrder[i];
					if (row.dataset.fallbackIndex === "1") {
						const idxCell = row.querySelector(".table-cell-index");
						if (idxCell) idxCell.textContent = String(i + 1);
					}
				}
			}
		} else {
			reorderNodes(this.tbodyEl, this._genOrder);

			if (this._hasFallbackIndex) {
				let seq = 1;
				for (let i = 0; i < this._genOrder.length; i++) {
					const row = this._genOrder[i];
					if (row.classList.contains("table-person-row")) {
						if (row.dataset.fallbackIndex === "1") {
							const idxCell = row.querySelector(".table-cell-index");
							if (idxCell) idxCell.textContent = String(seq);
						}
						seq++;
					}
				}
			}
		}

		if (announce && this.statusEl) {
			const key = this.sortMode === "alphabetical" ? "table.statusAlpha" : "table.statusGrouped";
			const fallback =
				this.sortMode === "alphabetical"
					? `Відсортовано за алфавітом (прізвище), ${this._records.length} осіб`
					: `Згруповано за поколіннями (від найдавніших до найновіших), ${this._records.length} осіб`;
			this.statusEl.textContent = this._t(key, fallback, { count: this._records.length });
		}
	}

	/**
	 * Рендерить таблицю роду (перевикористовує кеш рядків, якщо набір даних не змінився).
	 * @param {string|null} lineageMode
	 */
	render(lineageMode = null) {
		if (!this.engine || !this.container) return;
		if (!this._isDomBuilt) this._buildShell();

		if (lineageMode !== null) {
			this.lineageMode = lineageMode || "all";
		}

		const basicLen = this.engine?.db?.basic?.length || 0;
		const famLen = this.engine?.db?.familyList?.length || 0;
		const sig = `${i18n.lang}:${this.lineageMode}:${basicLen}:${famLen}`;

		if (this._datasetSignature !== sig) {
			this._datasetSignature = sig;
			if (this.tbodyEl) this.tbodyEl.innerHTML = "";
			this._prepareRowsAndOrders();
			this._applyCurrentOrder(false);
		}
	}

	destroy() {
		document.removeEventListener("i18n:languageChanged", this._handleLanguageChange);
		if (this.sortToggleEl) {
			this.sortToggleEl.removeEventListener("click", this._handleSortClick);
		}
		this._rowMap.clear();
		this._genHeaderMap.clear();
	}
}
