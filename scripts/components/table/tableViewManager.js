// ./scripts/components/table/tableViewManager.js

import { COLUMNS } from "../../core/dbSchema.js";
import { i18n } from "../../core/i18n.js";
import { escapeHtml } from "../../utils/helpers.js";
import { normalizeGender } from "../../utils/genderUtils.js";
import { getAvatarUrl, getEffectiveStatusMap, resolveRealId, resolveStatus } from "../../utils/personUtils.js";
import { ensureIndexes } from "../../utils/profileUtils.js";

const CYRILLIC_COLLATOR = new Intl.Collator("uk", {
	sensitivity: "base",
	numeric: true,
});

const NATURAL_INDEX_COLLATOR = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: "base",
});

const VIRTUAL_OVERSCAN = 10;
const COMPACT_BREAKPOINT = 600;
const DEFAULT_GROUP_HEIGHT_DESKTOP = 38;
const DEFAULT_GROUP_HEIGHT_COMPACT = 40;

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

		// Легковагові структури даних (без масового попереднього створення DOM)
		this._records = [];
		this._recordMap = new Map();
		this._genGroups = []; // [{ key, keyStr, label, items }]
		this._genGroupByKey = new Map();
		this._alphaItems = [];
		this._collapsedGroups = new Set();
		this._hasFallbackIndex = false;

		// Стан віртуалізації
		this._virtualItems = [];
		this._virtualIndexByKey = new Map();
		this._groupHeaderIndexByKey = new Map();
		this._measuredHeights = new Map();
		this._heights = new Float64Array(0);
		this._offsets = new Float64Array(1);
		this._totalHeight = 0;
		this._mountedRows = new Map();
		this._renderedStart = -1;
		this._renderedEnd = -1;
		this._scrollRafId = null;
		this._wrapperWidth = 0;
		this._isCompact = false;
		this._pinnedGroupKey = null;
		this._isPrinting = false;
		this._suppressAnchorAdjust = false;

		// Стан активної особи та анімації підсвічування
		this._isDomBuilt = false;
		this._theadResizeObserver = null;
		this._wrapperResizeObserver = null;
		this._activePersonId = null;
		this._pulsePersonId = null;
		this._suppressNextScrollForId = null;
		this._pulseTimer = null;
		this._pulseRafId = null;
		this._cachedTheadHeight = 0;
		this._cancelScrollAdjust = null;
		this._i18nCache = null;

		this._handleSortClick = this._handleSortClick.bind(this);
		this._handleGenOrderClick = this._handleGenOrderClick.bind(this);
		this._handleBulkToggleClick = this._handleBulkToggleClick.bind(this);
		this._handleTableClick = this._handleTableClick.bind(this);
		this._handlePinnedGroupClick = this._handlePinnedGroupClick.bind(this);
		this._handleWrapperScroll = this._handleWrapperScroll.bind(this);
		this._handleLanguageChange = this._handleLanguageChange.bind(this);
		this._syncStickyHeaderOffset = this._syncStickyHeaderOffset.bind(this);
		this._handleWrapperResize = this._handleWrapperResize.bind(this);
		this._handleBeforePrint = this._handleBeforePrint.bind(this);
		this._handleAfterPrint = this._handleAfterPrint.bind(this);

		document.addEventListener("i18n:languageChanged", this._handleLanguageChange);
		window.addEventListener("resize", this._syncStickyHeaderOffset);
		window.addEventListener("beforeprint", this._handleBeforePrint);
		window.addEventListener("afterprint", this._handleAfterPrint);
		this._buildShell();
	}

	_t(key, fallback, params) {
		const val = i18n.t(key, params);
		return val && val !== key ? val : fallback;
	}

	_refreshI18nCache() {
		this._i18nCache = {
			unknownLabel: this._t("common.unknown", "Невідомо"),
			bornShort: this._t("table.bornShort", "н."),
			diedShort: this._t("table.diedShort", "п."),
			birthTitle: this._t("events.birth", "Народження"),
			deathTitle: this._t("events.death", "Смерть"),
		};
	}

	_buildShell() {
		if (!this.container) return;

		if (this._theadResizeObserver) {
			this._theadResizeObserver.disconnect();
			this._theadResizeObserver = null;
		}
		if (this._wrapperResizeObserver) {
			this._wrapperResizeObserver.disconnect();
			this._wrapperResizeObserver = null;
		}
		if (this.wrapperEl) {
			this.wrapperEl.removeEventListener("scroll", this._handleWrapperScroll);
		}
		if (this.pinnedGroupBtn) {
			this.pinnedGroupBtn.removeEventListener("click", this._handlePinnedGroupClick);
		}

		this._refreshI18nCache();
		this._mountedRows.clear();
		this._renderedStart = -1;
		this._renderedEnd = -1;
		this._pinnedGroupKey = null;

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
					<div id="geneo-table-pinned-group" class="geneo-table-pinned-group hidden" aria-hidden="true">
						<div class="geneo-table-pinned-group-inner" id="geneo-table-pinned-group-inner">
							<button type="button" class="geneo-table-group-btn" id="geneo-table-pinned-group-btn" aria-expanded="true">
								<span class="geneo-table-group-title">
									<i class="ri-arrow-down-s-line geneo-table-chevron" aria-hidden="true"></i>
									<span id="geneo-table-pinned-group-label"></span>
								</span>
								<span class="geneo-table-count-badge" id="geneo-table-pinned-group-count"></span>
							</button>
						</div>
					</div>
					<table class="geneo-table" id="geneo-people-table" aria-rowcount="0">
						<caption id="table-view-caption" class="geneo-visually-hidden">${escapeHtml(captionText)}</caption>
						<thead id="geneo-table-head">
							<tr>
								<th scope="col" class="table-col-index">${escapeHtml(colIndex)}</th>
								<th scope="col" class="table-col-name">${escapeHtml(colFullName)}</th>
								<th scope="col" class="table-col-vitals">${escapeHtml(colBirthDeath)}</th>
							</tr>
						</thead>
						<tbody id="geneo-table-body">
							<tr class="table-virtual-spacer" id="geneo-table-spacer-top" aria-hidden="true"><td colspan="3"></td></tr>
							<tr class="table-virtual-spacer" id="geneo-table-spacer-bottom" aria-hidden="true"><td colspan="3"></td></tr>
						</tbody>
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
		this.tbodyEl = this.container.querySelector("#geneo-table-body");
		this.spacerTopEl = this.container.querySelector("#geneo-table-spacer-top");
		this.spacerBottomEl = this.container.querySelector("#geneo-table-spacer-bottom");
		this.pinnedGroupEl = this.container.querySelector("#geneo-table-pinned-group");
		this.pinnedGroupInnerEl = this.container.querySelector("#geneo-table-pinned-group-inner");
		this.pinnedGroupBtn = this.container.querySelector("#geneo-table-pinned-group-btn");
		this.pinnedGroupLabelEl = this.container.querySelector("#geneo-table-pinned-group-label");
		this.pinnedGroupCountEl = this.container.querySelector("#geneo-table-pinned-group-count");
		this.sortToggleEl = this.container.querySelector(".table-sort-toggle");
		this.bulkToggleBtn = this.container.querySelector("#table-btn-bulk-toggle");
		this.genOrderBtn = this.container.querySelector("#table-btn-gen-order");

		this._syncResponsiveLabels();
		this._syncStickyHeaderOffset();

		if (typeof ResizeObserver !== "undefined") {
			if (this.theadEl) {
				this._theadResizeObserver = new ResizeObserver(this._syncStickyHeaderOffset);
				this._theadResizeObserver.observe(this.theadEl);
			}
			if (this.wrapperEl) {
				this._wrapperResizeObserver = new ResizeObserver(this._handleWrapperResize);
				this._wrapperResizeObserver.observe(this.wrapperEl);
			}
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
		if (this.pinnedGroupBtn) {
			this.pinnedGroupBtn.addEventListener("click", this._handlePinnedGroupClick);
		}
		if (this.wrapperEl) {
			this.wrapperEl.addEventListener("scroll", this._handleWrapperScroll, { passive: true });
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
			if (this.wrapperEl) {
				this.wrapperEl.style.setProperty("--geneo-table-thead-h", `${h}px`);
			}
		}
	}

	_handleWrapperResize(entries) {
		if (!this.wrapperEl || this.container?.classList.contains("hidden")) return;
		const entry = Array.isArray(entries) && entries[0];
		const width = entry?.contentRect?.width ?? this.wrapperEl.clientWidth ?? 0;
		if (width <= 0) return;

		const prevWidth = this._wrapperWidth;
		const nextCompact = width < COMPACT_BREAKPOINT;
		const widthChanged = Math.abs(width - prevWidth) >= 24;
		const modeChanged = nextCompact !== this._isCompact;

		this._wrapperWidth = width;
		this._isCompact = nextCompact;

		if (prevWidth > 0 && (widthChanged || modeChanged)) {
			this._measuredHeights.clear();
			this._recomputeOffsets();
			this._syncStickyHeaderOffset();
			this._renderVirtualWindow(true);
		}
	}

	_handleWrapperScroll() {
		if (this._scrollRafId !== null) return;
		this._scrollRafId = requestAnimationFrame(() => {
			this._scrollRafId = null;
			this._renderVirtualWindow(false);
		});
	}

	_handleBeforePrint() {
		if (!this.container || this.container.classList.contains("hidden")) return;
		this._isPrinting = true;
		this._renderAllForPrint();
	}

	_handleAfterPrint() {
		if (!this._isPrinting) return;
		this._isPrinting = false;
		this._clearMountedRows();
		this._renderVirtualWindow(true);
	}

	_handleSortClick(e) {
		const btn = e.target.closest(".table-sort-btn");
		if (!btn) return;
		const nextMode = btn.getAttribute("data-sort");
		if (nextMode !== "generations" && nextMode !== "alphabetical") return;
		if (nextMode === this.sortMode) return;

		this.setSortMode(nextMode, true);
	}

	_handlePinnedGroupClick() {
		if (!this._pinnedGroupKey) return;
		const keyStr = this._pinnedGroupKey;
		this.toggleGroup(keyStr, { scrollToHeader: true });
	}

	_handleTableClick(e) {
		const groupBtn = e.target.closest(".geneo-table-group-btn");
		if (groupBtn) {
			const groupRow = groupBtn.closest("tr.geneo-table-group-row");
			const keyStr = groupRow?.dataset?.genGroup;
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
			this.focusPerson(this._activePersonId, { scroll: true, behavior: "auto", pulse: false, announce: false });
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

	toggleGroup(keyStr, { scrollToHeader = false } = {}) {
		const group = this._genGroupByKey.get(String(keyStr));
		if (!group) return;

		const nextCollapsed = !this._collapsedGroups.has(group.keyStr);
		if (nextCollapsed) {
			this._collapsedGroups.add(group.keyStr);
		} else {
			this._collapsedGroups.delete(group.keyStr);
		}

		// Оновлюємо стан кнопки наявного в DOM заголовка групи
		const mountedHeader = this._mountedRows.get(`grp:${group.keyStr}`);
		if (mountedHeader) {
			mountedHeader.classList.toggle("is-collapsed", nextCollapsed);
			const btn = mountedHeader.querySelector(".geneo-table-group-btn");
			if (btn) btn.setAttribute("aria-expanded", nextCollapsed ? "false" : "true");
		}

		this._rebuildVirtualList();
		if (scrollToHeader && this.wrapperEl) {
			const headerIdx = this._groupHeaderIndexByKey.get(group.keyStr);
			if (headerIdx !== undefined) {
				this.wrapperEl.scrollTop = Math.max(0, Math.round(this._offsets[headerIdx]));
			}
		}
		this._renderVirtualWindow(true);
		this._syncBulkToggleState();
	}

	setAllGroupsCollapsed(collapsed, announce = false) {
		for (let i = 0; i < this._genGroups.length; i++) {
			const group = this._genGroups[i];
			if (collapsed) {
				this._collapsedGroups.add(group.keyStr);
			} else {
				this._collapsedGroups.delete(group.keyStr);
			}
		}

		// Оновлюємо вже змонтовані заголовки груп
		for (const [key, rowEl] of this._mountedRows) {
			if (!key.startsWith("grp:")) continue;
			rowEl.classList.toggle("is-collapsed", collapsed);
			const btn = rowEl.querySelector(".geneo-table-group-btn");
			if (btn) btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
		}

		this._rebuildVirtualList();
		if (this.wrapperEl && this.wrapperEl.scrollTop > this._totalHeight) {
			this.wrapperEl.scrollTop = 0;
		}
		this._renderVirtualWindow(true);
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
		this._measuredHeights.clear();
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
		this._measuredHeights.clear();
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
				behavior: "auto",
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

			// Фаза 1: прямі предки (лише вгору по parentsOf).
			// Запобігає потраплянню прямих предків у чуже покоління через подружні
			// або дочірні зв'язки інших предків при редукції предків (pedigree collapse).
			const ancQueue = [startId];
			for (let head = 0; head < ancQueue.length; head++) {
				const cur = ancQueue[head];
				const g = genMap.get(cur);
				const ps = parentsOf.get(cur);
				if (ps) {
					ps.forEach((p) => {
						if (!genMap.has(p)) {
							genMap.set(p, g + 1);
							ancQueue.push(p);
						}
					});
				}
			}

			// Фаза 2: прямі нащадки (лише вниз по childrenOf від startId).
			const descQueue = [startId];
			for (let head = 0; head < descQueue.length; head++) {
				const cur = descQueue[head];
				const g = genMap.get(cur);
				const cs = childrenOf.get(cur);
				if (cs) {
					cs.forEach((c) => {
						if (!genMap.has(c)) {
							genMap.set(c, g - 1);
							descQueue.push(c);
						}
					});
				}
			}

			// Фаза 3: бічні родичі, подружжя та інші зв'язані вузли (для GEDCOM / непрямих гілок).
			const queue = ancQueue.concat(descQueue.slice(1));
			for (let head = 0; head < queue.length; head++) {
				const cur = queue[head];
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
	 * Збирає повний набір даних по всіх особах усіх поколінь за O(N).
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

		// 3. Збір усіх унікальних прямих родичів із таблиці basic (прямо з row за O(1))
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
		const cSlug = COLUMNS.basic?.slug || "slug";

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
			const slug = cleanValue(row[cSlug] ?? row.profile_slug ?? row.slug);
			const urlIdentifier = isProfileAllowed ? (slug || id) : id;

			items.push({
				key: id || `row_${items.length + 1}`,
				id,
				indexDisplay: id || String(items.length + 1),
				hasExplicitIndex: Boolean(id),
				surname,
				name,
				patronymic,
				givenParts: [name, patronymic].filter(Boolean).join(" "),
				displayName: [surname, name, patronymic].filter(Boolean).join(" ").trim(),
				initials: getPersonInitials(surname, name, patronymic),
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
				groupKeyStr: "unknown",
			});
		}

		// 4. Присвоєння покоління кожній особі
		const allIds = items.map((item) => item.id).filter(Boolean);
		const genMap = this._computeGenerations(rootId, allIds);
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			const g = item.id && genMap.has(item.id) ? genMap.get(item.id) : null;
			item.generation = g;
			item.groupKeyStr = g === null ? "unknown" : String(g);
		}

		return items;
	}

	_createPersonRowElement(item, seqIndex) {
		const strings = this._i18nCache || {
			unknownLabel: "Невідомо",
			bornShort: "н.",
			diedShort: "п.",
			birthTitle: "Народження",
			deathTitle: "Смерть",
		};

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
		if (item.displayName) {
			tr.dataset.displayName = item.displayName;
		}
		if (!item.hasExplicitIndex) {
			tr.dataset.fallbackIndex = "1";
		}
		if (item.generation !== null) {
			tr.dataset.generation = String(item.generation);
		}

		const tdIndex = document.createElement("td");
		tdIndex.className = "table-cell-index";
		tdIndex.textContent = item.hasExplicitIndex ? item.indexDisplay : String(seqIndex || item.indexDisplay);

		const thName = document.createElement("th");
		thName.scope = "row";
		thName.className = "table-cell-name";

		const genderCode = item.gender === "f" ? "f" : item.gender === "m" ? "m" : "u";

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
			fallback.textContent = item.initials;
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
		if (item.surname) {
			const surSpan = document.createElement("span");
			surSpan.className = "table-person-surname";
			surSpan.textContent = item.surname;
			nameText.appendChild(surSpan);
			if (item.givenParts) {
				nameText.appendChild(document.createTextNode(" "));
				const givenSpan = document.createElement("span");
				givenSpan.className = "table-person-given";
				givenSpan.textContent = item.givenParts;
				nameText.appendChild(givenSpan);
			}
		} else {
			const givenSpan = document.createElement("span");
			givenSpan.className = "table-person-given";
			givenSpan.textContent = item.givenParts || strings.unknownLabel;
			nameText.appendChild(givenSpan);
		}

		nameHolder.appendChild(nameText);
		thName.appendChild(nameHolder);

		const tdVitals = document.createElement("td");
		tdVitals.className = "table-cell-vitals";

		if (item.birthText || item.deathText) {
			const vitalsWrap = document.createElement("div");
			vitalsWrap.className = "table-vitals";

			if (item.birthText) {
				const line = document.createElement("div");
				line.className = "table-vital-line";
				const mark = document.createElement("span");
				mark.className = "table-vital-mark";
				mark.title = strings.birthTitle;
				mark.textContent = strings.bornShort;
				const text = document.createElement("span");
				text.className = "table-vital-text";
				text.textContent = item.birthText;
				line.append(mark, text);
				vitalsWrap.appendChild(line);
			}
			if (item.deathText) {
				const line = document.createElement("div");
				line.className = "table-vital-line";
				const mark = document.createElement("span");
				mark.className = "table-vital-mark";
				mark.title = strings.deathTitle;
				mark.textContent = strings.diedShort;
				const text = document.createElement("span");
				text.className = "table-vital-text";
				text.textContent = item.deathText;
				line.append(mark, text);
				vitalsWrap.appendChild(line);
			}
			tdVitals.appendChild(vitalsWrap);
		} else {
			const emptySpan = document.createElement("span");
			emptySpan.className = "table-vital-empty";
			emptySpan.setAttribute("aria-label", strings.unknownLabel);
			emptySpan.textContent = "—";
			tdVitals.appendChild(emptySpan);
		}

		tr.append(tdIndex, thName, tdVitals);
		return tr;
	}

	_createGroupHeaderRowElement(group, isCollapsed) {
		const tr = document.createElement("tr");
		tr.className = isCollapsed
			? "table-gen-header-row geneo-table-group-row is-collapsed"
			: "table-gen-header-row geneo-table-group-row";
		tr.dataset.genGroup = group.keyStr;

		const th = document.createElement("th");
		th.colSpan = 3;
		th.scope = "colgroup";

		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "geneo-table-group-btn";
		btn.setAttribute("aria-expanded", isCollapsed ? "false" : "true");

		const titleSpan = document.createElement("span");
		titleSpan.className = "geneo-table-group-title";
		const chevron = document.createElement("i");
		chevron.className = "ri-arrow-down-s-line geneo-table-chevron";
		chevron.setAttribute("aria-hidden", "true");
		const labelSpan = document.createElement("span");
		labelSpan.textContent = group.label;
		titleSpan.append(chevron, labelSpan);

		const badge = document.createElement("span");
		badge.className = "geneo-table-count-badge";
		badge.textContent = String(group.items.length);

		btn.append(titleSpan, badge);
		th.appendChild(btn);
		tr.appendChild(th);
		return tr;
	}

	_clearMountedRows() {
		for (const rowEl of this._mountedRows.values()) {
			rowEl.remove();
		}
		this._mountedRows.clear();
		if (this.tbodyEl) {
			const emptyRows = this.tbodyEl.querySelectorAll("tr.geneo-table-empty-row");
			for (let i = 0; i < emptyRows.length; i++) emptyRows[i].remove();
		}
		this._renderedStart = -1;
		this._renderedEnd = -1;
	}

	_prepareRowsAndOrders() {
		this._clearMountedRows();
		this._measuredHeights.clear();
		this._refreshI18nCache();

		this._records = this._buildDataset();
		this._recordMap.clear();
		this._hasFallbackIndex = false;

		for (let i = 0; i < this._records.length; i++) {
			const item = this._records[i];
			if (!item.hasExplicitIndex) this._hasFallbackIndex = true;
			this._recordMap.set(item.key, item);
		}

		// 1. Групи за поколіннями (від найдавніших до найновіших)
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
			return b - a;
		});

		const validKeyStrs = new Set();
		this._genGroups = [];
		this._genGroupByKey.clear();
		for (let g = 0; g < sortedGenKeys.length; g++) {
			const genKey = sortedGenKeys[g];
			const groupItems = groupsMap.get(genKey);
			groupItems.sort((a, b) => compareGenealogicalIndex(a.indexDisplay, b.indexDisplay));

			const keyStr = genKey === null ? "unknown" : String(genKey);
			const groupObj = {
				key: genKey,
				keyStr,
				label: formatGenerationHeaderLabel(genKey),
				items: groupItems,
			};
			validKeyStrs.add(keyStr);
			this._genGroups.push(groupObj);
			this._genGroupByKey.set(keyStr, groupObj);
		}

		this._collapsedGroups.forEach((k) => {
			if (!validKeyStrs.has(k)) this._collapsedGroups.delete(k);
		});

		// 2. Плоский алфавітний порядок за прізвищем (locale-aware кириличне сортування)
		this._alphaItems = [...this._records].sort((a, b) => {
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
	}

	_estimateEntryHeight(entry) {
		const measured = this._measuredHeights.get(entry.key);
		if (measured > 0) return measured;

		if (entry.type === "group") {
			return this._isCompact ? DEFAULT_GROUP_HEIGHT_COMPACT : DEFAULT_GROUP_HEIGHT_DESKTOP;
		}
		const hasBoth = Boolean(entry.item.birthText && entry.item.deathText);
		const hasAny = Boolean(entry.item.birthText || entry.item.deathText);
		if (this._isCompact) {
			return hasBoth ? 116 : hasAny ? 96 : 78;
		}
		return hasBoth ? 58 : 48;
	}

	_recomputeOffsets() {
		const items = this._virtualItems;
		const n = items.length;
		const heights = new Float64Array(n);
		const offsets = new Float64Array(n + 1);
		let acc = 0;

		for (let i = 0; i < n; i++) {
			offsets[i] = acc;
			const h = this._estimateEntryHeight(items[i]);
			heights[i] = h;
			acc += h;
		}
		offsets[n] = acc;

		this._heights = heights;
		this._offsets = offsets;
		this._totalHeight = acc;
	}

	_findIndexAtOffset(y) {
		const n = this._virtualItems.length;
		if (n === 0) return 0;
		if (y <= 0) return 0;
		if (y >= this._totalHeight) return n - 1;

		let lo = 0;
		let hi = n - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >>> 1;
			if (this._offsets[mid] <= y) {
				lo = mid;
			} else {
				hi = mid - 1;
			}
		}
		return lo;
	}

	_rebuildVirtualList() {
		const list = [];
		this._virtualIndexByKey.clear();
		this._groupHeaderIndexByKey.clear();

		if (this.sortMode === "alphabetical") {
			for (let i = 0; i < this._alphaItems.length; i++) {
				const item = this._alphaItems[i];
				this._virtualIndexByKey.set(item.key, list.length);
				list.push({
					type: "person",
					key: item.key,
					item,
					groupKeyStr: null,
					seqIndex: i + 1,
				});
			}
		} else {
			const orderedGroups = this._getOrderedGenGroups();
			let seq = 0;
			for (let g = 0; g < orderedGroups.length; g++) {
				const group = orderedGroups[g];
				const isCollapsed = this._collapsedGroups.has(group.keyStr);
				this._groupHeaderIndexByKey.set(group.keyStr, list.length);
				list.push({
					type: "group",
					key: `grp:${group.keyStr}`,
					group,
					groupKeyStr: group.keyStr,
					isCollapsed,
				});

				if (!isCollapsed) {
					const items = group.items;
					for (let j = 0; j < items.length; j++) {
						const item = items[j];
						seq++;
						this._virtualIndexByKey.set(item.key, list.length);
						list.push({
							type: "person",
							key: item.key,
							item,
							groupKeyStr: group.keyStr,
							seqIndex: seq,
						});
					}
				} else {
					seq += group.items.length;
				}
			}
		}

		this._virtualItems = list;
		if (this.tableEl) {
			this.tableEl.setAttribute("aria-rowcount", String(list.length + 1));
		}
		this._recomputeOffsets();
	}

	_setSpacerHeight(spacerEl, px) {
		if (!spacerEl) return;
		const rounded = Math.max(0, Math.round(px));
		if (rounded === 0) {
			spacerEl.style.display = "none";
			spacerEl.style.height = "0px";
		} else {
			spacerEl.style.display = "";
			spacerEl.style.height = `${rounded}px`;
		}
	}

	_hidePinnedGroupHeader() {
		if (this.pinnedGroupEl) {
			this.pinnedGroupEl.classList.add("hidden");
			this.pinnedGroupEl.setAttribute("aria-hidden", "true");
		}
		if (this.pinnedGroupInnerEl) {
			this.pinnedGroupInnerEl.style.transform = "";
		}
		this._pinnedGroupKey = null;
	}

	_updatePinnedGroupHeader(scrollTop, firstVisibleIdx) {
		if (
			!this.pinnedGroupEl ||
			!this.pinnedGroupInnerEl ||
			this.sortMode !== "generations" ||
			this._virtualItems.length === 0 ||
			this._isPrinting
		) {
			this._hidePinnedGroupHeader();
			return;
		}

		const entry = this._virtualItems[firstVisibleIdx];
		if (!entry) {
			this._hidePinnedGroupHeader();
			return;
		}

		// Якщо рядок заголовка групи сам повністю видимий на верхній межі — дублікат не показуємо
		if (entry.type === "group" && this._offsets[firstVisibleIdx] >= scrollTop - 1) {
			this._hidePinnedGroupHeader();
			return;
		}

		const groupKeyStr = entry.groupKeyStr;
		const group = groupKeyStr !== null ? this._genGroupByKey.get(groupKeyStr) : null;
		if (!group || this._collapsedGroups.has(group.keyStr)) {
			this._hidePinnedGroupHeader();
			return;
		}

		const headerHeight =
			this._measuredHeights.get(`grp:${group.keyStr}`) ||
			(this._isCompact ? DEFAULT_GROUP_HEIGHT_COMPACT : DEFAULT_GROUP_HEIGHT_DESKTOP);

		// Шукаємо наступний заголовок групи, щоб плавно витіснити закріплений заголовок при наближенні
		let pushOffset = 0;
		const n = this._virtualItems.length;
		for (let k = firstVisibleIdx + 1; k < n; k++) {
			const dist = this._offsets[k] - scrollTop;
			if (dist >= headerHeight) break;
			if (this._virtualItems[k].type === "group") {
				pushOffset = Math.round(dist - headerHeight);
				break;
			}
		}

		if (this._pinnedGroupKey !== group.keyStr) {
			this._pinnedGroupKey = group.keyStr;
			if (this.pinnedGroupLabelEl) this.pinnedGroupLabelEl.textContent = group.label;
			if (this.pinnedGroupCountEl) this.pinnedGroupCountEl.textContent = String(group.items.length);
			if (this.pinnedGroupBtn) this.pinnedGroupBtn.setAttribute("aria-expanded", "true");
		}

		this.pinnedGroupEl.classList.remove("hidden");
		this.pinnedGroupEl.setAttribute("aria-hidden", "false");
		this.pinnedGroupInnerEl.style.transform = pushOffset < 0 ? `translateY(${pushOffset}px)` : "";
	}

	_renderVirtualWindow(force = false) {
		if (!this.tbodyEl || !this.wrapperEl || !this.spacerTopEl || !this.spacerBottomEl) return;
		if (this._isPrinting) return;

		const items = this._virtualItems;
		const n = items.length;

		if (n === 0) {
			this._clearMountedRows();
			this._setSpacerHeight(this.spacerTopEl, 0);
			this._setSpacerHeight(this.spacerBottomEl, 0);
			this._hidePinnedGroupHeader();

			const emptyTr = document.createElement("tr");
			emptyTr.className = "geneo-table-empty-row";
			const td = document.createElement("td");
			td.colSpan = 3;
			td.className = "geneo-table-empty";
			td.textContent = this._t("table.empty", "Немає записів для відображення");
			emptyTr.appendChild(td);
			this.tbodyEl.insertBefore(emptyTr, this.spacerBottomEl);
			return;
		}

		// Прибираємо повідомлення порожнього стану, якщо воно було
		const existingEmpty = this.tbodyEl.querySelector("tr.geneo-table-empty-row");
		if (existingEmpty) existingEmpty.remove();

		const wrapper = this.wrapperEl;
		const scrollTop = Math.max(0, wrapper.scrollTop || 0);
		const viewportHeight = wrapper.clientHeight || 640;
		const theadH = this._isCompact ? 0 : (this._cachedTheadHeight || 41);
		const visibleBodyHeight = Math.max(160, viewportHeight - theadH);

		const firstVisible = this._findIndexAtOffset(scrollTop);
		const lastVisible = this._findIndexAtOffset(scrollTop + visibleBodyHeight);
		const startIdx = Math.max(0, firstVisible - VIRTUAL_OVERSCAN);
		const endIdx = Math.min(n - 1, lastVisible + VIRTUAL_OVERSCAN);

		this._updatePinnedGroupHeader(scrollTop, firstVisible);

		if (!force && startIdx === this._renderedStart && endIdx === this._renderedEnd) {
			return;
		}

		this._renderedStart = startIdx;
		this._renderedEnd = endIdx;

		// 1. Видаляємо рядки, що вийшли за межі вікна
		const nextKeys = new Set();
		for (let i = startIdx; i <= endIdx; i++) {
			nextKeys.add(items[i].key);
		}
		for (const [key, rowEl] of this._mountedRows) {
			if (!nextKeys.has(key)) {
				rowEl.remove();
				this._mountedRows.delete(key);
			}
		}

		// 2. Монтуємо/упорядковуємо лише видимі рядки між верхнім та нижнім спейсерами
		let cursor = this.spacerTopEl.nextSibling;
		const mountedSlice = new Array(endIdx - startIdx + 1);

		for (let i = startIdx; i <= endIdx; i++) {
			const entry = items[i];
			let rowEl = this._mountedRows.get(entry.key);

			if (!rowEl) {
				rowEl =
					entry.type === "group"
						? this._createGroupHeaderRowElement(entry.group, entry.isCollapsed)
						: this._createPersonRowElement(entry.item, entry.seqIndex);
				this._mountedRows.set(entry.key, rowEl);
			} else if (entry.type === "person") {
				if (this._hasFallbackIndex && !entry.item.hasExplicitIndex) {
					const idxCell = rowEl.firstElementChild;
					if (idxCell) idxCell.textContent = String(entry.seqIndex);
				}
			} else {
				const collapsed = this._collapsedGroups.has(entry.group.keyStr);
				rowEl.classList.toggle("is-collapsed", collapsed);
				const btn = rowEl.querySelector(".geneo-table-group-btn");
				if (btn) btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
			}

			rowEl.setAttribute("aria-rowindex", String(i + 2));

			if (entry.type === "person") {
				const isActive = this._activePersonId !== null && entry.key === this._activePersonId;
				rowEl.classList.toggle("is-active-person", isActive);
				if (isActive) {
					rowEl.setAttribute("aria-current", "true");
				} else {
					rowEl.removeAttribute("aria-current");
				}
				rowEl.classList.toggle(
					"is-target-pulse",
					isActive && this._pulsePersonId !== null && entry.key === this._pulsePersonId,
				);
			}

			if (cursor === rowEl) {
				cursor = rowEl.nextSibling;
			} else {
				this.tbodyEl.insertBefore(rowEl, cursor || this.spacerBottomEl);
			}

			mountedSlice[i - startIdx] = { idx: i, entry, rowEl };
		}

		// 3. Оновлюємо висоти спейсерів до вимірювання
		this._setSpacerHeight(this.spacerTopEl, this._offsets[startIdx]);
		this._setSpacerHeight(
			this.spacerBottomEl,
			Math.max(0, this._totalHeight - this._offsets[endIdx + 1]),
		);

		// 4. Один пакетний прохід читання реальних висот (без чергування read/write)
		let anyHeightChanged = false;
		let deltaAbove = 0;

		for (let j = 0; j < mountedSlice.length; j++) {
			const { idx, entry, rowEl } = mountedSlice[j];
			const rect = rowEl.getBoundingClientRect ? rowEl.getBoundingClientRect() : null;
			const actualH = rect ? Math.round(rect.height) : 0;
			if (actualH > 0) {
				const prevH = this._heights[idx];
				if (Math.abs(actualH - prevH) >= 1) {
					this._measuredHeights.set(entry.key, actualH);
					anyHeightChanged = true;
					if (idx < firstVisible) {
						deltaAbove += actualH - prevH;
					}
				}
			}
		}

		if (anyHeightChanged) {
			this._recomputeOffsets();
			this._setSpacerHeight(this.spacerTopEl, this._offsets[startIdx]);
			this._setSpacerHeight(
				this.spacerBottomEl,
				Math.max(0, this._totalHeight - this._offsets[endIdx + 1]),
			);
			if (deltaAbove !== 0 && !this._suppressAnchorAdjust && wrapper.scrollTop > 0) {
				wrapper.scrollTop = Math.max(0, wrapper.scrollTop + deltaAbove);
			}
			const updatedFirst = this._findIndexAtOffset(Math.max(0, wrapper.scrollTop || 0));
			this._updatePinnedGroupHeader(Math.max(0, wrapper.scrollTop || 0), updatedFirst);
		}
	}

	_renderAllForPrint() {
		if (!this.tbodyEl || !this.spacerTopEl || !this.spacerBottomEl) return;
		this._clearMountedRows();
		this._hidePinnedGroupHeader();
		this._setSpacerHeight(this.spacerTopEl, 0);
		this._setSpacerHeight(this.spacerBottomEl, 0);

		const frag = document.createDocumentFragment();
		for (let i = 0; i < this._virtualItems.length; i++) {
			const entry = this._virtualItems[i];
			const rowEl =
				entry.type === "group"
					? this._createGroupHeaderRowElement(entry.group, entry.isCollapsed)
					: this._createPersonRowElement(entry.item, entry.seqIndex);
			this._mountedRows.set(entry.key, rowEl);
			frag.appendChild(rowEl);
		}
		this.tbodyEl.insertBefore(frag, this.spacerBottomEl);
	}

	_applyCurrentOrder(announce = false) {
		if (!this.tableEl || !this.tbodyEl) return;

		if (this.countEl) {
			this.countEl.textContent = String(this._records.length);
		}

		if (this.wrapperEl) {
			const w = this.wrapperEl.clientWidth || 0;
			if (w > 0) {
				this._wrapperWidth = w;
				this._isCompact = w < COMPACT_BREAKPOINT;
			}
		}

		this._clearMountedRows();
		this._rebuildVirtualList();
		if (this.wrapperEl && this.wrapperEl.scrollTop > this._totalHeight) {
			this.wrapperEl.scrollTop = 0;
		}
		this._renderVirtualWindow(true);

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

	_resolvePersonRecord(personId) {
		const raw = cleanValue(personId);
		if (!raw) return null;

		if (this._recordMap.has(raw)) {
			return { key: raw, record: this._recordMap.get(raw) };
		}

		if (this.engine) {
			const resolved = cleanValue(resolveRealId(raw, this.engine));
			if (resolved && this._recordMap.has(resolved)) {
				return { key: resolved, record: this._recordMap.get(resolved) };
			}
		}

		return null;
	}

	_scrollVirtualIndexIntoView(idx, key, { behavior = "smooth" } = {}) {
		const wrapper = this.wrapperEl;
		if (!wrapper || idx < 0 || idx >= this._virtualItems.length) return;

		this._cancelPendingScrollCorrection();

		const prefersReducedMotion =
			typeof window !== "undefined" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		let effectiveBehavior = prefersReducedMotion ? "auto" : behavior;

		const theadH = this._isCompact ? 0 : (this._cachedTheadHeight || 41);
		const pinnedGroupH =
			this.sortMode === "generations"
				? (this._isCompact ? DEFAULT_GROUP_HEIGHT_COMPACT : DEFAULT_GROUP_HEIGHT_DESKTOP)
				: 0;
		const viewportHeight = wrapper.clientHeight || 640;
		const visibleBodyHeight = Math.max(120, viewportHeight - theadH - pinnedGroupH);
		const rowHeight = this._heights[idx] || 48;

		const computeTargetScrollTop = (rowTop) => {
			const idealOffsetFromBodyTop =
				pinnedGroupH + Math.max(16, Math.round((visibleBodyHeight - rowHeight) * 0.35));
			const maxScrollTop = Math.max(0, this._totalHeight + theadH - viewportHeight);
			return Math.max(0, Math.min(maxScrollTop, Math.round(rowTop - idealOffsetFromBodyTop)));
		};

		const initialTarget = computeTargetScrollTop(this._offsets[idx]);
		const scrollDistance = Math.abs(initialTarget - wrapper.scrollTop);
		if (effectiveBehavior === "smooth" && scrollDistance > viewportHeight * 1.8) {
			effectiveBehavior = "auto";
		}

		let cancelled = false;
		let rafId = null;

		const cleanup = () => {
			if (cancelled) return;
			cancelled = true;
			if (rafId !== null) {
				cancelAnimationFrame(rafId);
				rafId = null;
			}
			this._suppressAnchorAdjust = false;
			if (this._cancelScrollAdjust === cleanup) {
				this._cancelScrollAdjust = null;
			}
		};

		this._cancelScrollAdjust = cleanup;
		this._suppressAnchorAdjust = true;

		wrapper.scrollTo({ top: initialTarget, behavior: effectiveBehavior });
		if (effectiveBehavior === "auto") {
			this._renderVirtualWindow(true);
		}

		// Одноразова корекція після вимірювання реальних висот рядків навколо цілі
		rafId = requestAnimationFrame(() => {
			rafId = null;
			if (cancelled) return;
			const mountedRow = this._mountedRows.get(key);
			if (mountedRow && mountedRow.isConnected) {
				const wrapperRect = wrapper.getBoundingClientRect();
				const rowRect = mountedRow.getBoundingClientRect();
				const stickyTop = theadH + pinnedGroupH;
				const minTop = wrapperRect.top + stickyTop + 8;
				const maxBottom = wrapperRect.bottom - 12;
				if (rowRect.top < minTop || rowRect.bottom > maxBottom) {
					const idealOffset =
						stickyTop + Math.max(16, Math.round((visibleBodyHeight - rowRect.height) * 0.35));
					const corrected = Math.max(
						0,
						Math.round(wrapper.scrollTop + (rowRect.top - wrapperRect.top) - idealOffset),
					);
					if (Math.abs(corrected - wrapper.scrollTop) > 6) {
						wrapper.scrollTo({ top: corrected, behavior: "auto" });
						this._renderVirtualWindow(true);
					}
				}
			}
			cleanup();
		});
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
		this._pulsePersonId = null;

		const prevActiveKey = this._activePersonId;
		if (prevActiveKey) {
			const prevRow = this._mountedRows.get(prevActiveKey);
			if (prevRow) {
				prevRow.classList.remove("is-active-person", "is-target-pulse");
				prevRow.removeAttribute("aria-current");
			}
		}

		const match = this._resolvePersonRecord(personId);
		if (!match) {
			this._activePersonId = null;
			return false;
		}

		const { key, record } = match;
		this._activePersonId = key;

		// Якщо режим "За поколіннями" і група цільової особи згорнута — розгортаємо її перед скролом
		if (this.sortMode === "generations" && this._collapsedGroups.has(record.groupKeyStr)) {
			this._collapsedGroups.delete(record.groupKeyStr);
			this._rebuildVirtualList();
			this._syncBulkToggleState();
		}

		const idx = this._virtualIndexByKey.get(key);
		if (scroll && idx !== undefined) {
			this._scrollVirtualIndexIntoView(idx, key, { behavior });
		}

		const activeRow = this._mountedRows.get(key);
		if (activeRow) {
			activeRow.classList.add("is-active-person");
			activeRow.setAttribute("aria-current", "true");
		}

		if (pulse) {
			this._pulsePersonId = key;
			if (activeRow) activeRow.classList.remove("is-target-pulse");
			this._pulseRafId = requestAnimationFrame(() => {
				this._pulseRafId = null;
				if (this._activePersonId !== key) return;
				const rowNow = this._mountedRows.get(key);
				if (rowNow && rowNow.isConnected) {
					rowNow.classList.add("is-target-pulse");
				}
				this._pulseTimer = setTimeout(() => {
					this._pulsePersonId = null;
					const r = this._mountedRows.get(key);
					if (r) r.classList.remove("is-target-pulse");
					this._pulseTimer = null;
				}, 1400);
			});
		}

		if (announce && this.statusEl) {
			const personName = record.displayName || key;
			this.statusEl.textContent = this._t(
				"table.statusFocused",
				`Показано в таблиці: ${personName}`,
				{ name: personName },
			);
		}

		return true;
	}

	/**
	 * Рендерить таблицю роду (перевикористовує кеш даних, якщо набір записів не змінився).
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
			this._renderVirtualWindow(false);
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
		if (this._scrollRafId !== null) {
			cancelAnimationFrame(this._scrollRafId);
			this._scrollRafId = null;
		}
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
		window.removeEventListener("beforeprint", this._handleBeforePrint);
		window.removeEventListener("afterprint", this._handleAfterPrint);
		if (this._theadResizeObserver) {
			this._theadResizeObserver.disconnect();
			this._theadResizeObserver = null;
		}
		if (this._wrapperResizeObserver) {
			this._wrapperResizeObserver.disconnect();
			this._wrapperResizeObserver = null;
		}
		if (this.wrapperEl) {
			this.wrapperEl.removeEventListener("scroll", this._handleWrapperScroll);
		}
		if (this.pinnedGroupBtn) {
			this.pinnedGroupBtn.removeEventListener("click", this._handlePinnedGroupClick);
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
		this._clearMountedRows();
		this._recordMap.clear();
		this._genGroupByKey.clear();
		this._virtualIndexByKey.clear();
		this._groupHeaderIndexByKey.clear();
		this._measuredHeights.clear();
		this._collapsedGroups.clear();
		this._activePersonId = null;
		this._pulsePersonId = null;
	}
}
