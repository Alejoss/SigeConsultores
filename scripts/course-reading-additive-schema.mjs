import { pathToFileURL } from 'node:url';
import { createConnection } from 'mysql2/promise';
export const COURSE_READING_SCHEMA = `CREATE TABLE IF NOT EXISTS courseLessonReadingProgress (
  workerId INT NOT NULL, lessonId INT NOT NULL,
  contentVersion VARCHAR(64) NOT NULL,
  pageIndex INT NOT NULL DEFAULT 0, furthestPage INT NOT NULL DEFAULT 0,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY(workerId, lessonId)
) ENGINE=InnoDB`;
export async function ensureCourseReadingSchema(connection, report = console.log) {
  const [exists] = await connection.query("SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='courseLessonReadingProgress'");
  if (!exists.length) await connection.query(COURSE_READING_SCHEMA);
  const [columns] = await connection.query("SELECT COLUMN_NAME name, DATA_TYPE type, COLUMN_TYPE fullType, IS_NULLABLE nullable, COLUMN_KEY keyType FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='courseLessonReadingProgress' ORDER BY ORDINAL_POSITION");
  const expected = [['workerId','int'],['lessonId','int'],['contentVersion','varchar'],['pageIndex','int'],['furthestPage','int'],['updatedAt','timestamp']];
  if (columns.length !== expected.length || columns.some((col, i) => col.name !== expected[i][0] || col.type !== expected[i][1] || col.nullable !== 'NO' || /unsigned/i.test(col.fullType) || (col.name === 'contentVersion' && col.fullType !== 'varchar(64)') || (i < 2 && col.keyType !== 'PRI'))) throw new Error('Esquema de lectura incompatible; no se altera ni elimina.');
  const [indexes] = await connection.query("SELECT COLUMN_NAME name FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='courseLessonReadingProgress' AND INDEX_NAME='PRIMARY' ORDER BY SEQ_IN_INDEX");
  if (indexes.map(col => col.name).join(',') !== 'workerId,lessonId') throw new Error('Clave de lectura incompatible; no se altera ni elimina.');
  report(`[course-reading-schema] Tabla canónica verificada; ${exists.length ? 0 : 1} creada vacía; registros originales intactos.`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL requerido.');
  const url = new URL(process.env.DATABASE_URL);
  const local = url.hostname === '127.0.0.1' && url.port === '3307' && ['/isge_annual_test','isge_annual_review'].includes(url.pathname);
  const ci = process.env.CI === 'true' && url.hostname === '127.0.0.1' && url.pathname === '/sige_platform_test';
  if (!local && !ci && process.env.COURSE_READING_BOOTSTRAP_PRODUCTION !== 'true') throw new Error('Bootstrap manual limitado a TEST/revisión.');
  const connection = await createConnection(process.env.DATABASE_URL);
  try { await ensureCourseReadingSchema(connection); } finally { await connection.end(); }
}
