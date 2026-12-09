import bwip from 'bwip-js/browser';
import type { BarcodeObject } from './model.ts';

export const AI_LABELS = { '01':'GTIN-14', '10':'Партия / LOT', '11':'Дата производства', '17':'Срок годности', '21':'Серийный номер' } as const;
export type AI = keyof typeof AI_LABELS;
export type Gs1Field = { ai:AI; value:string };
export type BarcodeSettings = { fields:Gs1Field[]; xDimension:number; barHeight:number; showText:boolean; fontSize:number };
export type SymbolInfo = { bars:number[]; modules:number; text:string; payload:string; width:number; height:number };
const round6 = (n:number)=>Math.round(n*1e6)/1e6;
export const MIN_X=0.495, MAX_X=0.94, MIN_HEIGHT=31.75, MAX_HEIGHT=33.75, MAX_WIDTH=165;

/** Fail closed: only this explicit subset and the general-distribution profile are supported. */
export function symbolInfo(settings:BarcodeSettings):SymbolInfo {
  if(!settings || !Array.isArray(settings.fields) || settings.fields.length<1 || settings.fields.length>5) throw Error('Добавьте от одного до пяти идентификаторов AI.');
  const used = new Set<string>(); let text='', payload='';
  settings.fields.forEach((f,i)=>{
    if(!f || !Object.hasOwn(AI_LABELS,f.ai) || typeof f.value!=='string') throw Error('Неизвестный идентификатор AI.');
    if(used.has(f.ai)) throw Error(`AI (${f.ai}) указан повторно.`);
    used.add(f.ai);
    const v=f.value;
    if(f.ai==='01' && !/^\d{14}$/.test(v)) throw Error('AI (01): GTIN должен содержать ровно 14 цифр, включая контрольную.');
    if((f.ai==='11'||f.ai==='17') && !/^\d{6}$/.test(v)) throw Error(`AI (${f.ai}): дата должна содержать 6 цифр в формате ГГММДД.`);
    if((f.ai==='10'||f.ai==='21') && !/^[A-Za-z0-9-]{1,20}$/.test(v)) throw Error(`AI (${f.ai}): от 1 до 20 латинских букв, цифр или дефисов без пробелов.`);
    text+=`(${f.ai})${v}`; payload+=f.ai+v;
    if((f.ai==='10'||f.ai==='21') && i<settings.fields.length-1)payload+='\x1d';
  });
  if(!used.has('01')) throw Error('Добавьте AI (01) с GTIN-14: он обязателен для поддерживаемого набора данных.');
  if(payload.length>48) throw Error('Данные длиннее 48 символов с учётом AI и разделителей. Разделите данные на несколько штрихкодов.');
  if(typeof settings.xDimension!=='number'||!Number.isFinite(settings.xDimension)||settings.xDimension<MIN_X||settings.xDimension>MAX_X) throw Error(`Ширина модуля X: от ${MIN_X} до ${MAX_X} мм.`);
  if(typeof settings.barHeight!=='number'||!Number.isFinite(settings.barHeight)||settings.barHeight<MIN_HEIGHT||settings.barHeight>MAX_HEIGHT) throw Error(`Высота штрихов: от ${MIN_HEIGHT} до ${MAX_HEIGHT} мм для выбранного профиля.`);
  if(typeof settings.showText!=='boolean'||typeof settings.fontSize!=='number'||!Number.isFinite(settings.fontSize)||settings.fontSize<6||settings.fontSize>16)throw Error('Размер подписи должен быть от 6 до 16 пт.');
  let encoded: {sbs:number[]}[];
  try {encoded=bwip.raw({bcid:'gs1-128',text}) as {sbs:number[]}[];}
  catch(e) { const message=e instanceof Error?e.message:String(e); if(/checksum/i.test(message))throw Error('AI (01): неверная контрольная цифра GTIN.');if(/date|month|day/i.test(message))throw Error('Некорректная дата GS1. Проверьте ГГММДД.');throw Error(`Недопустимые данные GS1: ${message}`); }
  const part=encoded[0];
  if(!part || !('sbs' in part) || !Array.isArray(part.sbs) || part.sbs.length%2!==1 || !part.sbs.every(n=>Number.isInteger(n)&&n>0&&n<=4))throw Error('Не удалось получить штрихи GS1-128.');
  const bars=part.sbs, modules=bars.reduce((a,b)=>a+b,20); const width=round6(modules*settings.xDimension);
  if(width>MAX_WIDTH)throw Error(`Штрихкод шириной ${width.toFixed(2)} мм превышает максимум 165 мм. Уменьшите X или сократите данные.`);
  const fontMm=settings.fontSize*25.4/72;
  if(settings.showText && text.length*fontMm*0.65>(modules-20)*settings.xDimension)throw Error('Подпись не помещается под штрихами. Уменьшите размер шрифта или отключите подпись.');
  return { bars,modules,text,payload,width,height:round6(settings.barHeight+(settings.showText?fontMm+2:0)) };
}

export function barcodeObjectValid(o:BarcodeObject):boolean {
  try {const info=symbolInfo(o); return o.keepAspect===true && Math.abs(o.width-info.width)<0.00001 && Math.abs(o.height-info.height)<0.00001;} catch {return false;}
}

let enginePromise:Promise<import('gs1encoder').GS1encoder>|undefined;
export async function officialValidate(settings:BarcodeSettings):Promise<SymbolInfo> {
  const info=symbolInfo(settings);
  if(!enginePromise) enginePromise=import('gs1encoder').then(m=>m.GS1encoder.create()).catch(e=>{enginePromise=undefined;throw e;});
  let engine:import('gs1encoder').GS1encoder;
  try {engine=await enginePromise;} catch {throw Error('Не удалось загрузить локальный модуль проверки GS1. Проверьте подключение к приложению и повторите попытку.');}
  try {engine.aiDataStr=info.text;} catch(e) {
    const message=e instanceof Error?e.message:String(e);
    if(/check digit/i.test(message)) throw Error('AI (01): неверная контрольная цифра GTIN.');
    if(/date|month|day/i.test(message))throw Error('Некорректная дата GS1. Проверьте ГГММДД.');
    if(/Required AIs/i.test(message))throw Error('Недопустимое сочетание AI: для указанного поля нужен другой идентификатор.');
    throw Error(`Ошибка проверки GS1: ${message}`);
  }
  const expected='^'+info.payload.replaceAll('\x1d','^');
  if(engine.dataStr!==expected) throw Error('Расхождение разделителей GS1. Штрихкод не создан.');
  return info;
}
