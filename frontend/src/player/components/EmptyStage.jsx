/**
 * Empty library view displayed when no completed songs exist.
 */
export default function EmptyStage({ isLoading, onRefresh, t }) {
  return (
    <div className="amll-empty-stage">
      <div className="amll-empty-card">
        <span className="material-icons-outlined amll-empty-icon" aria-hidden="true">
          library_music
        </span>
        <h1 className="amll-empty-title">{t('player.stageEmptyTitle')}</h1>
        <p className="amll-empty-desc">{t('player.stageEmptyDesc')}</p>
        <button
          type="button"
          className="amll-primary-pill-btn"
          onClick={onRefresh}
          disabled={isLoading}
        >
          <span
            className={`material-icons ${isLoading ? 'amll-spin' : ''}`}
            aria-hidden="true"
          >
            refresh
          </span>
          <span>{t('player.refreshBtn')}</span>
        </button>
      </div>
    </div>
  );
}
