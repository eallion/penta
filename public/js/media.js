(function () {
  const IMAGE_CDN_HOST = 'images.eallion.com';
  const AVATAR_BASE = 'https://game.gtimg.cn/images/lol/act/img/champion';
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function isCdnImage(url) {
    if (!url) return false;
    try {
      return new URL(url, location.origin).hostname === IMAGE_CDN_HOST;
    } catch {
      return false;
    }
  }

  function thumbUrl(url, width = 640) {
    if (!isCdnImage(url)) return url;
    const sep = url.includes('?') ? '&' : '?';
    return `${url}${sep}imageMogr2/thumbnail/${width}x/quality/80/format/webp`;
  }

  function fullUrl(url) {
    if (!isCdnImage(url)) return url;
    const sep = url.includes('?') ? '&' : '?';
    return `${url}${sep}imageMogr2/thumbnail/1920x/quality/85/format/webp`;
  }

  function srcset(url) {
    if (!isCdnImage(url)) return null;
    return [480, 800, 1200].map((w) => `${thumbUrl(url, w)} ${w}w`).join(', ');
  }

  function avatarUrl(champion) {
    const name = String(champion || '').replace(/\s+/g, '');
    return `${AVATAR_BASE}/${encodeURIComponent(name)}.png`;
  }

  function formatDate(dateStr, lang) {
    const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return String(dateStr || '').slice(0, 10);
    const year = m[1];
    const month = parseInt(m[2], 10);
    const day = parseInt(m[3], 10);
    if (lang === 'zh') return `${year}年${month}月${day}日`;
    return `${MONTHS[month - 1]} ${day}, ${year}`;
  }

  function isBlobImage(url) {
    if (!url) return false;
    try {
      return new URL(url, location.origin).pathname.startsWith('/img/');
    } catch {
      return false;
    }
  }

  window.PM = { thumbUrl, fullUrl, srcset, avatarUrl, formatDate, isBlobImage, isCdnImage };
})();
