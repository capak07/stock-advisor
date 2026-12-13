/**
 * Shown the moment a page link is clicked, while the server reads the page's data: every page is dynamic, so
 * without this the old page stayed up, looking stuck, until the new one had finished. Next prefetches it with
 * each link, so it needs no request of its own.
 */
export default function Loading() {
  return (
    <main className="page" role="status" aria-busy="true" aria-label="Loading the page" data-testid="page-loading">
      <div className="page-head">
        <div style={{ minWidth: 0, display: 'grid', gap: 10 }}>
          <span className="skeleton" style={{ width: 160, height: 12 }} />
          <span className="skeleton" style={{ width: 220, height: 28 }} />
          <span className="skeleton" style={{ width: 'min(420px, 80vw)', height: 14 }} />
        </div>
      </div>
      <span className="skeleton" style={{ height: 180, borderRadius: 'var(--radius-lg)' }} />
      <span className="skeleton" style={{ height: 120, borderRadius: 'var(--radius-lg)' }} />
    </main>
  )
}
