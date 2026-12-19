interface AboutModalProps {
  open: boolean;
  onClose: () => void;
}

export function AboutModal({ open, onClose }: AboutModalProps) {
  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="about-title"
      onClick={onClose}
    >
      <div className="modal-dialog" onClick={(e) => e.stopPropagation()}>
        <h2 id="about-title" className="modal-title">
          About ScholarOS
        </h2>
        <p className="secondary" style={{ margin: 0, lineHeight: 1.6 }}>
          ScholarOS is a modular AI research workspace combining conversational chat, multi-stage
          literature synthesis, hybrid keyword and semantic retrieval (RRF), and extensible plugins.
        </p>
        <div className="kv-list">
          <div className="kv-row">
            <span className="kv-key">Version</span>
            <span className="kv-val tabular">1.0.0</span>
          </div>
          <div className="kv-row">
            <span className="kv-key">Storage</span>
            <span className="kv-val">In-memory session</span>
          </div>
          <div className="kv-row">
            <span className="kv-key">License</span>
            <span className="kv-val">Apache-2.0</span>
          </div>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
