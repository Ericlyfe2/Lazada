/** Moving backdrop for the admin area: drifting colour pools over a slow woven band, after kente cloth. */
export function AdminBackdrop() {
  return (
    <div className="admin-bg" aria-hidden="true">
      <span className="admin-weave" />
      <span className="admin-pool admin-pool-pink" />
      <span className="admin-pool admin-pool-gold" />
      <span className="admin-pool admin-pool-green" />
    </div>
  );
}
