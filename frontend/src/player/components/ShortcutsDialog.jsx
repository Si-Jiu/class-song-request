const SHORTCUT_ITEMS = [
  { keys: ['Space', 'K'], labelKey: 'shortcuts.playPause' },
  { keys: ['←', '→'], labelKey: 'shortcuts.seek' },
  { keys: ['P', 'N'], labelKey: 'shortcuts.prevNext' },
  { keys: ['↑', '↓'], labelKey: 'shortcuts.volume' },
  { keys: ['M'], labelKey: 'shortcuts.mute' },
  { keys: ['L'], labelKey: 'shortcuts.loop' },
  { keys: ['F'], labelKey: 'shortcuts.fullscreen' },
  { keys: ['G'], labelKey: 'shortcuts.lyrics' },
  { keys: ['Q'], labelKey: 'shortcuts.playlist' },
];

/**
 * Keyboard shortcuts modal dialog.
 */
export default function ShortcutsDialog({ open, onClose, t }) {
  if (!open) return null;

  return (
    <div
      className="amll-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        className="amll-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="amll-shortcuts-title"
      >
        <div className="amll-modal-header">
          <h2 id="amll-shortcuts-title" className="amll-modal-title">
            {t('shortcuts.headline')}
          </h2>
          <button
            type="button"
            className="amll-icon-btn"
            onClick={onClose}
            aria-label={t('common.close')}
          >
            <span className="material-icons" aria-hidden="true">close</span>
          </button>
        </div>

        <div className="amll-shortcuts-grid">
          {SHORTCUT_ITEMS.map((item) => (
            <div key={item.labelKey} className="amll-shortcut-row">
              <span className="amll-shortcut-keys">
                {item.keys.map((k, idx) => (
                  <span key={k} className="amll-key-wrap">
                    {idx > 0 && <span className="amll-key-sep">/</span>}
                    <kbd>{k}</kbd>
                  </span>
                ))}
              </span>
              <span className="amll-shortcut-desc">{t(item.labelKey)}</span>
            </div>
          ))}
        </div>

        <div className="amll-modal-footer">
          <button type="button" className="amll-primary-pill-btn" onClick={onClose}>
            {t('common.gotIt')}
          </button>
        </div>
      </div>
    </div>
  );
}
