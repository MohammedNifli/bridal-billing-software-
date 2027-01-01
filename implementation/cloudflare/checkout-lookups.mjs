export async function checkoutLookup(db, url) {
  if (url.pathname === "/api/documents") {
    const { results } = await db.prepare(`SELECT * FROM documents WHERE source_id = ? ORDER BY issued_at DESC`)
      .bind(url.searchParams.get("sourceId") ?? "").all();
    const documents = results.map(row => ({ ...row, business_snapshot: JSON.parse(row.business_snapshot),
      line_snapshot: JSON.parse(row.line_snapshot), totals_snapshot: JSON.parse(row.totals_snapshot) }));
    return { documents };
  }

  if (url.pathname === "/api/documents/printer") return { configured: false, mode: "lan" };
  return null;
}
