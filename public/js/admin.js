const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const I18N = window.PentaI18n || {
  t: (key) => key,
  getLang: () => 'en',
};

function adminApp() {
  return {
    lang: I18N.getLang(),
    page: 'login',
    setupRequired: false,
    currentUser: null,
    auth: { username: '', password: '', code: '', step: 'password' },
    loggingIn: false,
    loginError: '',
    tab: 'pentas',
    pentas: [],
    privateIds: [],
    loading: false,
    search: '',
    sortField: 'id',
    sortDir: 'desc',
    blobUrls: {},
    modalOpen: false,
    editingId: null,
    saving: false,
    form: { heroId: '', champion: '', name: '', title: '', map: '', date: '', imageUrl: '', public: true },
    file: null,
    uploading: false,
    uploaded: false,
    uploadError: '',
    turnstile: { configured: false, enabled: false, siteKey: '', secretKey: '', hasSecret: false, clearSecret: false },
    apiSettings: { configured: false, enabled: false, keyPrefix: '', hasKey: false, bypassTurnstile: true, newKey: '' },
    s3: {
      configured: false,
      enabled: false,
      endpoint: '',
      region: 'auto',
      bucket: '',
      accessKeyId: '',
      secretAccessKey: '',
      publicBaseUrl: '',
      prefix: 'images/',
      forcePathStyle: true,
      hasSecret: false,
      clearSecret: false,
    },
    passwords: { current: '', next: '' },
    account: { totpEnabled: false, passkeyCount: 0 },
    totpSetup: null,
    totpDisablePassword: '',
    recoveryCodes: [],
    accountBusy: false,
    accountError: '',
    passkeySupported: false,
    passkeys: [],
    passkeyError: '',
    users: [],
    newUser: { username: '', password: '' },
    userBusy: false,
    userError: '',
    toast: { show: false, message: '', type: 'ok' },
    _toastTimer: null,
    dialog: { open: false, type: 'confirm', title: '', message: '', label: '', value: '', placeholder: '', inputType: 'text', confirmLabel: 'Confirm', danger: false },
    _dialogResolve: null,

    t(key, params) {
      return I18N.t(key, params, this.lang);
    },

    translateError(message) {
      const raw = String(message || '').trim();
      const map = {
        'invalid credentials': 'errors.invalidCredentials',
        'current password is wrong': 'errors.currentPasswordWrong',
        'username already exists': 'errors.usernameExists',
        'password must be 8-128 characters': 'errors.passwordLength',
        'new password must be 8-128 characters': 'errors.newPasswordLength',
        'username must be 3-32 chars: a-z, 0-9, ., _, -': 'errors.usernameFormat',
        'invalid code': 'errors.invalidCode',
        'too many attempts': 'errors.tooManyAttempts',
        '2fa challenge expired': 'errors.challengeExpired',
        'cannot delete current user': 'errors.cannotDeleteCurrent',
        'cannot delete last user': 'errors.cannotDeleteLast',
        'not found': 'errors.notFound',
        'api key required': 'errors.apiKeyRequired',
        'turnstile required': 'errors.turnstileRequired',
        'session expired': 'errors.sessionExpired',
        '2fa already enabled': 'errors.2faAlreadyEnabled',
        'start 2fa setup first': 'errors.start2faFirst',
        's3 endpoint, bucket, accesskeyid and secretaccesskey are required': 'errors.s3Required',
        'invalid s3 endpoint': 'errors.invalidS3Endpoint',
        'passkeys are not supported in this browser': 'errors.passkeyUnsupported',
        'passkey login failed': 'errors.passkeyLoginFailed',
        'passkey registration failed': 'errors.passkeyRegistrationFailed',
        'setup failed': 'errors.setupFailed',
        'login failed': 'errors.loginFailed',
        'verification failed': 'errors.verificationFailed',
        'already initialized': 'errors.alreadyInitialized',
        'unauthorized': 'errors.unauthorized',
        'forbidden origin': 'errors.forbiddenOrigin',
        'champion and imageurl required': 'errors.championRequired',
        'no pentas': 'errors.noPentas',
        'champion not found': 'errors.championNotFound',
        'failed to fetch': 'errors.network',
        'networkerror when attempting to fetch resource.': 'errors.network',
      };
      const key = map[raw.toLowerCase()];
      if (key) return this.t(key);
      const httpMatch = raw.match(/^HTTP (\d+)$/);
      if (httpMatch) return this.t('errors.http', { status: httpMatch[1] });
      return raw || this.t('errors.unknown');
    },

    async init() {
      this.lang = I18N.getLang();
      window.addEventListener('penta:langchange', (event) => {
        this.lang = event.detail.lang;
      });
      this.passkeySupported = await this.checkPasskeySupport();
      await this.checkStatus();
    },

    async checkPasskeySupport() {
      try {
        const mod = await import('/js/vendor/simplewebauthn.esm.min.js');
        return mod.browserSupportsWebAuthn();
      } catch {
        return false;
      }
    },

    async checkStatus() {
      try {
        const res = await fetch('/api/auth/status', { credentials: 'same-origin' });
        const data = await res.json().catch(() => ({}));
        this.setupRequired = !!data.setupRequired;
        if (data.authenticated && data.user) {
          this.currentUser = data.user;
          this.showAdmin();
        } else {
          this.page = 'login';
        }
      } catch {
        this.page = 'login';
      }
    },

    async api(path, options = {}) {
      const headers = { ...(options.headers || {}) };
      let body = options.body;
      if (body && typeof body !== 'string') {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(body);
      }
      const res = await fetch(path, { ...options, headers, body, credentials: 'same-origin' });
      if (res.status === 401 && !path.startsWith('/api/auth/')) {
        this.logout();
        throw new Error(this.t('errors.sessionExpired'));
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const raw = typeof data.error === 'string' ? data.error : `HTTP ${res.status}`;
        throw new Error(this.translateError(raw));
      }
      return data;
    },

    async login() {
      if (this.loggingIn) return;
      this.loggingIn = true;
      this.loginError = '';
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ username: this.auth.username.trim(), password: this.auth.password }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            data.error === 'invalid credentials'
              ? this.t('admin.loginErrorWrong')
              : this.translateError(data.error || 'login failed')
          );
        }
        if (data.requires2fa) {
          this.auth.step = '2fa';
          this.auth.code = '';
          this.auth.password = '';
          return;
        }
        this.currentUser = data.user;
        this.auth.password = '';
        this.showAdmin();
      } catch (e) {
        this.loginError = e.message;
      } finally {
        this.loggingIn = false;
      }
    },

    async verify2fa() {
      if (this.loggingIn) return;
      this.loggingIn = true;
      this.loginError = '';
      try {
        const res = await fetch('/api/auth/2fa/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ code: this.auth.code.trim() }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (data.error === '2fa challenge expired' || data.error === 'too many attempts') {
            this.auth.step = 'password';
          }
          throw new Error(
            data.error === 'invalid code'
              ? this.t('admin.invalidCode')
              : this.translateError(data.error || 'verification failed')
          );
        }
        this.currentUser = data.user;
        this.auth.code = '';
        this.auth.step = 'password';
        this.showAdmin();
      } catch (e) {
        this.loginError = e.message;
      } finally {
        this.loggingIn = false;
      }
    },

    async loginWithPasskey() {
      if (this.loggingIn) return;
      this.loggingIn = true;
      this.loginError = '';
      try {
        const mod = await import('/js/vendor/simplewebauthn.esm.min.js');
        if (!mod.browserSupportsWebAuthn()) throw new Error(this.t('admin.passkeyUnsupported'));
        const optionsRes = await fetch('/api/auth/passkey/options', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ username: this.auth.username.trim() }),
        });
        const options = await optionsRes.json().catch(() => ({}));
        if (!optionsRes.ok) throw new Error(this.translateError(options.error || 'passkey login failed'));
        const { challengeId, ...optionsJSON } = options;
        const assertion = await mod.startAuthentication({ optionsJSON });
        const verifyRes = await fetch('/api/auth/passkey/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ challengeId, response: assertion }),
        });
        const data = await verifyRes.json().catch(() => ({}));
        if (!verifyRes.ok) throw new Error(this.translateError(data.error || 'passkey login failed'));
        this.currentUser = data.user;
        this.auth.password = '';
        this.showAdmin();
      } catch (e) {
        this.loginError = e.message || this.t('admin.passkeyLoginFailed');
      } finally {
        this.loggingIn = false;
      }
    },

    async setupAccount() {
      if (this.loggingIn) return;
      this.loggingIn = true;
      this.loginError = '';
      try {
        const res = await fetch('/api/auth/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ username: this.auth.username.trim(), password: this.auth.password }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(this.translateError(data.error || 'setup failed'));
        this.currentUser = data.user;
        this.setupRequired = false;
        this.auth.password = '';
        this.showAdmin();
      } catch (e) {
        this.loginError = e.message;
      } finally {
        this.loggingIn = false;
      }
    },

    async logout() {
      try {
        await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
      } catch {
        // ignore network errors while logging out
      }
      for (const url of Object.values(this.blobUrls)) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
      this.currentUser = null;
      this.page = 'login';
      this.pentas = [];
      this.privateIds = [];
      this.blobUrls = {};
      this.modalOpen = false;
      this.tab = 'pentas';
      this.auth.step = 'password';
      this.auth.password = '';
      this.auth.code = '';
      this.loginError = '';
      this.totpSetup = null;
      this.recoveryCodes = [];
      this.passkeys = [];
      this.users = [];
      this.turnstile.secretKey = '';
      this.turnstile.clearSecret = false;
      this.apiSettings.newKey = '';
      this.s3.secretAccessKey = '';
      this.s3.clearSecret = false;
      await this.checkStatus();
    },

    showAdmin() {
      this.page = 'admin';
      this.loadPentas();
    },

    async loadPentas() {
      this.loading = true;
      try {
        const [pentas, visibility] = await Promise.all([
          this.api('/api/admin/pentas'),
          this.api('/api/admin/visibility'),
        ]);
        this.pentas = pentas;
        this.privateIds = visibility.privateIds || [];
        await this.hydrateThumbs();
      } catch (e) {
        this.notify(e.message, 'error');
      } finally {
        this.loading = false;
      }
    },

    async hydrateThumbs() {
      const urls = [...new Set(this.pentas.map((p) => p.imageUrl).filter((u) => PM.isBlobImage(u)))];
      await Promise.all(urls.map((url) => this.fetchBlobUrl(url).catch(() => null)));
    },

    async fetchBlobUrl(url) {
      if (this.blobUrls[url]) return this.blobUrls[url];
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const objectUrl = URL.createObjectURL(await res.blob());
      this.blobUrls = { ...this.blobUrls, [url]: objectUrl };
      return objectUrl;
    },

    isPublic(p) {
      return !this.privateIds.includes(p.id);
    },

    get publicCount() {
      return this.pentas.filter((p) => this.isPublic(p)).length;
    },

    get filteredPentas() {
      const q = this.search.trim().toLowerCase();
      let list = this.pentas;
      if (q) {
        list = list.filter((p) =>
          [p.id, p.name, p.title, p.champion, p.map, p.date].some((v) => String(v || '').toLowerCase().includes(q))
        );
      }
      const field = this.sortField;
      const dir = this.sortDir === 'asc' ? 1 : -1;
      return [...list].sort((a, b) => {
        if (field === 'date') return dir * (new Date(a.date) - new Date(b.date));
        if (field === 'id') return dir * (a.id - b.id);
        return dir * String(a[field] || '').localeCompare(String(b[field] || ''));
      });
    },

    sortBy(field) {
      if (field === this.sortField) this.sortDir = this.sortDir === 'asc' ? 'desc' : 'asc';
      else {
        this.sortField = field;
        this.sortDir = 'asc';
      }
    },

    sortArrow(field) {
      if (field !== this.sortField) return '';
      return this.sortDir === 'asc' ? '▲' : '▼';
    },

    tableThumb(p) {
      if (PM.isBlobImage(p.imageUrl)) return this.blobUrls[p.imageUrl] || PLACEHOLDER;
      return PM.thumbUrl(p.imageUrl, 240);
    },

    get formPreview() {
      if (!this.form.imageUrl) return '';
      if (PM.isBlobImage(this.form.imageUrl)) return this.blobUrls[this.form.imageUrl] || PLACEHOLDER;
      return PM.thumbUrl(this.form.imageUrl, 480);
    },

    async ensurePreview() {
      if (PM.isBlobImage(this.form.imageUrl)) {
        try {
          await this.fetchBlobUrl(this.form.imageUrl);
        } catch {
          // preview stays as placeholder
        }
      }
    },

    openModal(p) {
      this.editingId = p ? p.id : null;
      this.uploadError = '';
      this.uploaded = false;
      this.file = null;
      this.form = p
        ? {
            heroId: p.heroId || '',
            champion: p.champion || '',
            name: p.name || '',
            title: p.title || '',
            map: p.map || '',
            date: (p.date || '').slice(0, 16),
            imageUrl: p.imageUrl || '',
            public: this.isPublic(p),
          }
        : {
            heroId: '',
            champion: '',
            name: '',
            title: '',
            map: '',
            date: this.localNow(),
            imageUrl: '',
            public: true,
          };
      this.modalOpen = true;
      this.ensurePreview();
    },

    closeModal() {
      this.modalOpen = false;
      this.editingId = null;
      this.file = null;
      this.uploading = false;
      this.uploaded = false;
      this.uploadError = '';
    },

    localNow() {
      const d = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    },

    async autoFillChampion() {
      const heroId = String(this.form.heroId || '').trim();
      if (!heroId) return;
      try {
        const res = await fetch(`/api/lol/champion/${encodeURIComponent(heroId)}`);
        if (!res.ok) return;
        const data = await res.json();
        if (data.id) this.form.champion = data.id;
        if (data.nameZh) this.form.name = data.nameZh;
        if (data.titleZh) this.form.title = data.titleZh;
      } catch {
        // ignore lookup failures
      }
    },

    onFileChange(event) {
      this.file = event.target.files[0] || null;
      this.uploaded = false;
      this.uploadError = '';
      if (this.file) this.uploadFile();
    },

    async uploadFile() {
      if (!this.file || this.uploading) return;
      this.uploading = true;
      this.uploadError = '';
      try {
        const file = this.file;
        const contentType = file.type || 'image/jpeg';
        const dateStr = this.form.date
          ? this.form.date.replace(/[-:T]/g, '').slice(0, 8)
          : new Date().toISOString().slice(0, 10).replace(/-/g, '');
        const champion = String(this.form.champion || 'unknown').replace(/[^a-zA-Z0-9]/g, '') || 'unknown';
        const params = new URLSearchParams({ key: `${dateStr}-${champion}`, 'content-type': contentType });
        const tokenData = await this.api(`/api/admin/upload-token?${params}`);
        const put = await fetch(tokenData.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': contentType },
          body: file,
        });
        if (!put.ok) throw new Error(this.t('admin.uploadFailed', { status: put.status }));
        this.form.imageUrl = tokenData.url;
        this.uploaded = true;
        await this.ensurePreview();
        this.notify(this.t('admin.imageUploaded'));
      } catch (e) {
        this.uploadError = this.translateError(e.message);
      } finally {
        this.uploading = false;
      }
    },

    async savePenta() {
      if (this.saving) return;
      if (!this.form.champion || !this.form.imageUrl) {
        this.notify(this.t('admin.required'), 'error');
        return;
      }
      this.saving = true;
      try {
        const val = this.form.date;
        let date;
        if (!val) {
          date = new Date().toISOString();
        } else {
          const d = new Date(val);
          date = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString();
        }
        const data = {
          heroId: this.form.heroId,
          champion: this.form.champion,
          name: this.form.name || this.form.champion,
          title: this.form.title,
          map: this.form.map || '',
          date,
          imageUrl: this.form.imageUrl,
          public: this.form.public,
        };
        const isEdit = !!this.editingId;
        const url = isEdit ? `/api/admin/pentas/${this.editingId}` : '/api/admin/pentas';
        await this.api(url, { method: isEdit ? 'PUT' : 'POST', body: data });
        this.closeModal();
        await this.loadPentas();
        this.notify(this.t(isEdit ? 'admin.updated' : 'admin.created'));
      } catch (e) {
        this.notify(e.message, 'error');
      } finally {
        this.saving = false;
      }
    },

    async togglePublic(p) {
      try {
        const next = !this.isPublic(p);
        await this.api(`/api/admin/pentas/${p.id}`, { method: 'PUT', body: { public: next } });
        this.privateIds = next
          ? this.privateIds.filter((id) => id !== p.id)
          : [...this.privateIds, p.id];
        this.notify(this.t(next ? 'admin.nowPublic' : 'admin.nowPrivate', { id: p.id }));
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async deletePenta(p) {
      const confirmed = await this.openConfirm({
        title: this.t('admin.deletePentaTitle'),
        message: this.t('admin.deletePentaMessage', { id: p.id, name: p.name }),
        confirmLabel: this.t('admin.delete'),
      });
      if (!confirmed) return;
      try {
        await this.api(`/api/admin/pentas/${p.id}`, { method: 'DELETE' });
        this.pentas = this.pentas.filter((x) => x.id !== p.id);
        this.privateIds = this.privateIds.filter((id) => id !== p.id);
        this.notify(this.t('admin.deleted', { id: p.id }));
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async loadSettings() {
      try {
        const [turnstileData, apiData, s3Data] = await Promise.all([
          this.api('/api/admin/config/turnstile'),
          this.api('/api/admin/config/api'),
          this.api('/api/admin/config/s3'),
        ]);
        this.turnstile = {
          configured: !!turnstileData.configured,
          enabled: !!turnstileData.config?.enabled,
          siteKey: turnstileData.config?.siteKey || '',
          secretKey: '',
          hasSecret: !!turnstileData.config?.hasSecret,
          clearSecret: false,
        };
        this.apiSettings = {
          configured: !!apiData.configured,
          enabled: !!apiData.config?.enabled,
          keyPrefix: apiData.config?.keyPrefix || '',
          hasKey: !!apiData.config?.hasKey,
          bypassTurnstile: apiData.config?.bypassTurnstile !== false,
          newKey: this.apiSettings.newKey || '',
        };
        this.s3 = {
          configured: !!s3Data.configured,
          enabled: !!s3Data.config?.enabled,
          endpoint: s3Data.config?.endpoint || '',
          region: s3Data.config?.region || 'auto',
          bucket: s3Data.config?.bucket || '',
          accessKeyId: s3Data.config?.accessKeyId || '',
          secretAccessKey: '',
          publicBaseUrl: s3Data.config?.publicBaseUrl || '',
          prefix: s3Data.config?.prefix ?? 'images/',
          forcePathStyle: s3Data.config?.forcePathStyle !== false,
          hasSecret: !!s3Data.config?.hasSecret,
          clearSecret: false,
        };
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async saveTurnstile() {
      try {
        await this.api('/api/admin/config/turnstile', {
          method: 'PUT',
          body: {
            enabled: this.turnstile.enabled,
            siteKey: this.turnstile.siteKey.trim(),
            secretKey: this.turnstile.secretKey.trim(),
            clearSecret: this.turnstile.clearSecret,
          },
        });
        this.notify(this.t('admin.turnstileSaved'));
        await this.loadSettings();
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async saveApiSettings() {
      try {
        const data = await this.api('/api/admin/config/api', {
          method: 'PUT',
          body: { enabled: this.apiSettings.enabled, bypassTurnstile: this.apiSettings.bypassTurnstile },
        });
        const cfg = data.config || {};
        this.apiSettings = {
          ...this.apiSettings,
          configured: !!(cfg.hasKey || cfg.enabled),
          enabled: !!cfg.enabled,
          keyPrefix: cfg.keyPrefix || '',
          hasKey: !!cfg.hasKey,
          bypassTurnstile: cfg.bypassTurnstile !== false,
          newKey: data.apiKey || this.apiSettings.newKey || '',
        };
        this.notify(this.t(data.apiKey ? 'admin.apiKeyGenerated' : 'admin.apiSaved'));
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async rotateApiKey() {
      if (this.apiSettings.hasKey) {
        const confirmed = await this.openConfirm({
          title: this.t('admin.rotateApiKeyTitle'),
          message: this.t('admin.rotateApiKeyMessage'),
          confirmLabel: this.t('admin.rotate'),
        });
        if (!confirmed) return;
      }
      try {
        const data = await this.api('/api/admin/config/api/rotate', { method: 'POST' });
        const cfg = data.config || {};
        this.apiSettings = {
          ...this.apiSettings,
          configured: true,
          enabled: !!cfg.enabled,
          keyPrefix: cfg.keyPrefix || '',
          hasKey: !!cfg.hasKey,
          bypassTurnstile: cfg.bypassTurnstile !== false,
          newKey: data.apiKey || '',
        };
        this.notify(this.t('admin.apiKeyRotated'));
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async copyApiKey() {
      try {
        await navigator.clipboard.writeText(this.apiSettings.newKey);
        this.notify(this.t('admin.apiKeyCopied'));
      } catch {
        this.notify(this.t('admin.copyFailed'), 'error');
      }
    },

    async saveS3() {
      try {
        const data = await this.api('/api/admin/config/s3', {
          method: 'PUT',
          body: {
            enabled: this.s3.enabled,
            endpoint: this.s3.endpoint.trim(),
            region: this.s3.region.trim(),
            bucket: this.s3.bucket.trim(),
            accessKeyId: this.s3.accessKeyId.trim(),
            secretAccessKey: this.s3.secretAccessKey.trim(),
            clearSecret: this.s3.clearSecret,
            publicBaseUrl: this.s3.publicBaseUrl.trim(),
            prefix: this.s3.prefix.trim(),
            forcePathStyle: this.s3.forcePathStyle,
          },
        });
        const cfg = data.config || {};
        this.s3 = {
          configured: !!(cfg.endpoint || cfg.bucket || cfg.accessKeyId || cfg.hasSecret),
          enabled: !!cfg.enabled,
          endpoint: cfg.endpoint || '',
          region: cfg.region || 'auto',
          bucket: cfg.bucket || '',
          accessKeyId: cfg.accessKeyId || '',
          secretAccessKey: '',
          publicBaseUrl: cfg.publicBaseUrl || '',
          prefix: cfg.prefix ?? 'images/',
          forcePathStyle: cfg.forcePathStyle !== false,
          hasSecret: !!cfg.hasSecret,
          clearSecret: false,
        };
        this.notify(this.t('admin.s3Saved'));
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async loadAccount() {
      this.accountError = '';
      this.passkeyError = '';
      try {
        const data = await this.api('/api/admin/me');
        this.currentUser = data.user;
        this.account = { totpEnabled: !!data.totpEnabled, passkeyCount: data.passkeyCount || 0 };
        await this.loadPasskeys();
      } catch (e) {
        this.accountError = e.message;
      }
    },

    async loadPasskeys() {
      try {
        this.passkeys = await this.api('/api/admin/account/passkeys');
        this.account.passkeyCount = this.passkeys.length;
      } catch (e) {
        this.passkeyError = e.message;
      }
    },

    async startTotpSetup() {
      this.accountError = '';
      this.accountBusy = true;
      try {
        const data = await this.api('/api/admin/account/2fa/setup', { method: 'POST' });
        this.totpSetup = { ...data, code: '' };
        this.recoveryCodes = [];
      } catch (e) {
        this.accountError = e.message;
      } finally {
        this.accountBusy = false;
      }
    },

    async enableTotp() {
      if (!this.totpSetup?.code) {
        this.accountError = this.t('admin.enterCode');
        return;
      }
      this.accountError = '';
      this.accountBusy = true;
      try {
        const data = await this.api('/api/admin/account/2fa/enable', {
          method: 'POST',
          body: { code: this.totpSetup.code.trim() },
        });
        this.recoveryCodes = data.recoveryCodes || [];
        this.totpSetup = null;
        this.account.totpEnabled = true;
        this.notify(this.t('admin.2faEnabledToast'));
      } catch (e) {
        this.accountError = e.message;
      } finally {
        this.accountBusy = false;
      }
    },

    async disableTotp() {
      if (!this.totpDisablePassword) {
        this.accountError = this.t('admin.enterCurrentPassword');
        return;
      }
      this.accountError = '';
      this.accountBusy = true;
      try {
        await this.api('/api/admin/account/2fa/disable', {
          method: 'POST',
          body: { password: this.totpDisablePassword },
        });
        this.totpDisablePassword = '';
        this.account.totpEnabled = false;
        this.recoveryCodes = [];
        this.notify(this.t('admin.2faDisabledToast'));
      } catch (e) {
        this.accountError = e.message;
      } finally {
        this.accountBusy = false;
      }
    },

    async copyRecoveryCodes() {
      try {
        await navigator.clipboard.writeText(this.recoveryCodes.join('\n'));
        this.notify(this.t('admin.recoveryCopied'));
      } catch {
        this.notify(this.t('admin.copyFailed'), 'error');
      }
    },

    async addPasskey() {
      this.passkeyError = '';
      this.accountBusy = true;
      try {
        const mod = await import('/js/vendor/simplewebauthn.esm.min.js');
        if (!mod.browserSupportsWebAuthn()) throw new Error(this.t('admin.passkeyUnsupported'));
        const options = await this.api('/api/admin/account/passkeys/options', { method: 'POST' });
        const { challengeId, ...optionsJSON } = options;
        const name = await this.openPrompt({
          title: this.t('admin.passkeyAddTitle'),
          message: this.t('admin.passkeyAddMessage'),
          label: this.t('admin.passkeyName'),
          value: this.t('admin.passkeyNameDefault'),
          placeholder: this.t('admin.passkeyNameDefault'),
          confirmLabel: this.t('admin.continue'),
        });
        if (name === null) return;
        const registration = await mod.startRegistration({ optionsJSON });
        await this.api('/api/admin/account/passkeys/verify', {
          method: 'POST',
          body: { challengeId, response: registration, name: name.trim() || 'Passkey' },
        });
        this.notify(this.t('admin.passkeyAdded'));
        await this.loadPasskeys();
      } catch (e) {
        this.passkeyError = e.message || this.t('admin.passkeyRegistrationFailed');
      } finally {
        this.accountBusy = false;
      }
    },

    async deletePasskey(p) {
      const confirmed = await this.openConfirm({
        title: this.t('admin.deletePasskeyTitle'),
        message: this.t('admin.deletePasskeyMessage', { name: p.name }),
        confirmLabel: this.t('admin.delete'),
      });
      if (!confirmed) return;
      this.passkeyError = '';
      try {
        await this.api(`/api/admin/account/passkeys/${p.id}`, { method: 'DELETE' });
        this.passkeys = this.passkeys.filter((x) => x.id !== p.id);
        this.account.passkeyCount = this.passkeys.length;
        this.notify(this.t('admin.passkeyDeleted'));
      } catch (e) {
        this.passkeyError = e.message;
      }
    },

    async loadUsers() {
      this.userError = '';
      try {
        this.users = await this.api('/api/admin/users');
      } catch (e) {
        this.userError = e.message;
      }
    },

    async createUser() {
      if (this.userBusy) return;
      this.userError = '';
      this.userBusy = true;
      try {
        await this.api('/api/admin/users', {
          method: 'POST',
          body: { username: this.newUser.username.trim(), password: this.newUser.password },
        });
        this.newUser = { username: '', password: '' };
        await this.loadUsers();
        this.notify(this.t('admin.userAdded'));
      } catch (e) {
        this.userError = e.message;
      } finally {
        this.userBusy = false;
      }
    },

    async resetUserPassword(u) {
      const password = await this.openPrompt({
        title: this.t('admin.resetPasswordTitle'),
        message: this.t('admin.resetPasswordMessage', { username: u.username }),
        label: this.t('admin.newPassword'),
        inputType: 'password',
        confirmLabel: this.t('admin.resetPassword'),
      });
      if (!password) return;
      this.userError = '';
      try {
        await this.api(`/api/admin/users/${u.id}/password`, {
          method: 'PUT',
          body: { newPassword: password },
        });
        this.notify(this.t('admin.passwordReset', { username: u.username }));
      } catch (e) {
        this.userError = e.message;
      }
    },

    async deleteUser(u) {
      const confirmed = await this.openConfirm({
        title: this.t('admin.deleteUserTitle'),
        message: this.t('admin.deleteUserMessage', { username: u.username }),
        confirmLabel: this.t('admin.delete'),
      });
      if (!confirmed) return;
      this.userError = '';
      try {
        await this.api(`/api/admin/users/${u.id}`, { method: 'DELETE' });
        this.users = this.users.filter((x) => x.id !== u.id);
        this.notify(this.t('admin.userDeleted'));
      } catch (e) {
        this.userError = e.message;
      }
    },

    async changePassword() {
      if (!this.passwords.current || !this.passwords.next) {
        this.notify(this.t('admin.fillBothPasswords'), 'error');
        return;
      }
      if (this.passwords.next.length < 8) {
        this.notify(this.t('admin.newPasswordMin'), 'error');
        return;
      }
      try {
        await this.api('/api/admin/account/password', {
          method: 'PUT',
          body: { currentPassword: this.passwords.current, newPassword: this.passwords.next },
        });
        this.passwords = { current: '', next: '' };
        this.notify(this.t('admin.passwordChanged'));
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    openConfirm({ title, message = '', confirmLabel = '', danger = true }) {
      return new Promise((resolve) => {
        this._dialogResolve = resolve;
        this.dialog = { open: true, type: 'confirm', title, message, label: '', value: '', placeholder: '', inputType: 'text', confirmLabel: confirmLabel || this.t('admin.confirm'), danger };
      });
    },

    openPrompt({ title, message = '', label = '', value = '', placeholder = '', inputType = 'text', confirmLabel = '' }) {
      return new Promise((resolve) => {
        this._dialogResolve = resolve;
        this.dialog = { open: true, type: 'prompt', title, message, label, value, placeholder, inputType, confirmLabel: confirmLabel || this.t('admin.save'), danger: false };
      });
    },

    confirmDialog() {
      if (!this.dialog.open) return;
      const resolve = this._dialogResolve;
      const value = this.dialog.type === 'prompt' ? this.dialog.value : true;
      this._dialogResolve = null;
      this.dialog.open = false;
      resolve?.(value);
    },

    cancelDialog() {
      if (!this.dialog.open) return;
      const resolve = this._dialogResolve;
      const value = this.dialog.type === 'prompt' ? null : false;
      this._dialogResolve = null;
      this.dialog.open = false;
      resolve?.(value);
    },

    notify(message, type = 'ok') {
      this.toast = { show: true, message, type };
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => {
        this.toast.show = false;
      }, 3200);
    },
  };
}
