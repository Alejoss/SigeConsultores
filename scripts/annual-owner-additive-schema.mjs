import { pathToFileURL } from 'node:url';
import { createConnection } from 'mysql2/promise';

const table = 'annualOwnerResolutions';
const columns = ['id','companyId','sourceWorkspaceId','sourceYear','targetWorkspaceId','targetYear','tableName','rowId','expectedReference','referenceKind','confirmedProcessId','characterizationId','expectedRowHash','expectedTopologyHash','schemaVersion','actorJson','confirmedAtIso','receiptHash','createdAt'];
const identity = ['companyId','sourceWorkspaceId','targetWorkspaceId','tableName','rowId'];

/** New metadata table only. No ALTER, DROP or business-row mutation. */
export async function ensureAnnualOwnerSchema(connection, report = console.log) {
  await connection.execute(`CREATE TABLE IF NOT EXISTS annualOwnerResolutions (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    companyId INT NOT NULL, sourceWorkspaceId INT NOT NULL, sourceYear INT NOT NULL,
    targetWorkspaceId INT NOT NULL, targetYear INT NOT NULL,
    tableName ENUM('processParticipants','processResources') NOT NULL,
    rowId INT NOT NULL, expectedReference INT NOT NULL,
    referenceKind ENUM('process','characterization') NOT NULL,
    confirmedProcessId INT NOT NULL, characterizationId INT NOT NULL,
    expectedRowHash VARCHAR(64) NOT NULL, expectedTopologyHash VARCHAR(64) NOT NULL,
    schemaVersion INT NOT NULL DEFAULT 1, actorJson TEXT NOT NULL,
    confirmedAtIso VARCHAR(24) NOT NULL, receiptHash VARCHAR(64) NOT NULL,
    createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY annual_owner_resolutions_identity_unique(companyId,sourceWorkspaceId,targetWorkspaceId,tableName,rowId),
    KEY annual_owner_resolutions_scope_index(companyId,sourceYear,targetYear)
  ) ENGINE=InnoDB`);
  const [objects] = await connection.query('SELECT TABLE_TYPE type,ENGINE engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?', [table]);
  if (objects.length !== 1 || objects[0].type !== 'BASE TABLE' || objects[0].engine !== 'InnoDB') throw new Error('Registro de propietarios incompatible; no se modifica');
  const [actual] = await connection.query('SELECT COLUMN_NAME name,IS_NULLABLE nullable,COLUMN_TYPE type FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION', [table]);
  if (actual.length !== columns.length || !actual.every((column,index) => column.name === columns[index] && column.nullable === 'NO')) throw new Error('Columnas del registro de propietarios incompatibles; no se alteran');
  if (actual.find(column=>column.name==='tableName')?.type !== "enum('processParticipants','processResources')" || actual.find(column=>column.name==='referenceKind')?.type !== "enum('process','characterization')") throw new Error('Tipos del registro de propietarios incompatibles');
  const [indexes] = await connection.query("SELECT COLUMN_NAME name,NON_UNIQUE nonUnique FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME='annual_owner_resolutions_identity_unique' ORDER BY SEQ_IN_INDEX", [table]);
  if (indexes.length !== identity.length || !indexes.every((column,index)=>column.name===identity[index] && Number(column.nonUnique)===0)) throw new Error('Identidad única del registro de propietarios incompatible');
  const [triggers] = await connection.query('SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND EVENT_OBJECT_TABLE=?', [table]);
  if (triggers.length) throw new Error('Registro de propietarios con triggers no previstos');
  report('[annual-owner-schema] Registro técnico verificado; no se modificaron datos de negocio ni se recuperó ningún año.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.ANNUAL_OWNER_BOOTSTRAP_PRODUCTION !== 'true' || !process.env.DATABASE_URL) throw new Error('Bootstrap anual de propietarios requiere activación explícita y DATABASE_URL');
  const connection = await createConnection(process.env.DATABASE_URL);
  try { await ensureAnnualOwnerSchema(connection); }
  finally { await connection.end(); }
}
