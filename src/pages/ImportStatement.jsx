import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Image, FileSpreadsheet, AlertTriangle, Copy, Trash2, ChevronLeft, ClipboardPaste, ImagePlus } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useLanguage } from '../hooks/useLanguage';
import { useCurrency } from '../hooks/useCurrency';
import { supabase } from '../lib/supabase';
import { parsePictureEntries, categorizeTransactions, getImageChunks, prepareUploadFile, itemsSum } from '../lib/gemini';
import { parseBankCsv } from '../lib/csvStatement';
import { fetchCategoryData } from '../lib/categories';
import { fetchExistingReceiptsAround, matchDuplicates, findRepeats } from '../lib/duplicates';
import KindSelector from '../components/KindSelector';
import { normalizeKind } from '../lib/kinds';
import { usePasteImage } from '../hooks/usePasteImage';

function toDatetimeLocal(val) {
  const pad = n => String(n).padStart(2, '0');
  const d = val ? new Date(val.length === 10 ? val + 'T12:00' : val) : new Date();
  const safe = isNaN(d.getTime()) ? new Date() : d;
  return `${safe.getFullYear()}-${pad(safe.getMonth() + 1)}-${pad(safe.getDate())}T${pad(safe.getHours())}:${pad(safe.getMinutes())}`;
}

// Bank exports are frequently Windows-1250 rather than UTF-8. Decode strictly
// as UTF-8 first and fall back to CP1250 when that fails.
async function readTextFile(file) {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try { return new TextDecoder('windows-1250').decode(buf); }
    catch { return new TextDecoder('utf-8').decode(buf); }
  }
}

// How many pictures are read at the same time.
const PARALLEL_READS = 3;

// A receipt's lines do not always add up to its total (or the user changed the
// amount): the difference is saved as one adjustment line, as on Review.
function amountGap(row) {
  if (!row.items?.length) return 0;
  return Math.round(((parseFloat(row.amount) || 0) - itemsSum(row.items)) * 100) / 100;
}

export default function ImportStatement() {
  const { user } = useAuth();
  const { language, t } = useLanguage();
  const { displayCurrency, supportedCurrencies } = useCurrency();
  const navigate = useNavigate();
  const fileInputRef = useRef(null);
  const csvInputRef = useRef(null);

  const [stage, setStage] = useState('pick');   // 'pick' | 'review'
  const [loading, setLoading] = useState(false);
  const [loadingMsg, setLoadingMsg] = useState('');
  const [error, setError] = useState('');
  const [rows, setRows] = useState([]);
  const [notice, setNotice] = useState('');     // pictures that could not be read
  const nextId = useRef(0);
  const [groups, setGroups] = useState([]);
  const [categoriesByGroup, setCategoriesByGroup] = useState({});
  const [categoryMap, setCategoryMap] = useState({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchCategoryData().then(({ groups: g, categoriesByGroup: cbg, categoryMap: cm }) => {
      setGroups(g);
      setCategoriesByGroup(cbg);
      setCategoryMap(cm);
    });
  }, []);

  // Shared by the picture and CSV paths: run duplicate detection and add
  // editable review rows. `sources` is [{ picture, currency, transactions }],
  // one per picture; rows already on the screen are kept.
  async function addRows(sources) {
    setLoadingMsg(t('checkingDuplicates'));
    const lists = sources.map(({ picture = null, currency, transactions }) => transactions.map(tx => ({
      ...tx, picture, currency: tx.currency || currency || displayCurrency || 'PLN',
    })));

    // The same payment on two overlapping screenshots, or on one added earlier.
    const earlier = rows.filter(r => !r.repeated).map(r => r.tx);
    const repeats = findRepeats([earlier, ...lists]).slice(1).flat();
    const txs = lists.flat();

    const claimed = new Set(rows.map(r => r.duplicate?.receipt.id).filter(Boolean));
    const existing = (await fetchExistingReceiptsAround(user.id, txs)).filter(r => !claimed.has(r.id));
    // Repeats take no part here, or they would use up another saved receipt.
    const firsts = txs.filter((_, i) => !repeats[i]);
    const matches = new Map(matchDuplicates(firsts, existing).map((dup, i) => [firsts[i], dup]));

    const nextRows = txs.map((tx, i) => {
      const dup = matches.get(tx) || null;
      return {
        _id: nextId.current++,
        tx,
        picture: tx.picture,
        repeated: repeats[i],
        items: tx.items || [],
        merchant: tx.merchant,
        raw_description: tx.raw_description,
        date: toDatetimeLocal(tx.date),
        dateInferred: !tx.date,
        amount: tx.amount ? tx.amount.toFixed(2) : '',
        currency: tx.currency,
        is_expense: tx.is_expense,
        is_own_transfer: Boolean(tx.is_own_transfer),
        // Suggested by Gemini; confirmed by the user on this screen.
        kind: normalizeKind(tx.kind),
        category_group: tx.category_group,
        category: tx.category,
        duplicate: dup,
        // Entries already saved, repeats, incoming money and transfers between
        // the user's own accounts are unchecked by default.
        selected: dup?.level !== 'exact' && !repeats[i] && tx.is_expense && !tx.is_own_transfer,
      };
    });

    setRows(prev => [...prev, ...nextRows]);
    setStage('review');
  }

  async function processCsv(file) {
    if (!file) return;
    setLoading(true);
    setError('');
    setLoadingMsg(t('readingCsv'));
    try {
      const text = await readTextFile(file);
      const parsed = parseBankCsv(text);
      if (!parsed.transactions.length) throw new Error(t('noTransactionsFound'));

      setLoadingMsg(t('categorizingTransactions'));
      const transactions = await categorizeTransactions(parsed.transactions, language);
      await addRows([{ currency: parsed.currency, transactions }]);
    } catch (err) {
      console.error(err);
      setError(err.message || t('failedToProcessStatement'));
    } finally {
      setLoading(false);
    }
  }

  function handleCsvChange(e) {
    const file = e.target.files?.[0];
    if (file) processCsv(file);
    e.target.value = '';
  }

  // Read every picture on its own. One that fails does not stop the others.
  async function processFiles(files) {
    if (!files.length || loading) return;
    setLoading(true);
    setError('');
    setNotice('');
    let done = 0;
    const progress = () => setLoadingMsg(files.length === 1
      ? t('readingPicture')
      : t('readingPictures').replace('{done}', done).replace('{n}', files.length));
    progress();

    try {
      const results = new Array(files.length);
      let next = 0;
      const worker = async () => {
        while (next < files.length) {
          const i = next++;
          try {
            const parsed = await parsePictureEntries(await getImageChunks(files[i]), language);
            if (!parsed.transactions.length) throw new Error(t('noTransactionsFound'));
            // Uploaded only on save, and only if an entry from it is kept.
            const picture = { file: await prepareUploadFile(files[i]), url: null };
            results[i] = { picture, currency: parsed.currency, transactions: parsed.transactions };
          } catch (err) {
            console.error(err);
            results[i] = { error: err.message || t('failedToProcessStatement') };
          }
          done++;
          progress();
        }
      };
      await Promise.all(Array.from({ length: Math.min(PARALLEL_READS, files.length) }, worker));

      const read = results.filter(r => !r.error);
      const failed = results.map((r, i) => r.error && `${i + 1}: ${r.error}`).filter(Boolean);
      if (!read.length) throw new Error(files.length === 1 ? results[0].error : failed.join('\n'));
      await addRows(read);
      if (failed.length) {
        setNotice(`${t('picturesFailed').replace('{failed}', failed.length).replace('{n}', files.length)}\n${failed.join('\n')}`);
      }
    } catch (err) {
      console.error(err);
      // With entries already on the screen, say it at the top, next to the button.
      (rows.length ? setNotice : setError)(err.message || t('failedToProcessStatement'));
    } finally {
      setLoading(false);
    }
  }

  function handleFileChange(e) {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    processFiles(files);
  }

  // Ctrl+V with an image, or the explicit paste button.
  const { pasteFromClipboard } = usePasteImage(file => processFiles([file]), !loading && !saving);
  async function handlePasteClick() {
    if (loading) return;
    const res = await pasteFromClipboard();
    if (!res.ok) setError(t(res.reason === 'no-image' ? 'pasteNoImage' : 'pasteUnsupported'));
  }

  async function openPicker() {
    if (loading || saving) return;
    if (window.showOpenFilePicker) {
      try {
        const handles = await window.showOpenFilePicker({
          types: [{ description: 'Images', accept: { 'image/*': ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic'] } }],
          multiple: true,
        });
        processFiles(await Promise.all(handles.map(h => h.getFile())));
        return;
      } catch (err) {
        if (err.name === 'AbortError') return;
      }
    }
    fileInputRef.current?.click();
  }

  function updateRow(id, patch) {
    setRows(prev => prev.map(r => (r._id === id ? { ...r, ...patch } : r)));
  }

  function handleGroupChange(id, newGroup) {
    const firstCat = categoriesByGroup[newGroup]?.[0]?.name || 'Uncategorized';
    updateRow(id, { category_group: newGroup, category: firstCat });
  }

  function removeRow(id) {
    setRows(prev => prev.filter(r => r._id !== id));
  }

  const selectedRows = useMemo(() => rows.filter(r => r.selected), [rows]);
  const savedCount = useMemo(() => rows.filter(r => r.duplicate?.level === 'exact').length, [rows]);
  // Pictures can mix currencies, which must not be added together.
  const selectedTotal = useMemo(() => {
    const sums = {};
    for (const r of selectedRows) sums[r.currency] = (sums[r.currency] || 0) + (parseFloat(r.amount) || 0);
    const parts = Object.entries(sums).map(([c, sum]) => `${sum.toFixed(2)} ${c}`);
    return parts.join(' + ') || `0.00 ${displayCurrency}`;
  }, [selectedRows, displayCurrency]);
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;

  function toggleAll() {
    const next = !allSelected;
    setRows(prev => prev.map(r => ({ ...r, selected: next })));
  }

  // Upload a picture once; every entry read from it points to the same file.
  async function uploadPicture(picture) {
    if (picture.url) return;
    const { file } = picture;
    const fileExt = file.name.split('.').pop() || 'jpg';
    const fileName = `${user.id}/statements/${crypto.randomUUID()}.${fileExt}`;
    const { error: uploadError } = await supabase.storage
      .from('receipts')
      .upload(fileName, file, { contentType: file.type || 'image/jpeg' });
    if (uploadError) throw uploadError;
    picture.url = supabase.storage.from('receipts').getPublicUrl(fileName).data.publicUrl;
  }

  function itemsFor(row, receiptId) {
    const line = (name, raw, price, discount, quantity, category) => ({
      receipt_id: receiptId,
      name,
      raw_name: raw || null,
      price,
      discount,
      quantity,
      category_id: categoryMap[category]?.id || null,
    });
    const amount = parseFloat(row.amount) || 0;
    if (!row.items.length) {
      return [line(row.merchant || t('unknownStore'), row.raw_description, amount, 0, 1, row.category)];
    }
    const lines = row.items.map(i => line(
      i.name || i.raw_name || t('unknownStore'), i.raw_name, Number(i.price) || 0,
      Number(i.discount) || 0, Number(i.quantity) || 1, i.category));
    const gap = amountGap(row);
    if (gap) lines.push(line(t('adjustmentItem'), '', Math.max(gap, 0), Math.max(-gap, 0), 1, 'Uncategorized'));
    return lines;
  }

  async function handleSave() {
    if (selectedRows.length === 0) return;
    setSaving(true);
    setError('');
    try {
      const pictures = new Set(selectedRows.map(r => r.picture).filter(Boolean));
      await Promise.all([...pictures].map(uploadPicture));

      // Ids are made here, so items always go to the right receipt.
      const entries = selectedRows.map(row => ({ id: crypto.randomUUID(), row }));
      const { error: receiptError } = await supabase
        .from('receipts')
        .insert(entries.map(({ id, row }) => ({
          id,
          user_id: user.id,
          store: row.merchant || null,
          date: new Date(row.date).toISOString(),
          total: parseFloat(parseFloat(row.amount || 0).toFixed(2)),
          currency: row.currency,
          kind: row.kind || 'normal',
          image_url: row.picture?.url || null,
        })));
      if (receiptError) throw receiptError;

      const { error: itemsError } = await supabase
        .from('items')
        .insert(entries.flatMap(({ id, row }) => itemsFor(row, id)));
      if (itemsError) {
        // Take the receipts back, or saving again would add them all twice.
        await supabase.from('receipts').delete().in('id', entries.map(e => e.id));
        throw itemsError;
      }

      navigate('/history', { replace: true });
    } catch (err) {
      setError(err.message || t('failedToSave'));
    } finally {
      setSaving(false);
    }
  }

  const loadingOverlay = loading && (
    <div className="loading-overlay">
      <div className="loading-spinner" />
      <p>{loadingMsg}</p>
    </div>
  );
  const pictureInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept="image/*"
      multiple
      data-testid="picture-input"
      style={{ position: 'absolute', opacity: 0, width: 0, height: 0 }}
      onChange={handleFileChange}
    />
  );

  if (stage === 'pick') {
    return (
      <div className="scan-page page">
        {loadingOverlay}
        <div className="scan-content">
          <h2 className="scan-title">{t('importStatementTitle')}</h2>
          <p className="scan-subtitle text-muted">{t('importStatementSubtitle')}</p>

          <button className="btn btn-secondary" style={{ marginTop: '16px' }} onClick={openPicker} disabled={loading}>
            <Image size={18} />
            <span>{t('choosePictures')}</span>
          </button>
          {pictureInput}

          <button className="btn btn-secondary" style={{ marginTop: '10px' }} onClick={() => !loading && csvInputRef.current?.click()} disabled={loading}>
            <FileSpreadsheet size={18} />
            <span>{t('chooseCsv')}</span>
          </button>
          <input
            ref={csvInputRef}
            type="file"
            accept=".csv,text/csv,text/plain"
            style={{ position: 'absolute', opacity: 0, width: 0, height: 0 }}
            onChange={handleCsvChange}
          />


          <button
            className="btn btn-ghost paste-btn"
            style={{ marginTop: '12px', fontSize: '13px' }}
            onClick={handlePasteClick}
            disabled={loading}
            title={t('pasteHint')}
          >
            <ClipboardPaste size={16} />
            {t('pasteFromClipboard')}
          </button>
          <span className="paste-hint text-muted">{t('pasteHint')}</span>

          <button className="btn btn-ghost" style={{ marginTop: '12px', fontSize: '13px' }} onClick={() => navigate('/')} disabled={loading}>
            <ChevronLeft size={16} />
            {t('backToScan')}
          </button>

          {error && (
            <div className="error-box">
              <p style={{ whiteSpace: 'pre-line' }}>{error}</p>
              <button className="btn btn-ghost" onClick={() => setError('')}>{t('tryAgain')}</button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="review-page page">
      <div className="review-header">
        <h2>{t('reviewTransactionsTitle')}</h2>
        <button className="btn btn-secondary import-add-more" onClick={openPicker} disabled={loading || saving}>
          <ImagePlus size={16} />
          <span>{t('addMorePictures')}</span>
        </button>
        {pictureInput}
      </div>
      {loadingOverlay}
      {notice && <div className="import-dup-badge import-dup-near import-notice"><span>{notice}</span></div>}

      <p className="text-muted" style={{ fontSize: 13, marginBottom: 12 }}>
        {t('importSummary')
          .replace('{count}', rows.length)
          .replace('{dups}', savedCount)}
      </p>

      <div className="import-toolbar">
        <label className="import-checkbox-label">
          <input type="checkbox" checked={allSelected} onChange={toggleAll} />
          <span>{t('selectAll')}</span>
        </label>
        <span className="text-muted" style={{ fontSize: 12 }}>
          {selectedRows.length}/{rows.length}
        </span>
      </div>

      {rows.map(r => (
        <div key={r._id} className={`import-row${r.selected ? '' : ' import-row-off'}`}>
          <div className="import-row-head">
            <input
              type="checkbox"
              checked={r.selected}
              onChange={e => updateRow(r._id, { selected: e.target.checked })}
            />
            <input
              type="text"
              className="form-input import-merchant"
              value={r.merchant}
              onChange={e => updateRow(r._id, { merchant: e.target.value })}
              placeholder={t('storePlaceholder')}
            />
            <input
              type="number"
              className="form-input import-amount"
              value={r.amount}
              onChange={e => updateRow(r._id, { amount: e.target.value })}
              step="0.01"
              min="0"
              style={{ fontFamily: 'var(--font-mono)' }}
            />
            <select
              className="form-select import-currency"
              value={r.currency}
              onChange={e => updateRow(r._id, { currency: e.target.value })}
            >
              {supportedCurrencies.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            <button className="btn-icon btn-danger" onClick={() => removeRow(r._id)} aria-label="Remove">
              <Trash2 size={16} />
            </button>
          </div>

          {r.duplicate && (
            <div className={`import-dup-badge import-dup-${r.duplicate.level}`}>
              {r.duplicate.level === 'exact' ? <Copy size={13} /> : <AlertTriangle size={13} />}
              <span>
                {(r.duplicate.level === 'exact' ? t('dupExact') : t('dupNear'))
                  .replace('{store}', r.duplicate.receipt.store || t('unknownStore'))
                  .replace('{date}', new Date(r.duplicate.receipt.date).toLocaleDateString())}
              </span>
              {/* A new tab, so the entries on this page are not lost. */}
              <a className="import-dup-link" href={`/receipt/${r.duplicate.receipt.id}`} target="_blank" rel="noreferrer">
                {t('viewExisting')}
              </a>
            </div>
          )}
          {r.repeated && (
            <div className="import-dup-badge import-dup-exact">
              <Copy size={13} />
              <span>{t('repeatedEntry')}</span>
            </div>
          )}
          {r.is_own_transfer && (
            <div className="import-dup-badge import-dup-income">
              <AlertTriangle size={13} />
              <span>{t('ownTransfer')}</span>
            </div>
          )}
          {!r.is_expense && !r.is_own_transfer && (
            <div className="import-dup-badge import-dup-income">
              <AlertTriangle size={13} />
              <span>{t('incomingTransaction')}</span>
            </div>
          )}

          <KindSelector value={r.kind} onChange={k => updateRow(r._id, { kind: k })} t={t} compact />
          <div className="import-row-meta">
            <input
              type="datetime-local"
              className="form-input"
              value={r.date}
              onChange={e => updateRow(r._id, { date: e.target.value, dateInferred: false })}
            />
            {r.dateInferred && (
              <span className="hint-text text-muted" style={{ fontSize: '0.75rem' }}>{t('dateAutoSet')}</span>
            )}
          </div>
          {r.items.length > 0 ? (
            <div className="text-muted" style={{ fontSize: 12 }}>
              {t('entryItems').replace('{n}', r.items.length)}
              {amountGap(r) !== 0 && ` ${t('entryItemsGap').replace('{gap}', `${amountGap(r).toFixed(2)} ${r.currency}`)}`}
            </div>
          ) : <div className="item-row-bottom">
            <select className="form-select" value={r.category_group} onChange={e => handleGroupChange(r._id, e.target.value)}>
              {groups.map(g => (
                <option key={g.name} value={g.name}>{t('categoryGroups')[g.name] || g.name}</option>
              ))}
            </select>
            <select className="form-select" value={r.category} onChange={e => updateRow(r._id, { category: e.target.value })}>
              {(categoriesByGroup[r.category_group] || []).map(c => (
                <option key={c.name} value={c.name}>{t('categoryNames')[c.name] || c.name}</option>
              ))}
            </select>
          </div>}
          {r.raw_description && (
            <div className="text-muted import-raw" title={r.raw_description}>{r.raw_description}</div>
          )}
        </div>
      ))}

      <div className="total-row">
        <span>{t('selectedTotal')}</span>
        <span className="total-amount" style={{ fontFamily: 'var(--font-mono)' }}>
          {selectedTotal}
        </span>
      </div>

      {error && <p className="error-msg">{error}</p>}

      <div className="review-actions">
        <button className="btn btn-ghost" onClick={() => navigate('/')}>{t('discard')}</button>
        <button className="btn btn-primary" onClick={handleSave} disabled={saving || loading || selectedRows.length === 0}>
          {saving ? t('saving') : t('saveTransactions').replace('{n}', selectedRows.length)}
        </button>
      </div>
    </div>
  );
}
