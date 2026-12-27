const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function adminApp() {
  return {
    page: 'login',
    token: sessionStorage.getItem('penta_token') || '',
    password: '',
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
    toast: { show: false, message: '', type: 'ok' },
    _toastTimer: null,

    init() {
      if (this.token) this.showAdmin();
    },

    async api(path, options = {}) {
      const headers = { ...(options.headers || {}) };
      if (this.token) headers.Authorization = `Bearer ${this.token}`;
      let body = options.body;
      if (body && typeof body !== 'string') {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(body);
      }
      const res = await fetch(path, { ...options, headers, body });
      if (res.status === 401 && path !== '/api/admin/login') {
        this.logout();
        throw new Error('Session expired');
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    },

    async login() {
      if (this.loggingIn) return;
      this.loggingIn = true;
      this.loginError = '';
      try {
        const res = await fetch('/api/admin/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: this.password }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error === 'unauthorized' ? 'Wrong password' : data.error || 'Login failed');
        this.token = data.token;
        sessionStorage.setItem('penta_token', data.token);
        this.password = '';
        this.showAdmin();
      } catch (e) {
        this.loginError = e.message;
      } finally {
        this.loggingIn = false;
      }
    },

    logout() {
      this.token = '';
      sessionStorage.removeItem('penta_token');
      this.page = 'login';
      this.pentas = [];
      this.privateIds = [];
      this.modalOpen = false;
      this.tab = 'pentas';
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
      const res = await fetch(url, { headers: { Authorization: `Bearer ${this.token}` } });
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
      if (!confirm(`Delete #${p.id} ${p.name}?`)) return;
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

    async changePassword() {
      if (!this.passwords.current || !this.passwords.next) {
        this.notify('Please fill in both password fields', 'error');
        return;
      }
      if (this.passwords.next.length < 4) {
        this.notify('New password must be at least 4 characters', 'error');
        return;
      }
      try {
        await this.api('/api/admin/config/password', {
          method: 'PUT',
          body: { currentPassword: this.passwords.current, newPassword: this.passwords.next },
        });
        this.passwords = { current: '', next: '' };
        this.notify('Password changed successfully');
      } catch (e) {
        this.notify(e.message, 'error');
      }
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
