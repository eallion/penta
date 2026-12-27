let pswpLightboxClass;

async function loadPhotoSwipe() {
  if (!pswpLightboxClass) {
    const mod = await import('/js/vendor/photoswipe/photoswipe-lightbox.esm.min.js');
    pswpLightboxClass = mod.default;
  }
  return pswpLightboxClass;
}

function galleryApp() {
  return {
    items: [],
    page: 0,
    total: 0,
    hasMore: true,
    loading: false,
    error: '',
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
    turnstile: { show: false, siteKey: '', error: '' },
    randomLoading: false,
    _started: false,
    _seq: 0,
    _turnstileTimer: null,

    init() {
      this.$watch('large', (v) => {
        try {
          localStorage.setItem('penta_large', v ? '1' : '0');
        } catch {
          // storage may be unavailable in private browsing
        }
      });
      this.initTurnstile();
    },

    async initTurnstile() {
      try {
        const res = await fetch('/api/config/turnstile');
        const { siteKey } = await res.json();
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
        if (last && Date.now() - last < 24 * 60 * 60 * 1000) {
          this.turnstile.show = false;
          return this.start();
        }
        this.turnstile.siteKey = siteKey;
        this.turnstile.show = true;
        this.renderTurnstile();
      } catch {
        this.turnstile.show = true;
        this.turnstile.error = 'Failed to load verification config. Please try again later.';
      }
    },

    renderTurnstile() {
      const siteKey = this.turnstile.siteKey;
      this.turnstile.error = '';
      window._turnstileReady = () => {
        try {
          turnstile.render('#turnstile-widget', {
            sitekey: siteKey,
            callback: () => {
              try {
                localStorage.setItem('penta_turnstile_verified', String(Date.now()));
              } catch {
                // storage may be unavailable in private browsing
              }
              this.turnstile.show = false;
              this.start();
            },
            'error-callback': () => {
              this.turnstile.error = 'Verification failed. Please retry.';
            },
          });
        } catch {
          this.turnstile.error = 'Verification failed to start. Please retry.';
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
        if (this.turnstile.show && !this.turnstile.error) {
          this.turnstile.error = 'Verification script failed to load. Please disable ad blocker or check your network connection.';
        }
      }, 10000);
    },

    retryTurnstile() {
      this.turnstile.error = '';
      if (!this.turnstile.siteKey) {
        this.initTurnstile();
        return;
      }
      const old = document.querySelector('script[src*="challenges.cloudflare.com"]');
      if (old) old.remove();
      delete window.turnstile;
      this.renderTurnstile();
    },

    start() {
      if (this._started) return;
      this._started = true;
      this.loadStats();
      this.loadPage(1);
    },

    async loadStats() {
      try {
        const res = await fetch('/api/pentas/stats');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
      this.error = '';
      try {
        const res = await fetch(`/api/pentas?limit=20&page=${page}&${this.queryString()}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (seq !== this._seq) return;
        if (!data || !Array.isArray(data.data)) throw new Error(data?.error || 'Invalid response');
        this.items = page === 1 ? data.data : this.items.concat(data.data);
        this.page = page;
        this.total = data.pagination.total;
        this.hasMore = page < data.pagination.totalPages;
      } catch (e) {
        if (seq === this._seq) this.error = 'Failed to load: ' + e.message;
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
      return PM.formatDate(date);
    },

    async openRandom() {
      if (this.randomLoading) return;
      this.randomLoading = true;
      try {
        const res = await fetch('/api/pentas/random');
        if (!res.ok) throw new Error('No pentakills yet');
        const p = await res.json();
        await this.openLightbox(0, [p]);
      } catch (e) {
        this.error = e.message;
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
          return {
            src: PM.fullUrl(url),
            width,
            height,
            alt: `${p.name} ${p.title} — ${p.champion}`,
            caption: `${p.name} — ${p.title} — ${PM.formatDate(p.date)}${p.map ? ' — ' + p.map : ''}`,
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
        this.error = 'Failed to open image viewer';
      }
    },
  };
}
