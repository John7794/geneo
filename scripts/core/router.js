// ./scripts/core/router.js

import { i18n } from "./i18n.js";
import { getUrlIdentifier, resolveRealId } from "../utils/personUtils.js";
import { ensureIndexes } from "../utils/profileUtils.js";
import { buildPersonObject } from "../services/processor.js";
import { renderProfile } from "../components/ui/profile/index.js";
import { buildGenerationHTML } from "../components/ui/tree/treeBuilder.js";
import { buildMobileGenerationHTML } from "../components/ui/tree/mobileTreeBuilder.js";
import { renderErrorState } from "../components/ui/shared/errorState.js";
import { MobileSwipeManager } from "../components/interaction/mobileSwipeManager.js"; // Підключення автономного менеджера свайпів

const KNOWN_QUERY_PARAMS = new Set([
	"id",
	"view",
	"mode",
	"target_id",
	"rel_idx",
	"line",
	"ws",
	"guest",
	"invite",
	"redirect",
	"timeline_mode",
	"timeline_start",
	"timeline_end",
	"map_scope",
	"t",
	"fbclid",
	"gclid",
	"utm_source",
	"utm_medium",
	"utm_campaign",
]);

const MAP_RETURN_VIEW_LABELS = {
	tree: "Родове дерево",
	circle: "Коло роду",
	fan: "Коло роду",
	table: "Таблиця роду",
	profile: "Профіль",
	analytics: "Аналітика",
	relationship: "Порівняння гілок",
};

const MAP_RETURN_STORAGE_KEY = "geneo_map_return_target";

function normalizeReturnView(viewParam) {
	return viewParam === "circle" ||
		viewParam === "fan" ||
		viewParam === "table" ||
		viewParam === "profile" ||
		viewParam === "analytics"
		? viewParam
		: "tree";
}

export class AppRouter {
	constructor(appInstance) {
		this.app = appInstance;

		this.handlePopState = this.handlePopState.bind(this);
		this.navigateToId = this.navigateToId.bind(this);
		this._handleDocumentClick = this._handleDocumentClick.bind(this);
		this._handleMediaQueryChange = this._handleMediaQueryChange.bind(this);

		this._mediaQueryList = window.matchMedia("(max-width: 768px)");
		this._isSwipeTransitioning = false;
		this._lastNonMapTarget = null;

		window.addEventListener("popstate", this.handlePopState);
		document.body.addEventListener("click", this._handleDocumentClick);
		this._mediaQueryList.addEventListener(
			"change",
			this._handleMediaQueryChange,
		);

		// Ініціалізація кінематики з делегуванням логіки перемикання
		this.swipeManager = new MobileSwipeManager({
			onSwipeLeft: () => this._navigateSibling(1),
			onSwipeRight: () => this._navigateSibling(-1),
			threshold: 40,
			timeout: 600,
		});
	}

	destroy() {
		window.removeEventListener("popstate", this.handlePopState);
		document.body.removeEventListener("click", this._handleDocumentClick);
		this._mediaQueryList.removeEventListener(
			"change",
			this._handleMediaQueryChange,
		);

		if (this.swipeManager) {
			this.swipeManager.destroy();
		}
	}

	_navigateSwipe(direction) {
		// Блокуємо свайпи, якщо відкрито аналітику, мапу або таблицю
		const analyticsView = document.getElementById("analytics-view");
		const mapView = document.getElementById("map-view");
		const tableView = document.getElementById("table-view");
		if (
			document.body.classList.contains("in-analytics") ||
			(analyticsView && !analyticsView.classList.contains("hidden")) ||
			(mapView && !mapView.classList.contains("hidden")) ||
			(tableView && !tableView.classList.contains("hidden"))
		) {
			return;
		}

		// Блокуємо свайпи, якщо відкрита фотогалерея або активне модальне вікно
		if (
			document.body.classList.contains("no-scroll") ||
			document.body.classList.contains("pswp-open") ||
			document.querySelector(".popup-overlay.show, .popup-overlay.open, .popup-overlay:not(.hidden)") !== null
		) {
			return;
		}

		if (this._isSwipeTransitioning) {
			return;
		}

		const managers = this.app.managers;
		const url = new URL(window.location);
		const mode = url.searchParams.get("mode");

		// 1. Comparison Mode (Показує декілька спільних гілок)
		if (mode === "relationship") {
			if (managers.relationship) {
				const container = document.querySelector("#tree-view:not(.hidden)");
				if (container) {
					this._isSwipeTransitioning = true;
					const translateX = direction > 0 ? "-30px" : "30px";
					container.style.transition =
						"transform 0.15s ease-out, opacity 0.15s ease-out";
					container.style.transform = `translateX(${translateX})`;
					container.style.opacity = "0.3";

					setTimeout(() => {
						if (direction > 0)
							managers.relationship.nextScenario(this.app.currentProfileId);
						else
							managers.relationship.prevScenario(this.app.currentProfileId);

						container.style.transform = "";
						container.style.opacity = "1";
						this._isSwipeTransitioning = false;
					}, 150);
				} else {
					if (direction > 0)
						managers.relationship.nextScenario(this.app.currentProfileId);
					else managers.relationship.prevScenario(this.app.currentProfileId);
				}
			}
			return;
		}

		// 2. Визначаємо активний режим: Профіль чи Дерево
		const currentView = url.searchParams.get("view");
		const profileEl = document.getElementById("profile-content");
		const isProfileMode =
			currentView === "profile" ||
			(profileEl && !profileEl.classList.contains("hidden"));

		let targetId = null;

		if (isProfileMode) {
			targetId = this._getNextProfileId(direction);
		} else {
			targetId = this._getNextTreeId(direction);
		}

		if (targetId && String(targetId) !== String(this.app.currentProfileId)) {
			const viewContainer = document.querySelector(
				"#profile-content:not(.hidden), #tree-view:not(.hidden)",
			);

			if (viewContainer) {
				this._isSwipeTransitioning = true;
				const exitX = direction > 0 ? "-40px" : "40px";
				const enterX = direction > 0 ? "40px" : "-40px";

				viewContainer.style.transition =
					"transform 0.15s cubic-bezier(0.2, 0, 0, 1), opacity 0.15s ease-out";
				viewContainer.style.transform = `translateX(${exitX})`;
				viewContainer.style.opacity = "0.2";

				// Захисний таймаут для гарантованого скидання блокування переходу
				const safetyReset = setTimeout(() => {
					this._isSwipeTransitioning = false;
				}, 500);

				setTimeout(() => {
					this.navigateToId(
						targetId,
						false,
						isProfileMode ? "profile" : null,
					);

					viewContainer.style.transition = "none";
					viewContainer.style.transform = `translateX(${enterX})`;
					viewContainer.style.opacity = "0.2";

					requestAnimationFrame(() => {
						viewContainer.style.transition =
							"transform 0.2s cubic-bezier(0, 0, 0.2, 1), opacity 0.2s ease-out";
						viewContainer.style.transform = "";
						viewContainer.style.opacity = "1";

						setTimeout(() => {
							viewContainer.style.transition = "";
							viewContainer.style.transform = "";
							viewContainer.style.opacity = "";
							clearTimeout(safetyReset);
							this._isSwipeTransitioning = false;
						}, 250);
					});
				}, 150);
			} else {
				this.navigateToId(
					targetId,
					false,
					isProfileMode ? "profile" : null,
				);
			}
		}
	}

	_navigateSibling(direction) {
		return this._navigateSwipe(direction);
	}

	_getNextProfileId(direction) {
		const managers = this.app.managers;
		const currentIdStr = String(this.app.currentProfileId);

		// 1. Навігаційна черга активної лінії роду (Global lineage queue)
		const navQueue =
			managers.navigation?.sortedIds &&
			managers.navigation.sortedIds.length > 0
				? managers.navigation.sortedIds
				: managers.lineage?.queue || [];

		let qIdx = navQueue.indexOf(currentIdStr);
		if (qIdx === -1 && this.app.engine) {
			const resolved = resolveRealId(currentIdStr, this.app.engine);
			if (resolved) qIdx = navQueue.indexOf(String(resolved));
		}

		if (qIdx !== -1 && navQueue.length > 1) {
			let nextIdx =
				(qIdx + direction + navQueue.length) % navQueue.length;
			return navQueue[nextIdx];
		}

		// 2. Якщо особа поза чергою (наприклад, зведений родич) — перемикаємо серед братів/сестер
		const p = buildPersonObject(this.app.currentProfileId, this.app.engine);
		if (p && p.siblings) {
			let siblingIds = [currentIdStr];
			const addIds = (arr) => {
				if (Array.isArray(arr))
					arr.forEach((s) => siblingIds.push(String(s.id)));
			};
			addIds(p.siblings.full);
			addIds(p.siblings.half_p);
			addIds(p.siblings.half_m);
			siblingIds = [...new Set(siblingIds)];

			if (siblingIds.length > 1) {
				let sIdx = siblingIds.indexOf(currentIdStr);
				if (sIdx !== -1) {
					let nextSIdx =
						(sIdx + direction + siblingIds.length) % siblingIds.length;
					return siblingIds[nextSIdx];
				}
			}
		}

		// 3. Близькі родичі (подружжя, діти, батьки)
		if (p) {
			const familyMembers = [];
			if (Array.isArray(p.spouses))
				p.spouses.forEach((s) => familyMembers.push(String(s.id)));
			if (Array.isArray(p.children))
				p.children.forEach((c) => familyMembers.push(String(c.id)));
			if (Array.isArray(p.parents))
				p.parents.forEach((par) => familyMembers.push(String(par.id)));

			const validFamily = [...new Set(familyMembers)].filter(
				(id) => id && id !== currentIdStr,
			);
			if (validFamily.length > 0) {
				let fIdx = direction > 0 ? 0 : validFamily.length - 1;
				return validFamily[fIdx];
			}
		}

		// 4. Глобальний фолбек по базі basic.csv
		if (this.app.engine?.db?.basic && this.app.engine.db.basic.length > 1) {
			const allBasic = this.app.engine.db.basic;
			const allIds = allBasic
				.map((r) => String(r.person_id || r.id || "").trim())
				.filter(Boolean);
			let bIdx = allIds.indexOf(currentIdStr);
			if (bIdx !== -1) {
				return allIds[(bIdx + direction + allIds.length) % allIds.length];
			}
		}

		return null;
	}

	_getNextTreeId(direction) {
		const managers = this.app.managers;
		const currentIdStr = String(this.app.currentProfileId);

		// 1. Перемикаємо по глобальній навігаційній черзі активної лінії роду
		const navQueue =
			managers.navigation?.sortedIds &&
			managers.navigation.sortedIds.length > 0
				? managers.navigation.sortedIds
				: managers.lineage?.queue || [];

		if (navQueue.length > 1) {
			let qIdx = navQueue.indexOf(currentIdStr);
			if (qIdx === -1 && this.app.engine) {
				const resolved = resolveRealId(currentIdStr, this.app.engine);
				if (resolved) qIdx = navQueue.indexOf(String(resolved));
			}
			if (qIdx !== -1) {
				return navQueue[(qIdx + direction + navQueue.length) % navQueue.length];
			} else {
				// Якщо особа поза чергою (наприклад, сиблінг), шукаємо найближчого родича в черзі
				const p = buildPersonObject(this.app.currentProfileId, this.app.engine);
				if (p) {
					const relatives = [
						...(p.parents || []).map((x) => String(x.id)),
						...(p.children || []).map((x) => String(x.id)),
					];
					for (const relId of relatives) {
						const rIdx = navQueue.indexOf(relId);
						if (rIdx !== -1) {
							return navQueue[(rIdx + direction + navQueue.length) % navQueue.length];
						}
					}
				}
				return direction > 0 ? navQueue[0] : navQueue[navQueue.length - 1];
			}
		}

		// 2. Якщо сиблінги
		const p = buildPersonObject(this.app.currentProfileId, this.app.engine);
		if (p && p.siblings) {
			let siblingIds = [currentIdStr];
			const addIds = (arr) => {
				if (Array.isArray(arr))
					arr.forEach((s) => siblingIds.push(String(s.id)));
			};
			addIds(p.siblings.full);
			addIds(p.siblings.half_p);
			addIds(p.siblings.half_m);
			siblingIds = [...new Set(siblingIds)];

			if (siblingIds.length > 1) {
				const currentIndex = siblingIds.indexOf(currentIdStr);
				if (currentIndex !== -1) {
					return siblingIds[(currentIndex + direction + siblingIds.length) % siblingIds.length];
				}
			}
		}

		// 3. Fallback по базі даних basic
		if (this.app.engine?.db?.basic && this.app.engine.db.basic.length > 1) {
			const allBasic = this.app.engine.db.basic;
			const allIds = allBasic
				.map((r) => String(r.person_id || r.id || "").trim())
				.filter(Boolean);
			let bIdx = allIds.indexOf(currentIdStr);
			if (bIdx !== -1) {
				return allIds[(bIdx + direction + allIds.length) % allIds.length];
			}
		}

		return null;
	}

	_handleDocumentClick(e) {
		const stopPropEl = e.target.closest(".js-stop-prop, .js-stop-propagation");

		const internalAnchor = e.target.closest("a[href^='?id=']");
		if (internalAnchor) {
			if (stopPropEl) {
				e.stopImmediatePropagation();
			}
			e.preventDefault();
			const url = new URL(internalAnchor.href, window.location.origin);
			const targetId = url.searchParams.get("id");
			const viewMode = url.searchParams.get("view") || "profile";

			if (targetId) {
				this.navigateToId(targetId, false, viewMode);
			}
			return;
		}

		if (stopPropEl) {
			e.stopImmediatePropagation();
			return;
		}

		const profileLink = e.target.closest(".js-profile-link");
		if (profileLink) {
			e.preventDefault();
			const targetId =
				profileLink.getAttribute("data-id") ||
				profileLink.getAttribute("data-profile-id");
			if (targetId) {
				const currentUrl = new URL(window.location);
				const viewMode = currentUrl.searchParams.get("view") || "tree";
				this.navigateToId(targetId, false, viewMode);
			}
			return;
		}

		const profileBtn = e.target.closest(".btn-goto-profile");
		if (
			profileBtn &&
			document.getElementById("tree-root")?.contains(profileBtn)
		) {
			e.stopImmediatePropagation();
			const targetId = profileBtn.getAttribute("data-profile-id");
			if (targetId) {
				this.navigateToId(targetId, false, "profile");
			}
			return;
		}

		const treeCard = e.target.closest(".tree-node, .kinship-card");
		if (
			treeCard &&
			(document.getElementById("tree-root")?.contains(treeCard) ||
				treeCard.closest(".tree-mobile-container")) &&
			!treeCard.classList.contains("tree-node--unknown")
		) {
			e.stopImmediatePropagation(); // Запобігаємо спливанню події до попапу
			e.preventDefault();

			const personId = treeCard.getAttribute("data-id");
			const currentUrl = new URL(window.location);
			const currentId = currentUrl.searchParams.get("id");

			const resolvedCurrentId = resolveRealId(currentId, this.app.engine);
			const resolvedTargetId = resolveRealId(personId, this.app.engine);

			if (resolvedTargetId && resolvedTargetId !== resolvedCurrentId) {
				this.navigateToId(personId, false, "tree");
			}
			return;
		}

		const returnBtn = e.target.closest('[data-action="return-home"]');
		if (returnBtn && this.app.rootPersonId) {
			e.preventDefault();
			this.navigateToId(this.app.rootPersonId, true);
		}
	}

	_handleMediaQueryChange() {
		const currentUrl = new URL(window.location);
		const view = currentUrl.searchParams.get("view");
		if (this._mediaQueryList.matches && (view === "circle" || view === "fan")) {
			this.navigateToId(this.app.currentProfileId || this.app.rootPersonId, true, "tree");
			return;
		}
		if (view !== "profile") {
			this.handlePopState();
		}
	}

	_isKnownSlugOrId(candidate, engine) {
		if (!candidate) return false;
		const slugsIndex = engine?._indexes?.slugs;
		const basicIndex = engine?._indexes?.basic;
		return Boolean(
			slugsIndex?.has(candidate) ||
				slugsIndex?.has(candidate.toLowerCase()) ||
				basicIndex?.has(candidate),
		);
	}

	_extractAndCleanBareSlug(url, engine, existingId) {
		let extractedId = existingId;
		let changed = false;

		for (const [key, val] of Array.from(url.searchParams.entries())) {
			if (val !== "" || KNOWN_QUERY_PARAMS.has(key)) continue;
			const cleanKey = key.trim();
			if (!cleanKey) continue;

			const matchedKnown = this._isKnownSlugOrId(cleanKey, engine);
			if (!extractedId && (matchedKnown || /^[a-z0-9_-]+$/i.test(cleanKey))) {
				extractedId = cleanKey;
				url.searchParams.delete(key);
				changed = true;
			} else if (matchedKnown || cleanKey === existingId) {
				url.searchParams.delete(key);
				changed = true;
			}
		}

		return { extractedId, changed };
	}

	navigateToId(id, replaceHistory = false, viewMode = null) {
		if (!id) return;

		if (this._mediaQueryList?.matches && (viewMode === "circle" || viewMode === "fan")) {
			viewMode = "tree";
		}

		const engine = this.app.engine;
		if (engine) ensureIndexes(engine);
		const canonicalId = getUrlIdentifier(id, engine) || String(id).trim();

		const url = new URL(window.location);
		if (url.pathname !== "/") {
			url.pathname = "/";
		}
		url.searchParams.set("id", canonicalId);
		this._extractAndCleanBareSlug(url, engine, canonicalId);

		url.searchParams.delete("mode");
		url.searchParams.delete("target_id");
		url.searchParams.delete("rel_p1");
		url.searchParams.delete("rel_p2");
		url.searchParams.delete("rel_idx");

		if (viewMode) {
			url.searchParams.set("view", viewMode);
		} else if (!url.searchParams.has("view")) {
			url.searchParams.set("view", "tree");
		}
		const currentView = url.searchParams.get("view");
		if (currentView !== "analytics") {
			url.searchParams.delete("timeline_mode");
			url.searchParams.delete("timeline_start");
			url.searchParams.delete("timeline_end");
		}
		if (currentView !== "map") {
			url.searchParams.delete("map_scope");
		}
		// Видаляємо hash повністю, щоб не залишалося "#"
		const cleanUrl = url.pathname + url.search;

		if (replaceHistory) {
			window.history.replaceState({ id: canonicalId }, "", cleanUrl);
		} else {
			window.history.pushState({ id: canonicalId }, "", cleanUrl);
		}

		this.handlePopState();
	}

	_normalizeUrlParams(currentUrl, rootId) {
		const engine = this.app.engine;
		if (engine) ensureIndexes(engine);

		let id = currentUrl.searchParams.get("id");
		let viewParam = currentUrl.searchParams.get("view");
		let needsUpdate = false;

		// Support clean path URL like /selivanov_ivan_1994 -> normalize to /?id=selivanov_ivan_1994
		const pathSegment = currentUrl.pathname.replace(/^\/+|\/+$/g, "").trim();
		if (
			pathSegment &&
			!pathSegment.includes("/") &&
			!pathSegment.includes(".") &&
			pathSegment !== "login"
		) {
			if (!id && (this._isKnownSlugOrId(pathSegment, engine) || /^[a-z0-9_-]+$/i.test(pathSegment))) {
				id = pathSegment;
			}
			currentUrl.pathname = "/";
			needsUpdate = true;
		}

		// Support bare query slug like ?selivanov_ivan_1994 (and strip stray ?selivanov_ivan_1994=&id=...)
		const bareRes = this._extractAndCleanBareSlug(currentUrl, engine, id);
		if (bareRes.changed) {
			id = bareRes.extractedId;
			needsUpdate = true;
		}

		if (!id) {
			id = getUrlIdentifier(rootId, engine) || rootId;
			currentUrl.searchParams.set("id", id);
			needsUpdate = true;
		} else {
			const canonicalId = getUrlIdentifier(id, engine) || id;
			if (canonicalId && canonicalId !== currentUrl.searchParams.get("id")) {
				id = canonicalId;
				currentUrl.searchParams.set("id", canonicalId);
				needsUpdate = true;
			}
		}

		if (!viewParam || (this._mediaQueryList?.matches && (viewParam === "circle" || viewParam === "fan"))) {
			currentUrl.searchParams.set("view", "tree");
			viewParam = "tree";
			needsUpdate = true;
		}

		if (viewParam !== "analytics" && viewParam !== "map") {
			if (currentUrl.searchParams.has("timeline_mode")) {
				currentUrl.searchParams.delete("timeline_mode");
				needsUpdate = true;
			}
			if (currentUrl.searchParams.has("timeline_start")) {
				currentUrl.searchParams.delete("timeline_start");
				needsUpdate = true;
			}
			if (currentUrl.searchParams.has("timeline_end")) {
				currentUrl.searchParams.delete("timeline_end");
				needsUpdate = true;
			}
		}

		if (viewParam !== "map" && currentUrl.searchParams.has("map_scope")) {
			currentUrl.searchParams.delete("map_scope");
			needsUpdate = true;
		}

		if (needsUpdate) {
			window.history.replaceState({ id }, "", currentUrl.pathname + currentUrl.search);
		}

		return id;
	}

	_checkAccessRules(id, rootId, personData) {
		if (String(id) === String(rootId)) return null;

		const statusStr = String(personData.status || "")
			.toLowerCase()
			.trim();
		const strId = String(id).toLowerCase().trim();

		if (personData._isMissing && !strId.startsWith("v_")) return "not_found";
		if (strId.includes(".") || strId.startsWith("f")) return "indirect";
		if (statusStr.includes("isolated") || statusStr.includes("ізольован"))
			return "isolated";
		if (statusStr.includes("indirect") || statusStr.includes("непрям"))
			return "indirect";
		if (statusStr.includes("acquaintance") || statusStr.includes("знайом"))
			return "acquaintance";

		return null;
	}

	_setUIVisibility(mode) {
		const treeViewEl = document.getElementById("tree-view");
		const fanChartViewEl = document.getElementById("fan-chart-view");
		const tableViewEl = document.getElementById("table-view");
		const profileContentEl = document.getElementById("profile-content");
		const analyticsViewEl = document.getElementById("analytics-view");
		const mapViewEl = document.getElementById("map-view");
		if (analyticsViewEl) analyticsViewEl.classList.add("hidden");
		if (mapViewEl) mapViewEl.classList.add("hidden");

		if (mode === "error") {
			document.body.classList.add("error-state-active");
			if (treeViewEl) treeViewEl.classList.add("hidden");
			if (fanChartViewEl) fanChartViewEl.classList.add("hidden");
			if (tableViewEl) tableViewEl.classList.add("hidden");
			if (profileContentEl) profileContentEl.classList.remove("hidden");
		} else if (mode === "tree") {
			document.body.classList.remove("error-state-active");
			if (profileContentEl) profileContentEl.classList.add("hidden");
			if (fanChartViewEl) fanChartViewEl.classList.add("hidden");
			if (tableViewEl) tableViewEl.classList.add("hidden");
			if (treeViewEl) {
				treeViewEl.style.opacity = "0";
				treeViewEl.style.transition = "opacity 0.2s ease";
				treeViewEl.classList.remove("hidden");
			}
		} else if (mode === "circle" || mode === "fan") {
			document.body.classList.remove("error-state-active");
			if (profileContentEl) profileContentEl.classList.add("hidden");
			if (treeViewEl) treeViewEl.classList.add("hidden");
			if (tableViewEl) tableViewEl.classList.add("hidden");
			if (fanChartViewEl) {
				fanChartViewEl.style.opacity = "0";
				fanChartViewEl.style.transition = "opacity 0.2s ease";
				fanChartViewEl.classList.remove("hidden");
			}
		} else if (mode === "table") {
			document.body.classList.remove("error-state-active");
			if (profileContentEl) profileContentEl.classList.add("hidden");
			if (treeViewEl) treeViewEl.classList.add("hidden");
			if (fanChartViewEl) fanChartViewEl.classList.add("hidden");
			if (tableViewEl) {
				const wasVisible = !tableViewEl.classList.contains("hidden");
				if (!wasVisible) {
					tableViewEl.style.opacity = "0";
					tableViewEl.style.transition = "opacity 0.2s ease";
				}
				tableViewEl.classList.remove("hidden");
			}
		} else if (mode === "profile") {
			document.body.classList.remove("error-state-active");
			if (treeViewEl) {
				treeViewEl.classList.add("hidden");
				treeViewEl.style.opacity = "1";
				treeViewEl.style.transition = "";
			}
			if (fanChartViewEl) fanChartViewEl.classList.add("hidden");
			if (tableViewEl) tableViewEl.classList.add("hidden");
			if (profileContentEl) profileContentEl.classList.remove("hidden");
		} else if (mode === "analytics") {
			document.body.classList.remove("error-state-active");
			document.body.classList.add("in-analytics");
			if (window.innerWidth < 768) {
				if (treeViewEl) treeViewEl.classList.add("hidden");
				if (fanChartViewEl) fanChartViewEl.classList.add("hidden");
				if (tableViewEl) tableViewEl.classList.add("hidden");
			} else {
				// На десктопі та планшеті зберігаємо фоновий вигляд (дерево) під розмитим бекдропом модального вікна
				const hasVisibleBg =
					(fanChartViewEl && !fanChartViewEl.classList.contains("hidden")) ||
					(tableViewEl && !tableViewEl.classList.contains("hidden"));
				if (treeViewEl && !hasVisibleBg) {
					treeViewEl.classList.remove("hidden");
					treeViewEl.style.opacity = "1";
				}
			}
			if (profileContentEl) profileContentEl.classList.add("hidden");
			if (analyticsViewEl) {
				analyticsViewEl.classList.remove("hidden");
				if (!analyticsViewEl.classList.contains("in-detailed-view")) {
					const btnBackModal = document.getElementById("btn-back-analytics");
					if (btnBackModal) btnBackModal.style.setProperty("display", "none", "important");
				}
			}
		} else if (mode === "map") {
			document.body.classList.remove("error-state-active");
			if (treeViewEl) treeViewEl.classList.add("hidden");
			if (fanChartViewEl) fanChartViewEl.classList.add("hidden");
			if (tableViewEl) tableViewEl.classList.add("hidden");
			if (profileContentEl) profileContentEl.classList.add("hidden");
			if (analyticsViewEl) analyticsViewEl.classList.add("hidden");
			if (mapViewEl) mapViewEl.classList.remove("hidden");
		}
		
		if (mode !== "analytics") {
			document.body.classList.remove("in-analytics");
		}
		document.body.classList.toggle("in-table-view", mode === "table");
		
		const fabBtn = document.getElementById("mobile-menu-btn");
		if (fabBtn) {
			if (mode === "analytics") {
				fabBtn.style.setProperty("display", "none", "important");
			} else if (!document.querySelector(".popup-overlay.show, .popup-overlay.open")) {
				fabBtn.style.removeProperty("display");
			}
		}

		const breadcrumbsEl = document.getElementById("breadcrumbs-container");
		if (breadcrumbsEl) {
		    if (mode === "analytics" && window.innerWidth < 768) breadcrumbsEl.style.display = "none";
		    else breadcrumbsEl.style.display = "";
		}

		this._updateViewToggleButton(mode);
		this.updateMapToggleButton(mode === "map");
	}

	_renderError() {
		this._setUIVisibility("error");
		const profileContentEl = document.getElementById("profile-content");
		if (profileContentEl) {
			profileContentEl.innerHTML = renderErrorState();
		}
		this.app.managers.relationship?.restoreUI(false);
	}

	_renderTree(id, engine) {
		this._setUIVisibility("tree");
		this._updateViewToggleButton("tree");
		const treeRootEl = document.getElementById("tree-root");
		const treeViewEl = document.getElementById("tree-view");

		if (treeRootEl) {
			treeRootEl.innerHTML = "";

			const filterIds =
				this.app.managers.lineage?.logic?.mode !== "all"
					? this.app.managers.lineage?.logic?.queue
					: null;
			const isMobile = this._mediaQueryList.matches;

			if (isMobile) {
				treeRootEl.className = "genealogy-tree-mobile-wrapper";
				treeRootEl.innerHTML = buildMobileGenerationHTML(
					id,
					engine,
					5,
					filterIds,
				);
			} else {
				treeRootEl.className = "genealogy-tree";
				const rootUl = document.createElement("ul");
				rootUl.innerHTML = buildGenerationHTML(id, engine, 5, filterIds);
				treeRootEl.appendChild(rootUl);
			}

			if (window.zoomManager) {
				void treeRootEl.offsetHeight;
				window.zoomManager.reset();
				requestAnimationFrame(() => {
					if (treeViewEl) treeViewEl.style.opacity = "1";
				});
			} else {
				if (treeViewEl) treeViewEl.style.opacity = "1";
			}
		}
	}

	_renderProfile(personData) {
		this._setUIVisibility("profile");
		renderProfile(personData);
	}

	_renderMap() {
		this._setUIVisibility("map");
		if (this.app.managers.map) {
			this.app.managers.map.render();
		}
	}

	_renderCircle(id, engine) {
		if (this._mediaQueryList?.matches) {
			this._renderTree(id, engine);
			return;
		}
		this._setUIVisibility("circle");
		const fanChartViewEl = document.getElementById("fan-chart-view");
		if (this.app.managers.fanChart) {
			const currentUrl = new URL(window.location);
			const lineageMode = this.app.managers.lineage?.mode || currentUrl.searchParams.get("line") || "all";
			this.app.managers.fanChart.render(id, lineageMode);
			requestAnimationFrame(() => {
				if (fanChartViewEl) fanChartViewEl.style.opacity = "1";
			});
		} else {
			if (fanChartViewEl) fanChartViewEl.style.opacity = "1";
		}
		this._updateViewToggleButton("circle");
	}

	getNextViewMode(currentView) {
		const view = currentView || "tree";
		if (this._mediaQueryList?.matches) {
			return view === "table" ? "tree" : "table";
		}
		if (view === "tree") return "circle";
		if (view === "circle" || view === "fan") return "table";
		return "tree";
	}

	_renderTable(id) {
		const tableViewEl = document.getElementById("table-view");
		const wasAlreadyVisible = Boolean(tableViewEl && !tableViewEl.classList.contains("hidden"));
		this._setUIVisibility("table");
		if (this.app.managers.tableView) {
			const currentUrl = new URL(window.location);
			const lineageMode = this.app.managers.lineage?.mode || currentUrl.searchParams.get("line") || "all";
			this.app.managers.tableView.render(lineageMode, id, {
				scroll: true,
				behavior: wasAlreadyVisible ? "smooth" : "auto",
				pulse: true,
				announce: wasAlreadyVisible,
			});
			if (!wasAlreadyVisible && tableViewEl) {
				requestAnimationFrame(() => {
					tableViewEl.style.opacity = "1";
				});
			} else if (tableViewEl) {
				tableViewEl.style.opacity = "1";
			}
		} else if (tableViewEl) {
			tableViewEl.style.opacity = "1";
		}
		this._updateViewToggleButton("table");
	}

	_updateViewToggleButton(view) {
		const isTableActive = view === "table";
		const mobileTableBtn = document.querySelector('.js-mobile-action[data-action="table"]');
		if (mobileTableBtn) {
			mobileTableBtn.classList.toggle("is-active", isTableActive);
			mobileTableBtn.setAttribute("aria-pressed", isTableActive ? "true" : "false");
		}

		const btn = document.getElementById("btn-view-toggle");
		if (!btn) return;
		if (this._mediaQueryList?.matches) {
			btn.style.display = "none";
			return;
		}
		btn.style.display = "";
		btn.classList.remove("active");
		const icon = btn.querySelector("i");
		const nextView = this.getNextViewMode(view);

		const tOr = (key, fallback) => {
			const val = i18n.t(key);
			return val && val !== key ? val : fallback;
		};

		if (nextView === "circle") {
			const label = tOr("ui.viewCircle", "Коло роду");
			btn.setAttribute("data-i18n-title", "ui.viewCircle");
			btn.setAttribute("title", label);
			btn.setAttribute("aria-label", `Перемкнути на: ${label}`);
			if (icon) icon.className = "ri-pie-chart-2-line";
		} else if (nextView === "table") {
			const label = tOr("ui.viewTable", "Таблиця роду");
			btn.setAttribute("data-i18n-title", "ui.viewTable");
			btn.setAttribute("title", label);
			btn.setAttribute("aria-label", `Перемкнути на: ${label}`);
			if (icon) icon.className = "ri-table-2";
		} else {
			const label = tOr("ui.viewTree", "Родове дерево");
			btn.setAttribute("data-i18n-title", "ui.viewTree");
			btn.setAttribute("title", label);
			btn.setAttribute("aria-label", `Перемкнути на: ${label}`);
			if (icon) icon.className = "ri-node-tree";
		}
	}

	_setLastNonMapTarget(target) {
		if (!target) return;
		this._lastNonMapTarget = target;
		try {
			sessionStorage.setItem(MAP_RETURN_STORAGE_KEY, JSON.stringify(target));
		} catch (_) {}
	}

	_getLastNonMapTarget() {
		if (this._lastNonMapTarget) return this._lastNonMapTarget;
		try {
			const raw = sessionStorage.getItem(MAP_RETURN_STORAGE_KEY);
			if (raw) {
				const parsed = JSON.parse(raw);
				if (parsed && (parsed.type === "view" || parsed.type === "relationship")) {
					this._lastNonMapTarget = parsed;
					return parsed;
				}
			}
		} catch (_) {}
		return null;
	}

	_resolveReturnTargetFromUrl(url = new URL(window.location)) {
		const currentMode = url.searchParams.get("mode");
		if (currentMode === "relationship") {
			const targetId = url.searchParams.get("target_id");
			if (targetId) {
				return {
					type: "relationship",
					id: url.searchParams.get("id") || this.app.currentProfileId || this.app.rootPersonId,
					targetId: String(targetId),
					relIdx: parseInt(url.searchParams.get("rel_idx"), 10) || 0,
				};
			}
		}

		const currentView = url.searchParams.get("view");
		if (currentView !== "map") {
			return { type: "view", view: normalizeReturnView(currentView) };
		}
		return null;
	}

	_getMapReturnLabel() {
		const target = this._getLastNonMapTarget();
		if (target?.type === "relationship") {
			return MAP_RETURN_VIEW_LABELS.relationship;
		}
		let view = target?.type === "view" && target.view ? target.view : "tree";
		if (this._mediaQueryList?.matches && (view === "circle" || view === "fan")) {
			view = "tree";
		}
		return MAP_RETURN_VIEW_LABELS[view] || MAP_RETURN_VIEW_LABELS.tree;
	}

	isMapViewActive() {
		const currentUrl = new URL(window.location);
		const mapViewEl = document.getElementById("map-view");
		return (
			currentUrl.searchParams.get("view") === "map" ||
			Boolean(mapViewEl && !mapViewEl.classList.contains("hidden"))
		);
	}

	updateMapToggleButton(isMapActive) {
		const returnLabel = isMapActive ? this._getMapReturnLabel() : "";
		const activeTitle = returnLabel ? `Закрити мапу (${returnLabel})` : "Закрити мапу";

		document.querySelectorAll(".js-open-map").forEach((btn) => {
			btn.classList.toggle("is-active", isMapActive);
			btn.setAttribute("aria-pressed", isMapActive ? "true" : "false");
			btn.setAttribute("title", isMapActive ? activeTitle : "Мапа родоводу");
			btn.setAttribute("aria-label", isMapActive ? activeTitle : "Мапа родоводу");
		});

		const mobileMapBtn = document.querySelector('.js-mobile-action[data-action="map"]');
		if (mobileMapBtn) {
			mobileMapBtn.classList.toggle("is-active", isMapActive);
			mobileMapBtn.setAttribute("aria-pressed", isMapActive ? "true" : "false");
			const labelEl = mobileMapBtn.querySelector(".mobile-nav-label");
			const descEl = mobileMapBtn.querySelector(".mobile-nav-desc");
			if (labelEl) {
				labelEl.textContent = isMapActive ? "Закрити мапу" : "Мапа родоводу";
			}
			if (descEl) {
				descEl.textContent = isMapActive
					? `Повернутися: ${returnLabel || MAP_RETURN_VIEW_LABELS.tree}`
					: "Географія та розселення роду";
			}
		}
	}

	closeMap() {
		const targetPersonId = this.app.currentProfileId || this.app.rootPersonId;
		const target = this._getLastNonMapTarget();

		if (
			target?.type === "relationship" &&
			target.targetId &&
			this.app.managers?.relationship
		) {
			this.app.managers.relationship.showComparison(
				target.id || targetPersonId,
				target.targetId,
				null,
				target.relIdx || 0,
			);
			this.updateMapToggleButton(false);
			return;
		}

		const fallbackView = target?.type === "view" && target.view ? target.view : "tree";
		this.navigateToId(targetPersonId, false, fallbackView);
	}

	toggleMap() {
		if (this.isMapViewActive()) {
			this.closeMap();
			return;
		}

		const returnTarget = this._resolveReturnTargetFromUrl();
		if (returnTarget) {
			this._setLastNonMapTarget(returnTarget);
		}
		this.navigateToId(this.app.currentProfileId || this.app.rootPersonId, false, "map");
	}

	_checkAccessRulesFast(id, rootId, engine) {
		if (String(id) === String(rootId)) return null;
		const strId = String(id || "").toLowerCase().trim();
		if (strId.includes(".") || strId.startsWith("f")) return "indirect";

		if (engine) ensureIndexes(engine);
		const rawBasic = engine?._indexes?.basic?.get(String(id));
		const basicRow = Array.isArray(rawBasic) ? rawBasic[0] : rawBasic;
		const rawFam = !basicRow ? engine?._indexes?.family?.get(String(id)) : null;
		const famRow = Array.isArray(rawFam) ? rawFam[0] : rawFam;

		if (!basicRow && !famRow) {
			return !strId.startsWith("v_") ? "not_found" : null;
		}
		const rawStatus = basicRow
			? (basicRow.status ?? "")
			: (famRow?.fam_status ?? famRow?.status ?? "");
		return this._checkAccessRules(id, rootId, { status: rawStatus, _isMissing: false });
	}

	handlePopState() {
		const currentUrl = new URL(window.location);
		const mode = currentUrl.searchParams.get("mode");
		let viewParam = currentUrl.searchParams.get("view");
		if (this._mediaQueryList?.matches && (viewParam === "circle" || viewParam === "fan")) {
			viewParam = "tree";
		}
		const rootId = this.app.rootPersonId;
		const managers = this.app.managers;
		const engine = this.app.engine;

		const rawId = this._normalizeUrlParams(currentUrl, rootId);
		const id = resolveRealId(rawId, engine) || rawId;

		const lineMode = currentUrl.searchParams.get("line") || "all";
		if (managers.lineage && managers.lineage.mode !== lineMode) {
			managers.lineage.setMode(lineMode, false);
			return;
		}

		this.app.currentProfileId = id;
		const needsFullProfile = viewParam === "profile" && mode !== "relationship";
		const personData = needsFullProfile ? buildPersonObject(id, engine) : null;

		const accessDeniedReason = needsFullProfile
			? this._checkAccessRules(id, rootId, personData)
			: this._checkAccessRulesFast(id, rootId, engine);
		if (accessDeniedReason) {
			this._renderError();
			return;
		}

		if (managers.lineage && managers.lineage.mode !== "all") {
			const allowedIds = managers.lineage.queue;
			if (!allowedIds.includes(String(id)) && String(id) !== String(rootId)) {
				this.navigateToId(rootId, true);
				return;
			}
		}

		if (mode === "relationship") {
			this._setUIVisibility("tree");
			const targetId = currentUrl.searchParams.get("target_id");
			const relIdx = parseInt(currentUrl.searchParams.get("rel_idx"), 10) || 0;

			if (targetId) {
				this._setLastNonMapTarget({
					type: "relationship",
					id: String(id),
					targetId: String(targetId),
					relIdx,
				});
				managers.relationship?.showComparison(id, targetId, null, relIdx);
			} else {
				this.navigateToId(id, true);
			}
			return;
		}

		managers.relationship?.restoreUI(false);

		if (viewParam !== "map") {
			this._setLastNonMapTarget({ type: "view", view: normalizeReturnView(viewParam) });
		}

		if (viewParam === "analytics") {
			this._setUIVisibility("analytics");
			if (managers.analytics) managers.analytics.render();
		} else if (viewParam === "map") {
			this._renderMap();
		} else if (viewParam === "profile") {
			this._renderProfile(personData);
		} else if (viewParam === "circle" || viewParam === "fan") {
			this._renderCircle(id, engine);
		} else if (viewParam === "table") {
			this._renderTable(id);
		} else {
			this._renderTree(id, engine);
		}

		managers.navigation?.start(id);

		if (typeof managers.lineage?.logic?.buildPath === "function") {
			const path = managers.lineage.logic.buildPath(id);
			managers.breadcrumbs?.renderPath(path);
		}
	}
}
