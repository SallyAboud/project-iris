import test from "node:test";
import assert from "node:assert/strict";
import { startTestServer } from "./helpers.js";
test("role-specific device enrolment, guide heartbeat and revoked location on SOS", async (t) => {
  const s = await startTestServer();
  t.after(s.close);
  const { blind: b, guide: g } = await s.linked();
  const call = (u, m, p, body) =>
    s.call(m, "/v1/" + p, { token: u.token, body });
  for (let u of [b, g])
    assert.equal(
      (await call(u, "PUT", "device/register", { device_id: "SG-001" })).status,
      u === b ? 200 : 403,
    );
  await call(g, "GET", "guide/dashboard");
  assert.equal(
    (await call(b, "GET", "me/guides/status")).data.guides[0].app_open_now,
    true,
  );
  const location = {
    lat: 30,
    lng: 31,
    recorded_at: s.clock.t,
    source: "glasses_gps",
  };
  assert.equal(
    (await call(b, "POST", "locations", { points: [location] })).status,
    200,
  );
  await call(b, "PUT", "me/privacy", { location_sharing: false });
  const r = await call(b, "POST", "emergencies", {
    idempotency_key: "private_001",
    type: "sos",
    location,
  });
  assert.equal(r.data.emergency.location, null);
});
test("unverified contacts excluded and logout invalidates bearer immediately", async (t) => {
  const s = await startTestServer();
  t.after(s.close);
  const { blind, guide } = await s.linked();
  await s.call("POST", "/v1/blind/" + blind.id + "/contacts", {
    token: guide.token,
    body: { name: "Family", phone: "+201234567891" },
  });
  const result = await s.call("POST", "/v1/emergencies", {
    token: blind.token,
    body: { type: "sos", idempotency_key: "safe" },
  });
  assert.equal(
    result.data.emergency.notifications.some((n) => n.channel === "sms"),
    false,
  );
  await s.call("POST", "/v1/auth/logout", { token: blind.token, body: {} });
  assert.equal(
    (await s.call("GET", "/v1/me", { token: blind.token })).status,
    401,
  );
});

test('voice codes are single-use, bound to verified email, wearer-only',async t=>{
 const s=await startTestServer();t.after(s.close);
 const post=async(path,body)=>s.call('POST','/v1/auth/voice-'+path,{body});
 async function request(email){
  const {data}=await post('code',{email});
  return {challenge:data.challenge,code:s.lastCode(email),name:'Nour'};
 }
 const code=await request('wear@test.io');
 const first=await post('login',code);
 assert.equal(first.data.user.role,'blind');
 assert.equal((await post('login',code)).status,400);
 assert.equal((await post('login',await request('wear@test.io'))).data.user.id,first.data.user.id);
 await s.user('guide','guide@test.io');
 assert.equal((await post('login',await request('guide@test.io'))).status,403);
 const old=await request('old@test.io');s.clock.t+=301000;
 assert.equal((await post('login',old)).status,400);
});
