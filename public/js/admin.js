const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function adminApp() {
  return {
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
    turnstile: { configured: false, enabled: false, siteKey: '' },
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

    async init() {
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
        throw new Error('Session expired');
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`);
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
          throw new Error(data.error === 'invalid credentials' ? 'Wrong username or password' : data.error || 'Login failed');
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
          throw new Error(data.error === 'invalid code' ? 'Invalid authentication code' : data.error || 'Verification failed');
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
        if (!mod.browserSupportsWebAuthn()) throw new Error('Passkeys are not supported in this browser');
        const optionsRes = await fetch('/api/auth/passkey/options', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ username: this.auth.username.trim() }),
        });
        const options = await optionsRes.json().catch(() => ({}));
        if (!optionsRes.ok) throw new Error(options.error || 'Passkey login failed');
        const { challengeId, ...optionsJSON } = options;
        const assertion = await mod.startAuthentication({ optionsJSON });
        const verifyRes = await fetch('/api/auth/passkey/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ challengeId, response: assertion }),
        });
        const data = await verifyRes.json().catch(() => ({}));
        if (!verifyRes.ok) throw new Error(data.error || 'Passkey login failed');
        this.currentUser = data.user;
        this.auth.password = '';
        this.showAdmin();
      } catch (e) {
        this.loginError = e.message || 'Passkey login failed';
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
        if (!res.ok) throw new Error(data.error || 'Setup failed');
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
        if (!put.ok) throw new Error(`Upload failed (HTTP ${put.status})`);
        this.form.imageUrl = tokenData.url;
        this.uploaded = true;
        await this.ensurePreview();
        this.notify('Image uploaded');
      } catch (e) {
        this.uploadError = e.message;
      } finally {
        this.uploading = false;
      }
    },

    async savePenta() {
      if (this.saving) return;
      if (!this.form.champion || !this.form.imageUrl) {
        this.notify('Champion name and image URL are required', 'error');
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
        this.notify(isEdit ? 'Penta updated' : 'Penta created');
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
        this.notify(next ? `#${p.id} is now public` : `#${p.id} is now private`);
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async deletePenta(p) {
      const confirmed = await this.openConfirm({
        title: 'Delete penta',
        message: `Delete #${p.id} ${p.name}? This cannot be undone.`,
        confirmLabel: 'Delete',
      });
      if (!confirmed) return;
      try {
        await this.api(`/api/admin/pentas/${p.id}`, { method: 'DELETE' });
        this.pentas = this.pentas.filter((x) => x.id !== p.id);
        this.privateIds = this.privateIds.filter((id) => id !== p.id);
        this.notify(`#${p.id} deleted`);
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async loadSettings() {
      try {
        const data = await this.api('/api/admin/config/turnstile');
        this.turnstile = {
          configured: !!data.configured,
          enabled: !!data.config?.enabled,
          siteKey: data.config?.siteKey || '',
        };
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    async saveTurnstile() {
      try {
        await this.api('/api/admin/config/turnstile', {
          method: 'PUT',
          body: { enabled: this.turnstile.enabled, siteKey: this.turnstile.siteKey.trim() },
        });
        this.notify('Turnstile config saved');
        await this.loadSettings();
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
        this.accountError = 'Enter the 6-digit code';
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
        this.notify('2FA enabled');
      } catch (e) {
        this.accountError = e.message;
      } finally {
        this.accountBusy = false;
      }
    },

    async disableTotp() {
      if (!this.totpDisablePassword) {
        this.accountError = 'Enter your current password';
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
        this.notify('2FA disabled');
      } catch (e) {
        this.accountError = e.message;
      } finally {
        this.accountBusy = false;
      }
    },

    async copyRecoveryCodes() {
      try {
        await navigator.clipboard.writeText(this.recoveryCodes.join('\n'));
        this.notify('Recovery codes copied');
      } catch {
        this.notify('Copy failed', 'error');
      }
    },

    async addPasskey() {
      this.passkeyError = '';
      this.accountBusy = true;
      try {
        const mod = await import('/js/vendor/simplewebauthn.esm.min.js');
        if (!mod.browserSupportsWebAuthn()) throw new Error('Passkeys are not supported in this browser');
        const options = await this.api('/api/admin/account/passkeys/options', { method: 'POST' });
        const { challengeId, ...optionsJSON } = options;
        const name = await this.openPrompt({
          title: 'Add passkey',
          message: 'Give this passkey a name so you can recognize it later.',
          label: 'Passkey name',
          value: 'My passkey',
          placeholder: 'My passkey',
          confirmLabel: 'Continue',
        });
        if (name === null) return;
        const registration = await mod.startRegistration({ optionsJSON });
        await this.api('/api/admin/account/passkeys/verify', {
          method: 'POST',
          body: { challengeId, response: registration, name: name.trim() || 'Passkey' },
        });
        this.notify('Passkey added');
        await this.loadPasskeys();
      } catch (e) {
        this.passkeyError = e.message || 'Passkey registration failed';
      } finally {
        this.accountBusy = false;
      }
    },

    async deletePasskey(p) {
      const confirmed = await this.openConfirm({
        title: 'Delete passkey',
        message: `Delete passkey "${p.name}"?`,
        confirmLabel: 'Delete',
      });
      if (!confirmed) return;
      this.passkeyError = '';
      try {
        await this.api(`/api/admin/account/passkeys/${p.id}`, { method: 'DELETE' });
        this.passkeys = this.passkeys.filter((x) => x.id !== p.id);
        this.account.passkeyCount = this.passkeys.length;
        this.notify('Passkey deleted');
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
        this.notify('User added');
      } catch (e) {
        this.userError = e.message;
      } finally {
        this.userBusy = false;
      }
    },

    async resetUserPassword(u) {
      const password = await this.openPrompt({
        title: 'Reset password',
        message: `Set a new password for ${u.username}. Minimum 8 characters.`,
        label: 'New password',
        inputType: 'password',
        confirmLabel: 'Reset password',
      });
      if (!password) return;
      this.userError = '';
      try {
        await this.api(`/api/admin/users/${u.id}/password`, {
          method: 'PUT',
          body: { newPassword: password },
        });
        this.notify(`Password reset for ${u.username}`);
      } catch (e) {
        this.userError = e.message;
      }
    },

    async deleteUser(u) {
      const confirmed = await this.openConfirm({
        title: 'Delete user',
        message: `Delete user ${u.username}? This cannot be undone.`,
        confirmLabel: 'Delete',
      });
      if (!confirmed) return;
      this.userError = '';
      try {
        await this.api(`/api/admin/users/${u.id}`, { method: 'DELETE' });
        this.users = this.users.filter((x) => x.id !== u.id);
        this.notify('User deleted');
      } catch (e) {
        this.userError = e.message;
      }
    },

    async changePassword() {
      if (!this.passwords.current || !this.passwords.next) {
        this.notify('Please fill in both password fields', 'error');
        return;
      }
      if (this.passwords.next.length < 8) {
        this.notify('New password must be at least 8 characters', 'error');
        return;
      }
      try {
        await this.api('/api/admin/account/password', {
          method: 'PUT',
          body: { currentPassword: this.passwords.current, newPassword: this.passwords.next },
        });
        this.passwords = { current: '', next: '' };
        this.notify('Password changed successfully');
      } catch (e) {
        this.notify(e.message, 'error');
      }
    },

    openConfirm({ title, message = '', confirmLabel = 'Confirm', danger = true }) {
      return new Promise((resolve) => {
        this._dialogResolve = resolve;
        this.dialog = { open: true, type: 'confirm', title, message, label: '', value: '', placeholder: '', inputType: 'text', confirmLabel, danger };
      });
    },

    openPrompt({ title, message = '', label = '', value = '', placeholder = '', inputType = 'text', confirmLabel = 'Save' }) {
      return new Promise((resolve) => {
        this._dialogResolve = resolve;
        this.dialog = { open: true, type: 'prompt', title, message, label, value, placeholder, inputType, confirmLabel, danger: false };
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
