export default function Loading() {
  return (
    <section className="loading" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>
      <div className="loading-hero" aria-hidden="true">
        <div className="skeleton skeleton-line short" />
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-title narrow" />
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line medium" />
        <div className="loading-actions">
          <div className="skeleton skeleton-button" />
          <div className="skeleton skeleton-button" />
        </div>
      </div>
      <div className="skeleton skeleton-panel" aria-hidden="true" />
    </section>
  );
}
