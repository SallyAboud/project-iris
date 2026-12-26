import fs from 'node:fs';
import http from 'node:http';
import { loadDotEnv, buildConfig } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { purgeExpiredLocations } from './routes/location.js';

loadDotEnv();
const cfg = buildConfig();
const db = openDb(cfg.databasePath);
const { handler, ctx } = createApp({ db, cfg });

ctx.notifier.start(2000);
const purge = () => {
  try {
    const n = purgeExpiredLocations(db);
    if (n) console.log(`[retention] removed ${n} old location points`);
  } catch (e) { console.error('[retention]', e); }
};
purge();
setInterval(purge, 3600_000).unref();

const missing = [
  ['Gemini or Claude', cfg.ai.geminiKey || cfg.ai.anthropicKey],
  ['AZURE_SPEECH_KEY', cfg.speech.key],
  ['FCM_PROJECT_ID', cfg.fcm.projectId],
  ['TWILIO_ACCOUNT_SID', cfg.twilio.sid],
].filter(([, v]) => !v).map(([k]) => k);
if (missing.length) console.warn(`[config] not configured: ${missing.join(', ')} — related features will answer 503 / record failures, never fake success`);

const assets=new Map();
for(const [file,mime] of [['index.html','text/html'],['app.js','application/javascript'],['style.css','text/css']]){
 const url=new URL('../../android/app/src/main/assets/'+file,import.meta.url);
 if(fs.existsSync(url)) assets.set('/'+file,{mime,bytes:fs.readFileSync(url)});
}
const server = http.createServer((req,res)=>{
 const a=assets.get(req.url==='/'?'/index.html':req.url);
 if(req.method==='GET'&&a){
  res.writeHead(200,{'Content-Type':a.mime+'; charset=utf-8','Cache-Control':'no-store','X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff'});
  return res.end(a.bytes);
 }
 return handler(req,res);
});
server.requestTimeout = 60_000;
server.headersTimeout = 15_000;
server.listen(cfg.port, cfg.isProd ? (process.env.BIND_HOST || "127.0.0.1") : "127.0.0.1", () => console.log(`smart-glasses backend on :${cfg.port} (${cfg.env})`));

const shutdown = () => { ctx.notifier.stop(); server.close(() => { db.close(); process.exit(0); }); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
