// Custom Better Auth adapter over the repository's SqlDatabase interface.
//
// The built-in Kysely adapter would work but drags Kysely's query builder into the
// bundle; this one only needs prepare/bind/first/all. Better Auth's
// createAdapterFactory handles input, output and where-clause translation, so this
// file deals purely in physical table and column names.
import { createAdapterFactory } from "@better-auth/core/db/adapter";
import type { CleanedWhere } from "@better-auth/core/db/adapter";
import type { SqlDatabase, SqlStatement } from "@/lib/storage/types";

type SqlValue = string | number | null;

// SqlStatement.bind only accepts string | number | null, but Better Auth hands us
// booleans and Dates. Dates go in as ISO strings (SQLite-sortable); booleans as 0/1.
export function toSqlValue(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return value;
  if (typeof value === "string") return value;
  if (Array.isArray(value) || typeof value === "object") return JSON.stringify(value);
  return String(value);
}

const OPERATORS: Record<string, string> = {
  eq: "=",
  ne: "<>",
  lt: "<",
  lte: "<=",
  gt: ">",
  gte: ">=",
};

function selectList(columns: string[] | undefined): string {
  if (!columns?.length) return "*";
  // Whitelist column names: they come from the auth schema, never from a request.
  return columns.map((column) => `"${column.replaceAll('"', '""')}"`).join(", ");
}

function whereClause(where: CleanedWhere[] | undefined): { sql: string; values: SqlValue[] } {
  if (!where?.length) return { sql: "", values: [] };
  const values: SqlValue[] = [];
  // Better Auth groups conditions by connector; AND clauses are the common case.
  const andParts: string[] = [];
  const orParts: string[] = [];
  for (const condition of where) {
    const column = `"${condition.field.replaceAll('"', '""')}"`;
    const operator = (condition.operator ?? "eq").toLowerCase();
    let fragment: string;
    if (operator === "in" || operator === "not_in") {
      const list = Array.isArray(condition.value) ? condition.value : [condition.value];
      if (!list.length) {
        // An empty IN list matches nothing; NOT IN matches everything.
        fragment = operator === "in" ? "0 = 1" : "1 = 1";
      } else {
        fragment = `${column} ${operator === "in" ? "IN" : "NOT IN"} (${list
          .map(() => "?")
          .join(", ")})`;
        for (const item of list) values.push(toSqlValue(item));
      }
    } else if (operator === "contains" || operator === "starts_with" || operator === "ends_with") {
      const raw = String(condition.value ?? "");
      const pattern =
        operator === "contains" ? `%${raw}%` : operator === "starts_with" ? `${raw}%` : `%${raw}`;
      fragment = `${column} LIKE ?`;
      values.push(pattern);
    } else if (condition.value === null) {
      fragment = `${column} IS ${operator === "ne" ? "NOT " : ""}NULL`;
    } else {
      fragment = `${column} ${OPERATORS[operator] ?? "="} ?`;
      values.push(toSqlValue(condition.value));
    }
    (condition.connector === "OR" ? orParts : andParts).push(fragment);
  }
  const clauses: string[] = [];
  if (andParts.length) clauses.push(andParts.join(" AND "));
  if (orParts.length) clauses.push(`(${orParts.join(" OR ")})`);
  return { sql: ` WHERE ${clauses.join(" AND ")}`, values };
}

export function staffAdapter(db: SqlDatabase) {
  return createAdapterFactory({
    config: {
      adapterId: "d1-sql",
      // SQLite/D1 has no native UUID; IDs come from Better Auth's generator.
      supportsNumericIds: false,
      supportsUUIDs: false,
      // D1 statements are atomic individually; no multi-statement transaction is
      // available across the prepare() interface, so run operations sequentially.
      transaction: false,
      // JSON columns are stored as TEXT by toSqlValue.
      supportsJSON: false,
    },
    adapter: ({ getFieldName }) => ({
      async create<T extends Record<string, unknown>>({
        data,
        model,
      }: {
        data: T;
        model: string;
      }): Promise<T> {
        const entries = Object.entries(data);
        const sql =
          entries.length === 0
            ? `INSERT INTO "${model}" DEFAULT VALUES RETURNING *`
            : `INSERT INTO "${model}" (${entries
                .map(([column]) => `"${column.replaceAll('"', '""')}"`)
                .join(", ")}) VALUES (${entries.map(() => "?").join(", ")}) RETURNING *`;
        const statement = db.prepare(sql);
        const row = await statement
          .bind(...entries.map(([, value]) => toSqlValue(value)))
          .first<T>();
        if (!row) throw new Error(`Insert into ${model} returned no row`);
        return row;
      },

      async findOne<T>({
        model,
        where,
        select,
      }: {
        model: string;
        where: CleanedWhere[];
        select?: string[];
      }): Promise<T | null> {
        const clause = whereClause(where);
        const statement = db.prepare(
          `SELECT ${selectList(select)} FROM "${model}"${clause.sql} LIMIT 1`,
        );
        return statement.bind(...clause.values).first<T>();
      },

      async findMany<T>({
        model,
        modelKey,
        where,
        limit,
        select,
        sortBy,
        offset,
      }: {
        model: string;
        modelKey?: string;
        where?: CleanedWhere[];
        limit: number;
        select?: string[];
        sortBy?: { field: string; direction: "asc" | "desc" };
        offset?: number;
      }): Promise<T[]> {
        const clause = whereClause(where);
        let sql = `SELECT ${selectList(select)} FROM "${model}"${clause.sql}`;
        if (sortBy?.field) {
          // The factory transforms `where` fields but passes sortBy through in
          // schema field names (e.g. createdAt); map it to the physical column.
          const field = modelKey
            ? getFieldName({ model: modelKey, field: sortBy.field })
            : sortBy.field;
          const column = `"${field.replaceAll('"', '""')}"`;
          sql += ` ORDER BY ${column} ${sortBy.direction === "desc" ? "DESC" : "ASC"}`;
        }
        if (limit) sql += ` LIMIT ${Math.max(0, Math.trunc(limit))}`;
        if (offset) sql += ` OFFSET ${Math.max(0, Math.trunc(offset))}`;
        const statement = db.prepare(sql);
        return statement
          .bind(...clause.values)
          .all<T>()
          .then((result) => result.results ?? []);
      },

      async count({ model, where }: { model: string; where?: CleanedWhere[] }): Promise<number> {
        const clause = whereClause(where);
        const statement = db.prepare(`SELECT COUNT(*) AS count FROM "${model}"${clause.sql}`);
        const row = await statement.bind(...clause.values).first<{ count: number | string }>();
        return Number(row?.count ?? 0);
      },

      async update<T>({
        model,
        where,
        update,
      }: {
        model: string;
        where: CleanedWhere[];
        update: T;
      }): Promise<T | null> {
        const assignments = Object.entries(update as Record<string, unknown>);
        if (assignments.length === 0) return null;
        const clause = whereClause(where);
        const statement = db.prepare(
          `UPDATE "${model}" SET ${assignments
            .map(([column]) => `"${column.replaceAll('"', '""')}" = ?`)
            .join(", ")}${clause.sql} RETURNING *`,
        );
        return statement
          .bind(...assignments.map(([, value]) => toSqlValue(value)), ...clause.values)
          .first<T>();
      },

      async updateMany({
        model,
        where,
        update,
      }: {
        model: string;
        where: CleanedWhere[];
        update: Record<string, unknown>;
      }): Promise<number> {
        const assignments = Object.entries(update);
        if (assignments.length === 0) return 0;
        const clause = whereClause(where);
        const statement = db.prepare(
          `UPDATE "${model}" SET ${assignments
            .map(([column]) => `"${column.replaceAll('"', '""')}" = ?`)
            .join(", ")}${clause.sql} RETURNING *`,
        );
        const result = await statement
          .bind(...assignments.map(([, value]) => toSqlValue(value)), ...clause.values)
          .all<Record<string, unknown>>();
        return result.results?.length ?? 0;
      },

      async delete({ model, where }: { model: string; where: CleanedWhere[] }): Promise<void> {
        const clause = whereClause(where);
        const statement = db.prepare(`DELETE FROM "${model}"${clause.sql}`);
        await statement.bind(...clause.values).all();
      },

      async deleteMany({
        model,
        where,
      }: {
        model: string;
        where: CleanedWhere[];
      }): Promise<number> {
        const clause = whereClause(where);
        const statement = db.prepare(`DELETE FROM "${model}"${clause.sql} RETURNING *`);
        const result = await statement.bind(...clause.values).all<Record<string, unknown>>();
        return result.results?.length ?? 0;
      },
    }),
  });
}

export type { SqlDatabase, SqlStatement };
