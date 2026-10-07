/**
 * Minimal RFC 4180 CSV: fields containing a comma, quote, or newline are
 * quoted; embedded quotes are doubled.
 */
export function csvField(value: string | number): string {
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function serializeCsv(
  rows: readonly (readonly (string | number)[])[],
): string {
  return rows.map((r) => r.map(csvField).join(",")).join("\r\n");
}

/** RFC 4180 parser; tolerates LF, CR, and CRLF line endings. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"' && field === "") {
      // Field-start check: a mid-field quote in a hand-edited export is a
      // literal, so one stray quote can't desync the parser.
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Toggl duration "HH:MM:SS" to exact seconds; null when malformed. */
export function parseHms(value: string): number | null {
  const m = /^(\d+):(\d{1,2}):(\d{1,2})$/.exec(value.trim());
  // Range check: "99:99:99" matches the shape but is nonsense seconds.
  if (!m || Number(m[2]) > 59 || Number(m[3]) > 59 || Number(m[1]) > 23 * 100) {
    return null;
  }
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}
