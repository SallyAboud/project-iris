// Local-only, in-memory demonstration. Never send real alerts or provider email.
process.env.NODE_ENV='development';
process.env.SIMULATION='1';
process.env.SKIP_CODES=process.env.SKIP_CODES||'1';
process.env.PORT=process.env.PORT||'8080';
await import('./src/index.js');
