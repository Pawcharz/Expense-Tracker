// Scans in progress, kept on the device (IndexedDB) until the receipt is saved.
// If the phone kills the page mid-scan (screen off, app closed), the photos and
// whatever was already done (Gemini's answer, the upload) survive, and the Scan
// page offers to continue where it stopped.
const DB_NAME = 'receipt-tracker';
const STORE = 'pending-scans';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const result = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(result?.result ?? result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

// Storage problems must never break scanning: every call fails soft.
async function safe(fn, fallback) {
  try { return await fn(); } catch (e) { console.warn('pending scan storage:', e); return fallback; }
}

export function savePendingScan(job) {
  return safe(() => tx('readwrite', s => s.put({ ...job, updatedAt: Date.now() })), null);
}

// Read and write in ONE transaction: the upload and Gemini finish at about
// the same time, and separate read-then-write steps would let one update
// overwrite the other.
export function updatePendingScan(id, patch) {
  return safe(() => tx('readwrite', s => {
    const req = s.get(id);
    req.onsuccess = () => {
      if (req.result) s.put({ ...req.result, ...patch, updatedAt: Date.now() });
    };
    return null;
  }), null);
}

export function deletePendingScan(id) {
  if (!id) return Promise.resolve();
  return safe(() => tx('readwrite', s => s.delete(id)), null);
}

// Most recent first. Jobs older than maxAgeMs are dropped.
export async function listPendingScans(userId, maxAgeMs = 7 * 24 * 3600 * 1000) {
  const all = await safe(() => tx('readonly', s => s.getAll()), []);
  const now = Date.now();
  const fresh = [];
  for (const j of all || []) {
    if (now - (j.updatedAt || 0) > maxAgeMs) await deletePendingScan(j.id);
    else if (j.userId === userId) fresh.push(j);
  }
  return fresh.sort((a, b) => b.updatedAt - a.updatedAt);
}
