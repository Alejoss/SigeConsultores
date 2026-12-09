import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildCourseLessonPages, normalizeCourseReadingPosition } from '@shared/courseLessonPages';
// @ts-expect-error Bootstrap ESM is deployed directly.
import { ensureCourseReadingSchema, COURSE_READING_SCHEMA } from '../../scripts/course-reading-additive-schema.mjs';
const columns = [['workerId','int'],['lessonId','int'],['contentVersion','varchar'],['pageIndex','int'],['furthestPage','int'],['updatedAt','timestamp']].map(([name,type],i)=>({name,type,fullType:type==='varchar'?'varchar(64)':type,nullable:'NO',keyType:i<2?'PRI':''}));
describe('Reading page model and additive bootstrap',()=>{
  it('uses the old JSON fields without mutation, omits empty optional pages, and preserves blocks',()=>{
    const content={objetivo:'Objetivo',intro:'Introducción',bloques:[{t:'Uno',html:'<p>1</p>'},{t:'Dos',html:'<p>2</p>'}],cierre:'Cierre',ejemplo:'Caso',lecturas:' ',nota:'Nota'};
    const copy=JSON.stringify(content);expect(buildCourseLessonPages(content).map(p=>p.kind)).toEqual(['introduction','block','block','cierre','ejemplo','nota']);expect(JSON.stringify(content)).toBe(copy);expect(buildCourseLessonPages({})).toHaveLength(1);
  });
  it('bounds stale, negative, invalid or out-of-range positions without trusting local values',()=>{
    expect(normalizeCourseReadingPosition({contentVersion:'old',pageIndex:9,furthestPage:9},'new',3).pageIndex).toBe(0);
    expect(normalizeCourseReadingPosition({contentVersion:'new',pageIndex:9,furthestPage:2},'new',3)).toEqual({contentVersion:'new',pageIndex:2,furthestPage:2});
    expect(normalizeCourseReadingPosition({contentVersion:'new',pageIndex:NaN,furthestPage:-1},'new',3).pageIndex).toBe(0);
  });
  it('creates only an empty new table, validates the primary key and is idempotent',async()=>{
    const query=vi.fn().mockResolvedValueOnce([[]]).mockResolvedValueOnce([{}]).mockResolvedValueOnce([columns]).mockResolvedValueOnce([[{name:'workerId'},{name:'lessonId'}]]);
    await ensureCourseReadingSchema({query},vi.fn());expect(query.mock.calls[1][0]).toBe(COURSE_READING_SCHEMA);expect(COURSE_READING_SCHEMA).not.toMatch(/\b(?:ALTER|DROP|DELETE|INSERT|TRUNCATE)\b/i);
    const existing=vi.fn().mockResolvedValueOnce([[{}]]).mockResolvedValueOnce([columns]).mockResolvedValueOnce([[{name:'workerId'},{name:'lessonId'}]]);
    await ensureCourseReadingSchema({query:existing},vi.fn());expect(existing.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });
  it('rejects incompatible columns without conversion or deletion',async()=>{
    const query=vi.fn().mockResolvedValueOnce([[{}]]).mockResolvedValueOnce([columns.slice(0,-1)]);await expect(ensureCourseReadingSchema({query},vi.fn())).rejects.toThrow(/incompatible/);expect(query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });
  it('packages the new startup script and checks its imports in the final Docker image',()=>{
    const docker=readFileSync('Dockerfile','utf8').split(' AS runner')[1];expect(docker).toContain('COPY --from=builder /app/scripts/course-reading-additive-schema.mjs ./scripts/course-reading-additive-schema.mjs');expect(docker).toContain("await import('./scripts/course-reading-additive-schema.mjs')");expect(readFileSync('docker/entrypoint.sh','utf8')).toContain('COURSE_READING_BOOTSTRAP_PRODUCTION=true node scripts/course-reading-additive-schema.mjs');
  });
});
