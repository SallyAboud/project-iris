import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const host = process.argv[2] || "127.0.0.1";
const key = process.env.SIM_KEY
  ? Buffer.from(process.env.SIM_KEY, "base64url")
  : randomBytes(32);
const device_id = "SG-DE0001";
console.log(
  "SIMULATED BOARDS. Use only with isolated SIMULATION backend.\nsg1:" +
    device_id +
    ":" +
    key.toString("base64url"),
);
const jpeg = process.argv[3] && readFileSync(process.argv[3]),
  audio = process.argv[4] && readFileSync(process.argv[4]);
const ts = () => Math.floor(process.uptime() * 1000) >>> 0;
let main,
  d = 200,
  fix = true,
  i = 0;
function frame(type, seq, flags, bytes) {
  let h = Buffer.alloc(8);
  h[0] = type;
  h[1] = flags;
  h.writeUInt16LE(seq % 65536, 2);
  h.writeUInt32LE(ts(), 4);
  return Buffer.concat([h, bytes]);
}
function connect(board, delay = 1000) {
  let ws = new WebSocket("ws://" + host + ":8765/" + board),
    timers = [],
    video,
    welcomed = false,
    n = 0;
  ws.binaryType = "arraybuffer";
  const send = (t, args = {}) => {
    if (ws.readyState === 1) ws.send(JSON.stringify({ ts: ts(), t, ...args }));
  };
  const repeat = (fn, ms) => timers.push(setInterval(fn, ms));
  function photo(seq) {
    if (jpeg) ws.send(frame(1, seq, 3, jpeg));
    else
      send("error", {
        code: "capture_failed",
        id: seq,
        msg: "Supply JPEG path",
      });
  }
  ws.onclose = () => {
    for (const t of timers) clearInterval(t);
    clearInterval(video);
    if (board === "main") main = null;
    setTimeout(() => connect(board, Math.min(delay * 2, 8000)), delay);
  };
  ws.onerror = (e) => console.log(board, "connection error", e.message);
  ws.onmessage = ({ data }) => {
    if (typeof data !== "string") {
      const b = Buffer.from(data);
      if (b[0] === 3 && b[1] & 1) console.log("Speaker clip received");
      return;
    }
    const m = JSON.parse(data);
    if (m.t === "challenge") {
      const auth = createHmac("sha256", key)
        .update(Buffer.from(m.nonce, "base64"))
        .update(board)
        .digest("base64");
      return send("hello", {
        proto: 1,
        device_id,
        fw: "1.0.0",
        board,
        mac: "00:00:00:00:00:01",
        auth,
      });
    }
    if (m.t === "welcome" && !welcomed) {
      welcomed = true;
      delay = 1000;
      console.log(board, "authenticated");
      if (board === "main") {
        main = send;
        repeat(
          () =>
            send("sensors", {
              us_ok: true,
              us_cm: d,
              ir_ok: false,
              ir_cm: null,
              level: d < 50 ? 3 : d <= 100 ? 2 : d <= 150 ? 1 : 0,
            }),
          100,
        );
        repeat(
          () =>
            send("gps", {
              fix,
              lat: fix ? 30.044 + (i++ % 80) * 0.00001 : null,
              lng: fix ? 31.235 : null,
              hdop: 1.2,
              accuracy_m: 8,
              sats: fix ? 8 : 0,
              speed_kmh: 3,
              course_deg: 0,
              utc: new Date().toISOString(),
            }),
          1000,
        );
        repeat(
          () =>
            send("status", {
              battery_pct: 78,
              rssi: -50,
              heap: 132000,
              us_ok: true,
              ir_ok: false,
              imu_ok: true,
              gps_ok: fix,
              mic_ok: !!audio,
              spk_ok: true,
              uptime_s: Math.floor(ts() / 1000),
            }),
          5000,
        );
      }
      return;
    }
    if (!welcomed) return;
    if (m.t === "capture") photo(m.id);
    else if (m.t === "stream") {
      clearInterval(video);
      if (m.on && jpeg) video = setInterval(() => photo(n++), 1000 / m.fps);
      else if (m.on) send("error", { code: "need_jpeg" });
    } else if (m.t === "mic" && m.on) {
      if (!audio) return send("error", { code: "need_pcm" });
      for (let j = 0; j < audio.length; j += 640) {
        const b = Buffer.alloc(640);
        audio.copy(b, 0, j, j + 640);
        ws.send(
          frame(
            2,
            j / 640,
            (j === 0 ? 2 : 0) | (j + 640 >= audio.length ? 1 : 0),
            b,
          ),
        );
      }
    } else console.log(board, m);
  };
}
connect("main");
connect("cam");
console.log("Commands: 35 (cm), fall, single, double, lost, fix");
createInterface({ input: process.stdin }).on("line", (cmd) => {
  if (!main) return console.log("Waiting for main authentication");
  if (["single", "double"].includes(cmd)) main("button", { action: cmd });
  else if (cmd === "fall")
    for (const kind of ["freefall", "impact", "sudden_tilt"])
      main("motion_event", { kind, min_g: 0.3, peak_g: 3, duration_ms: 110 });
  else if (["fix", "lost"].includes(cmd)) fix = cmd === "fix";
  else if (+cmd >= 2 && +cmd <= 400) d = +cmd;
});
