import test from 'node:test';
import assert from 'node:assert/strict';
import { Code128Reader, BinaryBitmap, HybridBinarizer, RGBLuminanceSource, DecodeHintType } from '@zxing/library';
import { symbolInfo, officialValidate, barcodeObjectValid } from '../src/barcode.ts';
import { newProject, validateProject } from '../src/model.ts';
const defaultSettings=()=>({fields:[{ai:'01',value:'09506000134352'}],xDimension:0.5,barHeight:32,showText:true,fontSize:8});
function decode(info) {
 const scale=4,w=info.modules*scale,h=150,pixels=new Uint8ClampedArray(w*h);pixels.fill(255);let x=10;
 info.bars.forEach((n,i)=>{if(i%2===0)for(let y=0;y<h;y++)pixels.fill(0,y*w+x*scale,y*w+(x+n)*scale);x+=n;});
 assert.equal(x+10,info.modules); // 10 modules of quiet zone on both sides.
 const hints=new Map([[DecodeHintType.ASSUME_GS1,true]]);
 return new Code128Reader().decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pixels,w,h))),hints).getText();
}
test('independent decoder verifies GS1 FNC1, numeric/letters and separator after variable AI',async()=>{
 const s=defaultSettings();s.fields.push({ai:'10',value:'ABC123'},{ai:'17',value:'270531'});
 const info=await officialValidate(s);
 assert.equal(decode(info),']C1'+info.payload);
 assert.equal(info.payload,'010950600013435210ABC123\x1d17270531');
 assert.equal(info.width,info.modules*s.xDimension);
});
test('independent decoder verifies no separator after fixed AI or final variable AI',async()=>{
 const s=defaultSettings();s.fields.push({ai:'17',value:'270531'},{ai:'10',value:'ABC123'});
 const info=await officialValidate(s);assert.equal(decode(info),']C1'+info.payload);
 assert.ok(!info.payload.includes('\x1d'));
});
test('invalid check digit, dates, data, AI combinations and lengths fail closed',async()=>{
 const bad=[
  [{ai:'01',value:'09506000134353'}],
  [{ai:'01',value:'09506000134352'},{ai:'17',value:'991332'}],
  [{ai:'01',value:'09506000134352'},{ai:'11',value:'250231'}],
  [{ai:'01',value:'09506000134352'},{ai:'10',value:'АБВ'}],
  [{ai:'10',value:'ABC'}],
  [{ai:'01',value:'09506000134352'},{ai:'10',value:'A'},{ai:'10',value:'A'}],
  [{ai:'01',value:'09506000134352'},{ai:'10',value:'123456789012345678901'}],
  [{ai:'01',value:'09506000134352'},{ai:'10',value:'ABCDEFGHIJKLMNOPQRST'},{ai:'21',value:'1234567890'}],
 ];
 for(const fields of bad) await assert.rejects(officialValidate({...defaultSettings(),fields}));
});
test('size constraints prevent deformation and 165mm overflow',()=>{
 const s=defaultSettings();for(const patch of [{xDimension:.494},{xDimension:.941},{barHeight:31.7},{barHeight:34},{fontSize:5}])assert.throws(()=>symbolInfo({...s,...patch}));
 const long={...s,fields:[...s.fields,{ai:'17',value:'270531'},{ai:'10',value:'ABC123'}],xDimension:.94};assert.throws(()=>symbolInfo(long),/165/);
});
test('serialized symbols preserve full geometry and input; tampering is rejected',()=>{
 const s=defaultSettings(),info=symbolInfo(s),p=newProject();const o={...s,id:'barcode',type:'barcode',x:5,y:10,keepAspect:true,width:info.width,height:info.height};p.pages[0].objects=[o];
 assert.equal(barcodeObjectValid(o),true);assert.deepEqual(validateProject(JSON.parse(JSON.stringify(p))),p);
 o.width=10;assert.throws(()=>validateProject(p));o.width=info.width;o.x=-1;assert.throws(()=>validateProject(p));o.x=90;assert.throws(()=>validateProject(p));
});
