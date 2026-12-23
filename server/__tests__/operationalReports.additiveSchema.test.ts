import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { operationalReports, operationalReportEvents, operationalReportFiles } from "../../drizzle/schema";
import { extendOperationalReportSchema, reportCreateTableSql, reportTableDefinitions } from "../../scripts/operational-reports-additive-schema.mjs";

const definitions: Record<string, {
  columns: Record<string, string>;
  indexes: Record<string, { unique?: boolean; fields: string[] }>;
}> = reportTableDefinitions;

function fakeConnection(initial: string[] = [], incompatible = false, engine = "InnoDB") {
  const existing = new Set(initial);
  const calls: string[] = [];
  return { calls, query: async (sql: string, args: string[] = []) => {
    calls.push(sql);
    if (sql.includes("INFORMATION_SCHEMA.TABLES"))
      return [[...existing].map(name => ({ name, ENGINE: engine })), []];
    if (sql.startsWith("CREATE TABLE")) {
      const name = /CREATE TABLE IF NOT EXISTS `([^`]+)`/.exec(sql)?.[1];
      if (!name || !definitions[name]) throw new Error("Tabla no autorizada");
      existing.add(name);
      return [[], []];
    }
    if (sql.includes("INFORMATION_SCHEMA.COLUMNS"))
      return [Object.entries(definitions[args[0]].columns).map(([name, expected]) => ({
        COLUMN_NAME: name,
        COLUMN_TYPE: incompatible && name === "id" ? "varchar(50)" : expected.split(/ NULL| NOT NULL/)[0],
        IS_NULLABLE: expected.includes("NOT NULL") ? "NO" : "YES",
        COLUMN_KEY: name === "id" ? "PRI" : "",
        EXTRA: name === "id" ? "auto_increment" : "",
      })), []];
    if (sql.includes("INFORMATION_SCHEMA.STATISTICS"))
      return [Object.entries(definitions[args[0]].indexes).flatMap(([name, index]) => index.fields.map((field, offset) => ({
        INDEX_NAME: name, COLUMN_NAME: field, SEQ_IN_INDEX: offset + 1, NON_UNIQUE: index.unique ? 0 : 1,
      }))), []];
    throw new Error("SQL no autorizado en prueba");
  } };
}

describe("Bootstrap compartido aditivo de Reportes", () => {
  it("crea sólo las tres tablas nuevas y repetirlo no altera registros", async () => {
    const connection = fakeConnection();
    await expect(extendOperationalReportSchema(connection, () => {})).resolves.toEqual({ checked: 3, added: 3 });
    expect(connection.calls.filter(sql => sql.startsWith("CREATE TABLE"))).toHaveLength(3);
    connection.calls.length = 0;
    await expect(extendOperationalReportSchema(connection, () => {})).resolves.toEqual({ checked: 3, added: 0 });
    expect(connection.calls.every(sql => sql.startsWith("SELECT"))).toBe(true);
    expect(() => reportCreateTableSql("companies")).toThrow("no autorizada");
  });
  it("mantiene la precisión de milisegundos en el SQL Drizzle y el bootstrap MySQL", () => {
    const dialect = new MySqlDialect();
    for (const table of [operationalReports, operationalReportEvents, operationalReportFiles]) {
      expect(table.createdAt.getSQLType()).toBe("timestamp(3)");
      expect(dialect.sqlToQuery(table.createdAt.default!).sql).toBe("CURRENT_TIMESTAMP(3)");
    }
    expect(operationalReports.updatedAt.getSQLType()).toBe("timestamp(3)");
    expect(operationalReports.updatedAt.hasOnUpdateNow).toBeFalsy();
    expect(dialect.sqlToQuery(operationalReports.updatedAt.default!).sql)
      .toBe("CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)");
    expect(reportCreateTableSql("operationalReports"))
      .toContain("`updatedAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)");
  });
  it("valida todos los esquemas presentes antes de cualquier CREATE y rechaza incompatibilidad", async () => {
    const connection = fakeConnection(["operationalReports"], true);
    await expect(extendOperationalReportSchema(connection, () => {})).rejects.toThrow("Columna incompatible");
    expect(connection.calls.every(sql => sql.startsWith("SELECT"))).toBe(true);
  });
  it("rechaza un motor distinto sin intentar convertir ni borrar tablas", async () => {
    const connection = fakeConnection(["operationalReports"], false, "MyISAM");
    await expect(extendOperationalReportSchema(connection, () => {})).rejects.toThrow("Motor incompatible");
    expect(connection.calls.every(sql => sql.startsWith("SELECT"))).toBe(true);
  });
  it("producción conserva el volumen histórico y ejecuta el bootstrap antes del servidor, con push general desactivado", () => {
    const entry = readFileSync(new URL("../../docker/entrypoint.sh", import.meta.url), "utf8");
    const compose = readFileSync(new URL("../../docker-compose.prod.yml", import.meta.url), "utf8");
    const position = entry.indexOf("OPERATIONAL_REPORTS_BOOTSTRAP_PRODUCTION=true node scripts/operational-reports-additive-schema.mjs");
    expect(position).toBeGreaterThan(-1);
    expect(position).toBeLessThan(entry.indexOf("exec node dist/index.js"));
    expect(compose).toMatch(/RUN_DB_PUSH_ON_STARTUP:\s*"false"/);
    expect(compose).toContain("mysql_staging_data:/var/lib/mysql");
  });
});
