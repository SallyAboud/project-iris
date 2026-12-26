import {HttpError} from '../lib/http.js';
import {parseJsonLoose} from './anthropic.js';

export function createGemini({ai}, send=fetch) {
  async function callJson({system,messages,maxTokens=700,timeoutMs=30000}) {
    const contents=messages.map(({role,content})=>({
      role:role==='assistant'?'model':'user',
      parts:typeof content==='string'?[{text:content}]:content.map(b=>b.type==='image'
        ? {inlineData:{mimeType:b.source.media_type,data:b.source.data}} : {text:b.text})
    }));
    const url='https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(ai.geminiModel)+':generateContent';
    try {
      const response=await send(url,{
        method:'POST',signal:AbortSignal.timeout(timeoutMs),
        headers:{'Content-Type':'application/json','x-goog-api-key':ai.geminiKey},
        body:JSON.stringify({systemInstruction:{parts:[{text:system}]},contents,
          generationConfig:{temperature:0.2,responseMimeType:'application/json',maxOutputTokens:4096+maxTokens}})
      });
      if(!response.ok) {
        const msg={429:'Gemini quota reached. Check your free limits or try later.',404:'Check GEMINI_MODEL in backend/.env.',400:'Check your Gemini key and request.',403:'Gemini access denied. Check your project and key.'};
        throw new HttpError(503,'gemini_error',msg[response.status]||'Gemini unavailable. Try later.');
      }
      const candidate=(await response.json()).candidates?.[0];
      if(candidate?.finishReason!=='STOP')throw new HttpError(502,'ai_bad_output','No complete Gemini response. Try another input.');
      return parseJsonLoose(candidate.content.parts.filter(p=>!p.thought).map(p=>p.text).join(''));
    } catch(e) {
      if(e instanceof HttpError)throw e;
      throw new HttpError(503,'gemini_network','Could not reach Gemini. Check internet and retry.');
    }
  }
  return {callJson};
}
