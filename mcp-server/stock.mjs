// Stock photos from Unsplash with Interadsion's own API key.
// The key is stored in the server database (entered on the admin page) and never leaves the server.
// Unsplash rules followed here: photos are hotlinked from images.unsplash.com, the download endpoint is
// called when a photo is used, and the photographer is credited with UTM links.
const API = 'https://api.unsplash.com';

export class Stock {
  constructor(store) { this.store = store; }
  key() { return this.store.setting('unsplash_access_key') || process.env.UNSPLASH_ACCESS_KEY || null; }
  app() { return this.store.setting('unsplash_app_name') || process.env.UNSPLASH_APP_NAME || 'interadsion_studio'; }
  ready() { return !!this.key(); }
  utm(url) { const u = new URL(url); u.searchParams.set('utm_source', this.app()); u.searchParams.set('utm_medium', 'referral'); return u.toString(); }

  async call(path, params = {}) {
    if (!this.ready()) throw new Error('Stock photos are not switched on for this website yet. Interadsion needs to add the Unsplash key on the admin page.');
    const u = new URL(API + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, v);
    const res = await fetch(u, { headers: { Authorization: `Client-ID ${this.key()}`, 'Accept-Version': 'v1' }, signal: AbortSignal.timeout(15000) });
    if (res.status === 401) throw new Error('The stock photo key was rejected. Interadsion needs to check it on the admin page.');
    if (res.status === 403) throw new Error('The stock photo service has reached its hourly limit. Please try again in a while.');
    if (!res.ok) throw new Error(`The stock photo service answered with an error (${res.status}).`);
    return res.json();
  }
  shape(p) {
    return {
      id: p.id,
      description: p.alt_description || p.description || '',
      width: p.width, height: p.height, color: p.color,
      thumb: p.urls.small,
      photographer: p.user?.name || 'Unknown',
      profile_url: this.utm(p.user?.links?.html || 'https://unsplash.com'),
      photo_url: this.utm(p.links?.html || 'https://unsplash.com')
    };
  }
  async search(query, { orientation, page = 1 } = {}) {
    const r = await this.call('/search/photos', { query, per_page: 12, page, orientation, content_filter: 'high' });
    return { total: r.total, photos: (r.results || []).map(p => this.shape(p)) };
  }
  // Returns an image value ready to save, and tells Unsplash the photo was used
  async use(id, alt) {
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) throw new Error('That photo id does not look right.');
    const p = await this.call(`/photos/${id}`);
    if (p.links?.download_location) {
      const u = new URL(p.links.download_location);
      await fetch(u, { headers: { Authorization: `Client-ID ${this.key()}` }, signal: AbortSignal.timeout(15000) }).catch(() => {});
    }
    const s = this.shape(p);
    const src = p.urls.raw + (p.urls.raw.includes('?') ? '&' : '?') + 'auto=format&fit=crop&w=1800&q=80';
    return {
      value: { src, alt: alt || s.description || '', credit: { name: s.photographer, profile_url: s.profile_url, photo_url: s.photo_url, source: 'unsplash', id } },
      photo: s
    };
  }
}
