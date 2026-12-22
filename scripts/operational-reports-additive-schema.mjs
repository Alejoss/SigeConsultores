import { pathToFileURL } from 'node:url';
import { createConnection } from 'mysql2/promise';

// Never ALTER, DROP, copy, or update existing customer records. Shared across years.
const id = 'int NOT NULL AUTO_INCREMENT PRIMARY KEY';
const createdAt = 'timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)';
export const reportTableDefinitions = {
  operationalReports: {
    columns: {
      id, companyId: 'int NOT NULL', sourceProcessId: 'int NOT NULL', responsibleProcessId: 'int NULL',
      clientKey: 'varchar(64) NOT NULL', title: "varchar(255) NOT NULL DEFAULT ''", description: 'text NOT NULL', location: "varchar(255) NOT NULL DEFAULT ''",
      priority: "enum('normal','urgent') NOT NULL DEFAULT 'normal'", status: "enum('draft','sent','received','in_attention','resolved') NOT NULL DEFAULT 'draft'",
      originYear: 'int NOT NULL', originWorkspaceId: 'int NULL', receivedAt: 'timestamp(3) NULL', receivedBy: 'varchar(255) NULL',
      resolvedAt: 'timestamp(3) NULL', resolvedYear: 'int NULL', visitDate: 'date NULL', estimatedSolutionDate: 'date NULL',
      version: 'int NOT NULL DEFAULT 1', createdAt, updatedAt: `${createdAt} ON UPDATE CURRENT_TIMESTAMP(3)`,
    },
    indexes: {
      operational_report_client_key: { unique: true, fields: ['companyId','sourceProcessId','clientKey'] },
      operational_report_source: { fields: ['companyId','sourceProcessId'] },
      operational_report_receiver: { fields: ['companyId','responsibleProcessId'] },
    },
  },
  operationalReportEvents: {
    columns: { id, reportId: 'int NOT NULL', kind: 'varchar(48) NOT NULL', note: 'text NULL', actorName: 'varchar(255) NOT NULL', attentionYear: 'int NOT NULL', clientEventKey: 'varchar(64) NULL', snapshotJson: 'longtext NOT NULL', createdAt },
    indexes: {
      operational_report_event_history: { fields: ['reportId','createdAt'] },
      operational_report_event_key: { unique: true, fields: ['reportId','clientEventKey'] },
    },
  },
  operationalReportFiles: {
    columns: { id, reportId: 'int NOT NULL', fileName: 'varchar(255) NOT NULL', mimeType: 'varchar(100) NOT NULL', fileKey: 'varchar(1024) NOT NULL', contentHash: 'varchar(64) NOT NULL', kind: "enum('request','evidence') NOT NULL", createdAt },
    indexes: { operational_report_file_history: { fields: ['reportId','createdAt'] } },
  },
};
const quote = value => `\`${value}\``;
export function reportCreateTableSql(name) {
  const definition = reportTableDefinitions[name];
  if (!definition) throw new Error('Tabla de Reportes no autorizada.');
  const parts = Object.entries(definition.columns).map(([field, sql]) => `${quote(field)} ${sql}`);
  for (const [key, index] of Object.entries(definition.indexes)) parts.push(`${index.unique ? 'UNIQUE KEY' : 'KEY'} ${quote(key)} (${index.fields.map(quote).join(',')})`);
  return `CREATE TABLE IF NOT EXISTS ${quote(name)} (${parts.join(',\n')}) ENGINE=InnoDB`;
}
async function validate(connection, name) {
  const definition = reportTableDefinitions[name];
  const [columns] = await connection.query('SELECT COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_KEY,EXTRA FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?', [name]);
  if (columns.length !== Object.keys(definition.columns).length) throw new Error(`Esquema incompatible: ${name}; no se convierte ni elimina.`);
  for (const [field, expected] of Object.entries(definition.columns)) {
    const found = columns.find(col => col.COLUMN_NAME === field);
    const type = expected.split(/ NULL| NOT NULL/)[0];
    const actual = found?.COLUMN_TYPE.toLowerCase().replace(/^int\(\d+\)$/, 'int');
    if (!found || actual !== type || found.IS_NULLABLE !== (expected.includes('NOT NULL') ? 'NO' : 'YES') || (field === 'id' && (found.COLUMN_KEY !== 'PRI' || !found.EXTRA.includes('auto_increment')))) throw new Error(`Columna incompatible: ${name}.${field}; esquema intacto.`);
  }
  const [indexes] = await connection.query('SELECT INDEX_NAME,COLUMN_NAME,SEQ_IN_INDEX,NON_UNIQUE FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY INDEX_NAME,SEQ_IN_INDEX', [name]);
  for (const [key, expected] of Object.entries(definition.indexes)) {
    const found = indexes.filter(index => index.INDEX_NAME === key);
    if (found.map(index => index.COLUMN_NAME).join(',') !== expected.fields.join(',') || found.some(index => Number(index.NON_UNIQUE) !== (expected.unique ? 0 : 1))) throw new Error(`Índice incompatible: ${name}.${key}; no se altera.`);
  }
}
export async function extendOperationalReportSchema(connection, report = console.log) {
  const names = Object.keys(reportTableDefinitions);
  const [rows] = await connection.query('SELECT TABLE_NAME name,ENGINE FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?,?,?)', names);
  // Validate EVERY existing table before attempting any new CREATE.
  for (const row of rows) {
    if (row.ENGINE !== 'InnoDB') throw new Error(`Motor incompatible: ${row.name}.`);
    await validate(connection, row.name);
  }
  let added = 0;
  for (const name of names) {
    if (!rows.some(row => row.name === name)) { await connection.query(reportCreateTableSql(name)); added++; }
    await validate(connection, name);
  }
  report(`[operational-reports-schema] 3 tablas compartidas verificadas; ${added} creadas vacías; registros existentes intactos.`);
  return { checked: names.length, added };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL requerido.');
  const target = new URL(process.env.DATABASE_URL);
  if (!(target.hostname === '127.0.0.1' || target.hostname === 'localhost') || !target.pathname.endsWith('_test')) {
    if (process.env.OPERATIONAL_REPORTS_BOOTSTRAP_PRODUCTION !== 'true') throw new Error('Use una base TEST local o autorice expresamente el bootstrap de producción.');
  }
  const connection = await createConnection(process.env.DATABASE_URL);
  try { await extendOperationalReportSchema(connection); } finally { await connection.end(); }
}
