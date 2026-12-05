import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error Deployed ESM JavaScript is imported directly.
import { extendFindingTaskSchema } from '../../scripts/finding-tasks-additive-schema.mjs';
const fields:Record<string,[string,string]>={id:['int','NO'],companyId:['int','NO'],findingId:['int','NO'],closureTask:['text','NO'],referenceResponsible:['varchar','YES'],targetDate:['date','YES'],orderIndex:['int','NO'],createdAt:['timestamp','NO'],updatedAt:['timestamp','NO']};
const columns=()=>Object.entries(fields).map(([COLUMN_NAME,[DATA_TYPE,IS_NULLABLE]])=>({COLUMN_NAME,DATA_TYPE,IS_NULLABLE,COLUMN_TYPE:COLUMN_NAME==='referenceResponsible'?'varchar(255)':DATA_TYPE,COLUMN_KEY:COLUMN_NAME==='id'?'PRI':'',EXTRA:COLUMN_NAME==='id'?'auto_increment':''}));
describe('Finding task schema: additive empty tables only',()=>{
  it('creates base and existing annual counterparts without ALTER, DML or copying originals',async()=>{
    const query=vi.fn().mockResolvedValueOnce([[{name:'operationalFindings'},{name:'aw_7_operationalFindings'}]])
      .mockResolvedValueOnce([[]]).mockResolvedValueOnce([{}]).mockResolvedValueOnce([columns()])
      .mockResolvedValueOnce([{}]).mockResolvedValueOnce([columns()]);
    expect(await extendFindingTaskSchema({query},vi.fn())).toEqual({checked:2,added:2});
    const sql=query.mock.calls.map(([s])=>s as string);
    expect(sql.filter(s=>s.startsWith('CREATE'))).toHaveLength(2);
    expect(sql.some(s=>/\b(ALTER|DROP|DELETE|INSERT|UPDATE|TRUNCATE)\b/i.test(s.replace('ON UPDATE CURRENT_TIMESTAMP','')))).toBe(false);
    expect(sql.some(s=>/CREATE.+SELECT|CREATE.+LIKE/i.test(s))).toBe(false);
  });
  it('is idempotent and preserves existing rows even in closed namespaces',async()=>{
    const query=vi.fn().mockResolvedValueOnce([[{name:'aw_7_operationalFindings'}]])
      .mockResolvedValueOnce([[{name:'aw_7_operationalFindingTasks'}]]).mockResolvedValueOnce([columns()]);
    expect(await extendFindingTaskSchema({query},vi.fn())).toEqual({checked:1,added:0});
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls.every(([s])=>(s as string).startsWith('SELECT'))).toBe(true);
  });
  it.each(['aw_0_operationalFindings','aw_7_foreign','operationalFindings;DROP TABLE accounts'])('rejects unsafe catalogue name %s before any DDL',async name=>{
    const query=vi.fn().mockResolvedValueOnce([[{name}]]);
    await expect(extendFindingTaskSchema({query},vi.fn())).rejects.toThrow(/Nombre inesperado/);
    expect(query).toHaveBeenCalledOnce();
  });
  it('fails on an incompatible existing table without converting or deleting it',async()=>{
    const wrong=columns();wrong.find(c=>c.COLUMN_NAME==='closureTask')!.DATA_TYPE='varchar';
    const query=vi.fn().mockResolvedValueOnce([[{name:'operationalFindings'}]])
      .mockResolvedValueOnce([[{name:'operationalFindingTasks'}]]).mockResolvedValueOnce([wrong]);
    await expect(extendFindingTaskSchema({query},vi.fn())).rejects.toThrow(/incompatible/);
    expect(query.mock.calls.every(([s])=>(s as string).startsWith('SELECT'))).toBe(true);
  });
});
