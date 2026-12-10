import React, { useState, useEffect } from 'react';
import { useDesignStore } from '../store/useDesignStore';
import { exportRaster, exportSvg, exportPdf, exportPdfMultiPage, RasterFormat } from '../export/exporters';
import { imageCache } from '../canvas/imageCache';
import { ui } from '../ui';
import { T } from '../theme';
import Icon from './Icon';

// Prototype/HTML export lives in its own Prototype section — not a format here.
type Fmt = 'png' | 'jpeg' | 'webp' | 'svg' | 'pdf';
const RASTER: Fmt[] = ['png', 'jpeg', 'webp'];
const FMT_LABEL: Record<Fmt, string> = {
  png: 'PNG', jpeg: 'JPG', webp: 'WEBP', svg: 'SVG', pdf: 'PDF',
};

export default function ExportDialog() {
  const { exportOpen, setExportOpen, file, activePage, selectedIds, showToast } = useDesignStore();
  const [format, setFormat] = useState<Fmt>('png');
  const [scale, setScale] = useState(2);
  const [target, setTarget] = useState<'page' | 'selection'>('selection');
  const [pdfMode, setPdfMode] = useState<'single' | 'frames'>('single');
  const [busy, setBusy] = useState(false);
  // True only when the mousedown began on the backdrop itself — a drag that starts
  // inside the dialog and releases on the backdrop must not dismiss it.
  const downOnOverlay = React.useRef(false);

  // Escape closes the dialog (same behaviour as PreferencesDialog).
  useEffect(() => {
    if (!exportOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setExportOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [exportOpen, setExportOpen]);

  if (!exportOpen) return null;
  const page = activePage();
  if (!page || !file) return null;

  const hasSelection = selectedIds.size > 0;
  const ids = target === 'selection' && hasSelection ? [...selectedIds] : undefined;
  const isRaster = RASTER.includes(format);

  const doExport = async () => {
    setBusy(true);
    try {
      let res: { saved: boolean } | undefined;
      if (isRaster) {
        res = await exportRaster(file, page, scale, ids, imageCache, format as RasterFormat);
      } else if (format === 'svg') {
        res = await exportSvg(file, page, ids);
      } else if (format === 'pdf') {
        res = pdfMode === 'frames'
          ? await exportPdfMultiPage(file, page, imageCache)
          : await exportPdf(file, page, ids, imageCache);
      }
      if (res?.saved) showToast(`Exported ${FMT_LABEL[format]}`);
      // cancelled (saved:false) → no toast
    } catch (e) {
      showToast(`Export failed: ${(e as Error)?.message ?? e}`);
    } finally {
      setBusy(false);
      setExportOpen(false);
    }
  };

  const seg = (active: boolean, disabled = false): React.CSSProperties => ({
    ...ui.segBtn, padding: '0 8px',
    ...(active ? { background: T.accentSoft, color: T.accentTextOnSoft } : {}),
    ...(disabled ? { opacity: 0.4, cursor: 'default' } : {}),
  });

  return (
    // Close only when the press started AND ended on the backdrop — a drag that starts
    // inside the dialog and releases on the backdrop must not dismiss it.
    <div
      style={ui.overlay}
      onMouseDown={e => { downOnOverlay.current = e.target === e.currentTarget; }}
      onClick={e => { if (downOnOverlay.current && e.target === e.currentTarget) setExportOpen(false); }}
    >
      <div style={{ ...ui.dialog, width: 320 }}>
        <div style={ui.dialogHeader}>
          <span style={{ flex: 1 }}>Export</span>
          <button style={ui.iconBtn} className="hover-fill" title="Close" onClick={() => setExportOpen(false)}>
            <Icon name="close" size={16} />
          </button>
        </div>

        <div style={ui.dialogBody}>
          {/* Target */}
          <div style={field}>
            <span style={ui.label}>Target</span>
            <div style={ui.segGroup}>
              <button style={seg(target === 'selection', !hasSelection)}
                disabled={!hasSelection}
                onClick={() => setTarget('selection')}>
                Selection{hasSelection ? ` (${selectedIds.size})` : ''}
              </button>
              <button style={seg(target === 'page')}
                onClick={() => setTarget('page')}>Whole page</button>
            </div>
          </div>

          {/* Format */}
          <div style={field}>
            <span style={ui.label}>Format</span>
            <div style={ui.segGroup}>
              {(['png', 'jpeg', 'webp', 'svg', 'pdf'] as Fmt[]).map(f => (
                <button key={f} style={seg(format === f)}
                  onClick={() => setFormat(f)}>{FMT_LABEL[f]}</button>
              ))}
            </div>
          </div>

          {/* Scale (raster formats) */}
          {isRaster && (
            <div style={field}>
              <span style={ui.label}>Scale</span>
              <div style={ui.segGroup}>
                {[1, 2, 3, 4].map(sc => (
                  <button key={sc} style={seg(scale === sc)}
                    onClick={() => setScale(sc)}>{sc}×</button>
                ))}
              </div>
            </div>
          )}

          {/* PDF page mode */}
          {format === 'pdf' && (
            <div style={field}>
              <span style={ui.label}>PDF pages</span>
              <div style={ui.segGroup}>
                <button style={seg(pdfMode === 'single')}
                  onClick={() => setPdfMode('single')}>Single page</button>
                <button style={seg(pdfMode === 'frames')}
                  onClick={() => setPdfMode('frames')}>One page per frame</button>
              </div>
            </div>
          )}
        </div>

        <div style={ui.dialogFooter}>
          <button style={ui.secondaryBtn} onClick={() => setExportOpen(false)}>Cancel</button>
          <button style={{ ...ui.primaryBtn, opacity: busy ? 0.6 : 1 }} onClick={doExport} disabled={busy}>
            {busy ? 'Exporting…' : `Export ${FMT_LABEL[format]}`}
          </button>
        </div>
      </div>
    </div>
  );
}

const field: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8 };
