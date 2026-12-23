// ./scripts/services/authManager.js

/**
 * Керування автентифікацією користувача, сесіями та правами доступу
 */
export class AuthManager {
	constructor() {
		this.user = null;
		this.isAuthenticated = false;
		this.listeners = [];
		this._storageKeyToken = "auth_token";
		this._storageKeyUser = "geneo_user";
	}

	/**
	 * Ініціалізація та перевірка поточної сесії
	 */
	async init() {
		// 1. Спочатку читаємо кешований профіль для миттєвого рендерингу інтерфейсу
		try {
			const cached = localStorage.getItem(this._storageKeyUser);
			if (cached) {
				this.user = JSON.parse(cached);
				this.isAuthenticated = true;
			}
		} catch (e) {
			console.warn("Помилка читання кешу користувача:", e);
		}

		// 2. Валідація сесії на сервері
		let token = "";
		try {
			token = localStorage.getItem(this._storageKeyToken) || "";
		} catch (e) {}

		try {
			const headers = {};
			if (token) headers["Authorization"] = `Bearer ${token}`;

			const res = await fetch("/api/auth-me", { cache: "no-store", headers });
			if (res.ok) {
				const data = await res.json();
				if (data.authenticated && data.user) {
					this.user = data.user;
					this.isAuthenticated = true;
					try {
						localStorage.setItem(this._storageKeyUser, JSON.stringify(this.user));
					} catch (e) {}
					this._notifyListeners();
					return this.user;
				} else {
					// Сервер підтвердив відсутність активної сесії — скидаємо застарілий локальний кеш
					this.user = null;
					this.isAuthenticated = false;
					try {
						localStorage.removeItem(this._storageKeyToken);
						localStorage.removeItem(this._storageKeyUser);
					} catch (e) {}
					this._notifyListeners();
					return null;
				}
			}
		} catch (e) {
			console.warn("⚠️ Сервер недоступний або режим офлайн. Працюємо з локальним профілем.", e);
		}

		// 3. Fallback: якщо не авторизовано
		if (!this.user) {
			this.user = null;
			this.isAuthenticated = false;
		}

		this._notifyListeners();
		return this.user;
	}

	/**
	 * Вхід з email та паролем
	 */
	async login(email, password) {
		const res = await fetch("/api/auth-login", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email, password }),
		});
		const data = await res.json();
		if (!res.ok || !data.success) {
			throw new Error(data.error || "Помилка входу");
		}

		if (data.token) localStorage.setItem(this._storageKeyToken, data.token);
		if (data.user) {
			this.user = data.user;
			this.isAuthenticated = true;
			localStorage.setItem(this._storageKeyUser, JSON.stringify(this.user));
		}
		this._notifyListeners();
		return this.user;
	}

	/**
	 * Реєстрація нового користувача
	 */
	async register(email, password, displayName) {
		const res = await fetch("/api/auth-register", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email, password, displayName }),
		});
		const data = await res.json();
		if (!res.ok || !data.success) {
			throw new Error(data.error || "Помилка реєстрації");
		}

		if (data.token) localStorage.setItem(this._storageKeyToken, data.token);
		if (data.user) {
			this.user = data.user;
			this.isAuthenticated = true;
			localStorage.setItem(this._storageKeyUser, JSON.stringify(this.user));
		}
		this._notifyListeners();
		return this.user;
	}

	/**
	 * Вихід із системи
	 */
	async logout() {
		try {
			await fetch("/api/auth-logout", { method: "POST" });
		} catch (e) {}

		// Повне очищення всіх сховищ за специфікацією
		try {
			localStorage.clear();
			sessionStorage.clear();
		} catch (e) {}

		if (typeof localforage !== "undefined") {
			try {
				await localforage.clear();
			} catch (e) {}
		}

		if (typeof window !== "undefined" && window.indexedDB && window.indexedDB.databases) {
			try {
				const dbs = await window.indexedDB.databases();
				for (const db of dbs) {
					if (db.name) window.indexedDB.deleteDatabase(db.name);
				}
			} catch (e) {}
		}

		this.user = null;
		this.isAuthenticated = false;

		window.location.href = "/login";
	}

	/**
	 * Видалення особистого кабінету користувача
	 */
	async deleteAccount() {
		try {
			const token = localStorage.getItem(this._storageKeyToken);
			const headers = {};
			if (token) headers["Authorization"] = `Bearer ${token}`;
			await fetch("/api/user/delete-account", { method: "POST", headers });
		} catch (e) {
			console.warn("Помилка запиту видалення кабінету:", e);
		}

		// Повне очищення всіх сховищ
		try {
			localStorage.clear();
			sessionStorage.clear();
		} catch (e) {}

		if (typeof localforage !== "undefined") {
			try {
				await localforage.clear();
			} catch (e) {}
		}

		if (typeof window !== "undefined" && window.indexedDB && window.indexedDB.databases) {
			try {
				const dbs = await window.indexedDB.databases();
				for (const db of dbs) {
					if (db.name) window.indexedDB.deleteDatabase(db.name);
				}
			} catch (e) {}
		}

		this.user = null;
		this.isAuthenticated = false;

		window.location.href = "/login";
	}

	/**
	 * Отримати дані користувача
	 */
	getUser() {
		return this.user;
	}

	/**
	 * Оновити профіль поточного користувача (ім'я, аватар)
	 */
	async updateProfile({ displayName, avatar }) {
		if (!this.user) {
			this.user = {};
		}
		if (displayName !== undefined && displayName !== null) {
			this.user.displayName = displayName.trim();
		}
		if (avatar !== undefined) {
			this.user.avatar = avatar;
		}

		localStorage.setItem(this._storageKeyUser, JSON.stringify(this.user));
		this._notifyListeners();

		// Відправляємо на сервер, якщо є сесія
		try {
			const token = localStorage.getItem(this._storageKeyToken);
			const headers = { "Content-Type": "application/json" };
			if (token) headers["Authorization"] = `Bearer ${token}`;

			const res = await fetch("/api/user/profile", {
				method: "POST",
				headers,
				body: JSON.stringify({ displayName, avatar }),
			});
			if (res.ok) {
				const data = await res.json();
				if (data.user) {
					this.user = { ...this.user, ...data.user };
					localStorage.setItem(this._storageKeyUser, JSON.stringify(this.user));
					this._notifyListeners();
				}
			}
		} catch (e) {
			console.warn("⚠️ Не вдалося синхронізувати профіль із сервером (збережено локально):", e);
		}

		return this.user;
	}

	/**
	 * Чи є користувач адміністратором системи
	 */
	isAdmin() {
		return !!(this.user?.isMainAdmin || this.user?.role === "admin");
	}

	/**
	 * Отримати ініціали для аватарки
	 */
	getUserInitials() {
		if (!this.user || !this.user.displayName) return "Г";
		const parts = this.user.displayName.trim().split(/\s+/);
		if (parts.length >= 2) {
			return (parts[0][0] + parts[1][0]).toUpperCase();
		}
		return this.user.displayName.slice(0, 2).toUpperCase();
	}

	/**
	 * Підписка на оновлення стану авторизації
	 */
	onAuthChange(fn) {
		if (typeof fn === "function") this.listeners.push(fn);
	}

	_notifyListeners() {
		for (const fn of this.listeners) {
			try {
				fn(this.user, this.isAuthenticated);
			} catch (e) {
				console.error("Auth listener error:", e);
			}
		}
	}
}
