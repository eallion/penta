let pswpLightboxClass;

const I18N = window.PentaI18n || {
  t: (key) => key,
  getLang: () => 'en',
};

async function loadPhotoSwipe() {
  if (!pswpLightboxClass) {
    const mod = await import('/js/vendor/photoswipe/photoswipe-lightbox.esm.min.js');
    pswpLightboxClass = mod.default;
  }
  return pswpLightboxClass;
}

function galleryApp() {
  return {
    lang: I18N.getLang(),
    items: [],
    page: 0,
    total: 0,
    hasMore: true,
    loading: false,
    errorKey: '',
    errorParams: null,
    large: (() => {
      try {
        return localStorage.getItem('penta_large') === '1';
      } catch {
        return false;
      }
    })(),
    filters: { year: '', champion: '', map: '', sort: 'desc' },
    stats: {
      total: null,
      championCount: null,
      yearCount: null,
      years: [],
      champions: [],
      maps: [],
      byChampion: {},
      byMap: {},
    },
    turnstile: { show: false, siteKey: '', errorKey: '', errorParams: null, token: '', requireToken: false },
    randomLoading: false,
    _started: false,
    _seq: 0,
    _turnstileTimer: null,
    _turnstileWidgetId: null,

    t(key, params) {
      return I18N.t(key, params, this.lang);
    },

    errorText() {
      return this.errorKey ? this.t('gallery.' + this.errorKey, this.errorParams || {}) : '';
    },

    setError(key, params = null) {
      this.errorKey = key;
      this.errorParams = params;
    },

    clearError() {
      this.errorKey = '';
      this.errorParams = null;
    },

    turnstileErrorText() {
      return this.turnstile.errorKey
        ? this.t('turnstile.' + this.turnstile.errorKey, this.turnstile.errorParams || {})
        : '';
    },

    setTurnstileError(key, params = null) {
      this.turnstile.errorKey = key;
      this.turnstile.errorParams = params;
    },

    resultText() {
      return this.total === 1
        ? this.t('filters.resultOne')
        : this.t('filters.results', { count: this.total });
    },

    init() {
      this.lang = I18N.getLang();
      window.addEventListener('penta:langchange', (event) => {
        this.lang = event.detail.lang;
      });
      this.$watch('large', (v) => {
        try {
          localStorage.setItem('penta_large', v ? '1' : '0');
        } catch {
          // storage may be unavailable in private browsing
        }
      });
      this.initTurnstile();
    },

    async apiFetch(url, options = {}) {
      const headers = { ...(options.headers || {}) };
      if (this.turnstile.token) headers['X-Turnstile-Token'] = this.turnstile.token;
      const res = await fetch(url, { ...options, headers, credentials: 'same-origin' });
      if (res.status === 403 && this.turnstile.siteKey) {
        this.turnstile.token = '';
        this.turnstile.show = true;
        this.renderTurnstile();
      }
      return res;
    },

    async initTurnstile() {
      try {
        const res = await this.apiFetch('/api/config/turnstile');
        if (!res.ok) throw new Error(this.t('gallery.httpError', { status: res.status }));
        const { siteKey, requireToken } = await res.json();
        this.turnstile.requireToken = !!requireToken;
        if (!siteKey) {
          this.turnstile.show = false;
          return this.start();
        }
        let last = 0;
        try {
          last = Number(localStorage.getItem('penta_turnstile_verified') || 0);
        } catch {
          // storage may be unavailable in private browsing
        }
        if (!this.turnstile.requireToken && last && Date.now() - last < 24 * 60 * 60 * 1000) {
          this.turnstile.show = false;
          return this.start();
        }
        this.turnstile.siteKey = siteKey;
        this.turnstile.show = true;
        this.renderTurnstile();
      } catch {
        this.turnstile.show = true;
        this.setTurnstileError('loadError');
      }
    },

    renderTurnstile() {
      const siteKey = this.turnstile.siteKey;
      this.setTurnstileError('');
      if (window.turnstile && this._turnstileWidgetId != null) {
        try {
          window.turnstile.remove(this._turnstileWidgetId);
        } catch {
          // widget may already be gone
        }
        this._turnstileWidgetId = null;
      }
      const container = document.querySelector('#turnstile-widget');
      if (container) container.innerHTML = '';
      window._turnstileReady = () => {
        clearTimeout(this._turnstileTimer);
        try {
          this._turnstileWidgetId = turnstile.render('#turnstile-widget', {
            sitekey: siteKey,
            callback: (token) => {
              this.turnstile.token = token || '';
              try {
                localStorage.setItem('penta_turnstile_verified', String(Date.now()));
              } catch {
                // storage may be unavailable in private browsing
              }
              this.turnstile.show = false;
              this.start(true);
            },
            'error-callback': () => {
              this.setTurnstileError('failed');
            },
          });
        } catch {
          this.setTurnstileError('startFailed');
        }
      };
      if (window.turnstile) {
        window._turnstileReady();
        return;
      }
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=_turnstileReady';
      s.async = true;
      s.defer = true;
      document.head.appendChild(s);
      clearTimeout(this._turnstileTimer);
      this._turnstileTimer = setTimeout(() => {
        if (this.turnstile.show && !this.turnstileErrorText()) {
          this.setTurnstileError('scriptFailed');
        }
      }, 10000);
    },

    retryTurnstile() {
      this.setTurnstileError('');
      if (!this.turnstile.siteKey) {
        this.initTurnstile();
        return;
      }
      const old = document.querySelector('script[src*="challenges.cloudflare.com"]');
      if (old) old.remove();
      delete window.turnstile;
      this._turnstileWidgetId = null;
      this.renderTurnstile();
    },

    start(force = false) {
      if (this._started && !force) return;
      this._started = true;
      this.loadStats();
      this.loadPage(1);
    },

    async loadStats() {
      try {
        const res = await this.apiFetch('/api/pentas/stats');
        if (!res.ok) throw new Error(this.t('gallery.httpError', { status: res.status }));
        const s = await res.json();
        this.stats = {
          total: s.total,
          championCount: Object.keys(s.byChampion || {}).length,
          yearCount: Object.keys(s.byYear || {}).length,
          years: s.years || [],
          champions: s.champions || [],
          maps: s.maps || [],
          byChampion: s.byChampion || {},
          byMap: s.byMap || {},
        };
      } catch {
        // stats are non-critical; the gallery still renders
      }
    },

    queryString() {
      const p = new URLSearchParams();
      if (this.filters.year) p.set('year', this.filters.year);
      if (this.filters.champion) p.set('champion', this.filters.champion);
      if (this.filters.map) p.set('map', this.filters.map);
      p.set('sort', this.filters.sort);
      return p.toString();
    },

    async loadPage(page) {
      if (this.loading && page !== 1) return;
      const seq = ++this._seq;
      this.loading = true;
      this.clearError();
      try {
        const res = await this.apiFetch(`/api/pentas?limit=20&page=${page}&${this.queryString()}`);
        if (!res.ok) throw new Error(this.t('gallery.httpError', { status: res.status }));
        const data = await res.json();
        if (seq !== this._seq) return;
        if (!data || !Array.isArray(data.data)) {
          throw new Error(data?.error || this.t('gallery.invalidResponse'));
        }
        this.items = page === 1 ? data.data : this.items.concat(data.data);
        this.page = page;
        this.total = data.pagination.total;
        this.hasMore = page < data.pagination.totalPages;
      } catch (e) {
        if (seq === this._seq) this.setError('loadFailed', { message: e.message });
      } finally {
        if (seq === this._seq) this.loading = false;
      }
    },

    loadMore() {
      if (this.loading || !this.hasMore || this.page === 0) return;
      this.loadPage(this.page + 1);
    },

    onFilterChange() {
      this.items = [];
      this.page = 0;
      this.hasMore = true;
      this.total = 0;
      this.loadPage(1);
    },

    resetFilters() {
      this.filters = { year: '', champion: '', map: '', sort: 'desc' };
      this.onFilterChange();
    },

    retry() {
      if (this.page === 0) this.loadPage(1);
      else this.loadMore();
    },

    thumb(url, width) {
      return PM.thumbUrl(url, width);
    },

    srcset(url) {
      return PM.srcset(url);
    },

    avatar(champion) {
      return PM.avatarUrl(champion);
    },

    formatDate(date) {
      return PM.formatDate(date, this.lang);
    },

    async openRandom() {
      if (this.randomLoading) return;
      this.randomLoading = true;
      this.clearError();
      try {
        const res = await this.apiFetch('/api/pentas/random');
        if (!res.ok) {
          if (res.status === 404) {
            this.setError('noPentas');
            return;
          }
          throw new Error(this.t('gallery.httpError', { status: res.status }));
        }
        const p = await res.json();
        await this.openLightbox(0, [p]);
      } catch (e) {
        this.setError('loadFailed', { message: e.message });
      } finally {
        this.randomLoading = false;
      }
    },

    async openLightbox(index, list) {
      const items = list || this.items;
      if (!items[index]) return;
      try {
        const PhotoSwipeLightbox = await loadPhotoSwipe();
        const cards = list ? [] : document.querySelectorAll('#gallery .card');
        const dataSource = items.map((p, i) => {
          const img = cards[i]?.querySelector('.card-media img');
          const url = p.imageUrl || p.screenshot || '';
          const nw = img?.naturalWidth || 0;
          const nh = img?.naturalHeight || 0;
          const cdn = PM.isCdnImage(url);
          const width = cdn ? 1920 : nw || 1920;
          const height = cdn ? (nw && nh ? Math.round((1920 * nh) / nw) : 1080) : nh || 1080;
          const date = PM.formatDate(p.date, this.lang);
          return {
            src: PM.fullUrl(url),
            width,
            height,
            alt: this.t('gallery.imageAlt', { name: p.name, title: p.title, champion: p.champion }),
            caption:
              this.t('gallery.caption', { name: p.name, title: p.title, date }) +
              (p.map ? ' — ' + p.map : ''),
          };
        });
        const lightbox = new PhotoSwipeLightbox({
          dataSource,
          pswpModule: () => import('/js/vendor/photoswipe/photoswipe.esm.min.js'),
          bgOpacity: 0.94,
          showHideAnimationType: 'zoom',
          wheelToZoom: true,
        });
        lightbox.on('uiRegister', () => {
          lightbox.pswp.ui.registerElement({
            name: 'caption',
            order: 9,
            isButton: false,
            appendTo: 'root',
            html: '',
            onInit: (el, pswp) => {
              pswp.on('change', () => {
                const data = pswp.currSlide?.data;
                el.textContent = data?.caption || '';
                el.style.display = data?.caption ? '' : 'none';
              });
            },
          });
        });
        lightbox.init();
        lightbox.loadAndOpen(index);
      } catch (e) {
        console.error(e);
        this.setError('openViewerFailed');
      }
    },
  };
}
