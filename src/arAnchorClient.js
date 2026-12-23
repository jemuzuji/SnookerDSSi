// =========================================================
// AR Visual Anchor Client — Connects SnookerDSSi to Windows Python AR Server
// =========================================================

const STORAGE_KEY = 'snookerdssi_ar_server_url';

export function getSavedServerUrl() {
  try {
    return localStorage.getItem(STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function saveServerUrl(url) {
  const clean = normalizeServerUrl(url);
  try {
    if (clean) localStorage.setItem(STORAGE_KEY, clean);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors in private browsing
  }
  return clean;
}

export function normalizeServerUrl(raw) {
  if (!raw) return '';
  let url = raw.trim().replace(/\/+$/, '');
  if (url && !/^https?:\/\//i.test(url)) {
    url = `https://${url}`;
  }
  return url;
}

/**
 * Captures a resized JPEG base64 frame from the rear AR camera video feed.
 */
export function captureCameraFrame(videoEl, maxDim = 640) {
  if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
    return null;
  }
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  const scale = Math.min(1, maxDim / Math.max(vw, vh));
  const w = Math.max(160, Math.round(vw * scale));
  const h = Math.max(160, Math.round(vh * scale));

  const tmp = document.createElement('canvas');
  tmp.width = w;
  tmp.height = h;
  const ctx = tmp.getContext('2d');
  ctx.drawImage(videoEl, 0, 0, w, h);
  return tmp.toDataURL('image/jpeg', 0.82);
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || `HTTP ${res.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkServerHealth(rawUrl) {
  const base = normalizeServerUrl(rawUrl);
  if (!base) throw new Error('ยังไม่ได้ใส่ลิงก์ AR Server');
  return fetchJsonWithTimeout(`${base}/health`, { method: 'GET' }, 4500);
}

export async function registerHostVisualAnchor(rawUrl, payload) {
  const base = normalizeServerUrl(rawUrl);
  if (!base) throw new Error('ยังไม่ได้ใส่ลิงก์ AR Server');
  return fetchJsonWithTimeout(
    `${base}/anchor/register`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    10000
  );
}

export async function localizeGuestVisualAnchor(rawUrl, payload) {
  const base = normalizeServerUrl(rawUrl);
  if (!base) throw new Error('ยังไม่ได้ใส่ลิงก์ AR Server');
  return fetchJsonWithTimeout(
    `${base}/anchor/localize`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    12000
  );
}
