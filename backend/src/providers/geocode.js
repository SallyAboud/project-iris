import { HttpError } from '../lib/http.js';

/**
 * Reverse geocoding. Google Geocoding if a key is set, otherwise OpenStreetMap Nominatim.
 * Never invents names: anything the provider does not return is omitted, and street-level
 * names are dropped when the GPS accuracy is too poor to trust them.
 */
export function createGeocoder(cfg, fetchImpl = fetch) {
  const cache = new Map(); // key -> { at, value }
  let lastNominatim = 0;

  async function reverse(lat, lng, { language = 'ar', accuracyM } = {}) {
    const lang = language === 'en' ? 'en' : 'ar';
    const key = `${lat.toFixed(4)},${lng.toFixed(4)},${lang}`;
    const hit = cache.get(key);
    let base;
    if (hit && Date.now() - hit.at < 10 * 60_000) base = hit.value;
    else {
      base = cfg.maps.googleKey ? await google(lat, lng, lang) : await nominatim(lat, lng, lang);
      cache.set(key, { at: Date.now(), value: base });
      if (cache.size > 2000) cache.delete(cache.keys().next().value);
    }
    const streetTrusted = accuracyM === undefined || accuracyM <= 50;
    return {
      street: streetTrusted ? base.street ?? null : null,
      area: base.area ?? null,
      city: base.city ?? null,
      country: base.country ?? null,
      formatted: base.formatted ?? null,
      precision: streetTrusted ? 'street' : 'area',
      source: base.source,
      note: streetTrusted ? null : 'GPS accuracy is low; only the general area is given',
    };
  }

  async function nominatim(lat, lng, lang) {
    const wait = 1100 - (Date.now() - lastNominatim); // usage policy: max 1 request/second
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastNominatim = Date.now();
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${lat}&lon=${lng}&accept-language=${lang}`;
    const res = await fetchImpl(url, { headers: { 'User-Agent': cfg.maps.nominatimUA }, signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (!res || !res.ok) throw new HttpError(502, 'geocode_failed', 'Location lookup failed');
    const d = await res.json();
    if (d.error) return { source: 'osm' };
    const a = d.address || {};
    return {
      street: a.road || a.pedestrian || a.footway || null,
      area: a.neighbourhood || a.suburb || a.quarter || a.city_district || null,
      city: a.city || a.town || a.village || a.state || null,
      country: a.country || null,
      formatted: d.display_name || null,
      source: 'osm',
    };
  }

  async function google(lat, lng, lang) {
    const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&language=${lang}&key=${cfg.maps.googleKey}`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (!res || !res.ok) throw new HttpError(502, 'geocode_failed', 'Location lookup failed');
    const d = await res.json();
    if (d.status !== 'OK' || !d.results?.length) return { source: 'google' };
    const comps = d.results[0].address_components || [];
    const pick = (t) => comps.find((c) => c.types.includes(t))?.long_name || null;
    return {
      street: pick('route'),
      area: pick('neighborhood') || pick('sublocality') || pick('sublocality_level_1'),
      city: pick('locality') || pick('administrative_area_level_1'),
      country: pick('country'),
      formatted: d.results[0].formatted_address || null,
      source: 'google',
    };
  }

  return { reverse };
}
