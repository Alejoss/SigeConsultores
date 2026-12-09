import type { LessonContent } from './onlineCourses';

/** Reading navigation only. These values never represent a grade or approval. */
export type CourseLessonPage = {
  key: string;
  kind: 'introduction' | 'block' | 'cierre' | 'ejemplo' | 'lecturas' | 'nota';
  title: string;
  html: string;
  objective?: string;
  blockNumber?: number;
};
export type CourseReadingPosition = {
  contentVersion: string;
  pageIndex: number;
  furthestPage: number;
};

export function buildCourseLessonPages(content: Partial<LessonContent>): CourseLessonPage[] {
  const pages: CourseLessonPage[] = [];
  const text = (value: unknown) => typeof value === 'string' ? value : '';
  if (text(content.objetivo).trim() || text(content.intro).trim()) {
    pages.push({ key: 'introduction', kind: 'introduction', title: 'Objetivo e introducción', html: text(content.intro), objective: text(content.objetivo) });
  }
  if (Array.isArray(content.bloques)) content.bloques.forEach((block, index) => {
    pages.push({ key: `block-${index}`, kind: 'block', title: text(block?.t).trim() || 'Contenido', html: text(block?.html), blockNumber: index + 1 });
  });
  const labels = { cierre: 'Cierre', ejemplo: 'Ejemplo', lecturas: 'Lecturas', nota: 'Nota' } as const;
  for (const kind of ['cierre', 'ejemplo', 'lecturas', 'nota'] as const) {
    const html = text(content[kind]);
    if (html.trim()) pages.push({ key: kind, kind, title: labels[kind], html });
  }
  if (!pages.length) pages.push({ key: 'introduction', kind: 'introduction', title: 'Introducción', html: '' });
  return pages;
}

/** Evaluation is represented by pageIndex === pageCount, never by a grade. */
export function normalizeCourseReadingPosition(raw: Partial<CourseReadingPosition> | null | undefined, contentVersion: string, pageCount: number): CourseReadingPosition {
  if (!raw || raw.contentVersion !== contentVersion) return { contentVersion, pageIndex: 0, furthestPage: 0 };
  const integer = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
  const furthestPage = Math.min(integer(raw.furthestPage), pageCount);
  return { contentVersion, furthestPage, pageIndex: Math.min(integer(raw.pageIndex), furthestPage) };
}
