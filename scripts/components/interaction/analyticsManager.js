import { COLUMNS } from "../../core/dbSchema.js";
import { i18n } from "../../core/i18n.js";
import { calculateAgeAtDeath, convertJulianToGregorian, extractNumber } from "../../utils/dateUtils.js";
import { resolveCoatUrl } from "../../utils/coatUtils.js";
import { renderPersonTile } from "../ui/shared/personTile.js";
import { findPersonDetails, generateInitialsAvatar, getAvatarUrl, getEffectiveStatusMap, resolveStatus, formatPersonDisplay } from "../../utils/personUtils.js";
import { escapeHtml } from "../../utils/helpers.js";

function scrollPillToCenter(pill) {
    if (!pill) return;
    const navBar = pill.closest('.analytics-quick-nav-bar');
    if (navBar) {
        const pillRect = pill.getBoundingClientRect();
        const navRect = navBar.getBoundingClientRect();
        const scrollDelta = (pillRect.left - navRect.left) - (navRect.width / 2) + (pillRect.width / 2);
        navBar.scrollBy({ left: scrollDelta, behavior: 'smooth' });
    }
}

function updateStickyPanelCssVar(panelEl, cssVarName) {
    if (panelEl) {
        const h = panelEl.offsetHeight;
        if (h > 0) {
            document.documentElement.style.setProperty(cssVarName, `${h}px`);
        }
    }
}

function scrollToAnalyticsTarget(targetEl, stickyPanelEl) {
    if (!targetEl) return;
    const isDesktop = window.innerWidth >= 768;
    const scrollContainer = isDesktop ? (document.querySelector('.analytics-dialog .analytics-body') || document.querySelector('.analytics-body')) : null;
    const headerH = isDesktop ? 0 : 56;
    const stickyH = stickyPanelEl ? stickyPanelEl.offsetHeight : 0;
    const totalOffset = headerH + stickyH + 16;

    if (scrollContainer) {
        const targetRect = targetEl.getBoundingClientRect();
        const containerRect = scrollContainer.getBoundingClientRect();
        const scrollPos = targetRect.top - containerRect.top + scrollContainer.scrollTop - stickyH - 16;
        scrollContainer.scrollTo({ top: Math.max(0, scrollPos), behavior: 'smooth' });
    } else {
        const targetRect = targetEl.getBoundingClientRect();
        const scrollPos = targetRect.top + (window.pageYOffset || document.documentElement.scrollTop) - totalOffset;
        window.scrollTo({ top: Math.max(0, scrollPos), behavior: 'smooth' });
    }
}

function createAnalyticsSectionObserver(manager, items, quickNav, pillSelector, stickyPanelEl, callback) {
    if (!window.IntersectionObserver) return null;
    const isDesktop = window.innerWidth >= 768;
    const scrollContainer = isDesktop ? (document.querySelector('.analytics-dialog .analytics-body') || document.querySelector('.analytics-body')) : null;
    const headerH = isDesktop ? 0 : 56;
    const stickyH = stickyPanelEl ? stickyPanelEl.offsetHeight : 0;
    const topMargin = -(headerH + stickyH + 12);

    const observer = new IntersectionObserver((entries) => {
        if (manager && manager._isProgrammaticScroll) return;
        const intersecting = entries.filter(e => e.isIntersecting);
        if (intersecting.length > 0) {
            intersecting.sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
            const best = intersecting[0];
            const id = best.target.id;
            const pill = quickNav ? quickNav.querySelector(`${pillSelector}[data-target="${id}"]`) : null;
            if (pill) {
                quickNav.querySelectorAll(pillSelector).forEach(b => b.classList.remove('active'));
                pill.classList.add('active');
                scrollPillToCenter(pill);
            }
            if (callback) callback(best.target, pill);
        }
    }, {
        root: scrollContainer || null,
        rootMargin: `${topMargin}px 0px -55% 0px`,
        threshold: 0.05
    });

    items.forEach(item => observer.observe(item));
    return observer;
}

export class AnalyticsManager {
	constructor(engine) {
		this.engine = engine;
		this.openBtn = document.getElementById("btn-analytics");
		
		this.containerGeneral = document.getElementById("analytics-general");
		this.containerLifespan = document.getElementById("analytics-lifespan");
		this.containerNamesM = document.getElementById("analytics-names-m");
		this.containerNamesF = document.getElementById("analytics-names-f");

		
		
		this.containerPlaces = document.getElementById("analytics-places");
		// New summary logic
		this.containerSummary = document.getElementById("analytics-summary");
		this.btnToggleDetails = document.getElementById("btn-toggle-analytics-details");
		this.detailedView = document.getElementById("analytics-detailed-view");

		window.addEventListener("resize", () => {
			updateStickyPanelCssVar(document.querySelector('.analytics-timeline-sticky-panel'), '--timeline-sticky-h');
			updateStickyPanelCssVar(document.querySelector('.analytics-places-sticky-panel'), '--places-sticky-h');
			updateStickyPanelCssVar(document.querySelector('#analytics-events .analytics-quick-nav-bar'), '--events-sticky-h');
			updateStickyPanelCssVar(document.querySelector('#analytics-names-sticky-controls'), '--names-sticky-h');
		});
		if (this.btnToggleDetails) {
		    this.btnToggleDetails.addEventListener("click", () => {
		        if (this.detailedView.style.display === "none") {
		            this.detailedView.style.display = "flex";
		            this.btnToggleDetails.innerHTML = 'Сховати деталі <i class="ri-arrow-up-s-line" style="margin-left: 8px;"></i>';
		        } else {
		            this.detailedView.style.display = "none";
		            this.btnToggleDetails.innerHTML = 'Детальна статистика <i class="ri-arrow-down-s-line" style="margin-left: 8px;"></i>';
		        }
		    });
		}

		if (this.openBtn) {
			this.openBtn.addEventListener("click", () => {
				document.body.classList.add("in-analytics");
				const fabBtn = document.getElementById("mobile-menu-btn");
				if (fabBtn) fabBtn.style.setProperty("display", "none", "important");
			    const url = new URL(window.location);
                if (url.searchParams.get("view") === "analytics") {
                    if (window.app && window.app.navigateToId) {
					    window.app.navigateToId(window.app.currentProfileId || window.app.rootPersonId, false, "tree");
				    }
                } else if (window.app && window.app.navigateToId) {
					window.app.navigateToId(window.app.currentProfileId || window.app.rootPersonId, false, "analytics");
				}
			});
		}

		this.viewEl = document.getElementById("analytics-view");
		if (this.viewEl) {
			this.viewEl.addEventListener("click", (e) => {
				if (e.target === this.viewEl) {
					this._closeAnalytics();
				}
			});
		}

		document.addEventListener("keydown", (e) => {
			if (e.key === "Escape") {
				const coatOverlay = document.getElementById("coat-preview-overlay");
				if (coatOverlay && coatOverlay.classList.contains("show")) {
					coatOverlay.classList.remove("show");
					coatOverlay.classList.add("hidden");
					return;
				}
				if (this.viewEl && !this.viewEl.classList.contains("hidden")) {
					const detailedView = document.getElementById("analytics-detailed-view");
					if (detailedView && detailedView.style.display !== "none") {
						document.getElementById("btn-back-to-summary")?.click();
					} else {
						this._closeAnalytics();
					}
				}
			}
		});

		this.closeBtn = document.getElementById("btn-close-analytics");
		if (this.closeBtn) {
		    this.closeBtn.addEventListener("click", () => {
		        this._closeAnalytics();
		    });
		}
		this.backBtn = document.getElementById("btn-back-analytics");
		if (this.backBtn) {
		    this.backBtn.addEventListener("click", () => {
		        const detailedView = document.getElementById("analytics-detailed-view");
		        if (detailedView && detailedView.style.display !== "none") {
		            document.getElementById("btn-back-to-summary")?.click();
		            return;
		        }
		        this._closeAnalytics();
		    });
		}
	}

	_closeAnalytics() {
		const detailedView = document.getElementById("analytics-detailed-view");
		if (detailedView) {
			detailedView.style.display = "none";
			detailedView.classList.remove('has-sort-controls');
		}
		if (this.containerSummary) this.containerSummary.style.display = "flex";
		const analyticsView = document.getElementById("analytics-view");
		if (analyticsView) analyticsView.classList.remove('in-detailed-view');
		const headerTitle = document.getElementById("analytics-header-title");
		if (headerTitle) headerTitle.textContent = "Аналітика родоводу";
		const btnBackModal = document.getElementById("btn-back-analytics");
		if (btnBackModal) btnBackModal.style.display = "none";
		document.body.classList.remove("in-analytics");
		const fabBtn = document.getElementById("mobile-menu-btn");
		if (fabBtn && !document.querySelector(".popup-overlay.show, .popup-overlay.open")) {
			fabBtn.style.removeProperty("display");
		}

		if (window.app && window.app.navigateToId) {
			window.app.navigateToId(window.app.currentProfileId || window.app.rootPersonId, false, "tree");
		}
	}

	_getPersonPIB(details, eventType = null) {
		if (!details) return "";
		let s = details.surname || "";
		let n = details.name || "";
		let pat = details.patronymic || "";
		const isFem = details.gender === "f" || details.gender === "ж";
		if (["birth", "baptism", "marriage", "народження", "хрещення", "шлюб"].includes(eventType)) {
			if (isFem) s = details.maidenName ? details.maidenName : (s || "");
		} else if (["death", "funeral", "смерть", "поховання"].includes(eventType)) {
			if (isFem) {
				if (details.marriedName) {
					const mSurnames = String(details.marriedName).split(/[,;]/).map(x => x.trim()).filter(Boolean);
					if (mSurnames.length > 0) s = mSurnames[mSurnames.length - 1];
					else s = details.maidenName ? details.maidenName : (s || "");
				} else {
					s = details.maidenName ? details.maidenName : (s || "");
				}
			}
		} else if (isFem && details.maidenName) {
			s = details.maidenName;
		}
		return formatPersonDisplay({ surname: s, name: n, patronymic: pat });
	}

	_renderPersonChip(person, eventType = null) {
		if (!person) return '<span style="color: var(--color-text-muted);">Невідомо</span>';
		const pid = typeof person === "object" ? (person.id || person.pid) : person;
		if (!pid) return '<span style="color: var(--color-text-muted);">Невідомо</span>';
		
		const details = findPersonDetails(pid, this.engine) || {};
		const isFem = details.gender === "f" || details.gender === "ж" || (typeof person === "object" && person.gender === "f");
		const avatarUrl = getAvatarUrl(details.photo, isFem, details.name || (typeof person === "object" ? person.name : ""), details.surname);
		const pib = this._getPersonPIB(details, eventType) || (typeof person === "object" ? formatPersonDisplay(person) : "") || "Невідомо";
		
		return `
			<a href="?id=${encodeURIComponent(pid)}&view=profile" class="analytics-person-link js-stop-prop analytics-person-chip" data-pid="${pid}">
				<img src="${avatarUrl}" class="analytics-person-avatar" alt="" />
				<span class="analytics-person-name">${escapeHtml(pib)}</span>
			</a>
		`;
	}

	_renderCoupleGroup(person1, person2, eventType = "шлюб") {
		if (!person1 && !person2) return '<span style="color: var(--color-text-muted);">Невідомо</span>';
		if (person1 && !person2) return this._renderPersonChip(person1, eventType);
		if (!person1 && person2) return this._renderPersonChip(person2, eventType);

		const p1Html = this._renderPersonChip(person1, eventType);
		const p2Html = this._renderPersonChip(person2, eventType);

		return `
			<div class="analytics-couple-card" data-event-type="marriage">
				<div class="analytics-couple-partner">${p1Html}</div>
				<div class="analytics-couple-partner">${p2Html}</div>
			</div>
		`;
	}

	render() {
		try {
			document.body.classList.add("in-analytics");
			const fabBtn = document.getElementById("mobile-menu-btn");
			if (fabBtn) fabBtn.style.setProperty("display", "none", "important");
			const btnBackModal = document.getElementById("btn-back-analytics");
			const analyticsView = document.getElementById("analytics-view");
			if (btnBackModal && analyticsView && !analyticsView.classList.contains("in-detailed-view")) {
				btnBackModal.style.setProperty("display", "none", "important");
			}

			if (this._isRendered && this._lastEnginePeople === this.engine?.people) {
				return;
			}
			this.calculateStats();
			this._isRendered = true;
			this._lastEnginePeople = this.engine?.people;
		} catch (e) {
			console.error("Помилка розрахунку аналітики:", e);
			if (this.containerSummary) {
				this.containerSummary.innerHTML = `
					<div class="analytics-error-state" style="padding: 32px 16px; text-align: center; color: var(--color-text-meta);">
						<i class="ri-error-warning-line" style="font-size: 40px; color: var(--color-danger, #ef4444); margin-bottom: 12px; display: inline-block;"></i>
						<h4 style="font-size: 16px; font-weight: 600; color: var(--color-text-main); margin-bottom: 8px;">Не вдалося розрахувати статистику</h4>
						<p style="font-size: 13px; max-width: 400px; margin: 0 auto;">Будь ласка, перевірте цілісність таблиць бази даних або оновіть сторінку.</p>
					</div>
				`;
			}
		}
	}

	initAccordions() {
	    const container = document.getElementById("analytics-view");
	    if (!container) return;
	    const sections = container.querySelectorAll(".analytics-section");
        sections.forEach(sec => {
            const h4 = sec.querySelector("h4");
            if (h4 && !h4.dataset.accordionInit) {
                h4.dataset.accordionInit = "true";
                
                const icon = document.createElement("i");
                icon.className = "ri-arrow-down-s-line analytics-mobile-accordion-icon";
                h4.appendChild(icon);

                h4.addEventListener("click", () => {
                    if (window.innerWidth <= 768) {
                        sec.classList.toggle("accordion-open");
                    }
                });
            }
        });
	}

	calculateStats() {
		if (!this.engine || !this.containerGeneral) return;
		this.initAccordions();

        let visibleIds = null;
        if (window.app && window.app.managers && window.app.managers.lineage && window.app.managers.lineage.logic) {
            visibleIds = new Set(window.app.managers.lineage.logic.queue.map(String));
        }

		// 1. General Stats
		let maleCount = 0;
		let femaleCount = 0;
		let unknownCount = 0;
		let totalPeople = 0;
        let confirmedCount = 0;
        let unconfirmedCount = 0;
        let confirmedMale = 0;
        let confirmedFemale = 0;
        let unconfirmedMale = 0;
        let unconfirmedFemale = 0;
		       let totalFamilies = 0;
        if (this.engine.db.familyList) {
            if (!visibleIds) {
                totalFamilies = this.engine.db.familyList.length;
            } else {
                this.engine.db.familyList.forEach(f => {
                    const hid = f[COLUMNS.family?.husbandId || "husband_id"];
                    const wid = f[COLUMNS.family?.wifeId || "wife_id"];
                    if (visibleIds.has(String(hid)) || visibleIds.has(String(wid))) {
                        totalFamilies++;
                    }
                });
            }
        }

		const namesM = {};
		const namesF = {};
		const placesCount = {};
		const placesOrder = [];

		const lifespansConfirmed = [];
        const lifespansApprox = [];
        
        const surnamesMap = {};
        const nicknamesMap = {};
        const surnamesOrder = [];
        const nicknamesOrder = {};
        const namesMOrder = [];
        const namesFOrder = [];


		// Create quick lookups for events
		const birthMap = new Map();
		if (this.engine.db.birth) {
			this.engine.db.birth.forEach(b => {
				const pid = b[COLUMNS.birth?.personId || "person_id"];
                if (visibleIds && !visibleIds.has(String(pid))) return;
				if (!birthMap.has(pid)) birthMap.set(pid, []);
				birthMap.get(pid).push(b);
			});
		}

		const deathMap = new Map();
		if (this.engine.db.death) {
			this.engine.db.death.forEach(d => {
				const pid = d[COLUMNS.death?.personId || "person_id"];
                if (visibleIds && !visibleIds.has(String(pid))) return;
				if (!deathMap.has(pid)) deathMap.set(pid, []);
				deathMap.get(pid).push(d);
			});
		}
        
        // Count places
        const getPersonName = (pid, eventType) => {
            if (!pid) return "Невідомо";
            const details = findPersonDetails(pid, this.engine);
            if (!details || (!details.name && !details.surname)) return "Невідомо";
            
            let s = details.surname || "";
            let n = details.name || "";
            let pat = details.patronymic || "";
            
            const isFem = details.gender === "f" || details.gender === "ж";
            if (["birth", "baptism", "marriage", "народження", "хрещення", "шлюб"].includes(eventType)) {
                if (isFem) {
                    s = details.maidenName ? details.maidenName : "";
                }
            } else if (["death", "funeral", "смерть", "поховання"].includes(eventType)) {
                if (isFem) {
                    if (details.marriedName) {
                        const mSurnames = String(details.marriedName).split(/[,;]/).map(x => x.trim()).filter(Boolean);
                        if (mSurnames.length > 0) {
                            s = mSurnames[mSurnames.length - 1];
                        } else {
                            s = details.maidenName ? details.maidenName : "";
                        }
                    } else {
                        s = details.maidenName ? details.maidenName : "";
                    }
                }
            } else {
                if (isFem) {
                    s = details.maidenName ? details.maidenName : "";
                }
            }
            
            const fullName = formatPersonDisplay({ surname: s, name: n, patronymic: pat });
            return `<a href="?id=${encodeURIComponent(pid)}&view=profile" class="js-stop-prop analytics-person-link" style="color: var(--color-text-main); text-decoration: none;">${escapeHtml(fullName)}</a>`;
        };

        const EVENT_ORDER = ["народження", "хрещення", "шлюб", "смерть", "поховання", "згадки в індексах пращурів", "походження"];
        const getEventSortIndex = (eventName) => {
            const idx = EVENT_ORDER.indexOf(eventName);
            return idx !== -1 ? idx : 999;
        };

        const personRank = {};
        if (this.engine.db.basic) {
            this.engine.db.basic.forEach((p, idx) => {
                const pid = p[COLUMNS.basic?.id || "person_id"];
                if (pid) personRank[String(pid)] = idx;
            });
        }
        if (this.engine.db.familyList) {
            this.engine.db.familyList.forEach((f, idx) => {
                const pid = f[COLUMNS.familyList?.id || "fam_id"];
                if (pid && personRank[String(pid)] === undefined) personRank[String(pid)] = 1000000 + idx;
            });
        }
        if (this.engine.db.participants) {
            this.engine.db.participants.forEach((p, idx) => {
                const pid = p[COLUMNS.participants?.id || "p_id"];
                if (pid && personRank[String(pid)] === undefined) personRank[String(pid)] = 2000000 + idx;
            });
        }

        const placeFirstAppearance = {};

        const countPlace = (placeId, eventType, peopleList = [], personIds = []) => {
            if (placeId && String(placeId).trim() !== "") {
                const pName = String(placeId).trim();
                if (!placesCount[pName]) { 
                    placesCount[pName] = { total: 0, events: {}, peopleLists: {} }; 
                    placesOrder.push(pName); 
                    placeFirstAppearance[pName] = { pRank: Infinity, eRank: Infinity };
                }
                
                const eRank = getEventSortIndex(eventType);
                personIds.forEach(pid => {
                    const strPid = String(pid);
                    let pRank = personRank[strPid];
                    if (pRank === undefined) {
                        const num = parseInt(strPid, 10);
                        pRank = isNaN(num) ? 3000000 : 3000000 + num;
                    }
                    if (pRank < placeFirstAppearance[pName].pRank) {
                        placeFirstAppearance[pName].pRank = pRank;
                        placeFirstAppearance[pName].eRank = eRank;
                    } else if (pRank === placeFirstAppearance[pName].pRank) {
                        if (eRank < placeFirstAppearance[pName].eRank) {
                            placeFirstAppearance[pName].eRank = eRank;
                        }
                    }
                });

                if (!placesCount[pName].peopleLists[eventType]) {
                    placesCount[pName].peopleLists[eventType] = new Map();
                }
                const pMap = placesCount[pName].peopleLists[eventType];
                const oldSize = pMap.size;
                peopleList.forEach(p => {
                    const key = typeof p === "object" ? (p.key || (p.isCouple ? `${p.hid}_${p.wid}` : String(p.pid))) : String(p);
                    if (!pMap.has(key)) pMap.set(key, p);
                });
                const newSize = pMap.size;
                placesCount[pName].total += (newSize - oldSize);
                placesCount[pName].events[eventType] = newSize;
            }
        };

        if (this.engine.db.birth) {
            this.engine.db.birth.forEach(b => {
                const pid = b[COLUMNS.birth?.personId || "person_id"];
                if (visibleIds && !visibleIds.has(String(pid))) return;
                countPlace(b[COLUMNS.birth?.placeId || "place_id"], "народження", [{ key: String(pid), pid, name: getPersonName(pid, "народження") }], [pid]);
            });
        }
        if (this.engine.db.death) {
            this.engine.db.death.forEach(d => {
                const pid = d[COLUMNS.death?.personId || "person_id"];
                if (visibleIds && !visibleIds.has(String(pid))) return;
                countPlace(d[COLUMNS.death?.placeId || "place_id"], "смерть", [{ key: String(pid), pid, name: getPersonName(pid, "смерть") }], [pid]);
            });
        }
        if (this.engine.db.marriage) {
            this.engine.db.marriage.forEach(m => {
                const hid = m[COLUMNS.marriage?.personId || "person_id"];
                const wid = m[COLUMNS.marriage?.spouseId || "spouse_id"];
                if (visibleIds && !visibleIds.has(String(hid)) && !visibleIds.has(String(wid))) return;
                const hName = getPersonName(hid, "шлюб");
                const wName = getPersonName(wid, "шлюб");
                const couple = (hid || wid) ? `${hName} та ${wName}` : "Невідомо";
                countPlace(m[COLUMNS.marriage?.placeId || "place_id"], "шлюб", [{ key: `${hid}_${wid}`, isCouple: true, hid, wid, name: couple }], [hid, wid]);
            });
        }
        if (this.engine.db.baptism) {
            this.engine.db.baptism.forEach(m => {
                const pid = m[COLUMNS.baptism?.personId || "person_id"];
                if (visibleIds && !visibleIds.has(String(pid))) return;
                countPlace(m[COLUMNS.baptism?.placeId || "place_id"], "хрещення", [{ key: String(pid), pid, name: getPersonName(pid, "хрещення") }], [pid]);
            });
        }
        if (this.engine.db.funeral) {
            this.engine.db.funeral.forEach(m => {
                const pid = m[COLUMNS.funeral?.personId || "person_id"];
                if (visibleIds && !visibleIds.has(String(pid))) return;
                countPlace(m[COLUMNS.funeral?.placeId || "place_id"], "поховання", [{ key: String(pid), pid, name: getPersonName(pid, "поховання") }], [pid]);
            });
        }
        if (this.engine.db.familyList) {
            this.engine.db.familyList.forEach(f => {
                const pid = f[COLUMNS.familyList?.id || "fam_id"];
                if (visibleIds && !visibleIds.has(String(pid))) return;
                const placeId = f[COLUMNS.familyList?.birthPlace || "fam_birth_place"];
                if (placeId && String(placeId).trim() !== "") {
                    const pName = String(placeId).trim();
                    const personName = getPersonName(pid);
                    let alreadyExists = false;
                    if (placesCount[pName]) {
                        for (const eventName of Object.keys(placesCount[pName].peopleLists)) {
                            if (eventName !== "згадки в індексах пращурів" && placesCount[pName].peopleLists[eventName].has(String(pid))) {
                                alreadyExists = true; break;
                            }
                        }
                    }
                    if (!alreadyExists) countPlace(placeId, "згадки в індексах пращурів", [{ key: String(pid), pid, name: personName }], [pid]);
                }
            });
        }
        if (this.engine.db.participants) {
            this.engine.db.participants.forEach(p => {
                const pid = p[COLUMNS.participants?.id || "p_id"];
                if (visibleIds && !visibleIds.has(String(pid))) return;
                const placeId = p[COLUMNS.participants?.birthPlace || "p_birth_place"];
                if (placeId && String(placeId).trim() !== "") {
                    const pName = String(placeId).trim();
                    const personName = getPersonName(pid);
                    let alreadyExists = false;
                    if (placesCount[pName]) {
                        for (const eventName of Object.keys(placesCount[pName].peopleLists)) {
                            if (eventName !== "згадки в індексах пращурів" && placesCount[pName].peopleLists[eventName].has(String(pid))) {
                                alreadyExists = true; break;
                            }
                        }
                    }
                    if (!alreadyExists) countPlace(placeId, "згадки в індексах пращурів", [{ key: String(pid), pid, name: personName }], [pid]);
                }
            });
        }


        const normalizeSurname = (surname) => {
            let s = surname.replace(/[\?0-9]/g, '').trim();
            const boundary = "(?![А-Яа-яЄєІіЇїҐґa-zA-Z])";
            s = s.replace(new RegExp("ська" + boundary, "g"), "ський");
            s = s.replace(new RegExp("цька" + boundary, "g"), "цький");
            s = s.replace(new RegExp("зька" + boundary, "g"), "зький");
            
            s = s.replace(new RegExp("ова" + boundary, "g"), "ов");
            s = s.replace(new RegExp("єва" + boundary, "g"), "єв");
            s = s.replace(new RegExp("ева" + boundary, "g"), "ев");
            s = s.replace(new RegExp("іна" + boundary, "g"), "ін");
            s = s.replace(new RegExp("їна" + boundary, "g"), "їн");
            s = s.replace(new RegExp("ина" + boundary, "g"), "ин");
            s = s.replace(new RegExp("ая" + boundary, "g"), "ий");
            s = s.replace(new RegExp("яя" + boundary, "g"), "ій");
            
            return s;
        };

        const normalizeName = (name) => {
            return name.replace(/[\?0-9]/g, '').trim().split(" ")[0];
        };

        // Read surnames and names directly from DB if available, else from person
        if (this.engine.db.basic) {
            this.engine.db.basic.forEach(b => {
                const pid = b[COLUMNS.basic?.id || "person_id"];
                if (visibleIds && !visibleIds.has(String(pid))) return;
                const s = b[COLUMNS.basic?.surname || "surname"];
                const n = b[COLUMNS.basic?.name || "name"];
                const g = String(b[COLUMNS.basic?.gender || "gender"]).trim().toLowerCase();
                
                if (s && String(s).trim() !== "") {
                    const cleanS = normalizeSurname(String(s));
                    if (cleanS) {
                        if (!surnamesMap[cleanS]) {
                            surnamesMap[cleanS] = 0;
                            surnamesOrder.push(cleanS);
                        }
                        surnamesMap[cleanS]++;
                    }
                }
                
                if (n && String(n).trim() !== "") {
                    const cleanN = normalizeName(String(n));
                    if (cleanN) {
                        if (g === "m" || g === "ч") {
                            if (!namesM[cleanN]) {
                                namesM[cleanN] = 0;
                                namesMOrder.push(cleanN);
                            }
                            namesM[cleanN]++;
                        } else if (g === "f" || g === "ж") {
                            if (!namesF[cleanN]) {
                                namesF[cleanN] = 0;
                                namesFOrder.push(cleanN);
                            }
                            namesF[cleanN]++;
                        }
                    }
                }
            });
        }
        if (this.engine.db.names) {
            this.engine.db.names.forEach(n => {
                const pid = n[COLUMNS.names?.personId || "person_id"];
                if (visibleIds && !visibleIds.has(String(pid))) return;
                const nns = n[COLUMNS.names?.bNobleNicknames || "b_noble_nicknames"];
                const s = n[COLUMNS.names?.bSurname || "b_surname"];
                if (s && String(s).trim() !== "" && nns && String(nns).trim() !== "") {
                    let g = "u";
                    const pid = n[COLUMNS.names?.personId || "person_id"];
                    if (pid) {
                        const person = this.engine.getPerson(pid);
                        if (person) g = person.gender;
                    }
                    const cleanS = normalizeSurname(String(s));
                    const parts = String(nns).split(/[;,]+/).map(p => p.trim()).filter(p => p);
                    if (!nicknamesMap[cleanS]) nicknamesMap[cleanS] = {};
                    if (!nicknamesOrder[cleanS]) nicknamesOrder[cleanS] = [];
                    parts.forEach(p => {
                        if (!nicknamesMap[cleanS][p]) {
                            nicknamesMap[cleanS][p] = 0;
                            nicknamesOrder[cleanS].push(p);
                        }
                        nicknamesMap[cleanS][p]++;
                    });
                }
            });
        }

		const effectiveStatusMap = getEffectiveStatusMap(this.engine, this.engine?.rootPersonId || "1");

		this.engine.people.forEach((person, id) => {
            if (visibleIds && !visibleIds.has(String(id))) return;
		    totalPeople++;
			if (person.gender === "m" || person.gender === "ч") maleCount++;
			else if (person.gender === "f" || person.gender === "ж") femaleCount++;
			else {
			    // fallback to male if unknown to make sum match, since user said no unknown genders
			    maleCount++; 
			}

            let isConfirmed = true;
            const eff = effectiveStatusMap ? effectiveStatusMap.get(String(id)) : null;
            if (eff) {
                isConfirmed = eff.status === "confirmed";
            } else if (person.raw) {
                const rawStatus = String(person.raw[COLUMNS.basic?.status || "status"] || "").trim().toLowerCase();
                const rawConf = String(person.raw.sources || person.raw.confirmations || person.raw.grounds || "").trim().toLowerCase();
                isConfirmed = resolveStatus(rawStatus, rawConf, String(id) === "1") === "confirmed";
            }

            if (isConfirmed) {
                confirmedCount++;
                if (person.gender === "f" || person.gender === "ж") confirmedFemale++;
                else confirmedMale++;
            } else {
                unconfirmedCount++;
                if (person.gender === "f" || person.gender === "ж") unconfirmedFemale++;
                else unconfirmedMale++;
            }

			// Lifespan
			const births = birthMap.get(id);
			const deaths = deathMap.get(id);
			if (births && births.length > 0 && deaths && deaths.length > 0) {
				const b = births[0];
				const d = deaths[0];
				
                const birthData = {
                    year: b[COLUMNS.birth?.year || "b_year"],
                    month: b[COLUMNS.birth?.month || "b_month"],
                    day: b[COLUMNS.birth?.day || "b_day"]
                };
                const deathData = {
                    year: d[COLUMNS.death?.year || "d_year"],
                    month: d[COLUMNS.death?.month || "d_month"],
                    day: d[COLUMNS.death?.day || "d_day"]
                };

                const age = calculateAgeAtDeath(birthData, deathData);
                if (age !== null && age >= 0 && age <= 120) {
                    const bD = extractNumber(birthData.day);
                    const bM = extractNumber(birthData.month);
                    const bYStr = String(birthData.year || "").trim();
                    const isBYExact = /^\d{4}$/.test(bYStr);

                    const dD = extractNumber(deathData.day);
                    const dM = extractNumber(deathData.month);
                    const dYStr = String(deathData.year || "").trim();
                    const isDYExact = /^\d{4}$/.test(dYStr);

                    // Підтверджений вік вимагає точно відомих дня, місяця і 4-значного року народження та смерті
                    const isExactLifespan = (bD > 0 && bD <= 31 && bM > 0 && bM <= 12 && isBYExact) &&
                                            (dD > 0 && dD <= 31 && dM > 0 && dM <= 12 && isDYExact);

                    const details = findPersonDetails(id, this.engine) || person;
                    let fullName = formatPersonDisplay(details);
                    const bYear = birthData.year || "?";
                    const dYear = deathData.year || "?";
                    let exactDays = null;
                    if (isExactLifespan) {
                        const bDate = new Date(Date.UTC(parseInt(bYStr, 10), bM - 1, bD));
                        const dDate = new Date(Date.UTC(parseInt(dYStr, 10), dM - 1, dD));
                        const ms = dDate.getTime() - bDate.getTime();
                        if (ms > 0) exactDays = Math.floor(ms / (1000 * 60 * 60 * 24));
                    }
                    if (isExactLifespan) {
                        lifespansConfirmed.push({age, id, name: fullName, bYear, dYear, exactDays, gender: person.gender});
                    } else {
                        lifespansApprox.push({age, id, name: fullName, bYear, dYear, exactDays: null, gender: person.gender});
                    }
                }
			} else if (deaths && deaths.length > 0) {
                // Якщо відомий тільки вік зі смерті без відомої дати народження - це непідтверджений вік
                const d = deaths[0];
                const dAgeRaw = d[COLUMNS.death?.age || "d_age"];
                const dAge = extractNumber(dAgeRaw);
                if (dAge > 0 && dAge <= 120) {
                    const details = findPersonDetails(id, this.engine) || person;
                    let fullName = formatPersonDisplay(details);
                    const dYear = d[COLUMNS.death?.year || "d_year"] || "?";
                    lifespansApprox.push({age: dAge, id, name: fullName, bYear: "?", dYear, exactDays: null, gender: person.gender});
                }
            }
		});

		// Render General
		this.containerGeneral.innerHTML = `
			<div class="analytics-stat-card" style="padding: 16px; text-align: center; align-items: center; justify-content: center;">
				<div class="analytics-general-value" style="text-align: center; width: 100%;">${totalPeople}</div>
				<div class="analytics-stat-label" style="text-align: center; width: 100%;">Осіб у дереві</div>
			</div>
			<div class="analytics-stat-card" style="padding: 16px; text-align: center; align-items: center; justify-content: center;">
				<div class="analytics-general-value" style="text-align: center; width: 100%;">${maleCount} / ${femaleCount}</div>
				<div class="analytics-stat-label" style="text-align: center; width: 100%;">Чоловіків / Жінок</div>
			</div>
		`;


        // Render Lifespan
        let lifespanHtml = '';
        
        const getMetric = (s) => (s.exactDays !== null && s.exactDays !== undefined) ? (s.exactDays / 365.25) : s.age;
        const allLifespans = [...lifespansConfirmed, ...lifespansApprox];
        const globalMaxMetric = allLifespans.length > 0 ? Math.max(...allLifespans.map(getMetric)) : 0;

        const renderLifespanBlock = (title, spans, blockMaxMetric) => {
            if (spans.length === 0) return '';
			let sumAge = 0;
            let sumDays = 0;
            let hasExact = spans.some(s => s.exactDays !== null && s.exactDays !== undefined);

            const maxMetric = blockMaxMetric || (spans.length > 0 ? Math.max(...spans.map(getMetric)) : 0);

			for(let i=0; i<spans.length; i++) {
				sumAge += spans[i].age;
                if (hasExact) {
                    sumDays += (spans[i].exactDays !== null && spans[i].exactDays !== undefined) ? spans[i].exactDays : (spans[i].age * 365.25);
                }
			}
			const avgAge = Math.round(sumAge / spans.length);
            const avgDays = hasExact ? Math.round(sumDays / spans.length) : 0;
			
			const sortedSpans = [...spans].sort((a, b) => getMetric(b) - getMetric(a));
			
			const makeTag = (obj) => {
                const metric = getMetric(obj);
                const widthPercent = maxMetric > 0 ? (metric / maxMetric) * 100 : 0;
                
                let displayAge = obj.age + " р.";
                if (obj.exactDays !== null && obj.exactDays !== undefined) {
                    let y = Math.floor(obj.exactDays / 365.25);
                    let d = Math.round(obj.exactDays % 365.25);
                    displayAge = y + " р. " + d + " дн.";
                }

                const personChipHtml = this._renderPersonChip(obj.id || obj);

				return `
                <div class="analytics-lifespan-row">
                    <div class="analytics-lifespan-person-col">
                        ${personChipHtml}
                    </div>
                    <div class="analytics-lifespan-bar-col">
                        <div class="analytics-lifespan-bar-track">
                            <div class="analytics-lifespan-bar-fill" style="width: ${Math.max(3, widthPercent)}%;"></div>
                        </div>
                        <span class="analytics-lifespan-age-badge">${displayAge}</span>
                    </div>
                </div>`;
			};
			
            let rowsHtml = '';
            let avgLineInserted = false;
            
            sortedSpans.forEach(s => {
                let currentMetric = hasExact ? (s.exactDays !== null && s.exactDays !== undefined ? s.exactDays : (s.age * 365.25)) : s.age;
                let targetAvg = hasExact ? avgDays : avgAge;

                if (!avgLineInserted && currentMetric < targetAvg) {
                    let displayAvg = targetAvg;
                    if (hasExact) {
                        let y = Math.floor(targetAvg / 365.25);
                        let d = Math.round(targetAvg % 365.25);
                        displayAvg = y + " р. " + d + " дн.";
                    } else {
                        displayAvg = targetAvg + " р.";
                    }
                    rowsHtml += `<div style="display: flex; align-items: center; margin: 16px 0; color: var(--color-text-muted); font-size: 13px; width: 100%;">
                        Середній вік: ${displayAvg}
                        <div style="flex-grow: 1; height: 1px; border-bottom: 1px dashed var(--color-border); margin-left: 12px; opacity: 0.5;"></div>
                    </div>`;
                    avgLineInserted = true;
                }
                rowsHtml += makeTag(s);
            });
            
            if (!avgLineInserted) {
                    let displayAvg = hasExact ? avgDays : avgAge;
                    if (hasExact) {
                        let y = Math.floor(avgDays / 365.25);
                        let d = Math.round(avgDays % 365.25);
                        displayAvg = y + " р. " + d + " дн.";
                    } else {
                        displayAvg = avgAge + " р.";
                    }
                 rowsHtml += `<div style="display: flex; align-items: center; margin: 16px 0; color: var(--color-text-muted); font-size: 13px; width: 100%;">
                        Середній вік: ${displayAvg}
                        <div style="flex-grow: 1; height: 1px; border-bottom: 1px dashed var(--color-border); margin-left: 12px; opacity: 0.5;"></div>
                    </div>`;
            }
            
            return `
                <div class="analytics-lifespan-group" style="width: 100%;">
                    <div class="analytics-lifespan-header">
                        <div style="flex-grow: 1; height: 1px; background: var(--color-border-light);"></div>
                        <div style="margin: 0 16px; font-size: 12px; font-weight: 600; color: var(--color-text-muted); text-transform: uppercase; letter-spacing: 0.5px; display: inline-flex; align-items: center; gap: 8px;">
                            <span>${title}</span>
                            <span style="font-size: 11px; padding: 2px 7px; border-radius: 999px; background: var(--color-bg-hover); color: var(--color-text-main); border: 1px solid var(--color-border); font-weight: 700;">${spans.length}</span>
                        </div>
                        <div style="flex-grow: 1; height: 1px; background: var(--color-border-light);"></div>
                    </div>
                    <div style="display: flex; flex-direction: column; width: 100%; margin-bottom: 32px;">
                        ${rowsHtml}
                    </div>
                </div>
            `;
        };
        
        lifespanHtml += renderLifespanBlock('Підтверджений', lifespansConfirmed, globalMaxMetric);
        lifespanHtml += renderLifespanBlock('Непідтверджений', lifespansApprox, globalMaxMetric);
        
        if (lifespansConfirmed.length === 0 && lifespansApprox.length === 0) {
            this.containerLifespan.innerHTML = `<div class="analytics-stat-title">Недостатньо даних для розрахунку тривалості життя</div>`;
        } else {
            this.containerLifespan.innerHTML = lifespanHtml;
        }


		// Helper to render sortable list
        
        const createSortRenderer = (container, dataMap, orderArray, includeNicknames = false) => {
            if (!container) return () => {};
            return (sortMode) => {
                let sortedEntries = [];
                if (sortMode === 'appearance') {
                    sortedEntries = orderArray.map(k => [k, dataMap[k]]);
                } else if (sortMode === 'alphabet') {
                    sortedEntries = Object.entries(dataMap).sort((a, b) => a[0].localeCompare(b[0], 'uk'));
                } else if (sortMode === 'frequency') {
                    sortedEntries = Object.entries(dataMap).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'uk'));
                }
                
                container.style.display = "flex";
                container.style.flexWrap = "wrap";
                container.style.gap = "8px";
                container.innerHTML = sortedEntries.map(s => {
                    let hasNicknames = includeNicknames && nicknamesMap[s[0]];
                    return `
                        <li style="list-style: none; display: inline-flex; flex-direction: column; background: var(--color-bg-card); border: 1px solid var(--color-border); border-radius: 8px; padding: 10px 14px; font-size: 15px; line-height: 1.4; color: var(--color-text-main);">
                            <div style="display: flex; align-items: center; gap: 8px;">
                                <span style="font-weight: 500;">${s[0]}</span>
                                <span style="background: var(--color-bg-body); padding: 2px 7px; border-radius: 12px; font-size: 12px; color: var(--color-text-muted); font-weight: 600; border: 1px solid var(--color-border);">${s[1]}</span>
                            </div>
                            ${hasNicknames ? `<div style="font-size: 12px; color: var(--color-text-muted); margin-top: 4px; padding-top: 4px; border-top: 1px dashed var(--color-border-light);">${Object.keys(nicknamesMap[s[0]]).join(', ')}</div>` : ''}
                        </li>
                    `;
                }).join("");
            };
        };

        const renderNamesM = createSortRenderer(this.containerNamesM, namesM, namesMOrder, false);
        const renderNamesF = createSortRenderer(this.containerNamesF, namesF, namesFOrder, false);
        const renderSurnames = createSortRenderer(document.getElementById("analytics-surnames"), surnamesMap, surnamesOrder, true);

        // Initial render: sort by appearance (за згадкою)
        if (!this._activeNamesSort) this._activeNamesSort = 'appearance';
        let activeNamesSort = this._activeNamesSort;

        if (!this._activeSurnamesSort) this._activeSurnamesSort = 'appearance';
        let activeSurnamesSort = this._activeSurnamesSort;

        renderNamesM(activeNamesSort);
        renderNamesF(activeNamesSort);
        renderSurnames(activeSurnamesSort);

        // Bind global names sort buttons
        if (this.containerNamesM) {
            const updateNamesActiveBtn = (mode) => {
                document.querySelectorAll('.btn-sort-app, .btn-sort-alpha, .btn-sort-freq').forEach(btn => {
                    let btnMode = '';
                    if (btn.classList.contains('btn-sort-app')) btnMode = 'appearance';
                    else if (btn.classList.contains('btn-sort-alpha')) btnMode = 'alphabet';
                    else if (btn.classList.contains('btn-sort-freq')) btnMode = 'frequency';
                    
                    const isActive = (btnMode === mode);
                    btn.classList.toggle('active', isActive);
                    if (isActive) {
                        btn.style.background = 'var(--color-primary)';
                        btn.style.color = '#ffffff';
                        btn.style.borderColor = 'var(--color-primary)';
                    } else {
                        btn.style.background = 'transparent';
                        btn.style.color = 'var(--color-text-main)';
                        btn.style.borderColor = 'var(--color-border)';
                    }
                });
            };

            const updateSort = (mode) => {
                this._activeNamesSort = mode;
                renderNamesM(mode);
                renderNamesF(mode);
                updateNamesActiveBtn(mode);
                updateStickyPanelCssVar(document.querySelector('#analytics-names-sticky-controls'), '--names-sticky-h');
            };
            
            updateNamesActiveBtn(activeNamesSort);
            updateStickyPanelCssVar(document.querySelector('#analytics-names-sticky-controls'), '--names-sticky-h');

            // Bind all 3 buttons for names
            document.querySelectorAll('.btn-sort-freq').forEach(b => {
                b.onclick = (e) => { e.preventDefault(); updateSort('frequency'); };
            });
            document.querySelectorAll('.btn-sort-alpha').forEach(b => {
                b.onclick = (e) => { e.preventDefault(); updateSort('alphabet'); };
            });
            document.querySelectorAll('.btn-sort-app').forEach(b => {
                b.onclick = (e) => { e.preventDefault(); updateSort('appearance'); };
            });
        }
        
        const updateSurnamesActiveBtn = (mode) => {
            document.querySelectorAll('.btn-sort-app-s, .btn-sort-alpha-s, .btn-sort-freq-s').forEach(btn => {
                let btnMode = '';
                if (btn.classList.contains('btn-sort-app-s')) btnMode = 'appearance';
                else if (btn.classList.contains('btn-sort-alpha-s')) btnMode = 'alphabet';
                else if (btn.classList.contains('btn-sort-freq-s')) btnMode = 'frequency';
                
                const isActive = (btnMode === mode);
                btn.classList.toggle('active', isActive);
                if (isActive) {
                    btn.style.background = 'var(--color-primary)';
                    btn.style.color = '#ffffff';
                    btn.style.borderColor = 'var(--color-primary)';
                } else {
                    btn.style.background = 'transparent';
                    btn.style.color = 'var(--color-text-main)';
                    btn.style.borderColor = 'var(--color-border)';
                }
            });
        };

        const updateSurnamesSort = (mode) => {
            this._activeSurnamesSort = mode;
            renderSurnames(mode);
            updateSurnamesActiveBtn(mode);
        };
        
        updateSurnamesActiveBtn(activeSurnamesSort);

        // Surnames sorting bindings
        document.querySelectorAll('.btn-sort-freq-s').forEach(b => {
            b.onclick = (e) => { e.preventDefault(); updateSurnamesSort('frequency'); };
        });
        document.querySelectorAll('.btn-sort-alpha-s').forEach(b => {
            b.onclick = (e) => { e.preventDefault(); updateSurnamesSort('alphabet'); };
        });
        document.querySelectorAll('.btn-sort-app-s').forEach(b => {
            b.onclick = (e) => { e.preventDefault(); updateSurnamesSort('appearance'); };
        });



        const uniqueNamesMCount = Object.keys(namesM).length;
        const uniqueNamesFCount = Object.keys(namesF).length;

        const countMEl = document.getElementById("analytics-names-count-m");
        if (countMEl) countMEl.textContent = String(uniqueNamesMCount);

        const countFEl = document.getElementById("analytics-names-count-f");
        if (countFEl) countFEl.textContent = String(uniqueNamesFCount);
        const uniqueSurnamesCount = Object.keys(surnamesMap).length;
        const uniquePlacesCount = Object.keys(placesCount).length;
        
        let coatsDataCount = 0;
        let deathsMapCount = 0;
        
        try {
            const coatsSet = new Set();
            if (this.engine && this.engine.db && this.engine.db.names) {
                this.engine.db.names.forEach(n => {
                    const coat = n[COLUMNS.names?.coatOfArms || "coat_of_arms"];
                    if (coat && String(coat).trim() !== "") {
                        coatsSet.add(String(coat).trim());
                    }
                });
            }
            coatsDataCount = coatsSet.size;
        } catch(e) {}
        
        try {
            const deathsSet = new Set();
            if (this.engine && this.engine.db && this.engine.db.death) {
                this.engine.db.death.forEach(d => {
                    const pid = d[COLUMNS.death?.personId || "person_id"];
                    if (visibleIds && !visibleIds.has(String(pid))) return;

                    const cause = d[COLUMNS.death?.cause || "d_cause"];
                    if (cause && String(cause).trim() !== "") {
                        deathsSet.add(String(cause).trim().toLowerCase());
                    }
                });
            }
            deathsMapCount = deathsSet.size;
        } catch(e) {}

        const uniqueDeathsCount = deathsMapCount;
        const uniqueCoatsCount = coatsDataCount;


        
        const confMax = lifespansConfirmed.length > 0 ? Math.max(...lifespansConfirmed.map(s => s.age)) : 0;
        const approxMax = lifespansApprox.length > 0 ? Math.max(...lifespansApprox.map(s => s.age)) : 0;
        let html = `
                <div class="analytics-hero-stats">
                    <!-- Всі персони (Hero) -->
                    <div class="analytics-stat-card card-total">
                        <div class="stat-card-header">
                            <span class="stat-badge badge-total">
                                <i class="ri-group-fill"></i> Загальна кількість
                            </span>
                        </div>
                        <div class="stat-card-value">${totalPeople}</div>
                        <div class="stat-card-footer">
                            <span class="stat-pill pill-male"><i class="ri-men-line"></i> ${maleCount}</span>
                            <span class="stat-pill pill-female"><i class="ri-women-line"></i> ${femaleCount}</span>
                        </div>
                    </div>

                    <!-- Підтверджені -->
                    <div class="analytics-stat-card card-confirmed">
                        <div class="stat-card-header">
                            <span class="stat-badge badge-confirmed">
                                <i class="ri-checkbox-circle-fill"></i> Підтверджені
                            </span>
                        </div>
                        <div class="stat-card-value">${confirmedCount}</div>
                        <div class="stat-card-footer">
                            <span class="stat-pill pill-male"><i class="ri-men-line"></i> ${confirmedMale}</span>
                            <span class="stat-pill pill-female"><i class="ri-women-line"></i> ${confirmedFemale}</span>
                        </div>
                    </div>

                    <!-- Непідтверджені -->
                    <div class="analytics-stat-card card-unconfirmed">
                        <div class="stat-card-header">
                            <span class="stat-badge badge-unconfirmed">
                                <i class="ri-question-fill"></i> Непідтверджені
                            </span>
                        </div>
                        <div class="stat-card-value">${unconfirmedCount}</div>
                        <div class="stat-card-footer">
                            <span class="stat-pill pill-male"><i class="ri-men-line"></i> ${unconfirmedMale}</span>
                            <span class="stat-pill pill-female"><i class="ri-women-line"></i> ${unconfirmedFemale}</span>
                        </div>
                    </div>
                </div>

                <div class="analytics-features-grid">
                    <a href="#" class="analytics-feature-card analytics-nav-btn" data-target="analytics-lifespan" data-title="Тривалість життя">
                        <div class="feature-card-icon icon-coral"><i class="ri-heart-pulse-line"></i></div>
                        <div class="feature-card-content">
                            <div class="feature-card-title">Тривалість життя</div>
                            <div class="feature-card-desc">Вік, довгожителі та середня тривалість</div>
                        </div>
                        <i class="ri-arrow-right-s-line feature-card-arrow"></i>
                    </a>

                    <a href="#" class="analytics-feature-card analytics-nav-btn" data-target="analytics-names" data-title="Імена">
                        <div class="feature-card-icon icon-sky"><i class="ri-user-smile-line"></i></div>
                        <div class="feature-card-content">
                            <div class="feature-card-title">Імена</div>
                            <div class="feature-card-desc">Популярні чоловічі та жіночі імена</div>
                        </div>
                        <i class="ri-arrow-right-s-line feature-card-arrow"></i>
                    </a>

                    <a href="#" class="analytics-feature-card analytics-nav-btn" data-target="analytics-surnames" data-title="Прізвища">
                        <div class="feature-card-icon icon-indigo"><i class="ri-team-line"></i></div>
                        <div class="feature-card-content">
                            <div class="feature-card-title">Прізвища</div>
                            <div class="feature-card-desc">Поширеність прізвищ та родинні гілки</div>
                        </div>
                        <i class="ri-arrow-right-s-line feature-card-arrow"></i>
                    </a>

                    <a href="#" class="analytics-feature-card analytics-nav-btn" data-target="analytics-places" data-title="Населені пункти">
                        <div class="feature-card-icon icon-emerald"><i class="ri-map-pin-2-line"></i></div>
                        <div class="feature-card-content">
                            <div class="feature-card-title">Населені пункти</div>
                            <div class="feature-card-desc">Географія та місця ключових подій</div>
                        </div>
                        <i class="ri-arrow-right-s-line feature-card-arrow"></i>
                    </a>

                    <a href="#" class="analytics-feature-card analytics-nav-btn" data-target="analytics-deaths" data-title="Причини смерті">
                        <div class="feature-card-icon icon-amber"><i class="ri-file-list-3-line"></i></div>
                        <div class="feature-card-content">
                            <div class="feature-card-title">Причини смерті</div>
                            <div class="feature-card-desc">Аналіз записів у метричних книгах</div>
                        </div>
                        <i class="ri-arrow-right-s-line feature-card-arrow"></i>
                    </a>

                    <a href="#" class="analytics-feature-card analytics-nav-btn" data-target="analytics-events" data-title="Календар подій">
                        <div class="feature-card-icon icon-purple"><i class="ri-calendar-event-line"></i></div>
                        <div class="feature-card-content">
                            <div class="feature-card-title">Календар подій</div>
                            <div class="feature-card-desc">Дні народження, шлюби та роковини</div>
                        </div>
                        <i class="ri-arrow-right-s-line feature-card-arrow"></i>
                    </a>

                    <a href="#" class="analytics-feature-card analytics-nav-btn" data-target="analytics-timeline" data-title="Хронологія">
                        <div class="feature-card-icon icon-cyan"><i class="ri-time-line"></i></div>
                        <div class="feature-card-content">
                            <div class="feature-card-title">Хронологія</div>
                            <div class="feature-card-desc">Часова лінія родоводу по епохах</div>
                        </div>
                        <i class="ri-arrow-right-s-line feature-card-arrow"></i>
                    </a>

                    <a href="#" class="analytics-feature-card analytics-nav-btn" data-target="analytics-coats" data-title="Герби">
                        <div class="feature-card-icon icon-gold"><i class="ri-shield-star-line"></i></div>
                        <div class="feature-card-content">
                            <div class="feature-card-title">Герби</div>
                            <div class="feature-card-desc">Шляхетські та родові геральдичні знаки</div>
                        </div>
                        <i class="ri-arrow-right-s-line feature-card-arrow"></i>
                    </a>
                </div>
            `;
            this.containerSummary.innerHTML = html;
            
             const navBtns = this.containerSummary.querySelectorAll('.analytics-nav-btn');
             const detailedView = document.getElementById("analytics-detailed-view");
             const btnBack = document.getElementById("btn-back-to-summary");
             const titleView = document.getElementById("detailed-view-title");
             const headerTitle = document.getElementById("analytics-header-title");
             const btnBackModal = document.getElementById("btn-back-analytics");

             const returnToSummary = () => {
                 if (detailedView) {
                     detailedView.style.display = "none";
                     detailedView.classList.remove('has-sort-controls');
                 }
                 this.containerSummary.style.display = "flex";
                 const analyticsView = document.getElementById("analytics-view");
                 if (analyticsView) analyticsView.classList.remove('in-detailed-view');
                 if (headerTitle) headerTitle.textContent = "Аналітика родоводу";
                 if (btnBackModal) {
                     btnBackModal.style.display = "none";
                     btnBackModal.style.setProperty("display", "none", "important");
                 }
                 const analyticsBody = document.querySelector('.analytics-dialog .analytics-body') || document.querySelector('.analytics-body');
                 if (analyticsBody) analyticsBody.scrollTop = 0;
                 if (analyticsView) analyticsView.scrollTop = 0;
                 document.documentElement.scrollTop = 0;
                 document.body.scrollTop = 0;
                 window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
                 requestAnimationFrame(() => {
                     if (analyticsBody) analyticsBody.scrollTop = 0;
                     if (analyticsView) analyticsView.scrollTop = 0;
                     document.documentElement.scrollTop = 0;
                     document.body.scrollTop = 0;
                     window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
                 });
             };

             navBtns.forEach(btn => {
                 btn.addEventListener("click", (e) => {
                     e.preventDefault();
                     const targetId = btn.getAttribute("data-target");
                     const title = btn.getAttribute("data-title");
                     
                     this.containerSummary.style.display = "none";
                     const analyticsView = document.getElementById("analytics-view");
                     if (analyticsView) analyticsView.classList.add('in-detailed-view');

                     if (headerTitle) headerTitle.textContent = title;
                     if (btnBackModal) btnBackModal.style.display = "inline-flex";

                     if (detailedView) {
                         detailedView.style.display = "flex";
                         
                         const sections = detailedView.querySelectorAll('.analytics-section');
                         sections.forEach(sec => sec.style.display = 'none');
                         
                         const targetEl = document.getElementById(targetId);
                         if (targetEl) {
                             const parentSec = targetEl.closest('.analytics-section');
                             if (parentSec) {
                                 parentSec.style.display = 'block';
                                 parentSec.classList.add('accordion-open');
                                 const h4 = parentSec.querySelector('h4');
                                 if (h4) h4.style.display = 'none'; // hide the h4 because we show it in the header

                                 if (parentSec.querySelector('.analytics-sort-controls')) {
                                     detailedView.classList.add('has-sort-controls');
                                 } else {
                                     detailedView.classList.remove('has-sort-controls');
                                 }
                             }
                         }

                         if (titleView) titleView.textContent = title;
                         const analyticsBody = document.querySelector('.analytics-dialog .analytics-body') || document.querySelector('.analytics-body');
                         if (analyticsBody) analyticsBody.scrollTop = 0;
                         if (analyticsView) analyticsView.scrollTop = 0;
                         document.documentElement.scrollTop = 0;
                         document.body.scrollTop = 0;
                         window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
                         requestAnimationFrame(() => {
                             if (analyticsBody) analyticsBody.scrollTop = 0;
                             if (analyticsView) analyticsView.scrollTop = 0;
                             document.documentElement.scrollTop = 0;
                             document.body.scrollTop = 0;
                             window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
                             updateStickyPanelCssVar(document.querySelector('.analytics-timeline-sticky-panel'), '--timeline-sticky-h');
                             updateStickyPanelCssVar(document.querySelector('.analytics-places-sticky-panel'), '--places-sticky-h');
                             updateStickyPanelCssVar(document.querySelector('#analytics-events .analytics-quick-nav-bar'), '--events-sticky-h');
                             updateStickyPanelCssVar(document.querySelector('#analytics-names-sticky-controls'), '--names-sticky-h');
                         });
                     }
                 });
             });

             if (btnBack && !btnBack.dataset.init) {
                 btnBack.dataset.init = "true";
                 btnBack.addEventListener("click", returnToSummary);
             }

             if (btnBackModal && !btnBackModal.dataset.initSummary) {
                 btnBackModal.dataset.initSummary = "true";
                 btnBackModal.addEventListener("click", (e) => {
                     if (detailedView && detailedView.style.display !== "none") {
                         e.stopPropagation();
                         returnToSummary();
                     }
                 });
             }



		
        const placeNameMap = {};
        if (this.engine && this.engine.db && this.engine.db.places) {
            this.engine.db.places.forEach(p => {
                const idCol = COLUMNS.places?.id || "place_id";
                const nameCol = COLUMNS.places?.nameCurrent || "name_current";
                const histCol = COLUMNS.places?.nameHist || "name_hist";
                placeNameMap[p[idCol]] = p[nameCol] || p[histCol] || "Невідомо";
            });
        }
        
        // Render Places
        const getEventWord = (count) => {
            const lastDigit = count % 10;
            const lastTwo = count % 100;
            if (lastTwo >= 11 && lastTwo <= 19) return "подій";
            if (lastDigit === 1) return "подія";
            if (lastDigit >= 2 && lastDigit <= 4) return "події";
            return "подій";
        };

        const renderPlaces = (sortMode) => {
            let sortedEntries = [];
            if (sortMode === 'appearance') {
                sortedEntries = [...placesOrder].sort((a, b) => {
                    const aApp = placeFirstAppearance[a];
                    const bApp = placeFirstAppearance[b];
                    if (aApp.pRank !== bApp.pRank) return aApp.pRank - bApp.pRank;
                    return aApp.eRank - bApp.eRank;
                }).map(k => [k, placesCount[k]]);
            } else if (sortMode === 'alphabet_az') {
                const stripPrefix = (name) => name.replace(/^(м\.|с\.|сел\.)\s*/i, '').trim();
                sortedEntries = Object.entries(placesCount).sort((a, b) => {
                    const nameA = stripPrefix(placeNameMap[a[0]] || a[0]);
                    const nameB = stripPrefix(placeNameMap[b[0]] || b[0]);
                    return nameA.localeCompare(nameB, 'uk');
                });
            } else if (sortMode === 'alphabet_za') {
                const stripPrefix = (name) => name.replace(/^(м\.|с\.|сел\.)\s*/i, '').trim();
                sortedEntries = Object.entries(placesCount).sort((a, b) => {
                    const nameA = stripPrefix(placeNameMap[a[0]] || a[0]);
                    const nameB = stripPrefix(placeNameMap[b[0]] || b[0]);
                    return nameB.localeCompare(nameA, 'uk');
                });
            } else {
                sortedEntries = Object.entries(placesCount).sort((a, b) => b[1].total - a[1].total);
            }

            
            this.containerPlaces.style.display = "block";
            
            if (sortedEntries.length === 0) {
                this.containerPlaces.innerHTML = `<li style="list-style: none; color: var(--color-text-muted); padding: 12px; text-align: center; background: var(--color-bg-card); border-radius: 8px;">Немає даних про населені пункти</li>`;
                return;
            }

            let tocLinksHtml = "";
            let html = "";
            
            sortedEntries.forEach((p, idx) => {
                const total = p[1].total;
                const eventsObj = p[1].events;
                const placeName = placeNameMap[p[0]] || p[0];
                const blockId = `event-place-${idx}`;
                
                tocLinksHtml += `<li><a href="#${blockId}" class="profile-toc-link js-scroll-to">${placeName}</a></li>`;
                
                html += `
                <li id="${blockId}" class="analytics-place-item">
                    <div class="analytics-place-header">
                        <h3 class="analytics-place-title">${escapeHtml(placeName)}</h3>
                        <div class="analytics-place-meta">
                            <span class="analytics-place-count-badge">${total}</span>
                            <i class="ri-arrow-down-s-line analytics-place-icon" style="transition: transform 0.3s; color: var(--color-text-main); font-size: 20px; transform: rotate(0deg);"></i>
                        </div>
                    </div>
                    <div class="analytics-place-body" style="display: none; padding-top: 10px; border-top: 1px solid var(--color-border-light); margin-top: 10px;">
                        <ul style="list-style: none; padding: 0; margin: 0;">
                            ${(() => {
                                const EVENT_ORDER = ["народження", "хрещення", "шлюб", "смерть", "поховання", "згадки в індексах пращурів", "походження"];
                                const getEventSortIndex = (eventName) => {
                                    const idx = EVENT_ORDER.indexOf(eventName);
                                    return idx !== -1 ? idx : 999;
                                };
                                const sortedEvents = Object.entries(eventsObj).sort((a, b) => getEventSortIndex(a[0]) - getEventSortIndex(b[0]));
                                return sortedEvents.map(e => {
                                    const evtName = e[0];
                                    const evtCount = e[1];
                                    const peopleList = Array.from(p[1].peopleLists?.[evtName]?.values() || []);
                                    const peopleHtml = peopleList.length > 0 
                                        ? `<div class="analytics-event-chips-wrap">
                                            ${peopleList.map(personItem => {
                                                if (personItem && personItem.isCouple) {
                                                    return this._renderCoupleGroup(personItem.hid, personItem.wid, 'шлюб');
                                                }
                                                if (personItem && personItem.pid) {
                                                    return this._renderPersonChip(personItem.pid, evtName);
                                                }
                                                return `<span class="analytics-person-unknown" style="font-size: 13px; color: var(--color-text-main);">${escapeHtml(typeof personItem === 'object' ? (personItem.name || '') : String(personItem))}</span>`;
                                            }).join("")}
                                          </div>` 
                                        : "";
                                    return `
                                        <li class="analytics-place-event-group" style="list-style: none;">
                                            <div class="analytics-place-event-heading">
                                                <span class="analytics-place-event-title">${escapeHtml(evtName)} <span class="analytics-place-event-count">(${evtCount})</span></span>
                                            </div>
                                            ${peopleHtml}
                                        </li>
                                    `;
                                }).join("");
                            })()}
                        </ul>
                    </div>
                </li>
                `;
            });
            
            const topPlacesPills = sortedEntries.map((p, idx) => {
                const placeName = placeNameMap[p[0]] || p[0];
                const total = p[1].total;
                const blockId = `event-place-${idx}`;
                return `<button type="button" class="analytics-nav-pill js-quick-scroll-place" data-target="${blockId}"><span>${escapeHtml(placeName)}</span><span class="pill-count">${total}</span></button>`;
            }).join('');
            const quickNavHtml = topPlacesPills.length > 0 ? `<div class="analytics-quick-nav-bar" role="navigation" aria-label="Населені пункти">${topPlacesPills}</div>` : '';

            const quickNavSlot = document.getElementById("analytics-places-quick-nav");
            if (quickNavSlot) {
                quickNavSlot.innerHTML = quickNavHtml;
                this.containerPlaces.innerHTML = `
                    <div class="analytics-places-wrapper" style="width: 100%;">
                        <ul class="analytics-places-list" style="display: flex; flex-direction: column; list-style: none; padding: 0; margin: 0;">
                            ${html}
                        </ul>
                    </div>
                `;
            } else {
                this.containerPlaces.innerHTML = `
                    <div class="analytics-places-wrapper" style="width: 100%;">
                        ${quickNavHtml}
                        <ul class="analytics-places-list" style="display: flex; flex-direction: column; list-style: none; padding: 0; margin: 0;">
                            ${html}
                        </ul>
                    </div>
                `;
            }
            
            const placeItems = this.containerPlaces.querySelectorAll('.analytics-place-item');
            placeItems.forEach(item => {
                const header = item.querySelector('.analytics-place-header');
                const body = item.querySelector('.analytics-place-body');
                const icon = item.querySelector('.analytics-place-icon');
                
                header.addEventListener('click', () => {
                    const isOpen = body.style.display === 'block';
                    body.style.display = isOpen ? 'none' : 'block';
                    if (icon) icon.style.transform = isOpen ? 'rotate(0deg)' : 'rotate(180deg)';
                });
            });
            
            // Attach smooth scroll for quick-nav pills
            const stickyPanel = document.querySelector('.analytics-places-sticky-panel') || document.querySelector('.analytics-quick-nav-bar');
            updateStickyPanelCssVar(stickyPanel, '--places-sticky-h');

            document.querySelectorAll('.js-quick-scroll-place').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.preventDefault();
                    this._isProgrammaticScroll = true;
                    if (this._scrollTimeout) clearTimeout(this._scrollTimeout);
                    this._scrollTimeout = setTimeout(() => {
                        this._isProgrammaticScroll = false;
                    }, 1400);

                    const targetId = btn.getAttribute('data-target');
                    const targetEl = document.getElementById(targetId);
                    if (targetEl) {
                        const body = targetEl.querySelector('.analytics-place-body');
                        const icon = targetEl.querySelector('.analytics-place-icon');
                        if (body) body.style.display = 'block';
                        if (icon) icon.style.transform = 'rotate(180deg)';

                        scrollToAnalyticsTarget(targetEl, stickyPanel);
                        
                        document.querySelectorAll('.js-quick-scroll-place').forEach(b => b.classList.remove('active'));
                        btn.classList.add('active');
                        scrollPillToCenter(btn);
                    }
                });
            });

            // Scroll-spy observer to keep active place pill highlighted
            if (this._placesObserver) {
                this._placesObserver.disconnect();
            }
            this._placesObserver = createAnalyticsSectionObserver(this, placeItems, document, '.js-quick-scroll-place', stickyPanel);
            
            // Sort container buttons
            const activeSort = sortMode || window.app?.managers?.analytics?.currentPlaceSort || 'alphabet_az'; 
            document.querySelectorAll('.btn-sort-places').forEach(btn => {
                const isActive = (btn.dataset.sort === activeSort);
                btn.classList.toggle('active', isActive);
                if (isActive) {
                    btn.style.background = 'var(--color-primary)';
                    btn.style.color = '#ffffff';
                    btn.style.borderColor = 'var(--color-primary)';
                } else {
                    btn.style.background = 'transparent';
                    btn.style.color = 'var(--color-text-main)';
                    btn.style.borderColor = 'var(--color-border)';
                }
                
                btn.onclick = (e) => {
                    e.preventDefault();
                    const nextSortMode = e.currentTarget.dataset.sort;
                    if (window.app && window.app.managers && window.app.managers.analytics) {
                        window.app.managers.analytics.currentPlaceSort = nextSortMode;
                    }
                    renderPlaces(nextSortMode);
                };
            });
        }
        renderPlaces(window.app?.managers?.analytics?.currentPlaceSort || 'alphabet_az');
        
        // Causes of death
        const containerDeaths = document.getElementById("analytics-deaths");
        if (containerDeaths && this.engine.db.death) {
            const deathsMap = {};
            this.engine.db.death.forEach(d => {
                const pid = d[COLUMNS.death?.personId || "person_id"];
                if (visibleIds && !visibleIds.has(String(pid))) return;

                let cause = d[COLUMNS.death?.cause || "d_cause"];
                if (cause && String(cause).trim() !== "") {
                    cause = String(cause).trim();
                    if (!deathsMap[cause]) {
                        deathsMap[cause] = { count: 0, people: [] };
                    }
                    deathsMap[cause].count++;
                    
                    let personName = "Невідомо";
                    const p = this.engine?.getPerson(pid);
                    if (p) {
                        personName = p.name || "";
                        if (p.source === "basic" && p.raw) {
                            const s = String(p.raw[COLUMNS.basic?.surname || "surname"] || "").trim();
                            const n = String(p.raw[COLUMNS.basic?.name || "name"] || "").trim();
                            const pat = String(p.raw[COLUMNS.basic?.patronymic || "patronymic"] || "").trim();
                            personName = [s, n, pat].filter(Boolean).join(" ");
                        }
                    }
                    if (!personName.trim()) personName = "Невідомо";
                    deathsMap[cause].people.push({ pid, name: personName });
                }
            });
            
            const topDeaths = Object.entries(deathsMap).sort((a, b) => b[1].count - a[1].count);
            containerDeaths.style.display = "flex";
            containerDeaths.style.flexDirection = "column";
            containerDeaths.style.gap = "8px";
            if (topDeaths.length === 0) {
                containerDeaths.innerHTML = `<li style="list-style: none; color: var(--color-text-muted); padding: 12px; text-align: center; background: var(--color-bg-card); border-radius: 8px;">Немає даних про причини смерті</li>`;
            } else {
                containerDeaths.innerHTML = topDeaths.map(d => {
                    const cause = d[0];
                    const count = d[1].count;
                    const peopleList = d[1].people;
                    const peopleHtml2 = peopleList.length > 0 
                        ? `<div style="display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding-top: 10px;">
                            ${peopleList.map(person => this._renderPersonChip({ id: person.pid, name: person.name }, 'death')).join("")}
                          </div>` 
                        : "";

                    return `
                    <li class="analytics-death-item">
                        <div class="analytics-death-header">
                            <h3 style="margin: 0; font-size: 15.5px; font-weight: 600; color: var(--color-text-main);">${escapeHtml(cause)}</h3>
                            <div style="display: flex; align-items: center; gap: 8px;">
                                <span style="font-size: 13px; font-weight: 600; color: var(--color-text-muted); background: var(--color-bg-body); padding: 2px 8px; border-radius: 999px;">${count}</span>
                                <i class="ri-arrow-down-s-line analytics-death-icon analytics-mobile-only" style="transition: transform 0.3s; color: var(--color-text-main); font-size: 20px; transform: rotate(0deg);"></i>
                            </div>
                        </div>
                        <div class="analytics-death-body" style="display: none; padding-top: 10px; border-top: 1px solid var(--color-border-light); margin-top: 10px;">
                            ${peopleHtml2}
                        </div>
                    </li>
                `}).join("");

                // Add accordion behavior
                const deathItems = containerDeaths.querySelectorAll('.analytics-death-item');
                deathItems.forEach(item => {
                    const header = item.querySelector('.analytics-death-header');
                    const body = item.querySelector('.analytics-death-body');
                    const icon = item.querySelector('.analytics-death-icon');
                    
                    const isDesktop = window.innerWidth >= 1200;
                    if (!isDesktop) {
                        body.style.display = 'none';
                        if (icon) icon.style.transform = 'rotate(0deg)';
                    } else {
                        header.style.cursor = 'default';
                    }

                    header.addEventListener('click', () => {
                        if (window.innerWidth >= 1200) return;
                        const isOpen = body.style.display === 'block';
                        body.style.display = isOpen ? 'none' : 'block';
                        if (icon) icon.style.transform = isOpen ? 'rotate(0deg)' : 'rotate(180deg)';
                    });
                });
            }
        }

        // Events Calendar
        const containerEvents = document.getElementById("analytics-events-list");
        if (containerEvents) {
            const allEvents = [];
            
            const processEvents = (sourceList, type, cols, idGetter) => {
                if (!sourceList || !Array.isArray(sourceList)) return;
                sourceList.forEach((record) => {
                    if (!record) return;
                    const idsRaw = idGetter(record);
                    if (!idsRaw) return;
                    const ids = Array.isArray(idsRaw) ? idsRaw.map((v) => (v ? String(v) : null)) : [String(idsRaw)];
                    
                    if (visibleIds && !ids.some((id) => id && visibleIds.has(id))) {
                        return;
                    }
                    
                    const d = parseInt(record[cols.day], 10);
                    const m = parseInt(record[cols.month], 10);
                    const yearStr = record[cols.year] ? String(record[cols.year]).trim() : "";
                    let yearVal = parseInt(yearStr, 10);
                    const yearMatch = yearStr.match(/\b(1[0-9]{3}|20[0-9]{2})\b/);
                    if (yearMatch) {
                        yearVal = parseInt(yearMatch[1], 10);
                    }
                    const isOldStyle = ["1", "true", "+"].includes(String(record[cols.calendar] || "").trim());
                    
                    if (isNaN(d) || isNaN(m)) return;
                    
                    let gregorian = { day: d, month: m, year: yearVal };
                    if (isOldStyle && !isNaN(yearVal)) {
                        const converted = convertJulianToGregorian(d, m, yearVal);
                        if (converted) gregorian = converted;
                    }
                    
                    const personId = ids[0];
                    const spouseId = ids[1];
                    const person = personId ? this.engine.getPerson(personId) : null;
                    const spouse = spouseId ? this.engine.getPerson(spouseId) : null;
                    
                    if (person) {
                        allEvents.push({
                            type,
                            year: yearVal,
                            gregorian,
                            original: { day: d, month: m, year: yearVal, isOldStyle, yearStr },
                            person,
                            spouse,
                            recordType: String(record[cols.type] || "").trim()
                        });
                    }
                });
            };

            const DB = this.engine.db;
            if (DB) {
                processEvents(DB.birth, "birth", COLUMNS.birth, (rec) => rec[COLUMNS.birth.personId]);
                processEvents(DB.death, "death", COLUMNS.death, (rec) => rec[COLUMNS.death.personId]);
                processEvents(DB.marriage, "marriage", COLUMNS.marriage, (rec) => [rec[COLUMNS.marriage.personId], rec[COLUMNS.marriage.spouseId]]);
                processEvents(DB.baptism, "baptism", COLUMNS.baptism, (rec) => rec[COLUMNS.baptism.personId]);
                processEvents(DB.funeral, "funeral", COLUMNS.funeral, (rec) => rec[COLUMNS.funeral.personId]);
            }
            
            // Deduplicate events (e.g. prioritize "Фактично" over "Юридично")
            const groupedByTypeAndPerson = {};
            const uniqueEvents = [];
            allEvents.forEach(evt => {
                if (!evt.person) return;
                const key = evt.person.id + "_" + evt.type + (evt.spouse ? "_" + evt.spouse.id : "");
                if (!groupedByTypeAndPerson[key]) groupedByTypeAndPerson[key] = [];
                groupedByTypeAndPerson[key].push(evt);
            });
            
            Object.values(groupedByTypeAndPerson).forEach(group => {
                if (group.length === 1) {
                    uniqueEvents.push(group[0]);
                } else {
                    const actual = group.find(e => e.recordType.toLowerCase() === "фактично");
                    uniqueEvents.push(actual || group[0]);
                }
            });
            
            allEvents.length = 0;
            allEvents.push(...uniqueEvents);
            
            allEvents.sort((a, b) => {
                if (a.gregorian.month !== b.gregorian.month) return a.gregorian.month - b.gregorian.month;
                if (a.gregorian.day !== b.gregorian.day) return a.gregorian.day - b.gregorian.day;
                return (a.year || 9999) - (b.year || 9999);
            });
            
            if (allEvents.length === 0) {
                containerEvents.innerHTML = `<li style="list-style: none; color: var(--color-text-muted); padding: 12px; text-align: center; background: var(--color-bg-card); border-radius: 8px;">Немає даних про події</li>`;
            } else {
                let html = "";
                
                const getMonthName = (monthNum) => {
                    const months = i18n.t("time.monthsGenitive");
                    return Array.isArray(months) ? months[monthNum] || "" : "";
                };
                
                const typeLabels = {
                    birth: i18n.t("events.bornGroup") || "Народилися",
                    baptism: i18n.t("events.baptizedGroup") || "Охрещені",
                    marriage: i18n.t("events.marriedGroup") || "Одружилися",
                    death: i18n.t("events.diedGroup") || "Померли",
                    funeral: i18n.t("events.buriedGroup") || "Поховані"
                };
                
                // Group by Month -> Day -> Type -> List of events
                const grouped = {};
                allEvents.forEach(evt => {
                    const m = evt.gregorian.month;
                    const d = evt.gregorian.day;
                    const t = evt.type;
                    if (!grouped[m]) grouped[m] = {};
                    if (!grouped[m][d]) grouped[m][d] = {};
                    if (!grouped[m][d][t]) grouped[m][d][t] = [];
                    grouped[m][d][t].push(evt);
                });
                
                // Render
                const sortedMonths = Object.keys(grouped).map(Number).sort((a, b) => a - b);
                let tocLinksHtml = "";
                
                sortedMonths.forEach(m => {
                    const monthsNom = ["", "Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень", "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"];
                    const mName = monthsNom[m] || i18n.t("time.monthsGenitive")[m];
                    
                    tocLinksHtml += `<li><a href="#event-month-${m}" class="profile-toc-link js-event-month-link" data-month="${m}">${mName}</a></li>`;
                    
                    let monthTotalCount = 0;
                    if (grouped[m]) {
                        Object.values(grouped[m]).forEach(dayGroup => {
                            Object.values(dayGroup).forEach(evts => {
                                monthTotalCount += evts.length;
                            });
                        });
                    }

                    const sortedDays = Object.keys(grouped[m]).map(Number).sort((a, b) => a - b);
                    let daysHtml = "";

                    sortedDays.forEach(d => {
                        const types = Object.keys(grouped[m][d]);
                        const typeOrder = ['birth', 'baptism', 'marriage', 'death', 'funeral'];
                        types.sort((a, b) => typeOrder.indexOf(a) - typeOrder.indexOf(b));
                        
                        const typesHtml = types.map(t => {
                            const evts = grouped[m][d][t];
                            const rowsHtml = evts.map((evt, idx) => {
                                let participantsHtml = "";
                                if (evt.type === "marriage" && evt.spouse) {
                                    participantsHtml = this._renderCoupleGroup(evt.person, evt.spouse, evt.type);
                                } else {
                                    participantsHtml = this._renderPersonChip(evt.person, evt.type);
                                }

                                const rawYear = evt.original?.yearStr || (evt.year && !isNaN(evt.year) ? String(evt.year) : "");
                                const yearDisplay = rawYear ? rawYear.trim().replace(/\s*р\.?$/i, "") + " р." : "";
                                const yearInfo = yearDisplay 
                                    ? `<span class="analytics-event-year-badge"><i class="ri-calendar-line"></i> ${escapeHtml(yearDisplay)}</span>` 
                                    : "";
                                
                                const borderTopClass = idx > 0 ? "has-border-top" : "";
                                return `
                                    <div class="analytics-event-participant-row ${borderTopClass}">
                                        <div class="analytics-event-participant-content">${participantsHtml}</div>
                                        ${yearInfo}
                                    </div>
                                `;
                            }).join("");

                            return `
                                <div class="analytics-event-type-group">
                                    <div class="analytics-event-type-title">${escapeHtml(typeLabels[t])}</div>
                                    <div class="analytics-event-group-card">
                                        ${rowsHtml}
                                    </div>
                                </div>
                            `;
                        }).join("");

                        daysHtml += `
                            <li class="analytics-event-day-item">
                                <div class="analytics-event-day-heading">
                                    <span class="analytics-event-day-title">${d} ${escapeHtml(getMonthName(m))}</span>
                                </div>
                                <div class="analytics-event-day-content" style="display: flex; flex-direction: column; gap: 8px;">
                                    ${typesHtml}
                                </div>
                            </li>
                        `;
                    });

                    html += `
                        <li id="event-month-${m}" class="analytics-event-month-item">
                            <div class="analytics-event-month-header">
                                <h3 class="analytics-event-month-title">${escapeHtml(mName)}</h3>
                                <div class="analytics-event-month-meta">
                                    <span class="analytics-event-month-badge">${monthTotalCount}</span>
                                    <i class="ri-arrow-down-s-line analytics-event-month-icon" style="transition: transform 0.3s; color: var(--color-text-main); font-size: 20px; transform: rotate(0deg);"></i>
                                </div>
                            </div>
                            <div class="analytics-event-month-body" style="display: none; padding-top: 10px; border-top: 1px solid var(--color-border-light); margin-top: 10px;">
                                <ul class="analytics-event-days-list" style="list-style: none; padding: 0; margin: 0;">
                                    ${daysHtml}
                                </ul>
                            </div>
                        </li>
                    `;
                });
                
                // Close the month blocks
                // html = html.replace(/<\/li>\s*$/g, ""); // Remove the last closing li if any issues
                
                const eventsSectionContent = containerEvents.closest('.analytics-section-content');
                if (eventsSectionContent) {
                    const monthsNom = ["", "Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень", "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"];
                    const monthPillsHtml = Array.from({ length: 12 }, (_, idx) => {
                        const m = idx + 1;
                        const monthLabel = monthsNom[m];
                        let count = 0;
                        if (grouped[m]) {
                            Object.values(grouped[m]).forEach(dayGroup => {
                                Object.values(dayGroup).forEach(evts => {
                                    count += evts.length;
                                });
                            });
                        }
                        return `
                            <button type="button" class="analytics-nav-pill js-quick-scroll-event ${count === 0 ? 'pill-empty' : ''}" data-target="event-month-${m}">
                                <span>${monthLabel}</span>
                                <span class="pill-count">${count}</span>
                            </button>
                        `;
                    }).join('');

                    eventsSectionContent.innerHTML = `
                        <div class="analytics-events-wrapper" style="width: 100%;">
                            <div class="analytics-quick-nav-bar" role="navigation" aria-label="Місяці">
                                ${monthPillsHtml}
                            </div>
                            <ul id="analytics-events-list" class="analytics-list-none" style="padding: 0; margin: 0;">
                                ${html}
                            </ul>
                        </div>
                    `;
                    
                    const newContainerEvents = document.getElementById("analytics-events-list");
                    
                    // Attach accordion events
                    newContainerEvents.querySelectorAll('.analytics-event-month-item').forEach(item => {
                        const header = item.querySelector('.analytics-event-month-header');
                        const body = item.querySelector('.analytics-event-month-body');
                        const icon = item.querySelector('.analytics-event-month-icon');
                        
                        if (header && body) {
                            header.addEventListener('click', () => {
                                const isOpen = body.style.display === 'block';
                                body.style.display = isOpen ? 'none' : 'block';
                                if (icon) icon.style.transform = isOpen ? 'rotate(0deg)' : 'rotate(180deg)';
                            });
                        }
                    });
                    
                    // Attach smooth scroll for quick-nav pills
                    const stickyNav = document.querySelector('#analytics-events .analytics-quick-nav-bar');
                    updateStickyPanelCssVar(stickyNav, '--events-sticky-h');

                    eventsSectionContent.querySelectorAll('.js-quick-scroll-event').forEach(btn => {
                        btn.addEventListener('click', (e) => {
                            e.preventDefault();
                            this._isProgrammaticScroll = true;
                            if (this._scrollTimeout) clearTimeout(this._scrollTimeout);
                            this._scrollTimeout = setTimeout(() => {
                                this._isProgrammaticScroll = false;
                            }, 1400);

                            const targetId = btn.getAttribute('data-target');
                            const targetEl = document.getElementById(targetId);
                            if (targetEl) {
                                const body = targetEl.querySelector('.analytics-event-month-body');
                                const icon = targetEl.querySelector('.analytics-event-month-icon');
                                if (body) body.style.display = 'block';
                                if (icon) icon.style.transform = 'rotate(180deg)';

                                scrollToAnalyticsTarget(targetEl, stickyNav);

                                eventsSectionContent.querySelectorAll('.js-quick-scroll-event').forEach(b => b.classList.remove('active'));
                                btn.classList.add('active');
                                scrollPillToCenter(btn);
                            }
                        });
                    });

                    if (this._eventsObserver) {
                        this._eventsObserver.disconnect();
                    }
                    this._eventsObserver = createAnalyticsSectionObserver(this, newContainerEvents.querySelectorAll('.analytics-event-month-item'), eventsSectionContent, '.js-quick-scroll-event', stickyNav);

                    // Add link behavior
// delegated to router
                } // End if (eventsSectionContent)
            } // End else
        } // End if (containerEvents)



        // Timeline of events
        const containerTimeline = document.getElementById("analytics-timeline-list");
        if (containerTimeline) {
            const allTimelineEvents = [];
            
            const processEventsForTimeline = (sourceList, type, cols, idGetter) => {
                if (!sourceList || !Array.isArray(sourceList)) return;
                sourceList.forEach((record) => {
                    if (!record) return;
                    const idsRaw = idGetter(record);
                    if (!idsRaw) return;
                    const ids = Array.isArray(idsRaw) ? idsRaw.map((v) => (v ? String(v) : null)) : [String(idsRaw)];
                    
                    if (visibleIds && !ids.some((id) => id && visibleIds.has(id))) {
                        return;
                    }
                    
                    const d = parseInt(record[cols.day], 10);
const m = parseInt(record[cols.month], 10);
const yearStr = record[cols.year] ? String(record[cols.year]).trim() : "";
                    let yearVal = parseInt(yearStr, 10);
                    const yearMatch = yearStr.match(/\b(1[0-9]{3}|20[0-9]{2})\b/);
                    if (yearMatch) {
                        yearVal = parseInt(yearMatch[1], 10);
                    }
                    const isOldStyle = ["1", "true", "+"].includes(String(record[cols.calendar] || "").trim());
                    
                    if (isNaN(yearVal)) return; // Requires year for sorting
                    
                    let gregorian = { day: isNaN(d) ? null : d, month: isNaN(m) ? null : m, year: yearVal };
                    if (isOldStyle) {
                        const converted = convertJulianToGregorian(isNaN(d) ? 1 : d, isNaN(m) ? 1 : m, yearVal);
                        if (converted) gregorian = converted;
                    }
                    
                    const personId = ids[0];
                    const spouseId = ids[1];
                    const person = personId ? this.engine.getPerson(personId) : null;
                    const spouse = spouseId ? this.engine.getPerson(spouseId) : null;
                    
                    if (person) {
                        allTimelineEvents.push({
                            type,
                            year: yearVal,
                            gregorian,
                            original: { day: isNaN(d) ? null : d, month: isNaN(m) ? null : m, year: yearVal, isOldStyle, yearStr },
                            person,
                            spouse,
                            recordType: String(record[cols.type] || "").trim()
                        });
                    }
                });
            };

            const DB = this.engine.db;
            if (DB) {
                processEventsForTimeline(DB.birth, "birth", COLUMNS.birth, (rec) => rec[COLUMNS.birth.personId]);
                processEventsForTimeline(DB.death, "death", COLUMNS.death, (rec) => rec[COLUMNS.death.personId]);
                processEventsForTimeline(DB.marriage, "marriage", COLUMNS.marriage, (rec) => [rec[COLUMNS.marriage.personId], rec[COLUMNS.marriage.spouseId]]);
                processEventsForTimeline(DB.baptism, "baptism", COLUMNS.baptism, (rec) => rec[COLUMNS.baptism.personId]);
                processEventsForTimeline(DB.funeral, "funeral", COLUMNS.funeral, (rec) => rec[COLUMNS.funeral.personId]);
            }
            
            // Deduplicate
            const groupedByTypeAndPerson = {};
            const uniqueEvents = [];
            allTimelineEvents.forEach(evt => {
                const key = evt.person.id + "_" + evt.type + (evt.spouse ? "_" + evt.spouse.id : "");
                if (!groupedByTypeAndPerson[key]) groupedByTypeAndPerson[key] = [];
                groupedByTypeAndPerson[key].push(evt);
            });
            
            Object.values(groupedByTypeAndPerson).forEach(group => {
                if (group.length === 1) {
                    uniqueEvents.push(group[0]);
                } else {
                    const actual = group.find(e => e.recordType.toLowerCase() === "фактично");
                    uniqueEvents.push(actual || group[0]);
                }
            });
            
            allTimelineEvents.length = 0;
            allTimelineEvents.push(...uniqueEvents);
            
            let sortDesc = true;
            let currentFilter = "all";

            if (!this.timelineViewMode) {
                this.timelineViewMode = "list";
            }
            let timelineViewMode = this.timelineViewMode;
            
            
            const urlParams = new URLSearchParams(window.location.search);
            let scrubberMode = urlParams.get("timeline_mode") || "year";
            let scrubberStartYear = urlParams.get("timeline_start") ? parseFloat(urlParams.get("timeline_start")) : null;
            let scrubberEndYear = urlParams.get("timeline_end") ? parseFloat(urlParams.get("timeline_end")) : null;
            
            const updateTimelineUrl = () => {
                const newUrl = new URL(window.location);
                newUrl.searchParams.set("timeline_mode", scrubberMode);
                if (scrubberStartYear !== null) newUrl.searchParams.set("timeline_start", Math.round(scrubberStartYear));
                if (scrubberEndYear !== null) newUrl.searchParams.set("timeline_end", Math.round(scrubberEndYear));
                window.history.replaceState({}, '', newUrl);
            };

            
            const btnViewList = document.getElementById("timeline-view-list-btn");
            const btnViewChart = document.getElementById("timeline-view-chart-btn");
            const chartContainer = document.getElementById("analytics-timeline-chart");
            
            const filterTypeSelect = document.getElementById("timeline-filter-wrapper") || document.getElementById("timeline-filter-type");
            const sortBtn = document.getElementById("timeline-sort-btn");
            let shouldCenterChart = true;
            
            if (btnViewList && btnViewChart) {
                const periodFilterEl = document.getElementById("timeline-chart-period-filter");
                const sectionTimeline = document.getElementById("analytics-timeline");
                const updateButtonStyles = () => {
                    const qNavSlot = document.getElementById('analytics-timeline-quick-nav');
                    const qNav = document.querySelector('#analytics-timeline .analytics-quick-nav-bar');
                    if (timelineViewMode === "list") {
                        if (sectionTimeline) sectionTimeline.classList.remove("timeline-chart-active");
                        btnViewList.style.background = 'var(--color-primary)';
                        btnViewList.style.color = '#ffffff';
                        btnViewChart.style.background = 'transparent';
                        btnViewChart.style.color = 'var(--color-text-main)';
                        if (filterTypeSelect) filterTypeSelect.style.display = 'inline-flex';
                        if (sortBtn) sortBtn.style.display = 'inline-flex';
                        if (periodFilterEl) periodFilterEl.style.display = 'none';
                        const scrubberToggle = document.getElementById("timeline-scrubber-mode-toggle");
                        if (scrubberToggle) scrubberToggle.style.display = 'none';
                        if (qNavSlot) qNavSlot.style.display = 'block';
                        if (qNav) qNav.style.display = 'flex';
                    } else {
                        if (sectionTimeline) sectionTimeline.classList.add("timeline-chart-active");
                        btnViewChart.style.background = 'var(--color-primary)';
                        btnViewChart.style.color = '#ffffff';
                        btnViewList.style.background = 'transparent';
                        btnViewList.style.color = 'var(--color-text-main)';
                        if (filterTypeSelect) filterTypeSelect.style.display = 'none';
                        if (sortBtn) sortBtn.style.display = 'inline-flex';
                        if (periodFilterEl) periodFilterEl.style.display = 'inline-flex';
                        const scrubberToggle = document.getElementById("timeline-scrubber-mode-toggle");
                        if (scrubberToggle) scrubberToggle.style.display = 'inline-flex';
                        if (qNavSlot) qNavSlot.style.display = 'none';
                        if (qNav) qNav.style.display = 'none';
                    }
                };
                
                updateButtonStyles();
                
                btnViewList.addEventListener("click", () => {
                    this.timelineViewMode = "list";
                    timelineViewMode = "list";
                    updateButtonStyles();
                    renderTimeline();
                    const scrollContainer = document.querySelector('.analytics-dialog .analytics-body') || document.querySelector('.analytics-body');
                    if (scrollContainer) scrollContainer.scrollTo({ top: 0, behavior: 'instant' });
                    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
                });
                btnViewChart.addEventListener("click", () => {
                    this.timelineViewMode = "chart";
                    timelineViewMode = "chart";
                    shouldCenterChart = true;
                    updateButtonStyles();
                    renderTimeline();
                    const scrollContainer = document.querySelector('.analytics-dialog .analytics-body') || document.querySelector('.analytics-body');
                    if (scrollContainer) scrollContainer.scrollTo({ top: 0, behavior: 'instant' });
                    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
                });
            }
            
            const minInput = document.getElementById("timeline-chart-min-year");
            const maxInput = document.getElementById("timeline-chart-max-year");
            const dashInput = document.getElementById("timeline-chart-dash");
            
            const onYearInputCommit = () => {
                const val1 = minInput && minInput.value ? parseInt(minInput.value, 10) : null;
                const val2 = maxInput && maxInput.value ? parseInt(maxInput.value, 10) : (scrubberEndYear || (val1 ? val1 + 10 : null));
                const cy = new Date().getFullYear();
                if (val1 && val1 >= 1000 && val1 <= cy) {
                    if (scrubberMode === "year") {
                        scrubberStartYear = val1;
                        scrubberEndYear = val1;
                        updateTimelineUrl();
                        renderTimelineChart(true);
                    } else if (val2 && val2 >= 1000 && val2 <= cy) {
                        scrubberStartYear = Math.min(val1, val2);
                        scrubberEndYear = Math.max(val1, val2);
                        updateTimelineUrl();
                        renderTimelineChart(true);
                    }
                }
            };

            let debounceYearTimer = null;
            const onYearInputLive = () => {
                clearTimeout(debounceYearTimer);
                debounceYearTimer = setTimeout(() => {
                    const val1 = minInput && minInput.value ? parseInt(minInput.value, 10) : null;
                    const val2 = maxInput && maxInput.value ? parseInt(maxInput.value, 10) : (scrubberEndYear || (val1 ? val1 + 10 : null));
                    const cy = new Date().getFullYear();
                    if (val1 && val1 >= 1000 && val1 <= cy) {
                        if (scrubberMode === "year") {
                            scrubberStartYear = val1;
                            scrubberEndYear = val1;
                            updateTimelineUrl();
                            renderTimelineChart(false);
                        } else if (val2 && val2 >= 1000 && val2 <= cy) {
                            scrubberStartYear = Math.min(val1, val2);
                            scrubberEndYear = Math.max(val1, val2);
                            updateTimelineUrl();
                            renderTimelineChart(false);
                        }
                    }
                }, 350);
            };

            if (minInput) {
                minInput.addEventListener("input", onYearInputLive);
                minInput.addEventListener("change", onYearInputCommit);
            }
            if (maxInput) {
                maxInput.addEventListener("input", onYearInputLive);
                maxInput.addEventListener("change", onYearInputCommit);
            }
            
            const handleEnter = (e) => {
                if (e.key === 'Enter') {
                    onYearInputCommit();
                    e.target.blur();
                }
            };
            if (minInput) minInput.addEventListener("keydown", handleEnter);
            if (maxInput) maxInput.addEventListener("keydown", handleEnter);
            
            const renderTimelineChart = (forceCenter = false) => {
                if (!chartContainer) return;

                const qNavSlot = document.getElementById('analytics-timeline-quick-nav');
                const qNav = document.querySelector('#analytics-timeline .analytics-quick-nav-bar');
                if (qNavSlot) qNavSlot.style.display = 'none';
                if (qNav) qNav.style.display = 'none';
                
                const timelineList = document.getElementById("analytics-timeline-list");
                const personEvents = {};
                
                allTimelineEvents.forEach(evt => {
                    if (currentFilter !== "all" && evt.type !== currentFilter) return;
                    if (!evt.gregorian || isNaN(evt.gregorian.year)) return;
                    
                    const pid = evt.person.id;
                    if (!personEvents[pid]) {
                        personEvents[pid] = { person: evt.person, birth: null, death: null, marriages: [], events: [] };
                    }
                    
                    if (evt.type === 'birth') personEvents[pid].birth = evt.gregorian.year;
                    else if (evt.type === 'death' || evt.type === 'funeral') {
                        if (!personEvents[pid].death) personEvents[pid].death = evt.gregorian.year;
                    }
                    else if (evt.type === 'marriage') {
                        personEvents[pid].marriages.push(evt.gregorian.year);
                    }
                    personEvents[pid].events.push(evt);
                });
                
                const validPeople = Object.values(personEvents).filter(p => p.birth !== null || p.death !== null);
                
                if (validPeople.length === 0) {
                    chartContainer.innerHTML = "<div style='padding: 16px; text-align: center; color: var(--color-text-muted);'>Немає даних для побудови графіка</div>";
                    return;
                }
                
                let minYear = 9999;
                
                validPeople.forEach(p => {
                    let by = p.birth;
                    let dy = p.death;
                    if (by !== null && dy === null) dy = by + 70;
                    else if (dy !== null && by === null) by = dy - 70;
                    
                    if (by < minYear) minYear = by;
                });
                
                minYear -= 10;
                let maxYear = 2026; // Default strictly cut by current year
                
                let currentYear = new Date().getFullYear();
                if (scrubberStartYear === null) { scrubberStartYear = currentYear; updateTimelineUrl(); }
                if (scrubberEndYear === null) { scrubberEndYear = currentYear; updateTimelineUrl(); }
                
                if (scrubberStartYear > maxYear) maxYear = scrubberStartYear + 10;
                if (scrubberEndYear > maxYear) maxYear = scrubberEndYear + 10;
                if (scrubberStartYear < minYear) minYear = scrubberStartYear - 10;
                
                const localMinInput = document.getElementById("timeline-chart-min-year");
                const localMaxInput = document.getElementById("timeline-chart-max-year");
                if (localMinInput) localMinInput.value = Math.round(scrubberStartYear);
                if (localMaxInput) localMaxInput.value = Math.round(scrubberEndYear);
                
                const localDash = document.getElementById("timeline-chart-dash");
                if (scrubberMode === "year") {
                    if (localMaxInput) localMaxInput.style.display = 'none';
                    if (localDash) localDash.style.display = 'none';
                } else {
                    if (localMaxInput) localMaxInput.style.display = 'inline-block';
                    if (localDash) localDash.style.display = 'inline-block';
                }

                
                const ypx = 12; // pixels per year
                const totalYears = maxYear - minYear;
                const totalWidth = totalYears * ypx;
                
                const yearToPx = (y) => (y - minYear) * ypx;
                const pxToYear = (px) => minYear + (px / ypx);
                
                let axisHtml = '<div id="analytics-timeline-axis" style="position: sticky; top: 0; height: 36px; border-bottom: 1px solid var(--color-border); z-index: 30; background-color: var(--color-bg-card); cursor: pointer; user-select: none;">';
                
                let d = Math.floor(minYear / 10) * 10;
                let tocCenturies = new Set();
                
                while (d <= maxYear) {
                    const isCentury = d % 100 === 0;
                    if (isCentury) {
                        const cent = Math.ceil((d+1) / 100);
                        tocCenturies.add(cent);
                    }
                    const px = yearToPx(d);
                    const markerHeight = isCentury ? 8 : 4;
                    const borderLeft = isCentury ? '2px solid var(--color-text-main)' : '1px solid var(--color-border)';
                    const text = isCentury ? `<b>${d}</b>` : `${d}`;
                    
                    axisHtml += `
                        <div id="chart-decade-${d}" style="position: absolute; left: ${px}px; top: 50%; transform: translate(-50%, -50%); display: flex; flex-direction: column; align-items: center; justify-content: center; pointer-events: none;">
                            <div style="font-size: 10px; color: var(--color-text-muted); line-height: 1;">${text}</div>
                            <div style="margin-top: 2px; width: 1px; height: ${markerHeight}px; border-left: ${borderLeft};"></div>
                        </div>
                    `;
                    d += 10;
                }
                
    
    let scrubberUIHtml = "";
    if (scrubberStartYear === null) scrubberStartYear = currentYear;
    if (scrubberEndYear === null) scrubberEndYear = currentYear;

    if (scrubberMode === "year") {
        scrubberUIHtml = `
            <div id="timeline-scrubber-handle" data-type="single" style="position: absolute; top: 3px; left: ${yearToPx(scrubberStartYear)}px; transform: translateX(-50%); width: 30px; height: 30px; background: var(--color-primary); border-radius: 50%; color: white; font-size: 10px; font-weight: bold; display: flex; align-items: center; justify-content: center; box-shadow: 0 2px 5px rgba(0,0,0,0.2); user-select: none; cursor: ew-resize; z-index: 35;">
                <span class="timeline-scrubber-year-text">${Math.round(scrubberStartYear)}</span>
                <div class="timeline-scrubber-stem" style="position: absolute; top: 28px; left: 50%; transform: translateX(-50%); width: 2px; height: 6px; background: var(--color-primary); pointer-events: none;"></div>
            </div>
        `;
    } else {
        const p1 = Math.min(yearToPx(scrubberStartYear), yearToPx(scrubberEndYear));
        const p2 = Math.max(yearToPx(scrubberStartYear), yearToPx(scrubberEndYear));
        const w = p2 - p1;
        
        scrubberUIHtml = `
            <div id="timeline-scrubber-drag-area" style="position: absolute; top: 0; left: ${p1}px; width: ${w}px; height: 36px; background: rgba(30, 136, 229, 0.15); cursor: move; z-index: 32;"></div>
            
            <div id="timeline-scrubber-handle-start" data-type="start" style="position: absolute; top: 3px; left: ${yearToPx(scrubberStartYear)}px; transform: translateX(-50%); width: 30px; height: 30px; background: var(--color-primary); border-radius: 50%; color: white; font-size: 10px; font-weight: bold; display: flex; align-items: center; justify-content: center; box-shadow: 0 2px 5px rgba(0,0,0,0.2); user-select: none; cursor: ew-resize; z-index: 35;">
                <span class="timeline-scrubber-year-text">${Math.round(scrubberStartYear)}</span>
                <div class="timeline-scrubber-stem" style="position: absolute; top: 28px; left: 50%; transform: translateX(-50%); width: 2px; height: 6px; background: var(--color-primary); pointer-events: none;"></div>
            </div>
            
            <div id="timeline-scrubber-handle-end" data-type="end" style="position: absolute; top: 3px; left: ${yearToPx(scrubberEndYear)}px; transform: translateX(-50%); width: 30px; height: 30px; background: var(--color-primary); border-radius: 50%; color: white; font-size: 10px; font-weight: bold; display: flex; align-items: center; justify-content: center; box-shadow: 0 2px 5px rgba(0,0,0,0.2); user-select: none; cursor: ew-resize; z-index: 35;">
                <span class="timeline-scrubber-year-text">${Math.round(scrubberEndYear)}</span>
                <div class="timeline-scrubber-stem" style="position: absolute; top: 28px; left: 50%; transform: translateX(-50%); width: 2px; height: 6px; background: var(--color-primary); pointer-events: none;"></div>
            </div>
        `;
    }
    
    let scrubberLineHtml = "";
    if (scrubberMode === "year") {
        scrubberLineHtml = `
            <div id="timeline-scrubber" style="position: absolute; top: 0; bottom: 0; left: ${yearToPx(scrubberStartYear)}px; width: 2px; transform: translateX(-50%); background: var(--color-primary); z-index: 10; pointer-events: none;">
            </div>
        `;
    } else {
        const p1 = Math.min(yearToPx(scrubberStartYear), yearToPx(scrubberEndYear));
        const p2 = Math.max(yearToPx(scrubberStartYear), yearToPx(scrubberEndYear));
        const w = p2 - p1;
        scrubberLineHtml = `
            <div id="timeline-scrubber-period-band" style="position: absolute; top: 0; bottom: 0; left: ${p1}px; width: ${w}px; background: rgba(30, 136, 229, 0.12); border-left: 2px dashed var(--color-primary); border-right: 2px dashed var(--color-primary); z-index: 10; pointer-events: none; box-sizing: border-box;">
            </div>
        `;
    }
    
    axisHtml += scrubberUIHtml + "</div>";
    
                
                let rowsHtml = '<div style="position: relative;">';
                
                validPeople.sort((a, b) => {
                    const aY = a.birth !== null ? a.birth : (a.death - 70);
                    const bY = b.birth !== null ? b.birth : (b.death - 70);
                    return sortDesc ? (bY - aY) : (aY - bY); 
                });
                
                validPeople.forEach((p, idx) => {
                    let by = p.birth;
                    let dy = p.death;
                    
                    let isAlive = false;
                    if (dy === null && by !== null && (maxYear - by) <= 120) {
                        isAlive = true;
                    }
                    
                    let startY = by !== null ? by : (dy - 70);
                    let endY = dy !== null ? dy : (by + 70);
                    
                    if (isAlive) {
                        endY = maxYear;
                    }
                    
                    if (startY < minYear) startY = minYear;
                    if (endY > maxYear) endY = maxYear;
                    if (startY > maxYear || endY < minYear) return;
                    
                    let px1 = yearToPx(startY);
                    let px2 = yearToPx(endY);
                    
                    let leftPx = Math.min(px1, px2);
                    let widthPx = Math.abs(px2 - px1);
                    
                    let bgStyle = 'background: rgba(30, 136, 229, 0.2); border: 1px solid rgba(30, 136, 229, 0.5);';
                    let borderRadius = 'border-radius: 4px;';
                    
                    if (isAlive) {
                        bgStyle = 'background: rgba(30, 136, 229, 0.6); border: 1px solid rgba(30, 136, 229, 0.9);';
                    } else if (by === null) {
                        bgStyle = 'background: linear-gradient(to right, transparent, rgba(30, 136, 229, 0.4)); border: none; border-right: 2px solid rgba(30, 136, 229, 0.8);';
                        borderRadius = 'border-radius: 0 4px 4px 0;';
                    } else if (dy === null) {
                        bgStyle = 'background: linear-gradient(to right, rgba(30, 136, 229, 0.4), transparent); border: none; border-left: 2px solid rgba(30, 136, 229, 0.8);';
                        borderRadius = 'border-radius: 4px 0 0 4px;';
                    }
                    
                    let markersHtml = '';
                    if (by !== null && by >= minYear && by <= maxYear) {
                        const mLeft = yearToPx(by) - leftPx;
                        markersHtml += `<div style="position: absolute; left: ${mLeft}px; top: 50%; transform: translate(-50%, -50%); width: 8px; height: 8px; border-radius: 50%; background: var(--color-success); border: 1px solid white;" title="Народження (${by})"></div>`;
                    }
                    if (dy !== null && dy >= minYear && dy <= maxYear && !isAlive) {
                        const mLeft = yearToPx(dy) - leftPx;
                        markersHtml += `<div style="position: absolute; left: ${mLeft}px; top: 50%; transform: translate(-50%, -50%); width: 8px; height: 8px; border-radius: 50%; background: var(--color-danger); border: 1px solid white;" title="Смерть (${dy})"></div>`;
                    }
                    p.marriages.forEach(my => {
                        if (my >= minYear && my <= maxYear) {
                            const mLeft = yearToPx(my) - leftPx;
                            markersHtml += `<div style="position: absolute; left: ${mLeft}px; top: 50%; transform: translate(-50%, -50%); width: 6px; height: 6px; border-radius: 50%; background: var(--color-warning); border: 1px solid white;" title="Шлюб (${my})"></div>`;
                        }
                    });
                    
                    rowsHtml += `
                        <div style="display: flex; align-items: center; height: 28px; position: relative;">
                            <div style="position: absolute; left: 0; right: 0; height: 1px; background: var(--color-border-light); z-index: 1;"></div>
                            
                            <div style="position: absolute; left: ${leftPx}px; width: ${widthPx}px; height: 16px; ${bgStyle} ${borderRadius} z-index: 2; box-sizing: border-box;">
                                ${markersHtml}
                            </div>
                            
                            <div style="position: absolute; left: ${leftPx + widthPx + 8}px; white-space: nowrap; font-size: 11px; z-index: 3; color: var(--color-text-main);">
                                <a href="?id=${encodeURIComponent(p.person.id)}&view=profile" class="analytics-person-link" data-pid="${p.person.id}" style="color: inherit; text-decoration: none;">${escapeHtml(p.person.name)}</a>
                            </div>
                        </div>
                    `;
                });
                
                rowsHtml += '</div>';
                
                let gridHtml = '<div style="position: absolute; top: 0; left: 0; right: 0; bottom: 0; pointer-events: none;">';
                d = Math.floor(minYear / 10) * 10;
                while (d <= maxYear) {
                    const isCentury = d % 100 === 0;
                    const borderLeft = isCentury ? '2px dashed var(--color-border-light)' : '1px dashed var(--color-border-light)';
                    const opacity = isCentury ? 1 : 0.5;
                    const px = yearToPx(d);
                    gridHtml += `<div style="position: absolute; left: ${px}px; top: 0; bottom: 0; border-left: ${borderLeft}; opacity: ${opacity};"></div>`;
                    d += 10;
                }
                gridHtml += '</div>';
                
                
                
                chartContainer.innerHTML = `
                    <div style="min-width: max(${totalWidth + 300}px, 100%); position: relative;" id="analytics-timeline-chart-inner">
                        ${axisHtml}
                        <div style="position: relative; padding-top: 8px; padding-bottom: 16px;" id="analytics-timeline-rows-container">
                            ${gridHtml}
                            ${rowsHtml}
                            ${typeof scrubberLineHtml !== "undefined" ? scrubberLineHtml : ""}
                        </div>
                    </div>
                `;
                
// delegated to router
                
                const getCenturyRoman = (c) => {
                    const romanNumerals = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV", "XVI", "XVII", "XVIII", "XIX", "XX", "XXI", "XXII", "XXIII", "XXIV", "XXV"];
                    return romanNumerals[c] || c;
                };
                
                let tocLinksHtml = Array.from(tocCenturies).sort((a, b) => b - a).map(c => `<li><a href="#" data-cent="${c}" class="profile-toc-link js-scroll-chart">${getCenturyRoman(c)} століття</a></li>`).join('');
                
                const contemporariesDrawer = document.getElementById("timeline-contemporaries-drawer") || document.getElementById("timeline-contemporaries-panel");
                if (contemporariesDrawer) contemporariesDrawer.style.display = "block";

                const drawerToggle = document.getElementById("timeline-drawer-toggle");
                if (drawerToggle && !drawerToggle._hasDrawerListener) {
                    drawerToggle._hasDrawerListener = true;
                    drawerToggle.addEventListener("click", () => {
                        if (contemporariesDrawer) {
                            contemporariesDrawer.classList.toggle("is-open");
                        }
                    });
                }

                const valDisplay = document.getElementById("timeline-year-value");
                const resultsBox = document.getElementById("timeline-alive-results");
                const countBadge = document.getElementById("timeline-alive-count");
                const periodLabel = document.getElementById("timeline-alive-period-label");
                
                const updateAliveList = (y1, y2) => {
                    const sVal = Math.round(y1);
                    const eVal = y2 !== undefined ? Math.round(y2) : sVal;
                    
                    // Update the filter inputs directly when scrubbing!
                    const minInp = document.getElementById("timeline-chart-min-year");
                    const maxInp = document.getElementById("timeline-chart-max-year");
                    if (minInp && document.activeElement !== minInp) minInp.value = Math.min(sVal, eVal);
                    if (maxInp && document.activeElement !== maxInp) maxInp.value = Math.max(sVal, eVal);
                    if (typeof checkInputs !== 'undefined') checkInputs();

                    const isRange = y2 !== undefined && sVal !== eVal;
                    if (periodLabel) periodLabel.textContent = isRange ? "періоді" : "році";
                    if (valDisplay) {
                        valDisplay.textContent = isRange ? `${Math.min(sVal, eVal)} – ${Math.max(sVal, eVal)}` : sVal;
                    }
                    
                    const sY = Math.min(sVal, eVal);
                    const eY = Math.max(sVal, eVal);
                    
                    const alive = validPeople.filter(p => {
                        let by = p.birth;
                        let dy = p.death;
                        
                        let isAlive = false;
                        if (dy === null && by !== null && (maxYear - by) <= 120) {
                            isAlive = true;
                        }
                        
                        let startY = by !== null ? by : (dy - 70);
                        let endY = dy !== null ? dy : (by + 70);
                        if (isAlive) endY = maxYear;
                        
                        return !(endY < sY || startY > eY); // overlaps
                    });
                    
                    if (countBadge) {
                        countBadge.textContent = `${alive.length} осіб`;
                    }
                    
                    if (resultsBox) {
                        if (alive.length === 0) {
                            resultsBox.innerHTML = '<div style="font-size: 13px; color: var(--color-text-muted); padding: 8px 0;">Немає відомостей про осіб, які жили в цей час</div>';
                        } else {
                            alive.sort((a,b) => (a.person.name || "").localeCompare(b.person.name || ""));
                            resultsBox.innerHTML = alive.map(p => this._renderPersonChip(p.person.id)).join("");
                        }
                    }
                };
                    
                    updateAliveList(scrubberStartYear, scrubberMode === "period" ? scrubberEndYear : undefined); // Initial call
                    
                    // Scrubber Drag Logic (mouse & touch unified)
                    const axis = document.getElementById('analytics-timeline-axis');
                    
                    let draggedHandle = null; // 'single', 'start', 'end', 'area'
                    let dragStartX = 0;
                    let initialStartYear = 0;
                    let initialEndYear = 0;
                    
                    const handleScrubberStart = (clientX, target) => {
                        const handle = target.closest('[id^="timeline-scrubber-handle"]');
                        const area = target.closest('#timeline-scrubber-drag-area');
                        const inner = document.getElementById('analytics-timeline-chart-inner');
                        if (!inner) return;
                        const rect = inner.getBoundingClientRect();
                        
                        if (handle) {
                            draggedHandle = handle.getAttribute('data-type');
                            document.body.style.userSelect = 'none';
                        } else if (area) {
                            draggedHandle = 'area';
                            dragStartX = clientX - rect.left;
                            initialStartYear = scrubberStartYear;
                            initialEndYear = scrubberEndYear;
                            document.body.style.userSelect = 'none';
                        } else {
                            let x = clientX - rect.left;
                            if (x < 0) x = 0;
                            if (x > totalWidth) x = totalWidth;
                            let clickedYear = pxToYear(x);
                            const cy = new Date().getFullYear();
                            if (clickedYear > cy) clickedYear = cy;
                            x = yearToPx(clickedYear);
                            
                            if (scrubberMode === "year") {
                                scrubberStartYear = clickedYear;
                                updateAliveList(scrubberStartYear);
                                
                                const h = document.getElementById('timeline-scrubber-handle');
                                const l = document.getElementById('timeline-scrubber');
                                if (h) {
                                    h.style.left = `${x}px`;
                                    const txt = h.querySelector('.timeline-scrubber-year-text') || h;
                                    txt.textContent = Math.round(scrubberStartYear);
                                }
                                if (l) l.style.left = `${x}px`;
                                updateTimelineUrl();
                            } else {
                                if (Math.abs(clickedYear - scrubberStartYear) < Math.abs(clickedYear - scrubberEndYear)) {
                                    scrubberStartYear = clickedYear;
                                } else {
                                    scrubberEndYear = clickedYear;
                                }
                                
                                updateAliveList(scrubberStartYear, scrubberEndYear);
                                
                                const hs = document.getElementById('timeline-scrubber-handle-start');
                                const he = document.getElementById('timeline-scrubber-handle-end');
                                const band = document.getElementById('timeline-scrubber-period-band');
                                const areaEl = document.getElementById('timeline-scrubber-drag-area');
                                
                                const p1 = yearToPx(scrubberStartYear);
                                const p2 = yearToPx(scrubberEndYear);
                                
                                if (hs) {
                                    hs.style.left = `${p1}px`;
                                    const txt = hs.querySelector('.timeline-scrubber-year-text') || hs;
                                    txt.textContent = Math.round(scrubberStartYear);
                                }
                                if (he) {
                                    he.style.left = `${p2}px`;
                                    const txt = he.querySelector('.timeline-scrubber-year-text') || he;
                                    txt.textContent = Math.round(scrubberEndYear);
                                }
                                const minP = Math.min(p1, p2);
                                const maxP = Math.max(p1, p2);
                                const w = maxP - minP;
                                if (band) {
                                    band.style.left = `${minP}px`;
                                    band.style.width = `${w}px`;
                                }
                                if (areaEl) {
                                    areaEl.style.left = `${minP}px`;
                                    areaEl.style.width = `${w}px`;
                                }
                                updateTimelineUrl();
                            }
                        }
                    };
                    
                    const handleScrubberMove = (clientX) => {
                        if (!draggedHandle) return;
                        const inner = document.getElementById('analytics-timeline-chart-inner');
                        if (!inner) return;
                        const rect = inner.getBoundingClientRect();
                        let x = clientX - rect.left;
                        if (x < 0) x = 0;
                        if (x > totalWidth) x = totalWidth;
                        
                        const cy = new Date().getFullYear();
                        if (draggedHandle === 'single') {
                            let ny = pxToYear(x);
                            if (ny > cy) ny = cy;
                            scrubberStartYear = ny;
                            x = yearToPx(ny);
                            updateAliveList(scrubberStartYear);
                            
                            const h = document.getElementById('timeline-scrubber-handle');
                            const l = document.getElementById('timeline-scrubber');
                            if (h) {
                                h.style.left = `${x}px`;
                                const txt = h.querySelector('.timeline-scrubber-year-text') || h;
                                txt.textContent = Math.round(scrubberStartYear);
                            }
                            if (l) l.style.left = `${x}px`;
                        } else if (draggedHandle === 'start' || draggedHandle === 'end') {
                            let newYear = pxToYear(x);
                            if (newYear > cy) newYear = cy;
                            
                            if (draggedHandle === 'start') {
                                scrubberStartYear = newYear;
                            } else {
                                scrubberEndYear = newYear;
                            }
                            
                            updateAliveList(scrubberStartYear, scrubberEndYear);
                            
                            const hs = document.getElementById('timeline-scrubber-handle-start');
                            const he = document.getElementById('timeline-scrubber-handle-end');
                            const band = document.getElementById('timeline-scrubber-period-band');
                            const areaEl = document.getElementById('timeline-scrubber-drag-area');
                            
                            const p1 = yearToPx(scrubberStartYear);
                            const p2 = yearToPx(scrubberEndYear);
                            
                            if (draggedHandle === 'start' && hs) {
                                hs.style.left = `${p1}px`;
                                const txt = hs.querySelector('.timeline-scrubber-year-text') || hs;
                                txt.textContent = Math.round(scrubberStartYear);
                            }
                            if (draggedHandle === 'end' && he) {
                                he.style.left = `${p2}px`;
                                const txt = he.querySelector('.timeline-scrubber-year-text') || he;
                                txt.textContent = Math.round(scrubberEndYear);
                            }
                            
                            const minP = Math.min(p1, p2);
                            const maxP = Math.max(p1, p2);
                            const w = maxP - minP;
                            if (band) {
                                band.style.left = `${minP}px`;
                                band.style.width = `${w}px`;
                            }
                            if (areaEl) {
                                areaEl.style.left = `${minP}px`;
                                areaEl.style.width = `${w}px`;
                            }
                        } else if (draggedHandle === 'area') {
                            const diffX = x - dragStartX;
                            let diffYear = diffX / ypx;
                            
                            let newStart = initialStartYear + diffYear;
                            let newEnd = initialEndYear + diffYear;
                            
                            const maxOfBoth = Math.max(newStart, newEnd);
                            if (maxOfBoth > cy) {
                                const adjustment = maxOfBoth - cy;
                                newStart -= adjustment;
                                newEnd -= adjustment;
                            }
                            
                            scrubberStartYear = newStart;
                            scrubberEndYear = newEnd;
                            
                            updateAliveList(scrubberStartYear, scrubberEndYear);
                            
                            const p1 = yearToPx(scrubberStartYear);
                            const p2 = yearToPx(scrubberEndYear);
                            
                            const hs = document.getElementById('timeline-scrubber-handle-start');
                            const he = document.getElementById('timeline-scrubber-handle-end');
                            const band = document.getElementById('timeline-scrubber-period-band');
                            const areaEl = document.getElementById('timeline-scrubber-drag-area');
                            
                            if (hs) {
                                hs.style.left = `${p1}px`;
                                const txt = hs.querySelector('.timeline-scrubber-year-text') || hs;
                                txt.textContent = Math.round(scrubberStartYear);
                            }
                            if (he) {
                                he.style.left = `${p2}px`;
                                const txt = he.querySelector('.timeline-scrubber-year-text') || he;
                                txt.textContent = Math.round(scrubberEndYear);
                            }
                            const minP = Math.min(p1, p2);
                            const maxP = Math.max(p1, p2);
                            const w = maxP - minP;
                            if (band) {
                                band.style.left = `${minP}px`;
                                band.style.width = `${w}px`;
                            }
                            if (areaEl) {
                                areaEl.style.left = `${minP}px`;
                                areaEl.style.width = `${w}px`;
                            }
                        }
                        
                        // Auto scroll if dragging near edges
                        const containerRect = chartContainer.getBoundingClientRect();
                        if (clientX < containerRect.left + 50) {
                            chartContainer.scrollLeft -= 10;
                        } else if (clientX > containerRect.right - 50) {
                            chartContainer.scrollLeft += 10;
                        }
                    };
                    
                    const handleScrubberEnd = () => {
                        if (draggedHandle) {
                            draggedHandle = null;
                            document.body.style.userSelect = '';
                            
                            if (scrubberMode === "period" && scrubberStartYear > scrubberEndYear) {
                                const temp = scrubberStartYear;
                                scrubberStartYear = scrubberEndYear;
                                scrubberEndYear = temp;
                                renderTimelineChart(false);
                            }
                            
                            updateTimelineUrl();
                        }
                    };
                    
                    if (axis) {
                        axis.addEventListener('mousedown', (e) => {
                            handleScrubberStart(e.clientX, e.target);
                            if (e.target.closest('[id^="timeline-scrubber-handle"]') || e.target.closest('#timeline-scrubber-drag-area')) {
                                e.stopPropagation();
                            }
                        });
                        axis.addEventListener('touchstart', (e) => {
                            if (e.touches && e.touches.length > 0) {
                                handleScrubberStart(e.touches[0].clientX, e.target);
                                if (draggedHandle) {
                                    e.preventDefault();
                                    e.stopPropagation();
                                }
                            }
                        }, { passive: false });
                    }
                    
                    document.removeEventListener('mousemove', window._timelineMouseMove);
                    document.removeEventListener('mouseup', window._timelineMouseUp);
                    document.removeEventListener('touchmove', window._timelineTouchMove);
                    document.removeEventListener('touchend', window._timelineTouchEnd);
                    
                    window._timelineMouseMove = (e) => handleScrubberMove(e.clientX);
                    window._timelineMouseUp = () => handleScrubberEnd();
                    window._timelineTouchMove = (e) => {
                        if (draggedHandle && e.touches && e.touches.length > 0) {
                            e.preventDefault();
                            handleScrubberMove(e.touches[0].clientX);
                        }
                    };
                    window._timelineTouchEnd = () => handleScrubberEnd();
                    
                    document.addEventListener('mousemove', window._timelineMouseMove);
                    document.addEventListener('mouseup', window._timelineMouseUp);
                    document.addEventListener('touchmove', window._timelineTouchMove, { passive: false });
                    document.addEventListener('touchend', window._timelineTouchEnd);

                    if (window._timelineKeyNavListener) {
                        document.removeEventListener('keydown', window._timelineKeyNavListener);
                    }
                    window._timelineKeyNavListener = (e) => {
                        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) return;
                        
                        const aView = document.getElementById('analytics-view');
                        if (!document.body.classList.contains('in-analytics') || !aView || aView.classList.contains('hidden')) return;
                        
                        if (timelineViewMode !== 'chart') return;
                        if (!chartContainer || chartContainer.style.display === 'none') return;
                        
                        const step = e.shiftKey ? 10 : 1;
                        const direction = e.key === 'ArrowLeft' ? -step : step;
                        
                        e.preventDefault();
                        e.stopPropagation();
                        
                        const cy = new Date().getFullYear();
                        if (scrubberMode === 'year') {
                            let ny = Math.round(scrubberStartYear) + direction;
                            if (ny < minYear) ny = minYear;
                            if (ny > cy) ny = cy;
                            scrubberStartYear = ny;
                            scrubberEndYear = ny;
                            updateAliveList(scrubberStartYear);
                            
                            const h = document.getElementById('timeline-scrubber-handle');
                            const l = document.getElementById('timeline-scrubber');
                            const x = yearToPx(scrubberStartYear);
                            if (h) {
                                h.style.left = `${x}px`;
                                const txt = h.querySelector('.timeline-scrubber-year-text') || h;
                                txt.textContent = Math.round(scrubberStartYear);
                            }
                            if (l) l.style.left = `${x}px`;
                            updateTimelineUrl();
                            
                            if (x < chartContainer.scrollLeft + 60) {
                                chartContainer.scrollLeft = Math.max(0, x - 100);
                            } else if (x > chartContainer.scrollLeft + chartContainer.clientWidth - 60) {
                                chartContainer.scrollLeft = x - chartContainer.clientWidth + 100;
                            }
                        } else {
                            const span = Math.round(scrubberEndYear - scrubberStartYear);
                            let sY = Math.round(scrubberStartYear) + direction;
                            let eY = sY + span;
                            if (eY > cy) {
                                eY = cy;
                                sY = cy - span;
                            }
                            if (sY < minYear) {
                                sY = minYear;
                                eY = sY + span;
                            }
                            scrubberStartYear = sY;
                            scrubberEndYear = eY;
                            updateAliveList(scrubberStartYear, scrubberEndYear);
                            
                            const hs = document.getElementById('timeline-scrubber-handle-start');
                            const he = document.getElementById('timeline-scrubber-handle-end');
                            const band = document.getElementById('timeline-scrubber-period-band');
                            const areaEl = document.getElementById('timeline-scrubber-drag-area');
                            
                            const p1 = yearToPx(scrubberStartYear);
                            const p2 = yearToPx(scrubberEndYear);
                            
                            if (hs) {
                                hs.style.left = `${p1}px`;
                                const txt = hs.querySelector('.timeline-scrubber-year-text') || hs;
                                txt.textContent = Math.round(scrubberStartYear);
                            }
                            if (he) {
                                he.style.left = `${p2}px`;
                                const txt = he.querySelector('.timeline-scrubber-year-text') || he;
                                txt.textContent = Math.round(scrubberEndYear);
                            }
                            const minP = Math.min(p1, p2);
                            const maxP = Math.max(p1, p2);
                            const w = maxP - minP;
                            if (band) {
                                band.style.left = `${minP}px`;
                                band.style.width = `${w}px`;
                            }
                            if (areaEl) {
                                areaEl.style.left = `${minP}px`;
                                areaEl.style.width = `${w}px`;
                            }
                            updateTimelineUrl();
                            
                            const centerP = (p1 + p2) / 2;
                            if (centerP < chartContainer.scrollLeft + 60) {
                                chartContainer.scrollLeft = Math.max(0, centerP - 100);
                            } else if (centerP > chartContainer.scrollLeft + chartContainer.clientWidth - 60) {
                                chartContainer.scrollLeft = centerP - chartContainer.clientWidth + 100;
                            }
                        }
                    };
                    document.addEventListener('keydown', window._timelineKeyNavListener);

                    // Canvas Pan Logic (attach once)
                    if (chartContainer && !chartContainer._canvasPanAttached) {
                        chartContainer._canvasPanAttached = true;
                        let isDraggingCanvas = false;
                        let startX = 0;
                        let scrollLeftStart = 0;
                        
                        chartContainer.addEventListener('mousedown', (e) => {
                            if (e.target.closest('[id^="timeline-scrubber-handle"]') || e.target.closest('#timeline-scrubber-drag-area') || e.target.closest('a')) return;
                            isDraggingCanvas = true;
                            startX = e.pageX - chartContainer.offsetLeft;
                            scrollLeftStart = chartContainer.scrollLeft;
                            chartContainer.style.cursor = 'grabbing';
                        });
                        
                        window.addEventListener('mousemove', (e) => {
                            if (!isDraggingCanvas) return;
                            const x = e.pageX - chartContainer.offsetLeft;
                            const walk = (x - startX) * 1.5;
                            chartContainer.scrollLeft = scrollLeftStart - walk;
                        });
                        
                        window.addEventListener('mouseup', () => {
                            if (isDraggingCanvas) {
                                isDraggingCanvas = false;
                                chartContainer.style.cursor = '';
                            }
                        });
                    }
                
                if (forceCenter || shouldCenterChart) {
                    shouldCenterChart = false;
                    setTimeout(() => {
                        if (chartContainer && typeof chartContainer.scrollTo === 'function') {
                            const hStart = document.getElementById("timeline-scrubber-handle-start") || document.getElementById("timeline-scrubber-handle");
                            const hEnd = document.getElementById("timeline-scrubber-handle-end") || hStart;
                            if (hStart && hEnd) {
                                const left1 = parseFloat(hStart.style.left) || 0;
                                const left2 = parseFloat(hEnd.style.left) || left1;
                                const centerPx = (left1 + left2) / 2;
                                chartContainer.scrollTo({
                                    left: Math.max(0, centerPx - chartContainer.clientWidth / 2),
                                    behavior: 'smooth'
                                });
                            }
                        }
                    }, 100);
                }
            };
            const renderTimeline = () => {
                const qNav = document.querySelector('#analytics-timeline .analytics-quick-nav-bar');
                const contemporariesDrawer = document.getElementById("timeline-contemporaries-drawer") || document.getElementById("timeline-contemporaries-panel");
                const sectionTimeline = document.getElementById("analytics-timeline");
                if (timelineViewMode === "chart") {
                    if (sectionTimeline) sectionTimeline.classList.add("timeline-chart-active");
                    const timelineList = document.getElementById("analytics-timeline-list");
                    if (timelineList) timelineList.style.display = "none";
                    if (chartContainer) chartContainer.style.display = "block";
                    if (contemporariesDrawer) contemporariesDrawer.style.display = "block";
                    if (qNav) qNav.style.display = "none";
                    renderTimelineChart();
                    return;
                }
                
                if (sectionTimeline) sectionTimeline.classList.remove("timeline-chart-active");
                const timelineList = document.getElementById("analytics-timeline-list");
                if (timelineList) timelineList.style.display = "flex";
                if (chartContainer) chartContainer.style.display = "none";
                if (contemporariesDrawer) contemporariesDrawer.style.display = "none";
                if (qNav) qNav.style.display = "flex";

                const typeLabels = {
                    birth: i18n.t("events.birth") || "Народження",
                    baptism: i18n.t("events.baptism") || "Хрещення",
                    marriage: i18n.t("events.marriage") || "Шлюб",
                    death: i18n.t("events.death") || "Смерть",
                    funeral: i18n.t("events.funeral") || "Поховання"
                };

                allTimelineEvents.sort((a, b) => {
                    const yA = a.gregorian.year || 0;
                    const yB = b.gregorian.year || 0;
                    const mA = a.gregorian.month || 0;
                    const mB = b.gregorian.month || 0;
                    const dA = a.gregorian.day || 0;
                    const dB = b.gregorian.day || 0;
                    
                    if (yA !== yB) return sortDesc ? yB - yA : yA - yB;
                    if (mA !== mB) return sortDesc ? mB - mA : mA - mB;
                    if (dA !== dB) return sortDesc ? dB - dA : dA - dB;

                    const labelA = typeLabels[a.type] || a.type;
                    const labelB = typeLabels[b.type] || b.type;
                    
                    if (labelA !== labelB) {
                        return labelA.localeCompare(labelB);
                    }
                    
                    const nameA = a.person ? a.person.name || "" : "";
                    const nameB = b.person ? b.person.name || "" : "";
                    return nameA.localeCompare(nameB);
                });
                
                const getCenturyRoman = (c) => {
                    const romanNumerals = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV", "XVI", "XVII", "XVIII", "XIX", "XX", "XXI", "XXII", "XXIII", "XXIV", "XXV"];
                    return romanNumerals[c] || c;
                };
                
                let tocCenturies = new Set();
                let html = "";
                const filteredEvents = allTimelineEvents.filter(e => currentFilter === "all" || e.type === currentFilter);
                
                if (filteredEvents.length === 0) {
                    html = "<li style='padding: 16px; text-align: center; color: var(--color-text-muted);'>Немає подій для відображення</li>";
                } else {

                    const icons = {
                        birth: "ri-star-line",
                        baptism: "ri-drop-line",
                        marriage: "ri-hearts-line",
                        death: "ri-add-line",
                        funeral: "ri-archive-line"
                    };
                    
                    const getMonthNameSafe = (monthNum, isNominative = false) => {
                        const key = isNominative ? "time.monthsNominative" : "time.monthsGenitive";
                        const months = i18n.t(key);
                        return Array.isArray(months) ? months[monthNum] || "" : "";
                    };

                    const centuryGroups = [];
                    let currentGroup = null;

                    filteredEvents.forEach(evt => {
                        let cent = 0;
                        if (evt.gregorian.year && !isNaN(evt.gregorian.year)) {
                            cent = Math.ceil(evt.gregorian.year / 100);
                        }
                        if (!currentGroup || currentGroup.cent !== cent) {
                            currentGroup = { cent, events: [] };
                            centuryGroups.push(currentGroup);
                            if (cent > 0) tocCenturies.add(cent);
                        }
                        currentGroup.events.push(evt);
                    });

                    centuryGroups.forEach(group => {
                        const cent = group.cent;
                        const centId = cent > 0 ? `timeline-century-${cent}` : `timeline-century-unknown`;
                        const centTitle = cent > 0 ? `${getCenturyRoman(cent)} ${i18n.t("time.century") || "століття"}` : (i18n.t("time.unknownCentury") || "Без дати");

                        html += `
                            <li id="${centId}" class="analytics-timeline-century-group" style="list-style: none;">
                                <div class="analytics-timeline-century-item">
                                    <span class="analytics-timeline-century-title">${centTitle}</span>
                                </div>
                                <ul class="analytics-timeline-century-events analytics-list-none" style="display: flex; flex-direction: column; gap: 12px; margin: 0; padding: 0;">
                        `;

                        group.events.forEach(evt => {
                            let dateStr = "";
                            const d = evt.gregorian.day;
                            const m = evt.gregorian.month;
                            const y = evt.gregorian.year;
                            
                            let cleanedYearStr = evt.original.yearStr ? evt.original.yearStr.replace(/\b\d{2}\.(\d{4})\b/g, '$1') : "";
                            if (cleanedYearStr && (!d && !m)) {
                                dateStr = escapeHtml(cleanedYearStr);
                            } else {
                                if (d) dateStr += escapeHtml(d) + " ";
                                if (m) dateStr += escapeHtml(getMonthNameSafe(m, !d)) + " ";
                                if (cleanedYearStr) {
                                    dateStr += escapeHtml(cleanedYearStr);
                                } else if (y) {
                                    dateStr += escapeHtml(y);
                                }
                            }
                            
                            if (evt.original.isOldStyle) {
                                let oldStr = "";
                                if (evt.original.day) oldStr += escapeHtml(evt.original.day) + " ";
                                if (evt.original.month) oldStr += escapeHtml(getMonthNameSafe(evt.original.month, !evt.original.day)) + " ";
                                oldStr += i18n.t("time.oldStyle") || "за ст. ст.";
                                dateStr += "<br><span class='event-date--old-style' style='color: var(--color-text-muted); font-size: 0.9em; display: inline-block; margin-top: 2px;'>(" + oldStr + ")</span>";
                            }
                            
                            const getPersonPIB = (p, eventType) => {
                                if (!p) return "Невідомо";
                                const details = findPersonDetails(p.id, window.app?.engine || this.engine);
                                if (!details) return p.name || "Невідомо";
                                let s = details.surname || "";
                                let n = details.name || "";
                                let pat = details.patronymic || "";
                                
                                const isFem = details.gender === "f" || details.gender === "ж";
                                if (["birth", "baptism", "marriage"].includes(eventType)) {
                                    if (isFem) s = details.maidenName ? details.maidenName : "";
                                } else if (["death", "funeral"].includes(eventType)) {
                                    if (isFem) {
                                        if (details.marriedName) {
                                            const mSurnames = String(details.marriedName).split(/[,;]/).map(x => x.trim()).filter(Boolean);
                                            if (mSurnames.length > 0) s = mSurnames[mSurnames.length - 1];
                                            else s = details.maidenName ? details.maidenName : "";
                                        } else {
                                            s = details.maidenName ? details.maidenName : "";
                                        }
                                    }
                                } else if (isFem && details.maidenName) {
                                    s = details.maidenName;
                                }
                                
                                return formatPersonDisplay({ surname: s, name: n, patronymic: pat });
                            };
                            
                            let namesStr = "";
                            if (evt.type === "marriage" && evt.spouse) {
                                namesStr = this._renderCoupleGroup(evt.person, evt.spouse, evt.type);
                            } else {
                                namesStr = this._renderPersonChip(evt.person, evt.type);
                            }
                            
                            let cleanDate = dateStr.replace(/[()]/g, "").trim();
                            html += `
                                <li class="analytics-timeline-event-card" data-event-type="${evt.type}">
                                    <div class="timeline-event-header">
                                        <div class="timeline-event-date">
                                            <i class="ri-calendar-event-line timeline-date-icon"></i>
                                            <span>${cleanDate}</span>
                                        </div>
                                        <div class="timeline-event-badge badge-event-${evt.type}">
                                            <i class="${icons[evt.type] || 'ri-time-line'}"></i>
                                            <span>${typeLabels[evt.type] || evt.type}</span>
                                        </div>
                                    </div>
                                    <div class="timeline-event-body">
                                        <div class="timeline-event-participants">
                                            ${namesStr}
                                        </div>
                                    </div>
                                </li>
                            `;
                        });

                        html += `
                                </ul>
                            </li>
                        `;
                    });
                }
                if (timelineList) {
                    timelineList.innerHTML = html;
                    
                    const quickNavSlot = document.getElementById('analytics-timeline-quick-nav');
                    let quickNav = (quickNavSlot ? quickNavSlot.querySelector('.analytics-quick-nav-bar') : null) || timelineList.parentNode.querySelector('.analytics-quick-nav-bar');
                    if (!quickNav) {
                        quickNav = document.createElement('div');
                        quickNav.className = 'analytics-quick-nav-bar';
                        quickNav.setAttribute('role', 'navigation');
                        quickNav.setAttribute('aria-label', 'Століття');
                        if (quickNavSlot) quickNavSlot.appendChild(quickNav);
                        else timelineList.parentNode.insertBefore(quickNav, timelineList);
                    }
                    const stickyPanel = document.querySelector('#analytics-timeline .analytics-timeline-sticky-panel') || document.querySelector('#analytics-timeline .timeline-controls-bar');
                    updateStickyPanelCssVar(stickyPanel, '--timeline-sticky-h');

                    const centuriesPills = Array.from(tocCenturies).sort((a, b) => sortDesc ? b - a : a - b).map(c => `
                        <button type="button" class="analytics-nav-pill js-quick-scroll-century" data-target="timeline-century-${c}">
                            <span>${getCenturyRoman(c)} ст.</span>
                        </button>
                    `).join('');
                    quickNav.innerHTML = centuriesPills;
                    if (quickNavSlot) quickNavSlot.style.display = timelineViewMode === "chart" ? "none" : "block";
                    quickNav.style.display = timelineViewMode === "chart" ? "none" : "flex";

                    quickNav.querySelectorAll('.js-quick-scroll-century').forEach(btn => {
                        btn.addEventListener('click', (e) => {
                            e.preventDefault();
                            this._isProgrammaticScroll = true;
                            if (this._scrollTimeout) clearTimeout(this._scrollTimeout);
                            this._scrollTimeout = setTimeout(() => {
                                this._isProgrammaticScroll = false;
                            }, 1400);

                            const targetId = btn.getAttribute('data-target');
                            const targetEl = document.getElementById(targetId);
                            if (targetEl) {
                                scrollToAnalyticsTarget(targetEl, stickyPanel);
                                quickNav.querySelectorAll('.js-quick-scroll-century').forEach(b => b.classList.remove('active'));
                                btn.classList.add('active');
                                scrollPillToCenter(btn);
                            }
                        });
                    });

                    if (this._timelineObserver) {
                        this._timelineObserver.disconnect();
                    }
                    this._timelineObserver = createAnalyticsSectionObserver(this, timelineList.querySelectorAll('.analytics-timeline-century-group'), quickNav, '.js-quick-scroll-century', stickyPanel);
                }
                
                // Attach events to newly generated links
// delegated to router
            };
            
            renderTimeline();
            
            const btnSort = document.getElementById("timeline-sort-btn");
            if (btnSort) {
                btnSort.innerHTML = sortDesc ? '<i class="ri-sort-desc"></i>' : '<i class="ri-sort-asc"></i>';
                if (!btnSort._hasSortListener) {
                    btnSort._hasSortListener = true;
                    btnSort.addEventListener("click", () => {
                        sortDesc = !sortDesc;
                        btnSort.innerHTML = sortDesc ? '<i class="ri-sort-desc"></i>' : '<i class="ri-sort-asc"></i>';
                        renderTimeline();
                    });
                }
            }
            
            
            const btnYear = document.getElementById("scrubber-mode-year-btn");
            const btnPeriod = document.getElementById("scrubber-mode-period-btn");
            if (btnYear && btnPeriod) {
                const updateModeStyles = () => {
                    const periodFilter = document.getElementById("timeline-chart-period-filter");
                    const maxInput = document.getElementById("timeline-chart-max-year");
                    const dashInput = document.getElementById("timeline-chart-dash");
                    
                    if (scrubberMode === "year") {
                        btnYear.style.background = 'var(--color-primary)';
                        btnYear.style.color = '#ffffff';
                        btnPeriod.style.background = 'transparent';
                        btnPeriod.style.color = 'var(--color-text-main)';
                        if (maxInput) maxInput.style.display = 'none';
                        if (dashInput) dashInput.style.display = 'none';
                        if (periodFilter) periodFilter.style.display = 'inline-flex';
                    } else {
                        btnPeriod.style.background = 'var(--color-primary)';
                        btnPeriod.style.color = '#ffffff';
                        btnYear.style.background = 'transparent';
                        btnYear.style.color = 'var(--color-text-main)';
                        if (maxInput) maxInput.style.display = 'inline-block';
                        if (dashInput) dashInput.style.display = 'inline-block';
                        if (periodFilter) periodFilter.style.display = 'inline-flex';
                    }
                    if (typeof checkInputs !== 'undefined') checkInputs();
                };
                updateModeStyles();
                
                btnYear.addEventListener("click", () => {
                    scrubberMode = "year";
                    updateModeStyles();
                    renderTimelineChart(); updateTimelineUrl();
                });
                btnPeriod.addEventListener("click", () => {
                    scrubberMode = "period";
                    if (scrubberEndYear === null || scrubberEndYear === undefined) {
                        scrubberEndYear = scrubberStartYear + 10; // Default period length 10 years
                    }
                    updateModeStyles();
                    renderTimelineChart(); updateTimelineUrl();
                });
            }

            const filterWrapper = document.getElementById("timeline-filter-wrapper");
            const filterBtn = document.getElementById("timeline-filter-btn");
            const filterMenu = document.getElementById("timeline-filter-menu");
            const filterLabel = document.getElementById("timeline-filter-label");
            const hiddenFilterInput = document.getElementById("timeline-filter-type");
            const filterIcon = document.querySelector(".timeline-filter-icon");

            if (filterBtn && filterMenu && !filterBtn._hasFilterListener) {
                filterBtn._hasFilterListener = true;
                const toggleMenu = () => {
                    const isShown = filterMenu.classList.toggle("show");
                    if (filterIcon) filterIcon.style.transform = isShown ? "rotate(180deg)" : "rotate(0deg)";
                };
                const closeMenu = () => {
                    filterMenu.classList.remove("show");
                    if (filterIcon) filterIcon.style.transform = "rotate(0deg)";
                };

                filterBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    toggleMenu();
                });

                filterMenu.querySelectorAll(".timeline-filter-item").forEach(item => {
                    item.addEventListener("click", (e) => {
                        e.stopPropagation();
                        const val = item.getAttribute("data-value");
                        const text = item.textContent.trim();
                        currentFilter = val;
                        if (hiddenFilterInput) hiddenFilterInput.value = val;
                        if (filterLabel) filterLabel.textContent = text;
                        filterMenu.querySelectorAll(".timeline-filter-item").forEach(i => i.classList.remove("active"));
                        item.classList.add("active");
                        closeMenu();
                        renderTimeline();
                    });
                });

                document.addEventListener("click", (e) => {
                    if (filterWrapper && !filterWrapper.contains(e.target)) {
                        closeMenu();
                    }
                });
            } else if (hiddenFilterInput && hiddenFilterInput.tagName === "SELECT") {
                let isOpen = false;
                const closeSelect = () => {
                    isOpen = false;
                    if (filterIcon) filterIcon.style.transform = "rotate(0deg)";
                };
                hiddenFilterInput.addEventListener("mousedown", () => {
                    isOpen = !isOpen;
                    if (filterIcon) filterIcon.style.transform = isOpen ? "rotate(180deg)" : "rotate(0deg)";
                });
                hiddenFilterInput.addEventListener("blur", closeSelect);
                hiddenFilterInput.addEventListener("change", (e) => {
                    currentFilter = e.target.value;
                    closeSelect();
                    renderTimeline();
                });
            }
        }



        // Coats of arms
        const containerCoats = document.getElementById("analytics-coats");
        if (containerCoats && this.engine.db.coats) {
            const coatsMap = {};
            if (this.engine.db.names) {
                this.engine.db.names.forEach(n => {
                    const bCoat = n[COLUMNS.names?.bCoat || "b_coat_of_arms"];
                    const mCoat = n[COLUMNS.names?.mCoat || "m_coat_of_arms"];
                    const s = n[COLUMNS.names?.bSurname || "b_surname"] || "";
                    if (s && String(s).trim() !== "") {
                        let g = "u";
                        const pid = n[COLUMNS.names?.personId || "person_id"];
                        if (visibleIds && !visibleIds.has(String(pid))) return;
                        if (pid) {
                            const person = this.engine.getPerson(pid);
                            if (person) g = person.gender;
                        }
                        const cleanS = normalizeSurname(String(s));
                        if (bCoat && String(bCoat).trim() !== "") {
                            if (!coatsMap[String(bCoat).trim()]) coatsMap[String(bCoat).trim()] = new Set();
                            coatsMap[String(bCoat).trim()].add(cleanS);
                        }
                        if (mCoat && String(mCoat).trim() !== "") {
                            if (!coatsMap[String(mCoat).trim()]) coatsMap[String(mCoat).trim()] = new Set();
                            coatsMap[String(mCoat).trim()].add(cleanS);
                        }
                    }
                });
            }
            const coatsData = [];
            this.engine.db.coats.forEach(c => {
                const name = c[COLUMNS.coats?.name || "coat_of_arms"];
                const url = c[COLUMNS.coats?.url || "coat_of_arms_url"];
                if (name && url) {
                    coatsData.push({name, url});
                }
            });
            containerCoats.innerHTML = coatsData.map(c => {
                const surnamesList = coatsMap[c.name] ? Array.from(coatsMap[c.name]) : [];
                const surnamesHtml = surnamesList.length > 0 ? `<span class="analytics-coat-surnames">${surnamesList.join(", ")}</span>` : "";
                const coatUrl = resolveCoatUrl(c.name, {coats: this.engine.db.coats});
                const captionText = surnamesList.length > 0 
                    ? `Герб «${c.name}» (${surnamesList.join(', ')})`
                    : `Герб «${c.name}»`;
                return `
                <li class="analytics-coat-item js-gallery-item clickable-coat" data-src="${escapeHtml(coatUrl)}" data-gallery="analytics-coats" data-caption="${escapeHtml(captionText)}" role="button" tabindex="0" title="Натисніть для перегляду в галереї">
                    <img class="analytics-coat-img" src="${coatUrl}" alt="${escapeHtml(c.name)}">
                    <span class="analytics-coat-name">${escapeHtml(c.name)}</span>
                    ${surnamesHtml}
                </li>
            `}).join("");

            containerCoats.querySelectorAll('.analytics-coat-item').forEach(item => {
                item.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        item.click();
                    }
                });
            });
        }

	}
}
