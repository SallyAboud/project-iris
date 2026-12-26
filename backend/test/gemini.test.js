import test from 'node:test';
import assert from 'node:assert/strict';
import {startTestServer,json} from './helpers.js';
test('Gemini vision, Arabic assistant, OCR and quota',async t=>{
 const s=await startTestServer({GEMINI_API_KEY:'mock'});
 t.after(s.close);
 const {token}=await s.user('blind','gem@example.com');
 let out={speech:'Desk',objects:[]},request;
 s.fetchImpl.on('generativelanguage.googleapis.com',(_,init)=>{
   request=JSON.parse(init.body);
   return out?json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(out)}]}}]}):json({},429);
 });
 const call=(task,body)=>s.call('POST','/v1/ai/'+task,{token,body});
 const image_b64='A'.repeat(400);
 assert.equal((await call('vision',{task:'describe',image_b64})).data.speech,'Desk');
 assert.equal(request.contents[0].parts[0].inlineData.data,image_b64);
 out={reply:'أهلا',intent:'general'};
 assert.equal((await call('assistant',{text:'مرحبا',language:'ar-EG'})).data.reply,out.reply);
 out={blocks:[{text:'Hello'}]};
 assert.equal((await call('read',{image_b64})).data.blocks[0].text,'Hello');
 out=null;
 assert.equal((await call('assistant',{text:'Hello'})).status,503);
});
