/**
 * Server-Sent Events hub. Guides keep one stream open while the app is in the foreground;
 * FCM covers the background. Each subscriber only receives events for blind users it may see.
 */
export function createEventHub() {
  const subs = new Set(); // { userId, res }

  function subscribe(userId, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    const sub = { userId, res };
    subs.add(sub);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    res.on('close', () => { clearInterval(ping); subs.delete(sub); });
    return sub;
  }

  /** Send to the given user ids. */
  function publish(userIds, event, data) {
    const ids = new Set(userIds);
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const s of subs) if (ids.has(s.userId)) s.res.write(payload);
  }

  const count = () => subs.size;
  const presence = new Map();
  function touch(id) {
    const t=Date.now();
    for(const [k,last] of presence) if(t-last>75000)presence.delete(k);
    presence.set(id,t);
  }
  const isOnline = (userId) => Date.now()-presence.get(userId)<75000 || [...subs].some((s) => s.userId === userId);
  return { touch, subscribe, publish, count, isOnline };
}
