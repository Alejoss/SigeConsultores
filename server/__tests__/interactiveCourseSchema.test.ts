import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
// @ts-expect-error The bootstrap is standalone ESM, deployed directly.
import { ensureCourseInteractiveSchema, COURSE_INTERACTIVE_SCHEMA, COURSE_INTERACTIVE_TABLES } from '../../scripts/course-interactive-additive-schema.mjs';
function fixture(existing: boolean, corrupt = false) {
  const calls: string[]=[];
  const query=vi.fn(async (sql: string, params: string[]) => {
    calls.push(sql);
    const table=COURSE_INTERACTIVE_TABLES.find((row: {name: string})=>row.name===params?.[0]);
    if (sql.startsWith('CREATE')) return [{}];
    if (sql.includes('SELECT TABLE_NAME')) return [existing ? [{}] : []];
    if (sql.includes('SELECT ENGINE')) return [[{engine:'InnoDB'}]];
    if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return [table.columns.map(([name,fullType,nullable,extra]: [string,string,boolean,string?],index: number)=>({name: corrupt && index===0 ? 'wrong' : name,fullType,nullable:nullable?'YES':'NO',defaultValue:extra?.startsWith('CURRENT_TIMESTAMP')?'CURRENT_TIMESTAMP(3)':null,extra:extra==='AUTO_INCREMENT'?'auto_increment':extra?.includes('ON UPDATE')?'DEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)':''}))];
    if (sql.includes('INFORMATION_SCHEMA.STATISTICS')) return [[['PRIMARY',true,table.primary],...table.indexes].flatMap(([indexName,unique,cols])=>(cols as string[]).map((name,sequence)=>({indexName,name,sequence:sequence+1,nonUnique:unique?0:1,subPart:null})))];
    throw Error(sql);
  });
  return {query,calls};
}
describe('Interactive canonical additive bootstrap',()=>{
  it('contains CREATE only, no v1 changes/backfill, with timestamp(3) defaults matching Drizzle',()=>{
    expect(COURSE_INTERACTIVE_SCHEMA.match(/CREATE TABLE IF NOT EXISTS/g)).toHaveLength(4);
    expect(COURSE_INTERACTIVE_SCHEMA).not.toMatch(/\b(?:ALTER|DROP|DELETE|INSERT|TRUNCATE)\b/i);
    expect(COURSE_INTERACTIVE_SCHEMA).toContain('CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)');
    expect(readFileSync('drizzle/0099_course_interactive_additive.sql','utf8')).toBe(COURSE_INTERACTIVE_SCHEMA);
    const schema=readFileSync('drizzle/schema.ts','utf8').split('/** JSON v2:')[1];
    expect(schema).toContain('fsp: 3');expect(schema).not.toContain('onUpdateNow');
  });
  it('creates missing empty tables and validates all keys',async()=>{
    const db=fixture(false);await ensureCourseInteractiveSchema(db,vi.fn());expect(db.calls.filter(sql=>sql.startsWith('CREATE'))).toHaveLength(4);
  });
  it('is idempotent and only SELECTs existing compatible tables',async()=>{
    const db=fixture(true);await ensureCourseInteractiveSchema(db,vi.fn());expect(db.calls.every(sql=>sql.startsWith('SELECT'))).toBe(true);
  });
  it('rejects incompatible schema without conversion or deletion',async()=>{
    const db=fixture(true,true);await expect(ensureCourseInteractiveSchema(db,vi.fn())).rejects.toThrow(/incompatible/);expect(db.calls.every(sql=>sql.startsWith('SELECT'))).toBe(true);
  });
});
