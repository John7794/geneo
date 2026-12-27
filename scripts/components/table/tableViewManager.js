// ./scripts/components/table/tableViewManager.js

import { COLUMNS } from "../../core/dbSchema.js";
import { i18n } from "../../core/i18n.js";
import { escapeHtml } from "../../utils/helpers.js";
import { normalizeGender } from "../../utils/genderUtils.js";
import { getAvatarUrl, getEffectiveStatusMap, getUrlIdentifier, resolveRealId, resolveStatus } from "../../utils/personUtils.js";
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
	if (!container || !orderedNodes || orderedNodes.length === 0) return;

	// Для великих таблиць пакетна вставка через DocumentFragment дає 1 DOM-мутацію замість тисяч
	const frag = document.createDocumentFragment();
	for (let i = 0; i < orderedNodes.length; i++) {
		frag.appendChild(orderedNodes[i]);
	}
	container.appendChild(frag);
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
 * Повертає URL реального фото особи або порожній рядок, якщо фото відсутнє чи є заглушкою.
 */
function resolveRealPhotoUrl(rawPhoto) {
	const cleaned = cleanValue(rawPhoto);
	if (!cleaned) return "";
	const lower = cleaned.toLowerCase();
	if (
		lower.includes("male.png") ||
		lower.includes("female.png") ||
		lower.includes("avatar-") ||
		lower.includes("placeholder") ||
		lower.startsWith("data:image/svg+xml")
	) {
		return "";
	}
	const resolved = getAvatarUrl(cleaned, false, "", "");
	if (!resolved || resolved.startsWith("data:image/svg+xml")) {
		return "";
	}
	return resolved;
}

/**
 * Повертає 2 великі ініціали (Прізвище + Ім'я) або 1 ініціал, якщо відома лише одна частина імені.
 */
function getPersonInitials(surname, name, patronymic = "") {
	const firstChar = (val) => {
		const s = cleanValue(val);
		if (!s) return "";
		const match = s.match(/[\p{L}\p{N}]/u);
		return (match ? match[0] : Array.from(s)[0] || "").toUpperCase();
	};
	const sInit = firstChar(surname);
	const nInit = firstChar(name);
	if (sInit && nInit) return `${sInit}${nInit}`;
	if (sInit) return sInit;
	if (nInit) return nInit;
	const pInit = firstChar(patronymic);
	return pInit || "?";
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
	 * @param {object} callbacks - { getRootId?: () => string, getLineage?: () => object, onSelectPerson?: (id: string) => void }
	 */
	constructor(engine, callbacks = {}) {
		this.engine = engine;
		this.callbacks = callbacks;

		this.container = document.getElementById("table-view");
		this.sortMode = "generations"; // "generations" (default) | "alphabetical"
		this.genOrder = "oldest"; // "oldest" (earliest-to-latest) | "newest" (latest-to-earliest)
		this.lineageMode = "all";
		this._datasetSignature = null;
		this._records = [];
		this._genGroups = []; // [{ key, keyStr, tbody, headerRow, toggleBtn, rows }]
		this._alphaOrder = [];
		this._rowMap = new Map();
		this._collapsedGroups = new Set();
		this._isDomBuilt = false;
		this._theadResizeObserver = null;
		this._activePersonId = null;
		this._activeRowEl = null;
		this._suppressNextScrollForId = null;
		this._pulseTimer = null;
		this._pulseRafId = null;
		this._cachedTheadHeight = 0;
		this._cancelScrollAdjust = null;

		this._handleSortClick = this._handleSortClick.bind(this);
		this._handleGenOrderClick = this._handleGenOrderClick.bind(this);
		this._handleBulkToggleClick = this._handleBulkToggleClick.bind(this);
		this._handleTableClick = this._handleTableClick.bind(this);
		this._handleLanguageChange = this._handleLanguageChange.bind(this);
		this._syncStickyHeaderOffset = this._syncStickyHeaderOffset.bind(this);

		document.addEventListener("i18n:languageChanged", this._handleLanguageChange);
		window.addEventListener("resize", this._syncStickyHeaderOffset);
		this._buildShell();
	}

	_t(key, fallback, params) {
		const val = i18n.t(key, params);
		return val && val !== key ? val : fallback;
	}

	_buildShell() {
		if (!this.container) return;

		if (this._theadResizeObserver) {
			this._theadResizeObserver.disconnect();
			this._theadResizeObserver = null;
		}

		const titleText = this._t("table.title", "Таблиця роду");
		const captionText = this._t("table.caption", "Таблиця всіх осіб родоводу");
		const colIndex = this._t("table.colIndex", "Індекс");
		const colFullName = this._t("table.colFullName", "Прізвище, ім'я, по батькові");
		const colBirthDeath = this._t("table.colBirthDeath", "Дати та місця народження і смерті");
		const sortGenLabel = this._t("table.sortByGeneration", "За поколіннями");
		const sortAlphaLabel = this._t("table.sortAlphabetical", "За алфавітом");
		const collapseAllLabel = this._t("table.collapseAll", "Згорнути все");
		const isNewestFirst = this.genOrder === "newest";
		const genOrderLabel = isNewestFirst
			? this._t("table.genOrderNewest", "Нові → Давні")
			: this._t("table.genOrderOldest", "Давні → Нові");
		const genOrderTitle = isNewestFirst
			? this._t("table.genOrderTitleNewest", "Порядок поколінь: від найновіших до найдавніших (натисніть, щоб змінити)")
			: this._t("table.genOrderTitleOldest", "Порядок поколінь: від найдавніших до найновіших (натисніть, щоб змінити)");
		const genOrderIcon = isNewestFirst ? "ri-sort-asc" : "ri-sort-desc";

		this.container.innerHTML = `
			<div class="table-view-inner">
				<header class="geneo-table-toolbar">
					<div class="table-view-heading">
						<h2 class="table-view-title" id="table-view-heading-title">${escapeHtml(titleText)}</h2>
						<span class="table-view-count" id="table-view-count">0</span>
					</div>
					<div class="geneo-table-controls">
						<button type="button"
							id="table-btn-bulk-toggle"
							class="geneo-table-pill-btn geneo-table-pill-btn--outline ${this.sortMode !== "generations" ? "hidden" : ""}"
							aria-pressed="false"
							title="${escapeHtml(collapseAllLabel)}">
							<i class="ri-contract-up-down-line" aria-hidden="true"></i>
							<span>${escapeHtml(collapseAllLabel)}</span>
						</button>
						<button type="button"
							id="table-btn-gen-order"
							class="geneo-table-pill-btn geneo-table-pill-btn--outline ${this.sortMode !== "generations" ? "hidden" : ""}"
							aria-pressed="${isNewestFirst ? "true" : "false"}"
							title="${escapeHtml(genOrderTitle)}"
							aria-label="${escapeHtml(genOrderTitle)}">
							<i class="${genOrderIcon}" aria-hidden="true"></i>
							<span>${escapeHtml(genOrderLabel)}</span>
						</button>
						<div class="geneo-table-segmented table-sort-toggle" role="group" aria-label="${escapeHtml(titleText)}">
							<button type="button"
								class="geneo-table-pill-btn table-sort-btn ${this.sortMode === "generations" ? "active" : ""}"
								data-sort="generations"
								aria-pressed="${this.sortMode === "generations" ? "true" : "false"}">
								<i class="ri-stack-line" aria-hidden="true"></i>
								<span>${escapeHtml(sortGenLabel)}</span>
							</button>
							<button type="button"
								class="geneo-table-pill-btn table-sort-btn ${this.sortMode === "alphabetical" ? "active" : ""}"
								data-sort="alphabetical"
								aria-pressed="${this.sortMode === "alphabetical" ? "true" : "false"}">
								<i class="ri-sort-asc" aria-hidden="true"></i>
								<span>${escapeHtml(sortAlphaLabel)}</span>
							</button>
						</div>
					</div>
				</header>

				<p id="table-sort-status" role="status" class="geneo-visually-hidden"></p>

				<div tabindex="0" role="region" aria-labelledby="table-view-caption" class="geneo-table-wrapper geneo-scrollbar">
					<table class="geneo-table" id="geneo-people-table">
						<caption id="table-view-caption" class="geneo-visually-hidden">${escapeHtml(captionText)}</caption>
						<thead id="geneo-table-head">
							<tr>
								<th scope="col" class="table-col-index">${escapeHtml(colIndex)}</th>
								<th scope="col" class="table-col-name">${escapeHtml(colFullName)}</th>
								<th scope="col" class="table-col-vitals">${escapeHtml(colBirthDeath)}</th>
							</tr>
						</thead>
						<tbody id="geneo-table-flat-body" class="hidden"></tbody>
					</table>
				</div>
			</div>
		`;

		this.titleEl = this.container.querySelector("#table-view-heading-title");
		this.countEl = this.container.querySelector("#table-view-count");
		this.statusEl = this.container.querySelector("#table-sort-status");
		this.wrapperEl = this.container.querySelector(".geneo-table-wrapper");
		this.tableEl = this.container.querySelector("#geneo-people-table");
		this.theadEl = this.container.querySelector("#geneo-table-head");
		this.captionEl = this.container.querySelector("#table-view-caption");
		this.flatTbodyEl = this.container.querySelector("#geneo-table-flat-body");
		this.sortToggleEl = this.container.querySelector(".table-sort-toggle");
		this.bulkToggleBtn = this.container.querySelector("#table-btn-bulk-toggle");
		this.genOrderBtn = this.container.querySelector("#table-btn-gen-order");

		this._syncResponsiveLabels();
		this._syncStickyHeaderOffset();

		if (typeof ResizeObserver !== "undefined" && this.theadEl) {
			this._theadResizeObserver = new ResizeObserver(this._syncStickyHeaderOffset);
			this._theadResizeObserver.observe(this.theadEl);
		}

		if (this.sortToggleEl) {
			this.sortToggleEl.addEventListener("click", this._handleSortClick);
		}
		if (this.bulkToggleBtn) {
			this.bulkToggleBtn.addEventListener("click", this._handleBulkToggleClick);
		}
		if (this.genOrderBtn) {
			this.genOrderBtn.addEventListener("click", this._handleGenOrderClick);
		}
		if (this.tableEl) {
			this.tableEl.addEventListener("click", this._handleTableClick);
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

	_syncStickyHeaderOffset() {
		if (!this.tableEl || !this.theadEl) return;
		const rect = this.theadEl.getBoundingClientRect ? this.theadEl.getBoundingClientRect() : null;
		const h = rect ? Math.round(rect.height) : 0;
		this._cachedTheadHeight = h;
		if (h > 0) {
			this.tableEl.style.setProperty("--geneo-table-thead-h", `${h}px`);
		}
	}

	_handleSortClick(e) {
		const btn = e.target.closest(".table-sort-btn");
		if (!btn) return;
		const nextMode = btn.getAttribute("data-sort");
		if (nextMode !== "generations" && nextMode !== "alphabetical") return;
		if (nextMode === this.sortMode) return;

		this.setSortMode(nextMode, true);
	}

	_handleTableClick(e) {
		const groupBtn = e.target.closest(".geneo-table-group-btn");
		if (groupBtn) {
			const tbody = groupBtn.closest("tbody.geneo-table-group");
			const keyStr = tbody?.dataset?.genGroup;
			if (keyStr !== undefined) {
				this.toggleGroup(keyStr);
			}
			return;
		}

		// Клік по рядку (поза посиланням імені/кнопкою) синхронізує хлібні крихти та активну особу в таблиці
		if (e.target.closest("a, button, .js-open-person-popup")) return;
		if (typeof window !== "undefined" && window.getSelection?.()?.toString().trim()) return;

		const row = e.target.closest('tr.table-person-row[data-navigable="1"]');
		const personId = row?.dataset?.personId;
		if (!personId) return;

		if (String(personId) === String(this._activePersonId)) {
			this.focusPerson(personId, { scroll: false, pulse: true, announce: false });
			return;
		}

		if (typeof this.callbacks?.onSelectPerson === "function") {
			this._suppressNextScrollForId = String(personId);
			this.callbacks.onSelectPerson(personId);
		} else {
			this.focusPerson(personId, { scroll: false, pulse: true, announce: false });
		}
	}

	_handleBulkToggleClick() {
		if (this.sortMode !== "generations" || this._genGroups.length === 0) return;
		const allCollapsed = this._areAllGroupsCollapsed();
		this.setAllGroupsCollapsed(!allCollapsed, true);
	}

	_handleGenOrderClick() {
		if (this.sortMode !== "generations" || this._genGroups.length === 0) return;
		this.setGenOrder(this.genOrder === "oldest" ? "newest" : "oldest", true);
	}

	setGenOrder(order, announce = false) {
		if (order !== "oldest" && order !== "newest") return;
		if (this.genOrder === order) return;
		this.genOrder = order;
		this._applyCurrentOrder(announce);
		if (this._activePersonId) {
			this.focusPerson(this._activePersonId, { scroll: true, behavior: "smooth", pulse: false, announce: false });
		}
	}

	_getOrderedGenGroups() {
		const isNewestFirst = this.genOrder === "newest";
		return [...this._genGroups].sort((a, b) => {
			if (a.key === null && b.key === null) return 0;
			if (a.key === null) return 1;
			if (b.key === null) return -1;
			return isNewestFirst ? a.key - b.key : b.key - a.key;
		});
	}

	_syncGenOrderState() {
		if (!this.genOrderBtn) return;
		const shouldShow = this.sortMode === "generations" && this._genGroups.length > 0;
		this.genOrderBtn.classList.toggle("hidden", !shouldShow);
		if (!shouldShow) return;

		const isNewestFirst = this.genOrder === "newest";
		const label = isNewestFirst
			? this._t("table.genOrderNewest", "Нові → Давні")
			: this._t("table.genOrderOldest", "Давні → Нові");
		const title = isNewestFirst
			? this._t("table.genOrderTitleNewest", "Порядок поколінь: від найновіших до найдавніших (натисніть, щоб змінити)")
			: this._t("table.genOrderTitleOldest", "Порядок поколінь: від найдавніших до найновіших (натисніть, щоб змінити)");
		const iconClass = isNewestFirst ? "ri-sort-asc" : "ri-sort-desc";

		this.genOrderBtn.setAttribute("aria-pressed", isNewestFirst ? "true" : "false");
		this.genOrderBtn.setAttribute("title", title);
		this.genOrderBtn.setAttribute("aria-label", title);
		const iconEl = this.genOrderBtn.querySelector("i");
		const spanEl = this.genOrderBtn.querySelector("span");
		if (iconEl) iconEl.className = iconClass;
		if (spanEl) spanEl.textContent = label;
	}

	_areAllGroupsCollapsed() {
		if (this._genGroups.length === 0) return false;
		for (let i = 0; i < this._genGroups.length; i++) {
			if (!this._collapsedGroups.has(this._genGroups[i].keyStr)) {
				return false;
			}
		}
		return true;
	}

	_applyGroupCollapsedState(group, collapsed, animateExpand = false) {
		group.tbody.classList.toggle("is-collapsed", collapsed);
		group.toggleBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");

		if (animateExpand && !collapsed) {
			group.tbody.classList.remove("is-expanding");
			// Примусовий reflow для коректного перезапуску анімації
			void group.tbody.offsetWidth;
			group.tbody.classList.add("is-expanding");
			setTimeout(() => {
				group.tbody.classList.remove("is-expanding");
			}, 190);
		} else {
			group.tbody.classList.remove("is-expanding");
		}
	}

	toggleGroup(keyStr) {
		const group = this._genGroups.find((g) => g.keyStr === String(keyStr));
		if (!group) return;
		const nextCollapsed = !this._collapsedGroups.has(group.keyStr);
		if (nextCollapsed) {
			this._collapsedGroups.add(group.keyStr);
		} else {
			this._collapsedGroups.delete(group.keyStr);
		}
		this._applyGroupCollapsedState(group, nextCollapsed, !nextCollapsed);
		this._syncBulkToggleState();
	}

	setAllGroupsCollapsed(collapsed, announce = false) {
		for (let i = 0; i < this._genGroups.length; i++) {
			const group = this._genGroups[i];
			const wasCollapsed = this._collapsedGroups.has(group.keyStr);
			if (collapsed) {
				this._collapsedGroups.add(group.keyStr);
			} else {
				this._collapsedGroups.delete(group.keyStr);
			}
			this._applyGroupCollapsedState(group, collapsed, !collapsed && wasCollapsed);
		}
		this._syncBulkToggleState();

		if (announce && this.statusEl) {
			const msg = collapsed
				? this._t("table.statusAllCollapsed", "Усі покоління згорнуто")
				: this._t("table.statusAllExpanded", "Усі покоління розгорнуто");
			this.statusEl.textContent = msg;
		}
	}

	_syncBulkToggleState() {
		if (!this.bulkToggleBtn) return;
		const shouldShow = this.sortMode === "generations" && this._genGroups.length > 0;
		this.bulkToggleBtn.classList.toggle("hidden", !shouldShow);
		if (!shouldShow) return;

		const allCollapsed = this._areAllGroupsCollapsed();
		const label = allCollapsed
			? this._t("table.expandAll", "Розгорнути все")
			: this._t("table.collapseAll", "Згорнути все");
		const iconClass = allCollapsed ? "ri-expand-up-down-line" : "ri-contract-up-down-line";

		this.bulkToggleBtn.setAttribute("aria-pressed", allCollapsed ? "true" : "false");
		this.bulkToggleBtn.setAttribute("title", label);
		const iconEl = this.bulkToggleBtn.querySelector("i");
		const spanEl = this.bulkToggleBtn.querySelector("span");
		if (iconEl) iconEl.className = iconClass;
		if (spanEl) spanEl.textContent = label;
	}

	_handleLanguageChange() {
		this._datasetSignature = null;
		this._buildShell();
		if (this.container && !this.container.classList.contains("hidden")) {
			this.render(this.lineageMode, this._activePersonId, {
				scroll: Boolean(this._activePersonId),
				behavior: "auto",
				pulse: false,
			});
		}
	}

	setLineageMode(mode) {
		const normalized = mode || "all";
		if (this.lineageMode === normalized) return;
		this.lineageMode = normalized;
		this._datasetSignature = null;
		if (this.container && !this.container.classList.contains("hidden")) {
			this.render(this.lineageMode, this._activePersonId, {
				scroll: Boolean(this._activePersonId),
				behavior: "auto",
				pulse: false,
			});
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
		if (this._activePersonId) {
			this.focusPerson(this._activePersonId, {
				scroll: true,
				behavior: "smooth",
				pulse: false,
				announce: false,
			});
		}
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

		// 3. Збір усіх унікальних прямих родичів із таблиці basic
		const seenIds = new Set();
		const items = [];

		const rawBasic = Array.isArray(db.basic) ? db.basic : [];
		const cId = COLUMNS.basic?.id || "person_id";
		const cSur = COLUMNS.basic?.surname || "surname";
		const cName = COLUMNS.basic?.name || "name";
		const cPat = COLUMNS.basic?.patronymic || "patronymic";
		const cGen = COLUMNS.basic?.gender || "gender";
		const cStat = COLUMNS.basic?.status || "status";
		const cPhoto = COLUMNS.basic?.photo || "photo_id";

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
			const rawPhoto =
				cleanValue(row[cPhoto] ?? row.photo_id ?? row.photo) ||
				cleanValue(id ? engine.people?.get(id)?.photo : "");
			const photoUrl = resolveRealPhotoUrl(rawPhoto);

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
			const rawStatusLower = String(row[cStat] ?? row.status ?? "").toLowerCase().trim();
			const isRestrictedStatus =
				id !== rootId &&
				(rawStatusLower.includes("isolated") ||
					rawStatusLower.includes("ізольован") ||
					rawStatusLower.includes("indirect") ||
					rawStatusLower.includes("непрям") ||
					rawStatusLower.includes("acquaintance") ||
					rawStatusLower.includes("знайом"));
			const isNavigable = isProfileAllowed && !isRestrictedStatus;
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
				photoUrl,
				birthText,
				deathText,
				status,
				source: "basic",
				isProfileAllowed,
				isNavigable,
				urlIdentifier,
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
		tr.className = "table-person-row geneo-table-row";
		tr.dataset.key = item.key;
		tr.dataset.status = item.status || "confirmed";
		if (item.id) {
			tr.dataset.personId = item.id;
		}
		if (item.isNavigable) {
			tr.dataset.navigable = "1";
		}
		const displayName = [item.surname, item.name, item.patronymic].filter(Boolean).join(" ").trim();
		if (displayName) {
			tr.dataset.displayName = displayName;
		}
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

		let nameHolder;
		if (item.id && item.isProfileAllowed) {
			nameHolder = document.createElement("a");
			nameHolder.className = "table-person-link";
			nameHolder.href = `?id=${encodeURIComponent(item.urlIdentifier)}&view=profile`;
		} else if (item.id) {
			nameHolder = document.createElement("a");
			nameHolder.className = "table-person-link js-open-person-popup";
			nameHolder.href = "#";
			nameHolder.dataset.id = item.id;
			nameHolder.dataset.source = item.source;
			nameHolder.addEventListener("click", (ev) => ev.preventDefault());
		} else {
			nameHolder = document.createElement("span");
			nameHolder.className = "table-person-link";
		}

		const createFallbackAvatar = () => {
			const fallback = document.createElement("span");
			fallback.className = `table-person-avatar table-person-avatar--fallback table-person-avatar--${genderCode}`;
			fallback.setAttribute("aria-hidden", "true");
			fallback.textContent = getPersonInitials(item.surname, item.name, item.patronymic);
			return fallback;
		};

		if (item.photoUrl) {
			const avatar = document.createElement("img");
			avatar.className = `table-person-avatar table-person-avatar--${genderCode}`;
			avatar.src = item.photoUrl;
			avatar.alt = "";
			avatar.width = 28;
			avatar.height = 28;
			avatar.loading = "lazy";
			avatar.decoding = "async";
			avatar.referrerPolicy = "no-referrer";
			avatar.addEventListener(
				"error",
				() => {
					avatar.replaceWith(createFallbackAvatar());
				},
				{ once: true },
			);
			nameHolder.appendChild(avatar);
		} else {
			nameHolder.appendChild(createFallbackAvatar());
		}

		const nameText = document.createElement("span");
		nameText.className = "table-person-name-text";
		if (item.surname && givenParts) {
			nameText.innerHTML = `<span class="table-person-surname">${escapeHtml(item.surname)}</span> <span class="table-person-given">${escapeHtml(givenParts)}</span>`;
		} else if (item.surname) {
			nameText.innerHTML = `<span class="table-person-surname">${escapeHtml(item.surname)}</span>`;
		} else if (givenParts) {
			nameText.innerHTML = `<span class="table-person-given">${escapeHtml(givenParts)}</span>`;
		} else {
			nameText.innerHTML = `<span class="table-person-given">${escapeHtml(unknownLabel)}</span>`;
		}

		nameHolder.appendChild(nameText);
		thName.appendChild(nameHolder);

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

	_createGenGroup(gen, rows) {
		const keyStr = gen === null ? "unknown" : String(gen);
		const isCollapsed = this._collapsedGroups.has(keyStr);

		const tbody = document.createElement("tbody");
		tbody.className = isCollapsed ? "geneo-table-group is-collapsed" : "geneo-table-group";
		tbody.dataset.genGroup = keyStr;

		const headerRow = document.createElement("tr");
		headerRow.className = "table-gen-header-row geneo-table-group-row";
		headerRow.dataset.genGroup = keyStr;

		const th = document.createElement("th");
		th.colSpan = 3;
		th.scope = "colgroup";

		const label = formatGenerationHeaderLabel(gen);
		const toggleBtn = document.createElement("button");
		toggleBtn.type = "button";
		toggleBtn.className = "geneo-table-group-btn";
		toggleBtn.setAttribute("aria-expanded", isCollapsed ? "false" : "true");
		toggleBtn.innerHTML = `
			<span class="geneo-table-group-title">
				<i class="ri-arrow-down-s-line geneo-table-chevron" aria-hidden="true"></i>
				<span>${escapeHtml(label)}</span>
			</span>
			<span class="geneo-table-count-badge">${rows.length}</span>
		`;

		th.appendChild(toggleBtn);
		headerRow.appendChild(th);
		tbody.appendChild(headerRow);

		return { key: gen, keyStr, tbody, headerRow, toggleBtn, rows };
	}

	_clearTableGroups() {
		for (let i = 0; i < this._genGroups.length; i++) {
			this._genGroups[i].tbody.remove();
		}
		this._genGroups = [];
		if (this.flatTbodyEl) {
			this.flatTbodyEl.innerHTML = "";
		}
	}

	_prepareRowsAndOrders() {
		this._clearTableGroups();
		this._records = this._buildDataset();
		this._rowMap.clear();
		this._hasFallbackIndex = false;

		// 1. Попередньо створюємо DOM-рядки для кожної особи
		for (let i = 0; i < this._records.length; i++) {
			const item = this._records[i];
			if (!item.hasExplicitIndex) this._hasFallbackIndex = true;
			this._rowMap.set(item.key, this._createPersonRowElement(item));
		}

		// 2. Групи за поколіннями (від найдавніших до найновіших) — кожне покоління у власному <tbody>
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

		const validKeyStrs = new Set();
		this._genGroups = [];
		for (let g = 0; g < sortedGenKeys.length; g++) {
			const genKey = sortedGenKeys[g];
			const groupItems = groupsMap.get(genKey);
			groupItems.sort((a, b) => compareGenealogicalIndex(a.indexDisplay, b.indexDisplay));

			const groupRows = new Array(groupItems.length);
			for (let j = 0; j < groupItems.length; j++) {
				groupRows[j] = this._rowMap.get(groupItems[j].key);
			}

			const groupObj = this._createGenGroup(genKey, groupRows);
			validKeyStrs.add(groupObj.keyStr);
			this._genGroups.push(groupObj);
		}

		// Очищуємо збережені ключі згорнутих поколінь, яких більше немає в наборі
		this._collapsedGroups.forEach((k) => {
			if (!validKeyStrs.has(k)) this._collapsedGroups.delete(k);
		});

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
		if (!this.tableEl || !this.flatTbodyEl) return;

		if (this._records.length === 0) {
			const emptyText = this._t("table.empty", "Немає записів для відображення");
			this.flatTbodyEl.classList.remove("hidden");
			this.flatTbodyEl.innerHTML = `<tr><td colspan="3" class="geneo-table-empty">${escapeHtml(emptyText)}</td></tr>`;
			if (this.countEl) this.countEl.textContent = "0";
			this._syncBulkToggleState();
			this._syncGenOrderState();
			return;
		}

		if (this.countEl) {
			this.countEl.textContent = String(this._records.length);
		}

		if (this.sortMode === "alphabetical") {
			// Ховаємо згруповані tbody, а рядки осіб переносимо в один плоский tbody без перестворення DOM
			for (let i = 0; i < this._genGroups.length; i++) {
				this._genGroups[i].tbody.classList.add("hidden");
			}
			this.flatTbodyEl.classList.remove("hidden");
			reorderNodes(this.flatTbodyEl, this._alphaOrder);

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
			this.flatTbodyEl.classList.add("hidden");
			const orderedGroups = this._getOrderedGenGroups();
			reorderNodes(
				this.tableEl,
				orderedGroups.map((g) => g.tbody),
			);

			let seq = 1;
			for (let g = 0; g < orderedGroups.length; g++) {
				const group = orderedGroups[g];
				group.tbody.classList.remove("hidden");
				if (group.rows.length > 0 && group.rows[0].parentNode !== group.tbody) {
					reorderNodes(group.tbody, [group.headerRow, ...group.rows]);
				}

				const isCollapsed = this._collapsedGroups.has(group.keyStr);
				this._applyGroupCollapsedState(group, isCollapsed, false);

				if (this._hasFallbackIndex) {
					for (let j = 0; j < group.rows.length; j++) {
						const row = group.rows[j];
						if (row.dataset.fallbackIndex === "1") {
							const idxCell = row.querySelector(".table-cell-index");
							if (idxCell) idxCell.textContent = String(seq);
						}
						seq++;
					}
				}
			}
		}

		this._syncBulkToggleState();
		this._syncGenOrderState();
		this._syncStickyHeaderOffset();

		if (announce && this.statusEl) {
			let key;
			let fallback;
			if (this.sortMode === "alphabetical") {
				key = "table.statusAlpha";
				fallback = `Відсортовано за алфавітом (прізвище), ${this._records.length} осіб`;
			} else if (this.genOrder === "newest") {
				key = "table.statusGroupedNewest";
				fallback = `Згруповано за поколіннями (від найновіших до найдавніших), ${this._records.length} осіб`;
			} else {
				key = "table.statusGrouped";
				fallback = `Згруповано за поколіннями (від найдавніших до найновіших), ${this._records.length} осіб`;
			}
			this.statusEl.textContent = this._t(key, fallback, { count: this._records.length });
		}
	}

	_cancelPendingScrollCorrection() {
		if (typeof this._cancelScrollAdjust === "function") {
			this._cancelScrollAdjust();
			this._cancelScrollAdjust = null;
		}
	}

	_resolvePersonRow(personId) {
		const raw = cleanValue(personId);
		if (!raw) return null;

		if (this._rowMap.has(raw)) {
			return { key: raw, row: this._rowMap.get(raw) };
		}

		if (this.engine) {
			const resolved = cleanValue(resolveRealId(raw, this.engine));
			if (resolved && this._rowMap.has(resolved)) {
				return { key: resolved, row: this._rowMap.get(resolved) };
			}
		}

		return null;
	}

	_getStickyTopOffset(row) {
		let offset = this._cachedTheadHeight || 0;
		if (!offset && this.theadEl) {
			const rect = this.theadEl.getBoundingClientRect ? this.theadEl.getBoundingClientRect() : null;
			offset = rect ? Math.round(rect.height) : 0;
			this._cachedTheadHeight = offset;
		}
		if (this.sortMode === "generations" && row) {
			const groupTbody = row.closest("tbody.geneo-table-group");
			const groupHeader = groupTbody?.querySelector(".geneo-table-group-row");
			if (groupHeader) {
				offset += groupHeader.getBoundingClientRect().height || 0;
			}
		}
		return Math.round(offset);
	}

	_scrollRowIntoView(row, { behavior = "smooth" } = {}) {
		const wrapper = this.wrapperEl;
		if (!row || !wrapper || !row.isConnected) return;

		this._cancelPendingScrollCorrection();

		const prefersReducedMotion =
			typeof window !== "undefined" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		let effectiveBehavior = prefersReducedMotion ? "auto" : behavior;

		const computeTargetScrollTop = () => {
			const wrapperRect = wrapper.getBoundingClientRect();
			const rowRect = row.getBoundingClientRect();
			const stickyOffset = this._getStickyTopOffset(row);
			const visibleHeight = Math.max(wrapper.clientHeight - stickyOffset, rowRect.height);
			const idealOffsetFromTop =
				stickyOffset + Math.max(16, Math.round((visibleHeight - rowRect.height) * 0.35));
			const rawTarget = wrapper.scrollTop + (rowRect.top - wrapperRect.top) - idealOffsetFromTop;
			const maxScrollTop = Math.max(0, wrapper.scrollHeight - wrapper.clientHeight);
			return Math.max(0, Math.min(maxScrollTop, Math.round(rawTarget)));
		};

		const isRowComfortablyVisible = () => {
			const wrapperRect = wrapper.getBoundingClientRect();
			const rowRect = row.getBoundingClientRect();
			const stickyOffset = this._getStickyTopOffset(row);
			const minTop = wrapperRect.top + stickyOffset + 8;
			const maxBottom = wrapperRect.bottom - 12;
			return rowRect.top >= minTop && rowRect.bottom <= maxBottom;
		};

		const initialTarget = computeTargetScrollTop();
		const scrollDistance = Math.abs(initialTarget - wrapper.scrollTop);
		// Для далеких стрибків (> 1.8 висоти таблиці) виконуємо миттєвий перехід,
		// щоб браузер не рендерив і не декодував сотні проміжних рядків із content-visibility: auto
		if (effectiveBehavior === "smooth" && scrollDistance > wrapper.clientHeight * 1.8) {
			effectiveBehavior = "auto";
		}

		let cancelled = false;
		let timeoutId = null;
		let rafId = null;
		let attemptsLeft = 2;

		const onUserInteract = () => {
			cleanup();
		};

		const onScrollEnd = () => {
			if (cancelled) return;
			if (timeoutId !== null) {
				clearTimeout(timeoutId);
				timeoutId = null;
			}
			verifyAndAdjust();
		};

		const cleanup = () => {
			if (cancelled) return;
			cancelled = true;
			if (timeoutId !== null) {
				clearTimeout(timeoutId);
				timeoutId = null;
			}
			if (rafId !== null) {
				cancelAnimationFrame(rafId);
				rafId = null;
			}
			wrapper.removeEventListener("wheel", onUserInteract);
			wrapper.removeEventListener("touchstart", onUserInteract);
			wrapper.removeEventListener("pointerdown", onUserInteract);
			wrapper.removeEventListener("scrollend", onScrollEnd);
			if (this._cancelScrollAdjust === cleanup) {
				this._cancelScrollAdjust = null;
			}
		};

		const verifyAndAdjust = () => {
			if (cancelled || !row.isConnected) {
				cleanup();
				return;
			}
			// Перевіряємо, чи рядок не змістився через content-visibility: auto після далекого скролу
			if (isRowComfortablyVisible() || attemptsLeft <= 0) {
				cleanup();
				return;
			}
			attemptsLeft--;
			const correctedTop = computeTargetScrollTop();
			const diff = Math.abs(wrapper.scrollTop - correctedTop);
			if (diff <= 6) {
				cleanup();
				return;
			}
			wrapper.scrollTo({ top: correctedTop, behavior: effectiveBehavior });
			scheduleVerification();
		};

		const scheduleVerification = () => {
			if (cancelled) return;
			if (effectiveBehavior === "auto") {
				rafId = requestAnimationFrame(() => {
					rafId = null;
					verifyAndAdjust();
				});
			} else {
				timeoutId = setTimeout(() => {
					timeoutId = null;
					verifyAndAdjust();
				}, 550);
			}
		};

		this._cancelScrollAdjust = cleanup;
		wrapper.addEventListener("wheel", onUserInteract, { passive: true });
		wrapper.addEventListener("touchstart", onUserInteract, { passive: true });
		wrapper.addEventListener("pointerdown", onUserInteract, { passive: true });
		if (effectiveBehavior === "smooth") {
			wrapper.addEventListener("scrollend", onScrollEnd);
		}

		wrapper.scrollTo({ top: initialTarget, behavior: effectiveBehavior });
		scheduleVerification();
	}

	/**
	 * Підсвічує цільову особу в таблиці, автоматично розгортає її покоління (якщо згорнуте)
	 * та прокручує контейнер таблиці до відповідного рядка.
	 * @param {string|null} personId
	 * @param {object} options
	 * @returns {boolean}
	 */
	focusPerson(personId, options = {}) {
		const {
			scroll = true,
			behavior = "smooth",
			pulse = true,
			announce = false,
		} = options;

		if (this._pulseRafId !== null) {
			cancelAnimationFrame(this._pulseRafId);
			this._pulseRafId = null;
		}
		if (this._pulseTimer) {
			clearTimeout(this._pulseTimer);
			this._pulseTimer = null;
		}

		if (this._activeRowEl) {
			this._activeRowEl.classList.remove("is-active-person", "is-target-pulse");
			this._activeRowEl.removeAttribute("aria-current");
			this._activeRowEl = null;
		}

		const match = this._resolvePersonRow(personId);
		if (!match) {
			this._activePersonId = null;
			return false;
		}

		const { key, row } = match;
		this._activePersonId = key;
		this._activeRowEl = row;

		// Якщо режим "За поколіннями" і група цільової особи згорнута — розгортаємо її перед скролом
		if (this.sortMode === "generations") {
			const groupTbody = row.closest("tbody.geneo-table-group");
			const groupKey = groupTbody?.dataset?.genGroup;
			if (groupKey !== undefined && this._collapsedGroups.has(groupKey)) {
				const group = this._genGroups.find((g) => g.keyStr === groupKey);
				if (group) {
					this._collapsedGroups.delete(groupKey);
					this._applyGroupCollapsedState(group, false, true);
					this._syncBulkToggleState();
				}
			}
		}

		row.classList.add("is-active-person");
		row.setAttribute("aria-current", "true");

		if (pulse) {
			row.classList.remove("is-target-pulse");
			this._pulseRafId = requestAnimationFrame(() => {
				this._pulseRafId = null;
				if (!row.isConnected || this._activeRowEl !== row) return;
				row.classList.add("is-target-pulse");
				this._pulseTimer = setTimeout(() => {
					row.classList.remove("is-target-pulse");
					this._pulseTimer = null;
				}, 1400);
			});
		}

		if (scroll) {
			this._scrollRowIntoView(row, { behavior });
		}

		if (announce && this.statusEl) {
			const personName = row.dataset.displayName || key;
			this.statusEl.textContent = this._t(
				"table.statusFocused",
				`Показано в таблиці: ${personName}`,
				{ name: personName },
			);
		}

		return true;
	}

	/**
	 * Рендерить таблицю роду (перевикористовує кеш рядків, якщо набір даних не змінився).
	 * @param {string|null} lineageMode
	 * @param {string|null|undefined} activePersonId
	 * @param {object} focusOptions
	 */
	render(lineageMode = null, activePersonId = undefined, focusOptions = {}) {
		if (!this.engine || !this.container) return;
		if (!this._isDomBuilt) this._buildShell();

		if (lineageMode !== null) {
			this.lineageMode = lineageMode || "all";
		}

		const basicLen = this.engine?.db?.basic?.length || 0;
		const sig = `${i18n.lang}:${this.lineageMode}:${basicLen}`;

		if (this._datasetSignature !== sig) {
			this._datasetSignature = sig;
			this._prepareRowsAndOrders();
			this._applyCurrentOrder(false);
		} else {
			this._syncStickyHeaderOffset();
		}

		const targetId = activePersonId !== undefined ? activePersonId : this._activePersonId;
		if (targetId) {
			const resolvedTarget = cleanValue(resolveRealId(targetId, this.engine)) || cleanValue(targetId);
			const suppressScroll =
				this._suppressNextScrollForId !== null &&
				(this._suppressNextScrollForId === cleanValue(targetId) ||
					this._suppressNextScrollForId === resolvedTarget);
			this._suppressNextScrollForId = null;

			this.focusPerson(targetId, {
				...focusOptions,
				scroll: suppressScroll ? false : (focusOptions.scroll ?? true),
			});
		}
	}

	destroy() {
		this._cancelPendingScrollCorrection();
		if (this._pulseRafId !== null) {
			cancelAnimationFrame(this._pulseRafId);
			this._pulseRafId = null;
		}
		if (this._pulseTimer) {
			clearTimeout(this._pulseTimer);
			this._pulseTimer = null;
		}
		document.removeEventListener("i18n:languageChanged", this._handleLanguageChange);
		window.removeEventListener("resize", this._syncStickyHeaderOffset);
		if (this._theadResizeObserver) {
			this._theadResizeObserver.disconnect();
			this._theadResizeObserver = null;
		}
		if (this.sortToggleEl) {
			this.sortToggleEl.removeEventListener("click", this._handleSortClick);
		}
		if (this.bulkToggleBtn) {
			this.bulkToggleBtn.removeEventListener("click", this._handleBulkToggleClick);
		}
		if (this.genOrderBtn) {
			this.genOrderBtn.removeEventListener("click", this._handleGenOrderClick);
		}
		if (this.tableEl) {
			this.tableEl.removeEventListener("click", this._handleTableClick);
		}
		this._clearTableGroups();
		this._rowMap.clear();
		this._collapsedGroups.clear();
		this._activeRowEl = null;
		this._activePersonId = null;
	}
}
