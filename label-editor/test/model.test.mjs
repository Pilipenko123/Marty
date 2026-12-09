import test from 'node:test';
import assert from 'node:assert/strict';
import { newProject, validateProject, cleanResources } from '../src/model.ts';

test('new project round-trips without losing physical sizes', () => {
 const p=newProject(); p.pages[0].width=105.25; p.pages[0].height=148.5;
 assert.deepEqual(validateProject(JSON.parse(JSON.stringify(p))),p);
});
test('project retains background, crop and resource metadata', () => {
 const p=newProject();p.resources.push({id:'a',kind:'pdf',name:'label.pdf',data:'data:application/pdf;base64,JVBERg=='});
 p.pages[0].background={resourceId:'a',pdfPage:2,x:-1,y:2,width:100,height:130,locked:true,crop:{top:1,right:2,bottom:3,left:4}};
 assert.deepEqual(validateProject(JSON.parse(JSON.stringify(p))),p);
});
test('rejects damaged or incompatible projects and resources', () => {
 for(const p of [null,{}, {format:'labelproj',version:2,pages:[],resources:[],name:'x'}, {...newProject(),pages:[]}]) assert.throws(()=>validateProject(p));
 const p=newProject();p.resources=[{id:'1',name:'x',kind:'image',data:'javascript:alert(1)'}];assert.throws(()=>validateProject(p));
});
test('rejects invalid page sizes, broken references and crop', () => {
 const p=newProject();p.pages[0].width=-1;assert.throws(()=>validateProject(p));p.pages[0].width=105;
 p.pages[0].background={resourceId:'missing',x:0,y:0,width:10,height:10,locked:true,crop:{top:0,bottom:0,left:0,right:0}};assert.throws(()=>validateProject(p));
 p.resources=[{id:'missing',name:'x',kind:'image',data:'data:image/png;base64,AA=='}];p.pages[0].background.crop.left=99;p.pages[0].background.crop.right=1;assert.throws(()=>validateProject(p));
});
test('unused resources are removed without removing a shared PDF', () => {
 const p=newProject();p.resources=[{id:'pdf',name:'x',kind:'pdf',data:'data:application/pdf;base64,AA=='},{id:'old',name:'x',kind:'image',data:'data:image/png;base64,AA=='}];
 p.pages[0].background={resourceId:'pdf',pdfPage:1,x:0,y:0,width:10,height:10,locked:true,crop:{top:0,bottom:0,left:0,right:0}};
 assert.deepEqual(cleanResources(p).resources.map(r=>r.id),['pdf']);
});
test('editable objects round-trip and images stay embedded', () => {
 const p=newProject();p.resources=[{id:'im',name:'image.png',kind:'image',data:'data:image/png;base64,AA=='}];
 p.pages[0].objects=[{id:'t',type:'text',role:'date',text:'2026.12',font:'Arial',fontSize:12,bold:true,align:'center',color:'#112233',x:1,y:2,width:20,height:10,keepAspect:false}, {id:'i',type:'image',resourceId:'im',x:3,y:4,width:20,height:30,keepAspect:true}];
 assert.deepEqual(validateProject(JSON.parse(JSON.stringify(p))),p);
 assert.equal(cleanResources(p).resources[0].id,'im');
 p.pages[0].objects[1].resourceId='missing';assert.throws(()=>validateProject(p));
});
test('object geometry and types are checked on import', () => {
 const p=newProject();const base={id:'a',x:0,y:0,width:10,height:10,keepAspect:false};
 p.pages[0].objects=[{...base,type:'rect',fill:'#ffffff',stroke:'#000000',strokeWidth:0}];assert.doesNotThrow(()=>validateProject(p));
 p.pages[0].objects[0].width=0;assert.throws(()=>validateProject(p));
 p.pages[0].objects=[{...base,type:'mystery'}];assert.throws(()=>validateProject(p));
});

test('legacy date, lot and serial text objects remain editable in saved projects',()=>{
 const p=newProject();
 p.pages[0].objects=['date','lot','serial'].map((role,i)=>({id:role,type:'text',role,text:['2026.12','LOT: 0001','S/N: 0001'][i],x:10,y:10+i*10,width:50,height:10,keepAspect:false,font:'Arial',fontSize:12,bold:false,align:'left',color:'#202020'}));
 assert.deepEqual(validateProject(JSON.parse(JSON.stringify(p))),p);
});
