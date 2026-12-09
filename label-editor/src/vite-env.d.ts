/// <reference types="vite/client" />
declare module 'utif' { export function decode(data: ArrayBuffer): any[]; export function decodeImage(data: ArrayBuffer, ifd: any): void; export function toRGBA8(ifd: any): Uint8Array; }
