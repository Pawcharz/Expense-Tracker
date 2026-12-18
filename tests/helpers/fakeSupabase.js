// In-memory stand-in for the Supabase client. Records every query and upload;
// nothing is sent anywhere. Configure answers with `state.results`:
//   state.results['receipts.select'] = { data: [...], error: null }
//   state.results['receipts.insert'] = (query) => ({ data, error })
export function createFakeSupabase() {
  const state = {
    queries: [],
    uploads: [],
    uploadError: null,
    uploadDelayMs: 0,
    results: {},
    session: null,
    sessionDelayMs: 0,
  };

  function kindOf(q) {
    for (const k of ['insert', 'upsert', 'update', 'delete']) {
      if (q.ops.some(o => o[0] === k)) return k;
    }
    return 'select';
  }

  function resolve(q) {
    const kind = kindOf(q);
    q.kind = kind;
    const handler = state.results[`${q.table}.${kind}`];
    if (handler) return typeof handler === 'function' ? handler(q) : handler;
    if (kind === 'insert') {
      const rows = q.ops.find(o => o[0] === 'insert')[1];
      const single = q.ops.some(o => o[0] === 'single');
      if (single && !Array.isArray(rows)) return { data: { id: `new-${q.table}-id`, ...rows }, error: null };
      return { data: rows, error: null };
    }
    if (q.ops.some(o => o[0] === 'single')) return { data: null, error: null };
    return { data: [], error: null };
  }

  function from(table) {
    const q = { table, ops: [] };
    state.queries.push(q);
    const builder = new Proxy({}, {
      get(_, prop) {
        if (prop === 'then') {
          return (ok, err) => Promise.resolve().then(() => resolve(q)).then(ok, err);
        }
        if (typeof prop === 'symbol') return undefined;
        return (...args) => { q.ops.push([prop, ...args]); return builder; };
      },
    });
    return builder;
  }

  const supabase = {
    from,
    storage: {
      from: (bucket) => ({
        upload: async (path, file, opts) => {
          const entry = { bucket, path, file, opts, done: false };
          state.uploads.push(entry);
          if (state.uploadDelayMs) await new Promise(r => setTimeout(r, state.uploadDelayMs));
          entry.done = true;
          return state.uploadError ? { data: null, error: state.uploadError } : { data: { path }, error: null };
        },
        getPublicUrl: (path) => ({ data: { publicUrl: `https://storage.test.invalid/${bucket}/${path}` } }),
      }),
    },
    auth: {
      getSession: async () => {
        if (state.sessionDelayMs) await new Promise(r => setTimeout(r, state.sessionDelayMs));
        return { data: { session: state.session } };
      },
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  };

  return {
    supabase,
    state,
    queriesTo: (table, kind) => state.queries.filter(q => q.table === table && (!kind || kindOf(q) === kind)),
  };
}
