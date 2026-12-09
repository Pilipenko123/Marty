import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import 'fake-indexeddb/auto';
import { App } from '../src/App';

beforeEach(()=>{
 class Observer { observe(){} disconnect(){} unobserve(){} }
 vi.stubGlobal('ResizeObserver',Observer);
 vi.stubGlobal('confirm',vi.fn(()=>false));
 vi.stubGlobal('PointerEvent',MouseEvent);
 HTMLElement.prototype.setPointerCapture = vi.fn();
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe('editor object workflow',()=>{
 it('creates, edits, duplicates, deletes, undoes and redoes text',async()=>{
  const {container}=render(<App/>);
  fireEvent.click(screen.getByRole('button',{name:/^Текст/}));
  expect(container.querySelectorAll('.edit-object')).toHaveLength(1);
  const textarea=screen.getByLabelText('СОДЕРЖИМОЕ') as HTMLTextAreaElement;
  fireEvent.change(textarea,{target:{value:'LOT: 420'}});
  expect(container.querySelector('.object-text')?.textContent).toBe('LOT: 420');
  fireEvent.click(screen.getByRole('button',{name:'Дублировать'}));
  expect(container.querySelectorAll('.edit-object')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button',{name:'Удалить'}));
  expect(container.querySelectorAll('.edit-object')).toHaveLength(1);
  fireEvent.click(screen.getByTitle('Отменить (Ctrl+Z)'));
  expect(container.querySelectorAll('.edit-object')).toHaveLength(2);
  fireEvent.click(screen.getByTitle('Повторить (Ctrl+Y)'));
  expect(container.querySelectorAll('.edit-object')).toHaveLength(1);
  await waitFor(()=>expect(screen.getByText(/Есть изменения/)).toBeTruthy());
 });
 it('creates a white mask and preserves stacking when selected',()=>{
  const {container}=render(<App/>);
  fireEvent.click(screen.getByRole('button',{name:/Прямоугольник \/ маска/}));
  fireEvent.click(screen.getByRole('button',{name:/^Текст/}));
  expect(container.querySelectorAll('.edit-object')).toHaveLength(2);
  const rect=container.querySelector('.object-rect') as HTMLElement;
  expect(rect.style.background).toBe('rgb(255, 255, 255)');
  expect(container.querySelectorAll('.edit-object')[1].classList.contains('selected')).toBe(true);
 });
 it('copies and pastes an editable object on the current page',()=>{
  const {container}=render(<App/>);
  fireEvent.click(screen.getByRole('button',{name:/^Текст/}));
  fireEvent.keyDown(window,{key:'c',ctrlKey:true});
  fireEvent.paste(window,{clipboardData:{items:[]}});
  expect(container.querySelectorAll('.edit-object')).toHaveLength(2);
  expect(container.querySelectorAll('.object-text')[1].textContent).toBe('Новый текст');
 });
 it('reorders objects without modifying the background and restores order on undo',()=>{
  const {container}=render(<App/>);
  fireEvent.click(screen.getByRole('button',{name:/Прямоугольник \/ маска/}));
  fireEvent.click(screen.getByRole('button',{name:/^Текст/}));
  expect(container.querySelectorAll('.edit-object')[1].querySelector('.object-text')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/На слой ниже/}));
  expect(container.querySelectorAll('.edit-object')[0].querySelector('.object-text')).toBeTruthy();
  fireEvent.click(screen.getByTitle('Отменить (Ctrl+Z)'));
  expect(container.querySelectorAll('.edit-object')[1].querySelector('.object-text')).toBeTruthy();
 });
 it('moves an object and undoes the whole drag in one step',()=>{
  const {container}=render(<App/>);
  fireEvent.click(screen.getByRole('button',{name:/^Текст/}));
  const obj=container.querySelector('.edit-object') as HTMLElement;
  const original=obj.style.left;
  fireEvent.pointerDown(obj,{clientX:100,clientY:100,pointerId:1});
  fireEvent.pointerMove(obj,{clientX:130,clientY:100,pointerId:1});
  fireEvent.pointerMove(obj,{clientX:150,clientY:100,pointerId:1});
  fireEvent.pointerUp(obj,{clientX:150,clientY:100,pointerId:1});
  expect(obj.style.left).not.toBe(original);
  fireEvent.click(screen.getByTitle('Отменить (Ctrl+Z)'));
  expect((container.querySelector('.edit-object') as HTMLElement).style.left).toBe(original);
 });
 it('supports exact coordinates and aspect ratio',()=>{
  const {container}=render(<App/>);
  fireEvent.click(screen.getByRole('button',{name:/^Текст/}));
  fireEvent.click(screen.getByLabelText('Сохранять пропорции'));
  const width=screen.getByLabelText('ШИРИНА') as HTMLInputElement;
  fireEvent.change(width,{target:{value:'100'}});fireEvent.blur(width);
  expect((screen.getByLabelText('ВЫСОТА') as HTMLInputElement).value).toBe('20');
  expect((container.querySelector('.edit-object') as HTMLElement).style.width).not.toBe('');
 });
 it('uses wheel on the board to zoom and keeps Shift+wheel for scrolling',()=>{
  const {container}=render(<App/>);const board=container.querySelector('.board')!;const scale=screen.getByTitle('Масштаб 100%');
  fireEvent.click(scale);expect(scale.textContent).toBe('100%');
  fireEvent.wheel(board,{deltaY:-100});expect(scale.textContent).toBe('110%');
  fireEvent.wheel(board,{deltaY:100});expect(scale.textContent).toBe('100%');
  fireEvent.wheel(board,{deltaY:-100,shiftKey:true});expect(scale.textContent).toBe('100%');
 });
 it('adjusts text size via mouse buttons, keyboard and typed values',()=>{
  const {container}=render(<App/>);fireEvent.click(screen.getByRole('button',{name:/^Текст/}));
  const size=screen.getByLabelText('РАЗМЕР') as HTMLInputElement;
  fireEvent.click(screen.getByRole('button',{name:'Увеличить размер'}));expect(size.value).toBe('13');
  expect((container.querySelector('.object-text') as HTMLElement).style.fontSize).not.toBe('');
  fireEvent.click(screen.getByRole('button',{name:'Уменьшить размер'}));expect(size.value).toBe('12');
  fireEvent.change(size,{target:{value:'20'}});fireEvent.blur(size);expect(size.value).toBe('20');
  fireEvent.keyDown(size,{key:'ArrowUp'});expect(size.value).toBe('21');
  expect(screen.queryByRole('button',{name:/^Дата/})).toBeNull();expect(screen.queryByRole('button',{name:/^Номер партии/})).toBeNull();expect(screen.queryByRole('button',{name:/^Серийный номер/})).toBeNull();
 });

});

describe('GS1-128 workflow',()=>{
 it('validates, previews, inserts, reopens, edits and undoes a vector symbol',async()=>{
  const {container}=render(<App/>);
  fireEvent.click(screen.getByRole('button',{name:/^GS1-128/}));
  expect(await screen.findByText(/Проверка данных пройдена/,{}, {timeout:10000})).toBeTruthy();
  const input=screen.getByLabelText('Значение AI 01') as HTMLInputElement;
  fireEvent.change(input,{target:{value:'09506000134353'}});
  expect((await screen.findByRole('alert')).textContent).toMatch(/контрольн/i);
  expect((screen.getByRole('button',{name:'Добавить на лист'}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(input,{target:{value:'09506000134352'}});
  await screen.findByText(/Проверка данных пройдена/);
  fireEvent.click(screen.getByRole('button',{name:'Добавить на лист'}));
  expect(container.querySelectorAll('.edit-object .barcode-graphic rect').length).toBeGreaterThan(20);
  fireEvent.doubleClick(container.querySelector('.edit-object')!);
  expect((screen.getByLabelText('Значение AI 01') as HTMLInputElement).value).toBe('09506000134352');
  expect(await screen.findByText(/Проверка данных пройдена/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Добавить AI'}));
  fireEvent.change(screen.getByLabelText('Значение AI 10'),{target:{value:'A1'}});
  expect(await screen.findByText(/Проверка данных пройдена/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Сохранить изменения'}));
  expect(container.querySelector('.edit-object .barcode-graphic')?.getAttribute('aria-label')).toContain('(10)A1');
  fireEvent.click(screen.getByTitle('Отменить (Ctrl+Z)'));
  expect(container.querySelector('.edit-object .barcode-graphic')?.getAttribute('aria-label')).not.toContain('(10)');
  }, 15000);
 it('shows valid preview for a code too large for the page and enlarges only by explicit action',async()=>{
  const {container}=render(<App/>);fireEvent.click(screen.getByRole('button',{name:/^GS1-128/}));await screen.findByText(/Проверка данных пройдена/);
  fireEvent.click(screen.getByRole('button',{name:'Добавить AI'}));fireEvent.change(screen.getByLabelText('Значение AI 10'),{target:{value:'ABC123'}});
  fireEvent.change(screen.getByLabelText('Выбрать добавляемый AI'),{target:{value:'17'}});fireEvent.click(screen.getByRole('button',{name:'Добавить AI'}));fireEvent.change(screen.getByLabelText('Значение AI 17'),{target:{value:'270531'}});
  expect((await screen.findByRole('alert')).textContent).toContain('не помещается');expect(container.querySelector('.barcode-preview-image svg')).toBeTruthy();
  expect(screen.getByText(/105 × 148 ММ/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Увеличить лист и добавить'}));expect(container.querySelector('.edit-object .barcode-graphic')).toBeTruthy();
  fireEvent.click(screen.getByTitle('Отменить (Ctrl+Z)'));expect(container.querySelector('.edit-object')).toBeNull();expect(screen.getByText(/105 × 148 ММ/)).toBeTruthy();
 },15000);

});
