// Postgres through psql: the command that runs a query, and what it prints
// read back into tables. Imports nothing, so the tests run it under node.

export const MARK = "@@herdr-db-client@@";
export const NULL = "␀"; // how psql is told to print NULL, never a value of its own

// The statements of a SQL text, split at the semicolons that end them:
// not inside quotes ('', "", E'', $tag$ $tag$) or comments (--, /* */).
export function splitStatements(sql) {
  const out = [];
  let start = 0, i = 0;
  const text = String(sql);
  const push = (end) => { const s = text.slice(start, end).trim(); if (s && !/^(--[^\n]*\n?|\/\*[\s\S]*?\*\/|\s)*$/.test(s)) out.push(s); };
  while (i < text.length) {
    const c = text[i], next = text[i + 1];
    if (c === "-" && next === "-") { const nl = text.indexOf("\n", i); i = nl < 0 ? text.length : nl + 1; continue; }
    if (c === "/" && next === "*") {
      let depth = 1; i += 2;
      while (i < text.length && depth) {
        if (text[i] === "/" && text[i + 1] === "*") { depth++; i += 2; } else if (text[i] === "*" && text[i + 1] === "/") { depth--; i += 2; } else i++;
      }
      continue;
    }
    if (c === "'" ) {
      const escapes = /[eE]/.test(text[i - 1] ?? "") && !/\w/.test(text[i - 2] ?? "");
      i++;
      while (i < text.length) {
        if (escapes && text[i] === "\\") { i += 2; continue; }
        if (text[i] === "'") { if (text[i + 1] === "'") { i += 2; continue; } break; }
        i++;
      }
      i++;
      continue;
    }
    if (c === '"') { i++; while (i < text.length && !(text[i] === '"' && text[i + 1] !== '"')) i += text[i] === '"' ? 2 : 1; i++; continue; }
    if (c === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i));
      if (m && !/\w/.test(text[i - 1] ?? "")) {
        const end = text.indexOf(m[0], i + m[0].length);
        i = end < 0 ? text.length : end + m[0].length;
        continue;
      }
    }
    if (c === ";") { push(i); start = i + 1; }
    i++;
  }
  push(text.length);
  return out;
}

// RFC 4180 CSV, as psql --csv writes it: quoted fields may hold commas,
// quotes ("") and line breaks.
export function parseCSV(text) {
  const rows = [];
  let row = [], field = "", quoted = false, i = 0, any = false;
  const s = String(text);
  while (i < s.length) {
    const c = s[i];
    if (quoted) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i += 2; continue; } quoted = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"') { quoted = true; any = true; i++; continue; }
    if (c === ",") { row.push(field); field = ""; any = true; i++; continue; }
    if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = ""; any = false; i++; continue;
    }
    field += c; any = true; i++;
  }
  if (any || field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// What one statement printed: a table (header, then rows), or a command's
// tag ("UPDATE 3").
export function readResult(text) {
  const trimmed = String(text).replace(/\n$/, "");
  if (/^[A-Z][A-Z ]*( \d+)*$/.test(trimmed) && !trimmed.includes("\n")) return { tag: trimmed };
  if (trimmed === "") return { tag: "" };
  const [columns = [], ...rows] = parseCSV(trimmed + "\n");
  return { columns, rows: rows.map((r) => r.map((v) => (v === NULL ? null : v))) };
}

// The results of a run: one per statement, split at the markers.
export function readRun(stdout, statements) {
  // Each finished statement is followed by its marker; one that failed has none.
  const parts = String(stdout).split(`${MARK}\n`);
  return statements.slice(0, parts.length - 1).map((statement, k) => ({ statement, ...readResult(parts[k]) }));
}

export const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;
export const quoteLiteral = (value) => `'${String(value).replace(/'/g, "''")}'`;

// The shell script that runs psql: the password comes from the keychain into
// PGPASSWORD, never onto a command line; the session is read-only unless the
// connection allows writes. Arguments: $1 keychain service, $2 account,
// $3 keychain file ("" for the usual ones), $4 read-only (1 or 0), then psql
// and its arguments.
export const PSQL_SCRIPT = [
  'service="$1" account="$2" keychain="$3" readonly="$4"; shift 4',
  'pw=""',
  'if [ -n "$account" ] && [ -n "$keychain" ]; then pw=$(security find-generic-password -s "$service" -a "$account" -w "$keychain" 2>/dev/null); elif [ -n "$account" ]; then pw=$(security find-generic-password -s "$service" -a "$account" -w 2>/dev/null); fi',
  '[ -n "$pw" ] && export PGPASSWORD="$pw"',
  'opts="-c statement_timeout=60000"',
  '[ "$readonly" = 1 ] && opts="$opts -c default_transaction_read_only=on"',
  'PGOPTIONS="$opts" PGCONNECT_TIMEOUT=10 PGAPPNAME=herdr-db-client exec "$@"',
].join("\n");

// The argv for `sh` that runs statements on a connection, one marker after each.
export function psqlArgs({ psql, uri, statements, readOnly = true, service = "herdr-db-client", account = "", keychain = "" }) {
  const args = ["-c", PSQL_SCRIPT, "sh", service, account, keychain, readOnly ? "1" : "0", psql, "-X", "-w", "--csv", "-P", `null=${NULL}`, "-v", "ON_ERROR_STOP=1", "-d", uri];
  for (const s of statements) args.push("-c", s, "-c", `\\echo ${MARK}`);
  return args;
}

// A postgres:// URI with its password taken out, and the password.
export function splitPassword(uri) {
  const u = new URL(uri);
  const password = decodeURIComponent(u.password);
  u.password = "";
  return { uri: u.toString(), password };
}

// The queries the browser runs.
export const TABLES_SQL = "select table_schema, table_name, table_type from information_schema.tables where table_schema not in ('pg_catalog', 'information_schema') and table_schema not like 'pg_toast%' order by 1, 2";
export const columnsSQL = (schema, table) => `select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = ${quoteLiteral(schema)} and table_name = ${quoteLiteral(table)} order by ordinal_position`;
export const browseSQL = (schema, table, limit, offset) => `select * from ${quoteIdent(schema)}.${quoteIdent(table)} limit ${Math.max(1, Math.floor(limit))} offset ${Math.max(0, Math.floor(offset))}`;
export const countSQL = (schema, table) => `select count(*) from ${quoteIdent(schema)}.${quoteIdent(table)}`;
