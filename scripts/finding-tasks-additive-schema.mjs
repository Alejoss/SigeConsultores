import { pathToFileURL } from 'node:url';
import { createConnection } from 'mysql2/promise';

// Original task text and existing links remain on operationalFindings. This
// bootstrap creates EMPTY additional-task tables only, including closed years.
// No DROP/ALTER/DML and no source-row migration are needed.
const definition = `(
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  companyId INT NOT NULL,
  findingId INT NOT NULL,
  closureTask TEXT NOT NULL,
  referenceResponsible VARCHAR(255) NULL,
  targetDate DATE NULL,
  orderIndex INT NOT NULL DEFAULT 0,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB`;
const expected = {
  id: ['int', 'NO'], companyId: ['int', 'NO'], findingId: ['int', 'NO'],
  closureTask: ['text', 'NO'], referenceResponsible: ['varchar', 'YES'],
  targetDate: ['date', 'YES'], orderIndex: ['int', 'NO'],
  createdAt: ['timestamp', 'NO'], updatedAt: ['timestamp', 'NO'],
};

export async function extendFindingTaskSchema(connection, report = console.log) {
  const [sources] = await connection.query("SELECT TABLE_NAME name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=DATABASE() AND (TABLE_NAME='operationalFindings' OR TABLE_NAME LIKE 'aw\\_%\\_operationalFindings') ORDER BY TABLE_NAME");
  // Validate the complete catalogue BEFORE executing any DDL.
  const names = sources.map(({ name }) => {
    if (!/^(operationalFindings|aw_[1-9][0-9]*_operationalFindings)$/.test(name)) throw new Error('Nombre inesperado de hallazgos; esquema intacto.');
    return name.replace(/operationalFindings$/, 'operationalFindingTasks');
  });
  const [existing] = await connection.query("SELECT TABLE_NAME name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=DATABASE() AND (TABLE_NAME='operationalFindingTasks' OR TABLE_NAME LIKE 'aw\\_%\\_operationalFindingTasks')");
  const known = new Set(existing.map(row => row.name));
  let added = 0;
  for (const name of names) {
    if (!known.has(name)) {
      await connection.query(`CREATE TABLE IF NOT EXISTS \`${name}\` ${definition}`);
      added++;
    }
    const [columns] = await connection.query('SELECT COLUMN_NAME,DATA_TYPE,IS_NULLABLE,COLUMN_TYPE,COLUMN_KEY,EXTRA FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?', [name]);
    const found = new Map(columns.map(col => [col.COLUMN_NAME, col]));
    if (found.size !== Object.keys(expected).length || columns.length !== found.size) throw new Error(`Esquema de tareas incompatible: ${name}; no se convierte ni elimina.`);
    for (const [field, [type, nullable]] of Object.entries(expected)) {
      const col = found.get(field);
      if (!col || col.DATA_TYPE !== type || col.IS_NULLABLE !== nullable || /unsigned/i.test(col.COLUMN_TYPE) || (field === 'referenceResponsible' && col.COLUMN_TYPE !== 'varchar(255)') || (field === 'id' && (col.COLUMN_KEY !== 'PRI' || !/auto_increment/i.test(col.EXTRA)))) throw new Error(`Columna de tareas incompatible: ${name}.${field}`);
    }
    if (added && added % 25 === 0) report(`[finding-tasks-schema] ${added} tablas adicionales creadas vacías.`);
  }
  report(`[finding-tasks-schema] ${names.length} tablas verificadas; ${added} creadas vacías; originales intactos.`);
  return { checked: names.length, added };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL requerido.');
  const connection = await createConnection(process.env.DATABASE_URL);
  try { await extendFindingTaskSchema(connection); }
  finally { await connection.end(); }
}
