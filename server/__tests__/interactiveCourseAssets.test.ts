import { describe, it, expect } from 'vitest';
import { sanitizeInteractiveAsset, sanitizeInteractiveSvg, interactiveAssetNames, BUNDLED_INTERACTIVE_ASSETS } from '../onlineCourses/interactiveAssets';
import type { InteractiveLessonContent } from '@shared/interactiveCourses';
const svg = '<svg viewBox="0 0 100 100"><rect x="0" y="0" width="100" height="100" fill="#336699"/><text x="10" y="25" font-size="15">Bodega &amp; taller</text></svg>';
const upload = (source: string, extra = {}) => sanitizeInteractiveAsset({ name: 'bodega-propia.svg', contentBase64: Buffer.from(source).toString('base64'), contentType: 'image/svg+xml', ...extra });
describe('Interactive resource sanitizer', () => {
  it('reserializes safe geometry/text, adds SVG namespace and retains escaped text', () => {
    const result = upload(svg).toString();
    expect(result).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(result).toContain('Bodega &amp; taller');
    expect(result).not.toContain('<script');
    expect(sanitizeInteractiveSvg(Buffer.from(result)).toString()).toBe(result);
  });
  it.each([
    '<svg><script>alert(1)</script></svg>',
    '<svg onload="alert(1)"></svg>',
    '<svg><use href="#x"/></svg>',
    '<svg><image href="https://evil.example/a.png"/></svg>',
    '<svg><foreignObject><div>HTML</div></foreignObject></svg>',
    '<svg><style>rect {fill:url(https://evil.example)}</style></svg>',
    '<svg style="background:url(https://evil.example)"></svg>',
    '<svg><a href="https://evil.example">Link</a></svg>',
    '<svg><rect fill="url(#external)"/></svg>',
    '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg>&x;</svg>',
    '<?xml-stylesheet href="https://evil.example"?><svg/>',
    '<svg xmlns="https://evil.example"/>',
    '<svg><rect id="a"/></svg>',
    '<svg><g></svg>',
    '<svg/><svg/>',
    '<svg><g onclick="&#97;lert(1)"/></svg>',
    '<svg><!-- hidden markup --></svg>',
    '<svg><rect width="1" width="2"/></svg>',
    '<svg><g/></svg><',
  ])('rejects active, externally linked or malformed SVG %s', source => { expect(() => upload(source)).toThrow(); });
  it('rejects mismatched MIME, unsafe names and noncanonical/oversized base64', () => {
    expect(() => upload(svg, { name: '../escape.svg' })).toThrow();
    expect(() => upload(svg, { contentType: 'image/png' })).toThrow();
    expect(() => upload(svg, { contentBase64: 'not base64!' })).toThrow();
    expect(() => upload(svg, { contentBase64: Buffer.alloc(150 * 1024 + 1).toString('base64') })).toThrow();
    expect(() => sanitizeInteractiveAsset({ name: 'fake.png', contentBase64: Buffer.from(svg).toString('base64'), contentType: 'image/png' })).toThrow();
  });
  it('validates binary PNG signature, CRC, stream and forbids appended payloads', () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8i8AAAAASUVORK5CYII=', 'base64');
    // Some circulated tiny PNGs have a corrupt CRC; use a generated deterministic fixture.
    function crc32(bytes: Buffer) { let crc = 0xffffffff; for (const byte of Array.from(bytes)) { crc ^= byte; for (let j=0;j<8;j++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); } return (crc ^ 0xffffffff) >>> 0; }
    let offset=8; while(offset+12<=png.length) { const size=png.readUInt32BE(offset); png.writeUInt32BE(crc32(png.subarray(offset+4,offset+8+size)),offset+8+size); offset+=12+size; }
    const input = { name: 'safe.png', contentType: 'image/png', contentBase64: png.toString('base64') };
    expect(sanitizeInteractiveAsset(input)).toEqual(png);
    expect(() => sanitizeInteractiveAsset({ ...input, contentBase64: Buffer.concat([png, Buffer.from('<script>')]).toString('base64') })).toThrow();
    const corrupt=Buffer.from(png); corrupt[20] ^= 1;
    expect(() => sanitizeInteractiveAsset({ ...input, contentBase64: corrupt.toString('base64') })).toThrow();
  });
  it('deduplicates scene names and rejects author URLs/path traversal', () => {
    const content = { pantallas: [{ componentes: [{ tipo: 'escena_interactiva', imagen: 'asset:bodega.svg' }, { tipo: 'escena_interactiva', imagen: 'asset:bodega.svg' }] }] } as unknown as InteractiveLessonContent;
    expect(interactiveAssetNames(content)).toEqual(['bodega.svg']);
    expect(BUNDLED_INTERACTIVE_ASSETS['bodega.svg']).toBe('/course-assets/bodega.svg');
    content.pantallas[0].componentes = [{ tipo: 'escena_interactiva', imagen: 'https://evil.example/scene.svg' }] as never;
    expect(() => interactiveAssetNames(content)).toThrow();
    content.pantallas[0].componentes = [{ tipo: 'escena_interactiva', imagen: 'asset:../another-company.svg' }] as never;
    expect(() => interactiveAssetNames(content)).toThrow();
  });
});
