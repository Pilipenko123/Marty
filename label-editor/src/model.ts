import { barcodeObjectValid } from './barcode.ts';
import type { Gs1Field } from './barcode.ts';
export const VERSION = 1;
export type Resource = { id: string; name: string; kind: 'pdf' | 'image'; data: string; original?: string };
export type Background = { resourceId: string; pdfPage?: number; x: number; y: number; width: number; height: number; locked: boolean; crop: { top: number; right: number; bottom: number; left: number } };
export type TextRole = 'text' | 'date' | 'lot' | 'serial';
export type ObjectBase = { id:string; x:number; y:number; width:number; height:number; keepAspect:boolean };
export type TextObject = ObjectBase & { type:'text'; role:TextRole; text:string; font:string; fontSize:number; bold:boolean; align:'left'|'center'|'right'; color:string };
export type RectObject = ObjectBase & { type:'rect'; fill:string; stroke:string; strokeWidth:number };
export type LineObject = ObjectBase & { type:'line'; color:string; strokeWidth:number };
export type ImageObject = ObjectBase & { type:'image'; resourceId:string };
export type BarcodeObject = ObjectBase & { type:'barcode'; fields:Gs1Field[]; xDimension:number; barHeight:number; showText:boolean; fontSize:number };
export type LabelObject = TextObject | RectObject | LineObject | ImageObject | BarcodeObject;
export type Page = { id: string; name: string; width: number; height: number; background: Background | null; objects: LabelObject[] };
export type Project = { format: 'labelproj'; version: 1; name: string; pages: Page[]; resources: Resource[] };
export const id = () => crypto.randomUUID();
export const newPage = (): Page => ({ id: id(), name: 'Страница 1', width: 105, height: 148, background: null, objects: [] });
export const newProject = (): Project => ({ format: 'labelproj', version: VERSION, name: 'Новая этикетка', pages: [newPage()], resources: [] });
export function validateProject(value: unknown): Project {
  if (!value || typeof value !== 'object') throw Error('Файл проекта пуст или повреждён.');
  const p = value as Project;
  if (p.format !== 'labelproj' || p.version !== VERSION || !Array.isArray(p.pages) || !p.pages.length || !Array.isArray(p.resources) || typeof p.name !== 'string') throw Error('Неподдерживаемый формат или версия проекта.');
  const ids = new Set<string>();
  for (const r of p.resources) {
    if (!r || typeof r.id !== 'string' || ids.has(r.id) || typeof r.name !== 'string' || (r.kind !== 'pdf' && r.kind !== 'image') || typeof r.data !== 'string' || !/^data:(application\/pdf|image\/(png|jpeg|bmp|webp|gif|svg\+xml));base64,/i.test(r.data)) throw Error('Некорректный ресурс проекта.');
    if (r.kind === 'pdf' && !r.data.startsWith('data:application/pdf;base64,')) throw Error('Некорректный PDF в проекте.');
    if (r.kind === 'image' && !r.data.startsWith('data:image/')) throw Error('Некорректное изображение в проекте.');
    if (r.original !== undefined && (typeof r.original !== 'string' || !/^data:image\/tiff;base64,/i.test(r.original))) throw Error('Некорректный исходный TIFF в проекте.');
    ids.add(r.id);
  }
  const pageIds = new Set<string>();
  const positive = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 2000;
  const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 5000;
  for (const page of p.pages) {
    if (!page || typeof page.id !== 'string' || pageIds.has(page.id) || typeof page.name !== 'string' || !positive(page.width) || !positive(page.height) || !Array.isArray(page.objects)) throw Error('Некорректные параметры страницы.');
    pageIds.add(page.id);
    const objectIds = new Set<string>();
    for (const o of page.objects) {
      if (!o || typeof o.id !== 'string' || objectIds.has(o.id) || !finite(o.x) || !finite(o.y) || !positive(o.width) || !positive(o.height) || typeof o.keepAspect !== 'boolean') throw Error('Некорректный объект страницы.');
      objectIds.add(o.id);
      const color = (v:unknown) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
      if (o.type === 'text') {
        if (!['text','date','lot','serial'].includes(o.role) || typeof o.text !== 'string' || o.text.length > 10000 || !['Arial','Georgia','Verdana','Times New Roman'].includes(o.font) || typeof o.fontSize !== 'number' || !Number.isFinite(o.fontSize) || o.fontSize < 1 || o.fontSize > 300 || typeof o.bold !== 'boolean' || !['left','center','right'].includes(o.align) || !color(o.color)) throw Error('Некорректное текстовое поле.');
      } else if (o.type === 'rect') {
        if (!color(o.fill) || !color(o.stroke) || typeof o.strokeWidth !== 'number' || !Number.isFinite(o.strokeWidth) || o.strokeWidth < 0 || o.strokeWidth > 20) throw Error('Некорректный прямоугольник.');
      } else if (o.type === 'line') {
        if (!color(o.color) || typeof o.strokeWidth !== 'number' || !Number.isFinite(o.strokeWidth) || o.strokeWidth <= 0 || o.strokeWidth > 20) throw Error('Некорректная линия.');
      } else if (o.type === 'barcode') {
        if (!barcodeObjectValid(o) || o.x < 0 || o.y < 0 || o.x+o.width > page.width+0.000001 || o.y+o.height > page.height+0.000001) throw Error('Некорректный штрихкод GS1-128 или его размеры и положение.');
      } else if (o.type === 'image') {
        if (!p.resources.some(r => r.id === o.resourceId && r.kind === 'image')) throw Error('Изображение объекта не найдено.');
      } else throw Error('Неподдерживаемый тип объекта.');
    }
    const b = page.background;
    if (b) {
      const resource = p.resources.find(r => r.id === b.resourceId);
      if (!resource || !positive(b.width) || !positive(b.height) || !finite(b.x) || !finite(b.y) || typeof b.locked !== 'boolean' || !b.crop || ![b.crop.left,b.crop.right,b.crop.top,b.crop.bottom].every(x => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x < 100) || b.crop.left + b.crop.right >= 100 || b.crop.top + b.crop.bottom >= 100 || (resource.kind === 'pdf' && (!Number.isInteger(b.pdfPage) || b.pdfPage! < 1))) throw Error('Некорректные параметры подложки.');
    }
  }
  return p;
}
export function cleanResources(p: Project): Project { const used = new Set<string>(); for (const page of p.pages) { if (page.background) used.add(page.background.resourceId); for (const obj of page.objects) if (obj.type === 'image') used.add(obj.resourceId); } return {...p, resources:p.resources.filter(x=>used.has(x.id))}; }
