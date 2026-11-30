const queries = {
  services: [
    "services",
    "id,code,name,description,base_price_kopecks,currency,duration_minutes,is_active,revision",
  ],
  tasks: ["tasks", "id,title,status,due_at,inquiry_id,revision"],
  work: ["inquiries", "id,description,status,received_at,customer_id,revision"],
  schedule: ["appointments", "id,starts_at,ends_at,status,inquiry_id,revision"],
  results: ["work_orders", "id,number,status,completed_at,revision"],
};

// Only columns used by the current screen are included in the operator context.
// A selected card is included even if it predates the recent rows.
export function operatorRecords(db, tab, record) {
  const records = {};
  for (const source of new Set([tab.id, ...tab.sources])) {
    if (!Object.hasOwn(queries, source)) continue;
    const [table, columns] = queries[source];
    const rows = db.prepare("SELECT " + columns + " FROM " + table + " ORDER BY rowid DESC LIMIT 25").all();
    if (record && !rows.some((row) => row.id === record)) {
      const card = db.prepare("SELECT " + columns + " FROM " + table + " WHERE id=?").get(record);
      if (card) rows.unshift(card);
    }
    records[source] = rows;
  }
  return records;
}
