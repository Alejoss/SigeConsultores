import { pathToFileURL } from 'node:url';
import { createConnection } from 'mysql2/promise';

// Canonical global course tables, never annual namespaced or backfilled.
export const COURSE_INTERACTIVE_TABLES = [
  { name: 'courseInteractiveProgress', columns: [
    ['workerId','int',false], ['lessonId','int',false], ['contentVersion','varchar(64)',false], ['companyId','int',false], ['progressJson','longtext',false], ['startedAt','timestamp(3)',false,'CURRENT_TIMESTAMP(3)'], ['updatedAt','timestamp(3)',false,'CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)'],
  ], primary: ['workerId','lessonId','contentVersion'], indexes: [['course_interactive_progress_company',false,['companyId']]] },
  { name: 'courseEvaluationAttempts', columns: [
    ['id','int',false, 'AUTO_INCREMENT'], ['workerId','int',false], ['companyId','int',false], ['lessonId','int',false], ['contentVersion','varchar(64)',false], ['requestId','varchar(36)',true], ['attemptNumber','int',false], ['startedAt','timestamp(3)',false], ['finishedAt','timestamp(3)',false], ['completedScreens','int',false], ['answersJson','longtext',false], ['correctCount','int',false], ['questionCount','int',false], ['scoreTenths','int',false], ['passed','tinyint(1)',false], ['responseJson','longtext',false],
  ], primary: ['id'], indexes: [['course_evaluation_attempt_retry',true,['workerId','lessonId','requestId']], ['course_evaluation_attempt_ordinal',true,['workerId','lessonId','attemptNumber']], ['course_evaluation_attempt_company',false,['companyId']]] },
  { name: 'courseInteractiveAssets', columns: [
    ['id','int',false,'AUTO_INCREMENT'], ['moduleId','int',false], ['ownerScope','varchar(48)',false], ['name','varchar(100)',false], ['storageKey','varchar(500)',false], ['contentType','varchar(32)',false], ['sizeBytes','int',false], ['createdByAccountId','int',false], ['createdAt','timestamp(3)',false,'CURRENT_TIMESTAMP(3)'],
  ], primary: ['id'], indexes: [['course_interactive_asset_name',true,['moduleId','ownerScope','name']]] },
  { name: 'courseInteractiveCertificateSnapshots', columns: [
    ['workerId','int',false], ['kind',"enum('capacitacion','modulo','campo')",false], ['targetId','int',false], ['companyId','int',false], ['code','varchar(32)',false], ['snapshotJson','longtext',false], ['issuedAt','timestamp(3)',false],
  ], primary: ['workerId','kind','targetId'], indexes: [['course_interactive_certificate_code',true,['code']]] },
];
function createSql(table) {
  const columns = table.columns.map(([name,type,nullable,extra]) => `  \`${name}\` ${type.toUpperCase().startsWith('ENUM') ? type : type.toUpperCase()} ${nullable ? 'NULL' : 'NOT NULL'}${extra ? extra === 'AUTO_INCREMENT' ? ' AUTO_INCREMENT' : ` DEFAULT ${extra}` : ''}`);
  columns.push(`  PRIMARY KEY (${table.primary.map(name => `\`${name}\``).join(', ')})`);
  for (const [name,unique,cols] of table.indexes) columns.push(`  ${unique ? 'UNIQUE ' : ''}KEY \`${name}\` (${cols.map(col => `\`${col}\``).join(', ')})`);
  return `CREATE TABLE IF NOT EXISTS \`${table.name}\` (\n${columns.join(',\n')}\n) ENGINE=InnoDB`;
}
export const COURSE_INTERACTIVE_SCHEMA = COURSE_INTERACTIVE_TABLES.map(createSql).join(';\n\n') + ';\n';
const normalizedType = value => String(value).toLowerCase().replace(/^int\(\d+\)$/, 'int');
export async function ensureCourseInteractiveSchema(connection, report = console.log) {
  let created = 0;
  for (const table of COURSE_INTERACTIVE_TABLES) {
    const [exists] = await connection.query('SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?', [table.name]);
    if (!exists.length) { await connection.query(createSql(table)); created++; }
    const [engine] = await connection.query('SELECT ENGINE engine FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?', [table.name]);
    if (engine[0]?.engine !== 'InnoDB') throw new Error(`${table.name}: motor incompatible; no se altera ni elimina.`);
    const [columns] = await connection.query('SELECT COLUMN_NAME name, COLUMN_TYPE fullType, IS_NULLABLE nullable, COLUMN_DEFAULT defaultValue, EXTRA extra FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION', [table.name]);
    if (columns.length !== table.columns.length || columns.some((col,i) => {
      const [name,type,nullable,extra] = table.columns[i];
      if (col.name !== name || normalizedType(col.fullType) !== type || col.nullable !== (nullable ? 'YES' : 'NO')) return true;
      const actualExtra = String(col.extra || '').toLowerCase();
      if (extra === 'AUTO_INCREMENT') return !actualExtra.includes('auto_increment');
      if (actualExtra.includes('auto_increment')) return true;
      const hasUpdate = /on update current_timestamp\(3\)/i.test(actualExtra);
      if (hasUpdate !== Boolean(extra?.includes('ON UPDATE'))) return true;
      return extra?.startsWith('CURRENT_TIMESTAMP') ? String(col.defaultValue).toLowerCase() !== 'current_timestamp(3)' : col.defaultValue != null;
    })) throw new Error(`${table.name}: estructura incompatible; no se altera ni elimina.`);
    const [indexes] = await connection.query('SELECT INDEX_NAME indexName, NON_UNIQUE nonUnique, COLUMN_NAME name, SEQ_IN_INDEX sequence, SUB_PART subPart FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY INDEX_NAME, SEQ_IN_INDEX', [table.name]);
    const required = [['PRIMARY',true,table.primary], ...table.indexes];
    for (const [name,unique,cols] of required) {
      const actual = indexes.filter(index => index.indexName === name).sort((a,b) => a.sequence-b.sequence);
      if (actual.map(index => index.name).join(',') !== cols.join(',') || actual.some(index => Number(index.nonUnique) !== (unique ? 0 : 1) || index.subPart != null)) throw new Error(`${table.name}: índice ${name} incompatible; no se altera ni elimina.`);
    }
  }
  report(`[course-interactive-schema] ${created} tablas vacías creadas; 4 estructuras canónicas verificadas; registros v1 intactos.`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL requerido.');
  const url = new URL(process.env.DATABASE_URL);
  const test = url.hostname === '127.0.0.1' && url.port === '3307' && url.pathname === '/isge_annual_test';
  const ci = process.env.CI === 'true' && url.hostname === '127.0.0.1' && url.pathname === '/sige_platform_test';
  if (!test && !ci && process.env.COURSE_INTERACTIVE_BOOTSTRAP_PRODUCTION !== 'true') throw new Error('Bootstrap manual limitado exclusivamente a TEST; revisión y producción excluidas.');
  const connection = await createConnection(process.env.DATABASE_URL);
  try { await ensureCourseInteractiveSchema(connection); } finally { await connection.end(); }
}
