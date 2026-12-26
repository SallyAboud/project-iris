"use strict";
const $ = (id) => document.getElementById(id),
  P = window.Phone,
  now = () => Date.now();
let pushToken = "",
  foregroundOnly = true;
let ar = navigator.language.startsWith("ar"),
  session,
  me,
  page = "home",
  mode = "login",
  refresh,
  person = "",
  timer = 0,
  watch,
  last = "",
  listenFor,
  speech = 0,
  book = [],
  line = 0,
  reading = false,
  conn = { main: false, cam: false },
  status = {},
  fix,
  device = "",
  lastSent = 0,
  readingId,
  fallTimer,
  active = [],
  seen = new Set(),
  pending,
  sim = false,
  speaker = false,
  stream = false,
  capture,
  mic = false,
  free = 0,
  impact = 0,
  level = 0,
  lastWarning = 0,
  seq = 0,
  lastScene = "",
  lastSceneTime = 0;
const L = (en, arabic) => (ar ? arabic : en),
  lang = () => L("en", "ar-EG"),
  uid = () => Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
const sid = uid(),
  blind = () => me?.user.role === "blind",
  time = (t) => (t ? new Date(t).toLocaleString(lang()) : "—"),
  yes = (b) => (b ? L("Yes", "نعم") : L("No", "لا"));
function el(parent, tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  parent.append(n);
  return n;
}
const section = (p, title, tag = "section") => {
  let n = el(p, tag);
  if (title) el(n, "h2", title);
  return n;
};
const row = (p) => el(p, "div", null, "row"),
  para = (p, t) => el(p, "p", t);
function button(p, label, action, cls) {
  const n = el(p, "button", label, cls);
  n.onclick = () =>
    run(async () => {
      n.disabled = true;
      try {
        await action();
      } finally {
        n.disabled = false;
      }
    });
  return n;
}
function field(p, title, type = "text", value = "") {
  const label = el(p, "label", title),
    n = el(label, "input");
  n.type = type;
  n.value = value;
  return n;
}
function run(fn) {
  return Promise.resolve()
    .then(fn)
    .catch((e) => notify(e.message || String(e)));
}
function speak(t) {
  if (hands && reading && book[line] !== t) {
    reading = false;
    awaitingRead = false;
  }
  const id = String(++speech);
  const locale =
    reading && book[line] === t
      ? /[\u0600-\u06ff]/.test(t)
        ? "ar-EG"
        : "en-US"
      : L("en-US", "ar-EG");
  if (P) P.speak(t.slice(0, 3900), locale, id);
  else if (window.speechSynthesis) {
    speechSynthesis.cancel();
    let u = new SpeechSynthesisUtterance(t);
    u.lang = locale;
    u.onend = () => receive("done", id);
    speechSynthesis.speak(u);
  }
  return id;
}
function notify(t, voice = true) {
  $("notice").textContent = t;
  if (voice && t) {
    last = t;
    speak(t);
  }
}
function quiet() {
  reading = false;
  speech++;
  if (P) P.quiet();
  else window.speechSynthesis?.cancel();
  send("audio_stop");
}
function listen(fn) {
  quiet();
  listenFor = fn;
  if (P) return P.listen(L("en-US", "ar-EG"));
  const R = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!R)
    return notify(
      L("Speech input unavailable. Use text.", "الصوت غير متاح. استخدم النص"),
    );
  const r = new R();
  r.lang = L("en-US", "ar-EG");
  r.onresult = (e) => receive("heard", e.results[0][0].transcript);
  r.onerror = () =>
    notify(L("Speech recognition failed", "تعذر التعرف على الكلام"));
  r.start();
}
async function api(
  path,
  data,
  method = data === undefined ? "GET" : "POST",
  retry = true,
) {
  const auth = session,
    headers = {
      "Content-Type":
        data instanceof Uint8Array
          ? "application/octet-stream"
          : "application/json",
    };
  if (auth) headers.Authorization = "Bearer " + auth.access_token;
  let res,
    abort = new AbortController(),
    timeout = setTimeout(
      () => abort.abort(),
      path.startsWith("ai/") ? 48000 : 10000,
    );
  try {
    res = await fetch("/v1/" + path, {
      method,
      headers,
      cache: "no-store",
      signal: abort.signal,
      body: data instanceof Uint8Array ? data : JSON.stringify(data),
    });
  } catch {
    throw Error(
      L(
        "Server unreachable. Check your connection.",
        "تعذر الاتصال بالخادم. تحقق من الشبكة",
      ),
    );
  } finally {
    clearTimeout(timeout);
  }
  if (
    res.status === 401 &&
    auth &&
    retry &&
    path !== "auth/refresh" &&
    path !== "me/delete-account"
  ) {
    if (session === auth) {
      refresh ??= api(
        "auth/refresh",
        { refresh_token: auth.refresh_token },
        "POST",
        false,
      )
        .then((s) => {
          if (session === auth) {
            session = s;
            if (!signingOut && hands)
              P.remember(s.refresh_token);
          }
        })
        .finally(() => (refresh = null));
      await refresh;
    }
    return api(path, data, method, false);
  }
  if (res.ok && path === "ai/tts")
    return new Uint8Array(await res.arrayBuffer());
  let r = await res.json();
  if (!res.ok) {
    if (res.status === 401 && auth && path === "auth/refresh") {
      exit();
      throw Error(
        L("Session expired. Sign in again.", "انتهت الجلسة. سجل الدخول"),
      );
    }
    throw Error(
      L(
        "",
        res.status >= 500
          ? "الخدمة غير متاحة. "
          : "تحقق من البيانات والصلاحيات. ",
      ) + (r.error?.message || res.status),
    );
  }
  return r;
}
let signingOut = false;
async function signOut() {
  if (signingOut || !session) return;
  signingOut = true;
  clearInterval(timer);
  if (hands) {
    P.handsFree("");
    P.remember("");
  }
  try {
    await api("auth/logout", {
      refresh_token: session.refresh_token,
      push_token: pushToken,
    });
  } finally {
    exit();
  }
}
function exit() {
  if (hands) {
    P.handsFree("");
    P.remember("");
  }
  clearInterval(timer);
  clearTimeout(fallTimer);
  quiet();
  P?.irisLink?.(false);
  P?.connect("");
  P?.locate(false);
  P?.ring("");
  if (watch != null) navigator.geolocation.clearWatch(watch);
  session = me = null;
  // Every sign-out ends at the wearer / guide question.
  if (P?.returnToLogin) P.returnToLogin();
  else location.reload();
}
function authUI(p) {
  const login = mode === "login",
    reset = mode === "reset";
  let box = section(p, null, "article");
  el(
    box,
    "h1",
    login
      ? L("Welcome back", "أهلاً بعودتك")
      : reset
        ? L("Reset password", "استعادة كلمة المرور")
        : L("Create account", "إنشاء حساب"),
  );
  if (P)
    button(p, L("← Change mode", "→ تغيير الوضع"), () => chooseMode(), "light");
  const intro = L(
    "Choose sign in or create account. You can dictate your email. Enter passwords privately with the keyboard.",
    "اختر الدخول أو إنشاء حساب. يمكنك إملاء البريد الإلكتروني. أدخل كلمة السر على لوحة المفاتيح بخصوصية",
  );
  para(box, intro);
  button(
    box,
    L("Listen to instructions", "استمع للتعليمات"),
    () => speak(intro),
    "light",
  );
  const nav = row(p);
  for (const [key, name] of [
    ["login", L("Sign in", "دخول")],
    ["register", L("Register", "تسجيل")],
    ["reset", L("Reset", "استعادة")],
  ])
    button(
      nav,
      name,
      () => {
        mode = key;
        draw();
      },
      mode === key ? "primary" : "light",
    );
  box = section(p);
  let role, name;
  if (!login && !reset) {
    para(
      box,
      L(
        "Wearer accounts share GPS and route history with approved guides by default. Change Privacy before pairing.",
        "تتم مشاركة الموقع والسجل مع المرافق المعتمد افتراضيًا. غيّر الخصوصية قبل الربط",
      ),
    );
    role = el(el(box, "label", L("I am a", "نوع الحساب")), "select");
    const roles = [
      ["blind", L("Glasses wearer", "مستخدم النظارة")],
      ["guide", L("Guide", "مرافق")],
    ];
    if (P) {
      // Guide mode: a wearer account made here continues in speech mode.
      roles.reverse();
      roles[1][1] = L(
        "Glasses wearer • switches to speech mode",
        "مستخدم النظارة • ينتقل إلى وضع الصوت",
      );
    }
    for (let [v, t] of roles)
      el(role, "option", t).value = v;
    name = field(box, L("Name", "الاسم"));
    button(
      box,
      L("Dictate name", "إملاء الاسم"),
      () =>
        listen((t) => {
          name.value = t;
          speak(t);
        }),
      "light",
    );
  }
  const email = field(box, L("Email", "البريد الإلكتروني"), "email");
  button(
    box,
    L("Dictate email", "إملاء البريد"),
    () =>
      listen((t) => {
        email.value = t
          .replace(/ at | آت /gi, "@")
          .replace(/ dot | دوت /gi, ".")
          .replace(/\s/g, "");
        speak(email.value);
      }),
    "light",
  );
  let code;
  if (reset) {
    button(box, L("Send reset code", "أرسل رمز الاستعادة"), async () => {
      await api("auth/password/forgot", { email: email.value });
      notify(L("Check your email", "راجع بريدك"));
    });
    code = field(box, L("Reset code", "رمز الاستعادة"));
  }
  const password = field(
    box,
    L("Password · 8+ characters", "كلمة السر · ٨ أحرف على الأقل"),
    "password",
  );
  button(
    box,
    login
      ? L("Sign in securely", "تسجيل الدخول")
      : reset
        ? L("Save password", "حفظ كلمة السر")
        : L("Create account", "إنشاء الحساب"),
    async () => {
      if (reset) {
        await api("auth/password/reset", {
          email: email.value,
          code: code.value,
          new_password: password.value,
        });
        mode = "login";
        draw();
        return notify(L("Password saved", "تم الحفظ"));
      }
      session = await api("auth/" + mode, {
        email: email.value,
        password: password.value,
        name: name?.value,
        language: lang(),
        role: role?.value,
      });
      if (P && session.user.role === "blind") {
        sim = (await api("mode")).simulation;
        return enterVoice(session);
      }
      me = await api("me");
      page = "home";
      draw();
      notify(
        L(
          "Signed in. Open Links to pair.",
          "تم الدخول. افتح الربط للاقتران",
        ),
      );
      if (!blind()) P?.alerts();
      if (blind())
        run(async () => {
          sim = (await api("mode")).simulation;
          demoLabel();
        });
      startPolling();
    },
    "primary",
  );
}
function go(v) {
  page = v;
  notify("", false);
  draw();
  window.scrollTo(0, 0);
}
function draw() {
  if (hands) return voiceScreen();
  if (choosing) return chooseScreen();
  document.documentElement.dir = L("ltr", "rtl");
  document.documentElement.lang = lang();
  $("lang").textContent = L("العربية", "English");
  const p = $("screen");
  p.replaceChildren();
  if (!me) return authUI(p);
  if (page !== "device" && stream) toggleStream();
  el(
    p,
    "h1",
    (blind()
      ? L("My glasses", "نظارتي")
      : L("Guide dashboard", "لوحة المرافق")) +
      " · " +
      me.user.name,
  );
  const nav = el(p, "nav");
  for (const [v, t] of [
    ["home", L("Home", "الرئيسية")],
    ["links", L("Links", "الربط")],
    ["events", L("Alerts", "التنبيهات")],
    ...(blind()
      ? [
          ["device", L("Device", "الجهاز")],
          ["privacy", L("Privacy", "الخصوصية")],
        ]
      : [
          ["route", L("Routes", "المسارات")],
          ["contacts", L("Contacts", "جهات الاتصال")],
        ]),
  ])
    button(nav, t, () => go(v), page === v ? "selected" : "");
  const body = el(p, "div");
  if (page === "links") run(() => links(body));
  else if (page === "events") run(() => events(body));
  else if (blind())
    ({ home: home, device: devices, privacy: privacy })[page](body);
  else run(() => guide(body));
  const foot = section(p, L("Account", "الحساب"));
  button(foot, L("Sign out", "خروج"), signOut, "light");
  let details = el(foot, "details");
  el(details, "summary", L("Delete account", "حذف الحساب"));
  const pass = field(
    details,
    L("Confirm password for permanent deletion", "أكد كلمة السر للحذف النهائي"),
    "password",
  );
  button(
    details,
    L("Permanently delete", "حذف نهائي"),
    async () => {
      await api("me/delete-account", { password: pass.value });
      exit();
    },
    "danger",
  );
}
$("lang").onclick = () => {
  ar = !ar;
  P?.voiceLang?.(ar ? "ar" : "en");
  if (choosing) return chooseMode();
  draw();
  demoLabel();
  showAlarm();
};
async function links(p) {
  if (!me.user.email_verified) {
    let b = section(p, L("Verify email", "تأكيد البريد")),
      code = field(b, L("Six-digit email code", "رمز البريد من ستة أرقام"));
    button(b, L("Verify email", "تأكيد البريد"), async () => {
      await api("auth/verify-email", { code: code.value });
      me = await api("me");
      draw();
      notify(L("Verified", "تم التأكيد"));
    });
    button(
      b,
      L("Resend code", "إعادة الإرسال"),
      async () => {
        await api("auth/resend-verification", {});
        notify(L("Check your email", "راجع البريد"));
      },
      "light",
    );
    return;
  }
  if (blind())
    button(
      p,
      L("Create 10-minute pairing code", "إنشاء رمز اقتران لعشر دقائق"),
      async () => notify((await api("pairing/codes", {})).spoken),
      "primary",
    );
  else {
    let code = field(p, L("Pairing code", "رمز الاقتران"));
    button(p, L("Request access", "طلب الربط"), async () => {
      await api("pairing/redeem", { code: code.value.replace(/\s/g, "") });
      draw();
    });
  }
  button(p, L("Refresh links", "تحديث الربط"), () => draw(), "light");
  for (const l of (await api("links")).links) {
    let name = (blind() ? l.guide : l.blind).name,
      b = section(
        p,
        name +
          " · " +
          (l.status === "active"
            ? L("Connected", "مرتبط")
            : L("Pending", "قيد الانتظار")),
      );
    if (blind() && l.status === "pending") {
      const msg = L(
        "Allow " +
          name +
          " to receive alerts and manage contacts? Location and history follow your privacy settings.",
        "هل تسمح للمرافق " +
          name +
          " بإدارة جهات الاتصال واستلام التنبيهات؟ يخضع الموقع والسجل لإعدادات الخصوصية",
      );
      para(b, msg);
      speak(msg);
      const decide = async (accept) => {
        await api("links/" + l.id + "/confirm", { accept });
        draw();
        notify(accept ? L("Approved", "تم القبول") : L("Declined", "تم الرفض"));
      };
      button(b, L("Approve", "قبول"), () => decide(true), "primary");
      button(b, L("Say approve or reject", "قل موافق أو أرفض"), () =>
        listen((t) =>
          /^(approve|موافق)$/i.test(t)
            ? decide(true)
            : /^(reject|أرفض|ارفض)$/i.test(t)
              ? decide(false)
              : notify(L("No change", "لم يتغير شيء")),
        ),
      );
      button(b, L("Reject", "رفض"), () => decide(false), "light");
    } else
      button(
        b,
        L("Unlink", "إلغاء الربط"),
        async () => {
          await api("links/" + l.id, undefined, "DELETE");
          draw();
        },
        "danger",
      );
  }
}
let gpsOn = false,
  op = 0,
  photo = "",
  watchdog,
  simClock;
function home(p) {
  if (sim)
    para(
      p,
      L(
        "Sample route and fall controls are below the assistant.",
        "أدوات محاكاة الموقع والسقوط بعد المساعد",
      ),
    );
  let b = section(p, null, "article");
  para(
    b,
    L("Share location", "مشاركة الموقع") +
      " · " +
      yes(me.privacy.location_sharing),
  );
  para(b, deviceText()).id = "state";
  button(b, L("Speak a command", "قل أمرًا"), () => listen(command), "big");
  para(
    b,
    L(
      "Try “Where am I?”, “Read”, “Pause”, “Resume”, “Repeat”, “Stop” or “SOS”.",
      "جرّب أنا فين، اقرأ، توقف مؤقت، كمل، كرر، توقف أو نجدة",
    ),
  );
  let r = row(p);
  button(r, L("SOS • Send now", "نجدة فورية"), () => raise("sos"), "danger");
  button(r, L("Cancel", "إلغاء"), cancel);
  r = row(p);
  button(r, L("Describe scene", "وصف المشهد"), () => vision(false), "primary");
  button(r, L("Read text", "قراءة النص"), () => vision(true), "primary");
  {
    let file = field(p, L("Choose camera photo", "اختر صورة"), "file");
    file.accept = "image/*";
    file.onchange = () =>
      run(async () => {
        photo = await compress(file.files[0]);
        notify(L("Photo selected", "تم اختيار الصورة"));
      });
  }
  r = row(p);
  button(r, L("Pause", "وقفة"), quiet, "light");
  button(r, L("Continue", "متابعة"), resume, "light");
  button(r, L("Repeat", "تكرار"), repeat, "light");
  button(r, L("Stop", "توقف"), stop, "light");
  button(p, L("Where am I?", "أنا فين؟"), where);
  button(p, L("Guide status", "حالة المرافق"), guides);
  button(p, L("Identify objects", "تحديد الأشياء"), () =>
    vision(false, undefined, "detect"),
  );
  let q = field(p, L("Ask anything", "اسأل أي سؤال"));
  button(p, L("Ask assistant", "اسأل المساعد"), () => command(q.value));
  button(
    p,
    L("Ask about this image", "اسأل عن الصورة"),
    () => vision(false, q.value, "ask"),
    "light",
  );
  button(
    p,
    L("Clear conversation and photo", "مسح المحادثة والصورة"),
    async () => {
      stop();
      photo = "";
      last = "";
      lastScene = "";
      await api("ai/session/end", { session_id: sid });
      draw();
      notify(L("Cleared", "تم المسح"));
    },
    "light",
  );
  if (sim) {
    b = section(
      p,
      L("Simulator • test accounts only", "محاكاة • حسابات تجريبية فقط"),
    );
    button(b, L("Start sample route", "تشغيل مسار تجريبي"), () => {
      clearInterval(simClock);
      let i = 0;
      function step() {
        receive(
          "main",
          JSON.stringify({
            t: "gps",
            fix: true,
            lat: 30.0444 + (i++ % 25) * 0.0001,
            lng: 31.2357 + (i % 25) * 0.0001,
            accuracy_m: 8,
            utc: new Date().toISOString(),
          }),
        );
      }
      step();
      simClock = setInterval(step, 5000);
    });
    button(b, L("Lost fix", "فقد الإشارة"), () => {
      clearInterval(simClock);
      receive("main", '{"t":"gps","fix":false}');
    });
    button(b, L("Critical obstacle", "عائق قريب"), () =>
      receive("main", '{"t":"sensors","level":3,"us_ok":true,"us_cm":32}'),
    );
    button(b, L("Possible fall", "احتمال سقوط"), () => {
      for (let kind of ["freefall", "impact", "sudden_tilt"])
        motion({ kind, min_g: 0.3, peak_g: 3, duration_ms: 90 });
    });
  }
}
function stop() {
  awaitingRead = false;
  quiet();
  book = [];
  line = 0;
  op++;
  if (capture) {
    clearTimeout(capture.timeout);
    capture.reject(Error(L("Stopped", "توقف")));
    capture = null;
  }
  send("mic", { on: false, mode: "vad" });
  mic = false;
}
function repeat() {
  if (book.length) {
    line = Math.min(line, book.length - 1);
    resume();
  } else speak(last || L("Nothing to repeat", "لا يوجد شيء للتكرار"));
}
function resume() {
  awaitingRead = false;
  if (!book[line]) return notify(L("No more text", "لا يوجد نص آخر"));
  reading = true;
  last = book[line];
  $("notice").textContent = last;
  readingId = speak(last);
}
async function guides() {
  const gs = (await api("me/guides/status")).guides;
  notify(
    gs
      .map(
        (g) =>
          g.name + " · " + L("app online", "متصل") + " " + yes(g.app_open_now),
      )
      .join(", ") || L("No linked guide", "لا يوجد مرافق"),
  );
}
async function where() {
  if (!fix)
    return notify(
      L(
        "No GPS fix. Enable GPS under Device.",
        "الموقع غير متاح. فعّل الموقع من الجهاز",
      ),
    );
  let f = fix;
  notify(position(f));
  try {
    let r = await api(
      "geo/reverse?lat=" +
        f.lat +
        "&lng=" +
        f.lng +
        "&language=" +
        lang() +
        (f.accuracy_m ? "&accuracy_m=" + f.accuracy_m : ""),
    );
    if (r.formatted) notify(r.formatted + " · " + position(f));
  } catch {
    notify(position(f) + " · " + L("Address unavailable", "العنوان غير متاح"));
  }
}
async function command(input) {
  const t = input
    .trim()
    .toLowerCase()
    .replace(/[?؟!.]+$/, "");
  if (/^(sos|s o s|نجدة|استغاثة)$/.test(t)) return raise("sos");
  if (/^(cancel|إلغاء|الغاء)$/.test(t)) return cancel();
  if (/^(pause|وقفة|توقف مؤقت|قف مؤقتا)$/.test(t)) return quiet();
  if (/^(stop|توقف|اسكت)$/.test(t)) return stop();
  if (/^(resume|continue|كمل|متابعة|استمر)$/.test(t)) return resume();
  if (/^(repeat|كرر|عيد)$/.test(t)) return repeat();
  if (/^(where am i|أنا فين|انا فين|أين أنا)$/.test(t)) return where();
  if (/^(read|read text|اقرأ|اقرا)$/.test(t)) return vision(true);
  if (/^(describe|describe scene|وصف|وصف المشهد)$/.test(t))
    return vision(false);
  if (/^(guide status|حالة المرافق)$/.test(t)) return guides();
  if (!t) return notify(L("Enter a question", "اكتب سؤالك"));
  const token = ++op;
  const a = await api("ai/assistant", {
    text: input,
    language: lang(),
    session_id: sid,
  });
  if (op !== token) return;
  const actions = {
    read_text: () => vision(true),
    where_am_i: where,
    describe_scene: () => vision(false),
    find_object: () => vision(false, a.target || input),
    color: () => vision(false, input, "ask"),
    guide_status: guides,
    repeat,
    stop_speaking: stop,
    device_status: () => notify(deviceText()),
    obstacle_check: () => notify(obstacleText()),
    sos: () => notify(L("Say SOS to send an alert", "قل نجدة لإرسال تنبيه")),
  };
  if (Object.hasOwn(actions, a.intent)) return actions[a.intent]();
  await answer(a.reply);
}
async function answer(t) {
  notify(t, !speaker || !conn.main);
  if (speaker && conn.main) {
    const token = op;
    try {
      const bytes = await api("ai/tts", { text: t, language: lang() });
      if (token !== op) return;
      let s = "";
      for (let i = 0; i < bytes.length; i += 8192)
        s += String.fromCharCode(...bytes.subarray(i, i + 8192));
      P.audio(btoa(s));
    } catch {
      notify(L("Glasses audio unavailable. ", "صوت النظارة غير متاح. ") + t);
    }
  }
}
async function compress(blob) {
  const img = await createImageBitmap(blob, { imageOrientation: "from-image" });
  const c = document.createElement("canvas"),
    k = Math.min(1, 1440 / Math.max(img.width, img.height));
  c.width = img.width * k;
  c.height = img.height * k;
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  img.close();
  for (let q of [0.86, 0.65, 0.45]) {
    let b = c.toDataURL("image/jpeg", q).split(",")[1];
    if (b.length < 1400000) return b;
  }
  throw Error(L("Image too large", "الصورة كبيرة"));
}
let irisSelected = false,
  irisRequest = null,
  irisSeq = 0,
  irisSeen = 0;
const irisRecent = () => irisSelected && now() - irisSeen < 15000;
const irisFailure = () =>
  Error(
    L(
      "Iris camera unavailable. Check power, Wi-Fi and the camera IP. Close the video in your browser.",
      "كاميرا النظارة غير متاحة. تحقق من الطاقة والشبكة والعنوان وأغلق بث المتصفح.",
    ),
  );
async function irisPhoto() {
  const wake = irisSend("CAMERA");
  const token = op;
  const until = now() + 11000;
  do {
    try {
      return await getIrisFrame();
    } catch (error) {
      if (!wake || now() >= until || token !== op) throw error;
      await new Promise((r) => setTimeout(r, 1200));
    }
  } while (token === op);
  throw Error(L("Stopped", "توقف"));
}
async function getIrisFrame() {
  if (irisRequest) throw Error(L("Camera busy", "الكاميرا مشغولة"));
  const id = ++irisSeq;
  try {
    const raw = await new Promise((resolve, reject) => {
      irisRequest = {
        id,
        resolve,
        reject,
        timeout: setTimeout(() => reject(irisFailure()), 9500),
      };
      P.irisFrame(id);
    });
    if (!raw) throw irisFailure();
    const result = await compress(
      new Blob([decode(raw)], { type: "image/jpeg" }),
    );
    irisSeen = now();
    return result;
  } catch (e) {
    irisSeen = 0;
    throw irisFailure();
  } finally {
    clearTimeout(irisRequest.timeout);
    irisRequest = null;
    if (blind()) report().catch(() => {});
  }
}
async function checkIris() {
  if (!P.irisConfigured?.())
    return notify(
      L(
        "The glasses camera address is not set. Say settings and ask a helper to enter it.",
        "عنوان كاميرا النظارة غير مضبوط. قل الإعدادات واطلب من أحد إدخاله.",
      ),
    );
  irisSelected = true;
  await irisPhoto();
  notify(L("Iris camera frame received.", "تم استلام صورة من كاميرا النظارة."));
}
async function vision(read, query, task = query ? "find" : "describe") {
  stop();
  let image_b64 = photo,
    token = op;
  if (hands && irisSelected) {
    image_b64 = await irisPhoto();
  } else if (conn.cam) {
    if (stream) toggleStream();
    let id = ++seq % 65536;
    const raw = await new Promise((resolve, reject) => {
      capture = {
        id,
        resolve,
        reject,
        timeout: setTimeout(() => {
          capture = null;
          reject(Error(L("Camera timed out", "انتهت مهلة الكاميرا")));
        }, 7000),
      };
      send(
        "capture",
        { id, res: read ? "XGA" : "SVGA", quality: 12, flash: false },
        "cam",
      );
    });
    image_b64 = await compress(new Blob([decode(raw)], { type: "image/jpeg" }));
  } else if (hands) {
    // Wearer mode only ever uses the camera on the glasses.
    throw Error(
      P.irisConfigured?.()
        ? L(
            "Glasses camera disconnected. Say connect glasses.",
            "كاميرا النظارة مفصولة. قل اتصال بالنظارة.",
          )
        : L(
            "The glasses camera address is not set. Say settings and ask a helper to enter it.",
            "عنوان كاميرا النظارة غير مضبوط. قل الإعدادات واطلب من أحد إدخاله.",
          ),
    );
  }
  if (!image_b64)
    throw Error(
      L(
        "Camera unavailable. Connect camera or select a photo.",
        "الكاميرا غير متصلة. وصّل الكاميرا أو اختر صورة",
      ),
    );
  if (token !== op) return;
  notify(L("Analyzing image…", "جارٍ تحليل الصورة"), false);
  let r = await api(read ? "ai/read" : "ai/vision", {
    language: lang(),
    session_id: sid,
    image_b64,
    task,
    query,
    mode: "full",
  });
  if (token !== op) return;
  if (read) {
    book = r.blocks.flatMap((b) => b.text.match(/[\s\S]{1,380}/gu) || []);
    if (hands)
      book = book.flatMap(
        (text) => text.match(/.{1,95}(?:\s|$)|.{1,95}/gs) || [text],
      );
    line = 0;
    if (!book.length)
      return notify(
        L("No legible text", "النص غير واضح") +
          " " +
          (r.camera_hint || "").replaceAll("_", " "),
      );
    if (r.unclear_count)
      book.unshift(L("Some parts are unclear", "بعض الأجزاء غير واضحة"));
    resume();
  } else {
    if (
      r.speech === lastScene &&
      now() - lastSceneTime < 10000 &&
      !r.hazards?.length
    )
      return notify(L("Scene unchanged", "المشهد لم يتغير"), hands);
    lastScene = r.speech;
    lastSceneTime = now();
    await answer(r.speech);
  }
}
function privacy(p) {
  const v = me.privacy;
  for (const [k, title] of [
    ["location_sharing", L("Location sharing", "مشاركة الموقع")],
    ["share_history", L("Share history", "مشاركة السجل")],
  ]) {
    button(
      p,
      title + " · " + yes(v[k]),
      async () => {
        me.privacy = await api("me/privacy", { [k]: !v[k] }, "PUT");
        draw();
        notify(title + " · " + yes(me.privacy[k]));
      },
      v[k] ? "primary" : "light",
    );
  }
  para(
    p,
    L(
      "Sharing sends fixes to the server. Emergency records retain a location snapshot even after you delete routes.",
      "المشاركة ترسل الموقع للخادم. يحتفظ سجل الطوارئ بالموقع حتى بعد حذف المسارات",
    ),
  );
  let days = field(
    p,
    L("Keep routes for days (1–365)", "مدة الحفظ بالأيام"),
    "number",
    v.retention_days,
  );
  button(p, L("Save retention", "حفظ المدة"), async () => {
    me.privacy = await api(
      "me/privacy",
      { retention_days: +days.value },
      "PUT",
    );
    notify(L("Saved", "تم الحفظ"));
  });
  button(
    p,
    L("Delete all routes", "حذف جميع المسارات"),
    async () => {
      await api("me/history", undefined, "DELETE");
      notify(L("Deleted", "تم الحذف"));
    },
    "danger",
  );
}
function send(t, args = {}, board = "main") {
  if (conn[board]) P?.send(board, JSON.stringify({ t, ...args }));
}
function deviceText() {
  return (
    L("Board ", "اللوحة ") +
    yes(conn.main) +
    L(" • Camera ", " • الكاميرا ") +
    (irisSelected
      ? irisRecent()
        ? L("Iris frame received recently", "صورة حديثة من النظارة")
        : L("Iris, unverified", "كاميرا النظارة غير مؤكدة")
      : yes(conn.cam)) +
    L(" • Battery ", " • البطارية ") +
    (status.battery_pct == null ? "—" : status.battery_pct + "%") +
    " • GPS " +
    yes(fresh(fix))
  );
}
function toggleStream() {
  stream = !stream;
  send("stream", { on: stream, fps: 3, res: "QVGA", quality: 15 }, "cam");
  if ($("video")) $("video").hidden = !stream;
}
function devices(p) {
  para(p, deviceText()).id = "state";
  button(p, L("Hear status", "سماع الحالة"), () => notify(deviceText()));
  button(
    p,
    L("Toggle phone GPS", "تبديل موقع الهاتف") + " · " + yes(gpsOn),
    () => {
      gpsOn = !gpsOn;
      if (P) P.locate(gpsOn);
      else if (gpsOn)
        watch = navigator.geolocation.watchPosition(
          (x) =>
            receive(
              "phone",
              JSON.stringify([
                x.coords.latitude,
                x.coords.longitude,
                x.timestamp,
                x.coords.accuracy,
                "network",
              ]),
            ),
          () => {
            gpsOn = false;
            notify(L("GPS unavailable", "الموقع غير متاح"));
          },
        );
      else navigator.geolocation.clearWatch(watch);
      draw();
    },
  );
  if (!P)
    return para(
      p,
      L(
        "Wi-Fi board receiver requires Android",
        "استقبال اللوحة يتطلب أندرويد",
      ),
    );
  const label = field(
    p,
    L("Device label • sg1:id:key", "رمز الجهاز • sg1:id:key"),
    "password",
  );
  button(p, L("Start Wi-Fi receiver", "تشغيل استقبال الواي فاي"), async () => {
    let parts = label.value.trim().split(":");
    if (
      !/^sg1:[A-Za-z0-9_-]{1,64}:[A-Za-z0-9_-]{43}=?$/.test(label.value.trim())
    )
      throw Error("sg1:id:key");
    if (parts[1] === "SG-DE0001" && !sim)
      throw Error("Simulation server required");
    run(() => api("device/register", { device_id: parts[1] }, "PUT"));
    P.connect(label.value.trim());
    label.value = "";
  });
  button(
    p,
    L("Disconnect", "قطع الاتصال"),
    () => {
      P.connect("");
      conn = { main: false, cam: false };
      status = {};
      device = "";
      stream = false;
      draw();
    },
    "light",
  );
  button(p, L("Toggle video preview", "عرض أو إيقاف الفيديو"), () =>
    conn.cam ? toggleStream() : notify(L("No camera", "لا توجد كاميرا")),
  );
  let video = el(p, "img");
  video.alt = L("Camera preview", "عرض الكاميرا");
  video.id = "video";
  video.hidden = !stream;
  button(p, L("Use glasses mic once", "استخدم ميكروفون النظارة مرة"), () => {
    if (!conn.main) return notify(L("Board offline", "اللوحة غير متصلة"));
    mic = true;
    send("mic", { on: true, mode: "vad" });
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      if (mic) {
        mic = false;
        send("mic", { on: false, mode: "vad" });
        notify(L("Microphone timed out", "انتهت مهلة الميكروفون"));
      }
    }, 30000);
  });
  button(
    p,
    L("Glasses speaker for AI", "سماعة النظارة للمساعد") + " · " + yes(speaker),
    () => {
      speaker = !speaker;
      draw();
    },
  );
  button(p, L("Test vibration", "اختبار الاهتزاز"), () =>
    conn.main
      ? send("vibrate", { pattern: [120, 100, 120], priority: 1, repeat: 0 })
      : notify(L("Board offline", "اللوحة غير متصلة")),
  );
}
const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
let irisSosRequest=0;
let irisBoard = false,
  irisState = "",
  irisAlert = "",
  irisConfirmed = "",
  irisConfirmedAt = 0,
  irisTelemetry = {};
function irisSend(cmd) {
  if (!conn.main || !irisBoard) return false;
  if (P.irisClassic?.()) P.irisCommand(cmd);
  else send("iris_command", { cmd });
  return true;
}
function irisLink(statusText) {
  if (statusText === "pair")
    return notify(
      L(
        "Pair Iris-Glasses in Bluetooth settings, then say connect glasses.",
        "اقترن بنظارة آيريس في إعدادات البلوتوث ثم قل اتصال بالنظارة.",
      ),
    );
  if (statusText === "denied")
    return notify(
      L(
        "Allow Nearby devices to connect Iris.",
        "اسمح بالاتصال بالأجهزة القريبة.",
      ),
    );
  if (statusText === "retry")
    return notify(
      L("Iris unavailable. Retrying.", "النظارة غير متاحة. سأعيد المحاولة."),
    );
  if (statusText !== "on" && statusText !== "off") return;
  irisBoard = conn.main = statusText === "on";
  device = conn.main ? "Iris-Glasses" : "";
  if (!conn.main) {
    if (fix?.source === "glasses_gps") fix.lost = true;
    sensorTime = 0;
    irisTelemetry = {};
    irisState = "";
  }
  notify(
    conn.main
      ? L("Iris controller connected.", "تم اتصال لوحة النظارة.")
      : L(
          "Iris disconnected. Hardware alerts may not reach the phone.",
          "انقطع اتصال النظارة. قد لا تصل التنبيهات.",
        ),
  );
  return report();
}
function irisPosition(lat, lon, age) {
  if (
    !/^-?\d+(\.\d+)?$/.test(lat) ||
    !/^-?\d+(\.\d+)?$/.test(lon) ||
    !/^\d+$/.test(age)
  )
    return;
  const f = {
    lat: Number(lat),
    lng: Number(lon),
    source: "glasses_gps",
    recorded_at: now() - Number(age) * 1000,
    lost: Number(age) > 10,
  };
  run(() => gps(f));
}
async function irisLine(raw) {
  if (!conn.main || typeof raw !== "string" || raw.length > 160) return;
  const [kind, ...v] = raw.trim().split(",");
  if (kind === "STATUS") {
    if (
      v.length !== 9 ||
      !v.slice(0, 8).every((x) => /^-?\d{1,7}$/.test(x)) ||
      ![
        "IDLE",
        "FREEFALL",
        "IMPACT_WAIT",
        "SETTLE",
        "INACTIVE",
        "ALERT",
        "SENT",
      ].includes(v[8])
    )
      return;
    const [us, ir, accel, tilt, gyro, sound, lock, audio] = v.map(Number);
    if (
      ![0, 1].includes(lock) ||
      ![0, 1].includes(audio) ||
      sound < 0 ||
      sound > 100
    )
      return;
    irisBoard = true;
    irisState = v[8];
    irisTelemetry = {
      us_cm: us,
      ir_cm: ir,
      accel_mg: accel,
      tilt_deg: tilt,
      gyro_dps: gyro,
      sound_pct: sound,
      audio: !!audio,
      state: irisState,
    };
    obstacle({ us_ok: us >= 2, ir_ok: ir >= 10, us_cm: us, ir_cm: ir });
    if (!lock && fix?.source === "glasses_gps" && !fix.lost) {
      fix.lost = true;
      run(report);
    }
    if (irisState === "IDLE") irisAlert = "";
    return;
  }
  if (kind === "GPS" && v.length === 2) {
    irisSend("LOC");
    return;
  }
  if (kind === "LOC" && v.length === 3) return irisPosition(...v);
  if (kind === "WARN" && v[0] === "IMU_LOST")
    return notify(L("Motion sensor lost.", "تعطل حساس الحركة."));
  if (kind === "BUTTON" && v[0] === "SINGLE") return cancel(false);
  if (kind === "ALERT_END") {
    irisState = "IDLE";
    irisAlert = "";
    return notify(
      L(
        "Local alarm ended. Check alert status.",
        "انتهى إنذار النظارة. تحقق من حالة التنبيه.",
      ),
    );
  }
  const code = v[0];
  if (!["SOS_BTN", "APP_SOS", "FALL", "SHOUT"].includes(code)) return;
  if (kind === "ALERT_CANCELLED") {
    irisAlert = "";
    irisState = "IDLE";
    return notify(L("Glasses countdown cancelled.", "تم إلغاء العد التنازلي."));
  }
  if (kind === "ALERT" && v.length === 5 && /^\d{1,3}$/.test(v[4])) {
    irisSosRequest++;
    irisAlert = code;
    irisState = "ALERT";
    irisConfirmed = "";
    irisPosition(...v.slice(1, 4));
    P.buzz(800);
    const what =
      code === "FALL"
        ? L("Possible fall", "احتمال سقوط")
        : code === "SHOUT"
          ? L("Loud sound", "صوت مرتفع")
          : "SOS";
    return notify(
      what +
        L(". Say cancel within ", ". قل إلغاء خلال ") +
        v[4] +
        L(" seconds.", " ثانية."),
    );
  }
  if (kind === "ALERT_CONFIRMED" && v.length === 4) {
    if (irisConfirmed === code && now() - irisConfirmedAt < 65000) return;
    irisConfirmed = code;
    irisConfirmedAt = now();
    irisState = "SENT";
    irisAlert = "";
    irisPosition(...v.slice(1, 4));
    notify(
      code === "SHOUT"
        ? L(
            "Loud sound countdown ended. Requesting SOS.",
            "انتهت المهلة. جار إرسال استغاثة.",
          )
        : L("Sending alert.", "جار إرسال التنبيه."),
    );
    return raise(code === "FALL" ? "fall" : "sos");
  }
}

function receive(t, v) {
  run(async () => {
    if (choosing) {
      if (t === "utterance") return chooseSpoken(v);
      if (t === "micFault" && v !== "retry") {
        P.handsFree("");
        return notify(
          L(
            "Speech is off. Allow the microphone, or tap a mode on the screen.",
            "الصوت مغلق. اسمح بالميكروفون أو اختر الوضع من الشاشة.",
          ),
        );
      }
    }
    if (hands) {
      if (t === "utterance") return spoken(v);
      if (t === "silence") {
        if (awaitingRead && reading) resume();
        return;
      }
      if (t === "iris") {
        const cut = v.indexOf(":");
        if (
          cut > 0 &&
          irisRequest &&
          irisRequest.id === Number(v.slice(0, cut))
        )
          irisRequest.resolve(v.slice(cut + 1));
        return;
      }
      if (t === "micFault") {
        if (v !== "retry") P.handsFree("");
        return notify(
          v === "retry"
            ? L("Speech unavailable. Retrying.", "تعذر التعرف. سأحاول مجددا.")
            : L(
                "Enable microphone permission and install speech recognition, then reopen Nour.",
                "فعّل إذن الميكروفون والتعرف على الكلام ثم افتح نور مجددا.",
              ),
        );
      }
    }
    if (t === "push" && me && !blind() && !sim) {
      pushToken = v;
      await api("me/push-token", { token: v });
      foregroundOnly = false;
      return;
    }
    if (t === "foreground") {
      foregroundOnly = true;
      return;
    }
    if (t === "done") {
      if (reading && v === readingId && String(speech) === v) {
        if (++line < book.length) {
          if (hands) awaitingRead = true;
          else resume();
        } else reading = false;
      }
      return;
    }
    if (t === "error") {
      if (v.startsWith("Enable phone location")) gpsOn = false;
      if (v.startsWith("Check speech") || v.startsWith("Speech unavailable"))
        return notify(v, false);
      return notify(v);
    }
    if (t === "heard") return listenFor?.(v);
    if (!blind()) return;
    if (t === "spp") return irisLink(v);
    if (t === "irisLine") return irisLine(v);
    if (t === "ready") {
      device = v;
      return notify(L("Waiting for boards", "في انتظار اللوحات"));
    }
    if (t === "phone" && gpsOn) {
      const [lat, lng, recorded_at, accuracy_m, provider] = JSON.parse(v);
      return gps({
        lat,
        lng,
        recorded_at,
        accuracy_m,
        source: provider === "gps" ? "phone_gps" : "phone_network",
      });
    }
    if (t === "pcm" && mic) {
      mic = false;
      send("mic", { on: false, mode: "vad" });
      const r = await api("ai/stt?language=" + lang(), decode(v));
      return r.text ? command(r.text) : notify(L("No speech", "لم أسمع شيئًا"));
    }
    if (t === "jpeg") {
      const i = v.indexOf(":"),
        b = v.slice(i + 1);
      if (stream && $("video")) $("video").src = "data:image/jpeg;base64," + b;
      if (capture && capture.id === Number(v.slice(0, i))) {
        clearTimeout(capture.timeout);
        capture.resolve(b);
        capture = null;
      }
      return;
    }
    if (!["main", "cam"].includes(t)) return;
    if (v === "off" || v === "on") {
      conn[t] = v === "on";
      if (t === "main") {
        irisBoard = false;
        irisTelemetry = {};
        irisState = "";
      }
      if (t === "main" && !conn.main) {
        status = {};
        mic = false;
        if (fix?.source === "glasses_gps") fix.lost = true;
      }
      notify(deviceText());
      return report();
    }
    let m = JSON.parse(v);
    if (m.t === "error")
      return notify(
        L("Device fault ", "خطأ الجهاز ") + String(m.code).slice(0, 60),
      );
    if (t !== "main") return;
    if (m.t === "iris") {
      irisBoard = true;
      return irisLine(m.line);
    }
    switch (m.t) {
      case "status":
        status = m;
        break;
      case "button":
        if (m.action === "double") return raise("sos");
        if (m.action === "single") return cancel();
        break;
      case "gps":
        if (m.fix !== true) {
          if (fix?.source === "glasses_gps") fix.lost = true;
          return report();
        }
        return gps({
          lat: m.lat,
          lng: m.lng,
          source: "glasses_gps",
          accuracy_m: m.accuracy_m ?? undefined,
          recorded_at: Date.parse(m.utc),
        });
      case "sensors":
        obstacle(m);
        break;
      case "motion_event":
        motion(m);
    }
  });
}
function fresh(f) {
  return (
    !!f && !f.lost && f.recorded_at <= now() && now() - f.recorded_at < 60000
  );
}
async function gps(f) {
  if (
    f.accuracy_m == null ||
    !Number.isFinite(f.accuracy_m) ||
    f.accuracy_m < 0 ||
    f.accuracy_m > 100000
  )
    delete f.accuracy_m;
  if (
    !Number.isFinite(f.lat) ||
    !Number.isFinite(f.lng) ||
    Math.abs(f.lat) > 90 ||
    Math.abs(f.lng) > 180 ||
    (!f.lat && !f.lng) ||
    !Number.isFinite(f.recorded_at) ||
    f.recorded_at > now() + 2000 ||
    now() - f.recorded_at > 604800000 ||
    f.recorded_at < fix?.recorded_at
  )
    return;
  fix = f;
  if (me.privacy.location_sharing && now() - lastSent >= 4500) {
    lastSent = now();
    await api("locations", { points: [f] });
    await report();
  }
}
function report() {
  return api(
    "device/status",
    {
      device_id: device || undefined,
      main_online: conn.main,
      cam_online: irisSelected ? irisRecent() : conn.cam,
      gps_fix: fresh(fix),
      battery_pct: status.battery_pct ?? undefined,
      phone_battery_pct: P && P.battery() >= 0 ? P.battery() : undefined,
      sensors: { level, ...irisTelemetry },
    },
    "PUT",
  );
}
let sensorTime = 0,
  distances = [];
function obstacleText() {
  return now() - sensorTime > 3000
    ? L("Sensor data unavailable", "الحساس غير متاح")
    : [
        L("No current warning", "لا يوجد تنبيه حالي"),
        L("Obstacle ahead", "عائق أمامك"),
        L("Close obstacle", "عائق قريب"),
        L("Stop. Very close obstacle", "قف. عائق قريب جدًا"),
      ][level];
}
// The glasses speak and vibrate for obstacles themselves. If the phone repeated it, the
// microphone would close every few seconds and miss commands. It speaks only as a backup.
const glassesWarn = () => hands && irisBoard && irisTelemetry.audio === true;
function obstacle(m) {
  const good = (x, min, max) => Number.isFinite(x) && x >= min && x <= max;
  let d = Math.min(
    m.us_ok && good(m.us_cm, 2, 400) ? m.us_cm : Infinity,
    m.ir_ok && good(m.ir_cm, 10, 80) ? m.ir_cm : Infinity,
  );
  if (!Number.isFinite(d)) {
    distances = [];
    level = 0;
    if (sensorTime && !glassesWarn()) notify(L("Distance unavailable", "المسافة غير متاحة"));
    sensorTime = 0;
    return;
  }
  sensorTime = now();
  distances.push(d);
  if (distances.length > 3) distances.shift();
  let median = distances.slice().sort((a, b) => a - b)[
    Math.floor(distances.length / 2)
  ];
  let n =
    Number.isInteger(m.level) && good(m.level, 0, 3)
      ? m.level
      : median < 50
        ? 3
        : median <= 100
          ? 2
          : median <= 150
            ? 1
            : 0;
  if (n && (n > level || now() - lastWarning > 6000)) {
    level = n;
    lastWarning = now();
    if (!glassesWarn()) {
      P?.buzz(n * 150);
      notify(obstacleText());
    }
  }
  level = n;
}
function motion(m) {
  let t = now();
  if (
    m.kind === "freefall" &&
    Number.isFinite(m.min_g) &&
    m.min_g >= 0 &&
    m.min_g < 0.5 &&
    Number.isFinite(m.duration_ms) &&
    m.duration_ms >= 60
  ) {
    free = t;
    impact = 0;
  }
  if (
    m.kind === "impact" &&
    Number.isFinite(m.peak_g) &&
    m.peak_g > 2.5 &&
    t - free < 1400
  )
    impact = t;
  if (m.kind === "sudden_tilt" && t - impact < 1600 && !fallTimer) {
    free = impact = 0;
    P?.buzz(900);
    notify(
      L(
        "Possible fall. Cancel within 15 seconds.",
        "احتمال سقوط. ألغ خلال ١٥ ثانية",
      ),
    );
    fallTimer = setTimeout(() => {
      fallTimer = null;
      run(() => raise("fall"));
    }, 15000);
    showAlarm();
  }
}
let dashboard = [],
  busy = false,
  uploading = false,
  lost = false,
  lastReport = 0,
  alarmKey = "";
const path = (id, s) => "blind/" + id + "/" + s;
function position(f, live = fresh(f)) {
  if (!f) return L("No location", "الموقع غير متاح");
  return (
    (live && fresh(f) ? L("Live", "مباشر") : L("Last known", "آخر موقع")) +
    " · " +
    f.lat.toFixed(5) +
    ", " +
    f.lng.toFixed(5) +
    " · " +
    (f.accuracy_m == null
      ? L("Accuracy unknown", "الدقة مجهولة")
      : "±" + Math.round(f.accuracy_m) + " m") +
    " · " +
    time(f.recorded_at)
  );
}
function map(p, points) {
  if (!points.length) return;
  const end = points.at(-1);
  button(
    p,
    L("Open position in Maps", "افتح الموقع في الخرائط"),
    () =>
      P
        ? P.map(end.lat, end.lng)
        : window.open(
            "https://maps.google.com/?q=" + end.lat + "," + end.lng,
            "_blank",
            "noopener",
          ),
    "light",
  );
  const load = button(
    p,
    L("Load map • shares area with OSM", "عرض الخريطة • مشاركة المنطقة مع OSM"),
    () => {
      load.remove();
      const b = el(p, "div", null, "map"),
        w = b.clientWidth,
        h = 260;
      const coords = points.map((f) => [
        (f.lng + 180) / 360,
        (1 -
          Math.asinh(
            Math.tan((Math.max(-85, Math.min(85, f.lat)) * Math.PI) / 180),
          ) /
            Math.PI) /
          2,
      ]);
      let x0 = 1,
        x1 = 0,
        y0 = 1,
        y1 = 0;
      for (let [x, y] of coords) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
      let z = Math.max(
        1,
        Math.min(
          16,
          Math.floor(
            Math.log2(
              Math.min(
                (w - 36) / (x1 - x0 || 0.000001),
                220 / (y1 - y0 || 0.000001),
              ) / 256,
            ),
          ),
        ),
      );
      const size = 256 * 2 ** z,
        left = ((x0 + x1) * size) / 2 - w / 2,
        top = ((y0 + y1) * size) / 2 - h / 2;
      for (let i = Math.floor(left / 256); i * 256 < left + w; i++)
        for (let j = Math.floor(top / 256); j * 256 < top + h; j++) {
          let tile = el(b, "img");
          tile.alt = "";
          tile.style.left = i * 256 - left + "px";
          tile.style.top = j * 256 - top + "px";
          tile.width = tile.height = 256;
          tile.src =
            "https://tile.openstreetmap.org/" + z + "/" + i + "/" + j + ".png";
          tile.onerror = () =>
            notify(
              L(
                "Map tiles unavailable. Coordinates shown.",
                "الخريطة غير متاحة. الإحداثيات معروضة",
              ),
              false,
            );
        }
      function svg(parent, tag, attrs) {
        let n = document.createElementNS("http://www.w3.org/2000/svg", tag);
        for (let k in attrs) n.setAttribute(k, attrs[k]);
        parent.append(n);
        return n;
      }
      const plot = svg(b, "svg", { width: w, height: h });
      const xy = coords.map(([x, y]) => [x * size - left, y * size - top]);
      svg(plot, "polyline", {
        points: xy.join(" "),
        fill: "none",
        stroke: "#064db2",
        "stroke-width": 5,
      });
      svg(plot, "circle", {
        cx: xy.at(-1)[0],
        cy: xy.at(-1)[1],
        r: 10,
        fill: "#ab193a",
        stroke: "white",
        "stroke-width": 3,
      });
      el(b, "small", "© OpenStreetMap contributors");
    },
  );
}
async function guide(p) {
  if (foregroundOnly)
    para(
      p,
      L(
        "Keep this dashboard open to receive alerts.",
        "اترك هذه الشاشة مفتوحة لتلقي التنبيهات",
      ),
    );
  const people = (await api("guide/dashboard")).people;
  if (!p.isConnected) return;
  dashboard = people;
  if (!people.length)
    return para(
      p,
      L(
        "Open Links to pair with a wearer.",
        "افتح الربط للاقتران بمستخدم النظارة",
      ),
    );
  if (!people.some((x) => x.blind.id === person)) person = people[0].blind.id;
  let pick = el(el(p, "label", L("Wearer", "المستخدم")), "select");
  for (let x of people) el(pick, "option", x.blind.name).value = x.blind.id;
  pick.value = person;
  pick.onchange = () => {
    person = pick.value;
    draw();
  };
  if (page === "contacts") return contacts(p);
  if (page === "route") {
    let date = field(
      p,
      L("Route date · Cairo", "تاريخ المسار · القاهرة"),
      "date",
      new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Cairo" }).format(
        new Date(),
      ),
    );
    let out = el(p, "div");
    button(p, L("Show route", "عرض المسار"), async () => {
      const r = await api(
        path(person, "history?date=" + date.value + "&tz=Africa/Cairo"),
      );
      out.replaceChildren();
      if (!r.points.length)
        return para(
          out,
          L("No points or history disabled", "لا توجد نقاط أو السجل مغلق"),
        );
      para(
        out,
        Math.round(r.summary.distance_m) +
          " m · " +
          r.points.length +
          " " +
          L("positions", "مواقع"),
      );
      map(out, r.points);
      for (let f of r.points.slice().reverse()) para(out, position(f, false));
    });
    return;
  }
  const card = section(p);
  card.id = "live";
  el(card, "div").id = "metrics";
  el(card, "div").id = "tiles";
  updateCard();
  const n = field(
    p,
    L("Refresh every 3–60 seconds", "التحديث كل ٣ إلى ٦٠ ثانية"),
    "number",
    me.settings.interval || 5,
  );
  button(p, L("Save interval", "حفظ التوقيت"), async () => {
    if (+n.value < 3 || +n.value > 60) throw Error("3–60");
    me.settings = (
      await api("me/settings", { ...me.settings, interval: +n.value }, "PUT")
    ).settings;
    startPolling();
    notify(L("Saved", "تم الحفظ"));
  });
}
function updateCard() {
  const x = dashboard.find((x) => x.blind.id === person),
    m = $("metrics"),
    tiles = $("tiles");
  if (!m) return;
  m.replaceChildren();
  if (!x) {
    tiles.replaceChildren();
    return para(m, L("Link unavailable", "الربط غير متاح"));
  }
  let d = x.device,
    f = x.location;
  el(m, "h2", x.blind.name);
  para(
    m,
    x.sharing_enabled
      ? position(f, !lost && d?.gps_fix && f?.state === "live" && f.age_s < 60)
      : L("Sharing off", "المشاركة مغلقة"),
  );
  para(
    m,
    L("Phone reachable ", "الهاتف متصل ") +
      yes(!lost && d?.phone_reachable) +
      L(" • Board ", " • اللوحة ") +
      yes(!lost && d?.glasses_online) +
      L(" • Camera ", " • الكاميرا ") +
      yes(!lost && d?.camera_online),
  );
  para(
    m,
    L("Last report ", "آخر تحديث ") +
      time(d?.last_seen) +
      L(" • Battery ", " • البطارية ") +
      (d?.battery_pct == null ? "—" : d.battery_pct + "%"),
  );
  let key = String(f?.recorded_at);
  if (tiles.dataset.key !== key) {
    const opened = tiles.querySelector(".map");
    tiles.dataset.key = key;
    tiles.replaceChildren();
    if (f) {
      map(tiles, [f]);
      if (opened) tiles.querySelectorAll("button")[1].click();
    }
  }
}
async function contacts(p) {
  const url = path(person, "contacts");
  function edit(c = {}) {
    const box = section(p, c.name || L("New contact", "جهة اتصال جديدة"));
    const name = field(
        box,
        L("Contact name", "اسم جهة الاتصال"),
        "text",
        c.name,
      ),
      phone = field(
        box,
        L("International phone (+…)", "رقم دولي (+…)"),
        "tel",
        c.phone,
      ),
      relation = field(
        box,
        L("Relationship", "صلة القرابة"),
        "text",
        c.relation || "",
      );
    const u = url + (c.id ? "/" + c.id : "");
    async function save(primary) {
      await api(
        u,
        {
          name: name.value,
          phone: phone.value,
          relation: relation.value || undefined,
          is_primary: primary,
        },
        c.id ? "PATCH" : "POST",
      );
      draw();
    }
    button(
      box,
      c.id
        ? L("Save changes", "حفظ التعديلات")
        : L("Add contact", "إضافة جهة اتصال"),
      () => save(!!c.is_primary),
    );
    if (!c.id) return;
    if (c.is_primary) para(box, L("Primary", "أساسي"));
    else
      button(box, L("Make primary", "تعيين كأساسي"), () => save(true), "light");
    if (c.verified) para(box, L("Verified", "تم التأكيد"));
    else {
      button(
        box,
        L("Text code to saved number", "إرسال رمز للرقم المحفوظ"),
        async () => {
          await api(u + "/verify", {});
          notify(L("Code requested", "تم طلب الرمز"));
        },
      );
      const code = field(box, L("SMS code", "رمز الرسالة"));
      button(box, L("Confirm code", "تأكيد الرمز"), async () => {
        await api(u + "/verify/confirm", { code: code.value });
        draw();
      });
    }
    button(
      box,
      L("Delete contact", "حذف جهة الاتصال"),
      async () => {
        await api(u, undefined, "DELETE");
        draw();
      },
      "danger",
    );
  }
  edit();
  for (let c of (await api(url)).contacts) edit(c);
}
function eventName(e) {
  return e.type === "fall" ? L("Possible fall", "احتمال سقوط") : "SOS";
}
function delivery(e) {
  const labels = {
    no_recipients: "لا يوجد مستلم",
    guide_acknowledged: "أكد المرافق",
    failed: "فشل الإرسال",
    sending: "جاري الإرسال",
    sent_not_confirmed: "أرسل دون تأكيد",
    sms_delivered: "وصلت الرسالة",
  };
  if (e.delivery === "failed")
    return L(
      "Push or SMS failed. Awaiting guide confirmation.",
      "فشل الإرسال. بانتظار تأكيد المرافق",
    );
  return L(e.delivery.replaceAll("_", " "), labels[e.delivery] || e.delivery);
}
function eventCard(p, e) {
  const b = section(
    p,
    eventName(e) + " · " + (e.name || "") + " " + time(e.created_at),
  );
  para(
    b,
    L(
      e.status,
      { active: "نشط", cancelled: "ملغي", resolved: "منتهي" }[e.status],
    ) +
      " · " +
      delivery(e),
  );
  para(b, position(e.location, false));
  para(
    b,
    L("Device online at alert ", "الجهاز متصل عند التنبيه ") +
      (e.device_online == null ? "—" : yes(e.device_online)),
  );
  if (e.location) map(b, [e.location]);
  for (const n of e.notifications)
    para(b, n.channel + " · " + n.kind + " · " + n.status + " × " + n.attempts);
  if (e.status !== "active") return;
  const act = async (action) => {
    await api("emergencies/" + e.id + "/" + action, {});
    P?.ring("");
    await poll();
    if (page === "events") draw();
  };
  if (blind())
    button(
      b,
      L("Cancel alert", "إلغاء التنبيه"),
      () => act("cancel"),
      "danger",
    );
  else {
    button(b, L("Acknowledge", "تأكيد الاستلام"), () => act("ack"), "primary");
    button(b, L("Resolve", "إنهاء الحالة"), () => act("resolve"));
  }
}
async function events(p) {
  button(p, L("Refresh history", "تحديث السجل"), () => draw(), "light");
  const users = blind()
    ? [me.user]
    : (await api("guide/dashboard")).people.map((x) => x.blind);
  let total = 0;
  for (let u of users)
    for (let e of (await api(path(u.id, "emergencies"))).emergencies) {
      eventCard(p, { ...e, name: u.name });
      total++;
    }
  if (!total) para(p, L("No alerts", "لا توجد تنبيهات"));
}
function showAlarm() {
  const k = JSON.stringify([
    !!fallTimer,
    !!pending,
    ar,
    active.map((e) => [e.id, e.delivery]),
  ]);
  if (k === alarmKey) return;
  alarmKey = k;
  if (hands) {
    for (const e of active) notify(eventName(e) + " " + delivery(e));
    return;
  }
  const p = $("alarm");
  p.replaceChildren();
  if (!active.length && !pending && !fallTimer) {
    P?.ring("");
    return;
  }
  if (fallTimer || pending) {
    window.scrollTo(0, 0);
    el(
      p,
      "h2",
      fallTimer
        ? L("Possible fall • 15 s grace period", "احتمال سقوط • مهلة ١٥ ثانية")
        : L(
            "Alert not confirmed • retrying",
            "لم يتأكد التنبيه • إعادة المحاولة",
          ),
    );
    button(p, L("Cancel now", "إلغاء الآن"), cancel, "light");
  }
  for (let e of active) {
    let text = eventName(e) + " " + (e.name || "") + " · " + delivery(e);
    if (!blind() && !seen.has(e.id) && e.delivery !== "guide_acknowledged") {
      P?.ring(text);
      P?.buzz(1200);
      seen.add(e.id);
      window.scrollTo(0, 0);
    }
    if (e.delivery === "guide_acknowledged") P?.ring("");
    notify(text);
    eventCard(p, e);
  }
}
async function raise(type) {
  clearTimeout(fallTimer);
  fallTimer = null;
  if (!pending)
    pending = {
      type,
      idempotency_key: uid(),
      device_online: conn.main,
      location: me.privacy.location_sharing && fresh(fix) ? fix : undefined,
    };
  showAlarm();
  P?.buzz(500);
  await upload();
}
async function upload() {
  if (!pending || uploading) return;
  uploading = true;
  const item = pending;
  try {
    const { emergency } = await api("emergencies", item);
    if (item.cancelled) {
      await api("emergencies/" + emergency.id + "/cancel", {});
    } else active = [emergency, ...active.filter((e) => e.id !== emergency.id)];
    if (item === pending) pending = null;
    showAlarm();
  } finally {
    uploading = false;
  }
}
async function cancel(signalBoard = true) {
  if (
    signalBoard &&
    irisBoard &&
    (irisAlert || irisState === "ALERT" || irisState === "SENT")
  ) {
    irisSend("CANCEL");
    if (irisState === "ALERT" || irisAlert) {
      stop();
      return notify(
        L(
          "Cancellation requested. Wait for the glasses to confirm.",
          "تم طلب الإلغاء. انتظر تأكيد النظارة.",
        ),
      );
    }
  }
  stop();
  clearTimeout(fallTimer);
  fallTimer = null;
  if (pending) {
    pending.cancelled = true;
    pending = null;
  }
  showAlarm();
  for (const e of active) await api("emergencies/" + e.id + "/cancel", {});
  active = [];
  showAlarm();
  notify(
    L(
      "Stopped. Check Alerts for server status.",
      "تم الإيقاف. راجع حالة التنبيهات",
    ),
  );
  await poll();
}
function startPolling() {
  clearInterval(timer);
  run(poll);
  timer = setInterval(
    () => run(poll),
    blind()
      ? 4000
      : 1000 * Math.max(3, Math.min(60, Number(me.settings.interval) || 5)),
  );
}
async function poll() {
  if (busy || !me) return;
  busy = true;
  try {
    if (blind()) {
      if (pending) await upload();
      if (now() - lastReport > 25000) {
        lastReport = now();
        run(report);
      }
      active = (await api(path(me.user.id, "emergencies"))).emergencies.filter(
        (e) => e.status === "active",
      );
    } else {
      dashboard = (await api("guide/dashboard")).people;
      active = (
        await Promise.all(
          dashboard
            .filter((x) => x.active_emergency)
            .map(async (x) => ({
              ...(await api("emergencies/" + x.active_emergency.id)).emergency,
              name: x.blind.name,
            })),
        )
      ).filter((e) => e.status === "active");
      if (
        person &&
        !dashboard.some((x) => x.blind.id === person) &&
        ["contacts", "route"].includes(page)
      )
        go("home");
    }
    if (lost) notify(L("Back online", "عاد الاتصال"));
    lost = false;
    updateCard();
    showAlarm();
  } catch (e) {
    if (!lost) notify(e.message);
    lost = true;
    updateCard();
  } finally {
    busy = false;
  }
}
function demoLabel() {
  $("demo").textContent = sim
    ? L(
        "SIMULATION • Test data only. No external alerts.",
        "محاكاة • بيانات اختبار فقط. لا تنبيهات خارجية",
      )
    : "";
}
setInterval(() => {
  if ($("state")) $("state").textContent = deviceText();
  if ($("metrics")) updateCard();
}, 2000);
// Voice entry has no visual actions. The guide and web clients use the original UI.
let hands = false,
  choosing = false,
  dialog = null,
  awaitingRead = false,
  requestActive = false,
  listeningPrompt = false;
const language = () => L("en-US", "ar-EG");
const clean = (s) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[?؟!.،,]+$/g, "")
    .replace(/[ً-ْ]/g, "")
    .replace(/\s+/g, " ");
function voiceScreen() {
  document.body.style.background = "#071729";
  document.querySelector("header").hidden = true;
  for (const id of ["screen", "alarm", "notice", "demo"]) {
    $(id).hidden = true;
    $(id).replaceChildren();
  }
}
function promptVoice() {
  notify(
    sim
      ? L(
          "Glasses mode, simulation. Say start demo, sign in, change mode, or Arabic.",
          "وضع النظارة، محاكاة. قل ابدأ التجربة أو تسجيل الدخول أو تغيير الوضع أو إنجليزي.",
        )
      : L(
          "Glasses mode. Say sign in to create or open a wearer account, change mode, or Arabic.",
          "وضع النظارة. قل تسجيل الدخول لإنشاء حساب أو فتح حسابك، أو تغيير الوضع، أو إنجليزي.",
        ),
  );
}
function tips() {
  notify(
    L(
      "After the vibration, say describe scene, identify objects, read text, where am I, guide status, pairing code, check requests, privacy, or ask followed by your question. Say SOS to send an alert, cancel to cancel it, sleep to stop listening, or sign out to choose the mode again.",
      "بعد الاهتزاز قل وصف المشهد، تحديد الأشياء، اقرأ، أنا فين، حالة المرافق، رمز الربط، طلبات الربط، الخصوصية، أو اسأل ثم سؤالك. قل نجدة لإرسال تنبيه، إلغاء لإلغائه، نوم لإيقاف الاستماع، أو تسجيل الخروج لاختيار الوضع من جديد.",
    ),
  );
}
async function enterVoice(tokens, lead = "") {
  if (tokens.user.role !== "blind") throw Error("Wearer accounts only");
  choosing = false;
  session = tokens;
  me = await api("me");
  hands = true;
  voiceScreen();
  P.handsFree(language());
  dialog = null;
  irisSelected = !!P.irisConfigured?.();
  P.remember(session.refresh_token);
  startPolling();
  if (P.irisClassic?.() || P.label()) connectBoards();
  notify(
    lead +
      (sim ? L("Simulation. ", "محاكاة. ") : "") +
      (irisSelected
        ? L("Using the glasses camera. ", "أستخدم كاميرا النظارة. ")
        : L(
            "Glasses camera not set up. Say settings with a helper. ",
            "كاميرا النظارة غير مضبوطة. قل الإعدادات مع أحد يساعدك. ",
          )) +
      L(
        "Nour is listening. Camera commands send a photo to cloud AI. Say describe scene, read text, or help. Say sleep to stop.",
        "نور يسمعك. أوامر الكاميرا ترسل الصورة للذكاء الاصطناعي. قل وصف المشهد أو اقرأ أو مساعدة. قل نوم للتوقف.",
      ),
  );
}
const chooseText = () =>
  L(
    "Nour. Are you the glasses wearer or the guide? Say glasses, or say guide. You can also tap the screen. Say Arabic to change language.",
    "نور. هل أنت مستخدم النظارة أم المرافق؟ قل نظارة أو قل مرافق. يمكنك أيضا لمس الشاشة. قل إنجليزي لتغيير اللغة.",
  );
// First screen: ask who is using the phone. Answer by voice or by touch.
function chooseMode() {
  hands = false;
  choosing = true;
  dialog = null;
  document.body.style.background = "";
  document.querySelector("header").hidden = false;
  for (const id of ["screen", "alarm", "notice", "demo"]) $(id).hidden = false;
  notify("", false);
  draw();
  window.scrollTo(0, 0);
  P.handsFree(language());
  speak(chooseText());
}
function chooseScreen() {
  document.documentElement.dir = L("ltr", "rtl");
  document.documentElement.lang = lang();
  $("lang").textContent = L("العربية", "English");
  const p = $("screen");
  p.replaceChildren();
  el(p, "h1", L("Who is using Nour?", "من يستخدم نور؟"));
  para(p, L("Tap a mode, or say it aloud.", "اختر الوضع أو قله بصوتك."));
  const mode = (title, note, action, cls) => {
    const b = button(p, "", action, "mode " + cls);
    el(b, "span", title);
    el(b, "small", note);
  };
  mode(
    L("Glasses wearer", "مستخدم النظارة"),
    L("Everything by speech", "كل شيء بالصوت"),
    chooseWearer,
    "primary",
  );
  mode(
    L("Guide", "مرافق"),
    L("Screen with map, alerts and contacts", "شاشة بها الخريطة والتنبيهات"),
    chooseGuide,
    "",
  );
  button(
    p,
    L("Glasses and server settings", "إعدادات النظارة والخادم"),
    () => P.settings(),
    "light",
  );
}
function chooseWearer() {
  choosing = false;
  hands = true;
  return bootVoice();
}
function chooseGuide() {
  choosing = false;
  hands = false;
  P.handsFree("");
  P.remember("");
  quiet();
  mode = "login";
  notify("", false);
  draw();
  run(async () => {
    sim = (await api("mode")).simulation;
    demoLabel();
  });
}
function chooseSpoken(raw) {
  const t = clean(raw);
  if (/^(english|إنجليزي|انجليزي|arabic|عربي|العربية)$/.test(t)) {
    ar = /^(arabic|عربي|العربية)$/.test(t);
    P.voiceLang(ar ? "ar" : "en");
    return chooseMode();
  }
  const wearer = /glass|wearer|نظار|كفيف/.test(t),
    guide = /\bguides?\b|مرافق/.test(t);
  if (wearer && !guide) return chooseWearer();
  if (guide && !wearer) return chooseGuide();
  speak(chooseText());
}
function boot() {
  if (P.savedLang()) ar = P.savedLang() === "ar";
  // A wearer who has not signed out goes straight back to speech.
  if (P.restore()) return chooseWearer();
  return chooseMode();
}
async function bootVoice() {
  voiceScreen();
  P.handsFree(language());
  try {
    sim = (await api("mode")).simulation;
    const token = P.restore();
    if (token) {
      try {
        return await enterVoice(
          await api("auth/refresh", { refresh_token: token }, "POST", false),
        );
      } catch (e) {
        if (!/sign in again|invalid.refresh/i.test(e.message)) throw e;
        P.remember("");
        return chooseMode();
      }
    }
    promptVoice();
  } catch (e) {
    notify(
      L(
        "Cannot open Nour. Check the server and say retry.",
        "تعذر الاتصال. تحقق من الخادم وقل إعادة المحاولة.",
      ),
    );
  }
}
function connectBoards() {
  irisSelected = !!P.irisConfigured?.();
  if (P.irisClassic?.()) {
    P.irisLink(true);
    return;
  }
  const label = P.label();
  if (!label || (!sim && label.startsWith("sg1:SG-DE0001:")))
    return notify(
      L(
        "No glasses saved. Say settings and ask a helper to set them up.",
        "لا توجد نظارة محفوظة. قل الإعدادات واطلب من أحد ضبطها.",
      ),
    );
  P.connect(label);
  run(() => api("device/register", { device_id: label.split(":")[1] }, "PUT"));
}
// Speech services often write a spoken digit as a similar word ("to", "for", "ate").
const DIGIT_WORDS = [
  "zero oh o صفر",
  "one won واحد واحده",
  "two to too tu اتنين اثنين اثنان اتنان",
  "three tree free ثلاثه تلاته ثلاث",
  "four for fore اربعه اربع",
  "five fife hive خمسه خمس",
  "six sex sicks سته ست",
  "seven سبعه سبع",
  "eight ate تمانيه ثمانيه تمنيه ثماني",
  "nine nein تسعه تسع",
].map((x) => x.split(" "));
const DIGIT_FILLER =
  /^(the|my|code|is|its|it's|number|digits|and|say|الرمز|رمز|الكود|كود|هو|رقم)$/;
function digits(s) {
  let twice = false,
    out = "";
  for (const raw of s
    .toLowerCase()
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 1632))
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .split(/[\s,.،:()+/_-]+/)) {
    if (!raw || DIGIT_FILLER.test(raw)) continue;
    if (raw === "double") {
      twice = true;
      continue;
    }
    const n = DIGIT_WORDS.findIndex((x) => x.includes(raw));
    const v = n >= 0 ? String(n) : raw;
    out += twice ? v + v : v;
    twice = false;
  }
  return out;
}
const spell = (code) => code.split("").join(" ");
// Android ends an utterance at a pause, so six digits often arrive in several pieces.
// Keeps the pieces in the open dialog. Returns the code once complete, otherwise "".
function gatherCode(t) {
  const part = digits(t),
    had = dialog.digits || "";
  if (/^\d+$/.test(part))
    dialog.digits =
      part.length >= 6 || had.length + part.length > 6 ? part : had + part;
  const got = dialog.digits || "";
  if (got.length === 6) {
    dialog.digits = "";
    return got;
  }
  if (got.length > 6) dialog.digits = "";
  if (!got || got.length > 6)
    notify(
      L(
        "Say the six digits. You can pause between them.",
        "قل الأرقام الستة. يمكنك التوقف بينها.",
      ),
    );
  else notify(spell(got) + L(". Next digits.", ". الأرقام التالية."));
  return "";
}
async function accountVoice(t) {
  if (/^retry$|^إعادة المحاولة$/.test(t)) return bootVoice();
  if (
    sim &&
    /^(start demo|demo|ابدأ التجربة|ابدا التجربه|ابدأ التجربه|ابدا التجربة)$/.test(
      t,
    )
  ) {
    const email = "voice" + uid().slice(0, 12) + "@example.com";
    return enterVoice(
      await api("auth/register", {
        name: "Nour",
        email,
        password: uid() + "Aa",
        language: lang(),
        role: "blind",
      }),
    );
  }
  if (/^(sign in|login|log in|register|تسجيل الدخول|تسجيل دخول)$/.test(t)) {
    dialog = { kind: "email" };
    return notify(
      L(
        "Say your email address, including at and dot.",
        "قل عنوان البريد الإلكتروني مع آت ودوت.",
      ),
    );
  }
  if (dialog?.kind === "email") {
    const email = t
      .replace(/ at | آت | ات /g, "@")
      .replace(/ dot | دوت /g, ".")
      .replace(/\s/g, "");
    if (!/^[^@]+@[^@]+\.[^@]+$/.test(email))
      return notify(L("Please repeat your email.", "كرر بريدك الإلكتروني."));
    const r = await api("auth/voice-code", { email });
    if (r.demo_code)
      // Local demo server only: it hands the code straight back.
      return enterVoice(
        await api("auth/voice-login", {
          challenge: r.challenge,
          code: r.demo_code,
          name: L("Wearer", "مستخدم نور"),
          language: lang(),
        }),
        L("Signed in as ", "تم الدخول باسم ") + email + ". ",
      );
    dialog = { kind: "code", challenge: r.challenge };
    return notify(
      email +
        ". " +
        (sim
          ? L(
              "Say the six digits printed in the server window, or start over.",
              "قل الأرقام الستة في نافذة الخادم، أو قل من الأول.",
            )
          : L(
              "In a private place, say the six digits sent to your email, or start over.",
              "في مكان خاص قل الرمز المرسل لبريدك، أو قل من الأول.",
            )),
    );
  }
  if (dialog?.kind === "code") {
    const code = gatherCode(t);
    if (!code) return;
    let tokens;
    try {
      tokens = await api("auth/voice-login", {
        challenge: dialog.challenge,
        code,
        name: L("Wearer", "مستخدم نور"),
        language: lang(),
      });
    } catch (e) {
      // Say back what was heard, so a misheard digit is easy to spot.
      if (!/code/i.test(e.message)) throw e;
      return notify(
        L("I heard ", "سمعت ") +
          spell(code) +
          L(
            ". That code did not work. Say the newest code again, or say start over.",
            ". الرمز غير صحيح. قل أحدث رمز مرة أخرى، أو قل من الأول.",
          ),
      );
    }
    return enterVoice(tokens);
  }
  promptVoice();
}
async function privacyChange(key, value) {
  me.privacy = await api("me/privacy", { [key]: value }, "PUT");
  notify(L("Updated. ", "تم التحديث. ") + privacyText());
}
function privacyText() {
  return (
    L("Location sharing ", "مشاركة الموقع ") +
    yes(me.privacy.location_sharing) +
    L(". Route sharing ", ". مشاركة السجل ") +
    yes(me.privacy.share_history) +
    L(
      ". Say share location, stop sharing, share history or hide history.",
      ". قل شارك الموقع أو أوقف المشاركة أو شارك السجل أو إخفاء السجل.",
    )
  );
}
async function voiceRequest(t) {
  const links = (await api("links")).links;
  const unlink = /^(unlink|إلغاء الربط)$/.test(t);
  const link = links.find((x) => x.status === (unlink ? "active" : "pending"));
  if (!link) return notify(L("No matching links.", "لا توجد طلبات مطابقة."));
  const reject = /^(reject request|رفض الطلب)$/.test(t);
  if (unlink) await api("links/" + link.id, undefined, "DELETE");
  else await api("links/" + link.id + "/confirm", { accept: !reject });
  const name = link.guide.name;
  notify(
    unlink
      ? name + L(" unlinked.", " تم إلغاء ربطه.")
      : reject
        ? name + L(" rejected.", " تم رفضه.")
        : name +
          L(
            " is now linked and can receive your alerts and manage contacts. Say unlink to remove.",
            " مرتبط الآن ويمكنه استلام تنبيهاتك وإدارة جهات الاتصال. قل إلغاء الربط لإزالته.",
          ),
  );
}
async function dispatchVoice(raw) {
  const t = clean(raw).replace(/^(nour|noor|نور)[ ,،]+/, "");
  if (!t) return;
  if (/^(sleep|stop listening|نوم|توقف عن الاستماع)$/.test(t)) {
    stop();
    P.handsFree("");
    P.finishVoice();
    return;
  }
  if (/^(english|إنجليزي|انجليزي|arabic|عربي|العربية)$/.test(t)) {
    ar = /^(arabic|عربي|العربية)$/.test(t);
    P.voiceLang(ar ? "ar" : "en");
    P.handsFree(language());
    dialog = null;
    return blind() ? tips() : promptVoice();
  }
  if (blind() && /^(sos|s o s|نجدة|نجده|استغاثة|استغاثه)$/.test(t)) {
    dialog = null;
    stop();
    if (irisBoard && conn.main) {
      if (irisState === "ALERT" || irisState === "SENT")
        return notify(
          L("Glasses alert already active.", "تنبيه النظارة نشط بالفعل."),
        );
      const attempt=++irisSosRequest;
      irisSend("SOS");
      notify(
        L(
          "SOS requested. Waiting for the controller countdown.",
          "تم طلب الاستغاثة. بانتظار تأكيد النظارة.",
        ),
      );
      setTimeout(() => {
        if (attempt===irisSosRequest && blind() && !irisAlert && irisState !== "SENT" && !active.length)
          notify(
            L(
              "SOS not confirmed. Check the controller and use independent emergency help.",
              "لم يتم تأكيد الاستغاثة. اطلب المساعدة مباشرة.",
            ),
          );
      }, 3500);
      return;
    }
    notify(L("Sending SOS.", "جار إرسال الاستغاثة."));
    return raise("sos");
  }
  if (/^(cancel|الغاء|إلغاء|start over|من الأول)$/.test(t)) {
    dialog = null;
    awaitingRead = false;
    if (blind() && /^(cancel|الغاء|إلغاء)$/.test(t)) return cancel();
    return blind() ? tips() : promptVoice();
  }
  if (
    blind() &&
    /^(sign ?out|log ?out|sign me out|log me out|تسجيل الخروج|تسجيل خروج|سجل خروج|سجل الخروج)$/.test(
      t,
    )
  ) {
    listeningPrompt = false;
    return signOut();
  }
  if (/^(settings|open settings|الإعدادات|الاعدادات|إعدادات|اعدادات)$/.test(t)) {
    if (irisAlert || irisState === "SENT" || pending || fallTimer || active.length)
      return notify(
        L("An alert is active. Cancel it first.", "يوجد تنبيه نشط. ألغه أولا."),
      );
    stop();
    return P.settings();
  }
  if (/^(change mode|guide mode|تغيير الوضع|وضع المرافق)$/.test(t)) {
    if (!blind()) return chooseMode();
    listeningPrompt = false;
    return signOut();
  }
  if (!blind()) return accountVoice(t);
  if (/^(stop|توقف|اسكت)$/.test(t)) {
    stop();
    return notify(L("Stopped.", "توقفت."));
  }
  if (/^(pause|وقفة|توقف مؤقت)$/.test(t)) {
    awaitingRead = false;
    quiet();
    return notify(L("Paused. Say resume.", "توقفت مؤقتا. قل كمل."));
  }
  if (/^(help|commands|مساعدة|مساعده|الأوامر)$/.test(t)) return tips();
  if (/^(privacy|الخصوصية|الخصوصيه)$/.test(t)) return notify(privacyText());
  if (/^(share location|شارك الموقع)$/.test(t))
    return privacyChange("location_sharing", true);
  if (
    /^(stop sharing|stop sharing location|أوقف المشاركة|اوقف المشاركه)$/.test(t)
  )
    return privacyChange("location_sharing", false);
  if (/^(share history|شارك السجل)$/.test(t))
    return privacyChange("share_history", true);
  if (/^(hide history|إخفاء السجل|اخفاء السجل)$/.test(t))
    return privacyChange("share_history", false);
  if (/^(pairing code|رمز الربط)$/.test(t)) {
    if (!me.user.email_verified) {
      await api("auth/resend-verification", {});
      dialog = { kind: "verify" };
      return notify(
        L(
          "Say the latest six digit verification code from the server or email.",
          "قل آخر رمز تحقق من الخادم أو البريد.",
        ),
      );
    }
    return notify((await api("pairing/codes", {})).spoken);
  }
  if (dialog?.kind === "verify") {
    const code = gatherCode(t);
    if (!code) return;
    await api("auth/verify-email", { code });
    dialog = null;
    me = await api("me");
    return dispatchVoice("pairing code");
  }
  if (
    /^(check requests|reject request|unlink|طلبات الربط|رفض الطلب|إلغاء الربط)$/.test(
      t,
    )
  )
    return voiceRequest(t);
  if (/^(device status|battery|حالة الجهاز|البطارية)$/.test(t))
    return notify(deviceText());
  if (
    /^(check camera|test camera|iris camera|glasses camera|كاميرا النظارة|كاميرا النظاره|اختبار الكاميرا)$/.test(
      t,
    )
  )
    return checkIris();
  if (/^(connect glasses|اتصال بالنظارة)$/.test(t)) {
    if (conn.main) return notify(deviceText());
    if (P.irisClassic?.() || P.label()) return connectBoards();
    if (P.irisConfigured?.()) return checkIris();
    return connectBoards();
  }
  if (/^(wake camera|شغل الكاميرا)$/.test(t))
    return notify(
      irisSend("CAMERA")
        ? L(
            "Camera wake requested. Say check camera in ten seconds.",
            "تم طلب تشغيل الكاميرا. قل اختبار الكاميرا بعد عشر ثوان.",
          )
        : L("Controller offline.", "اللوحة غير متصلة."),
    );
  if (/^(test speaker|beep|اختبار السماعة)$/.test(t))
    return notify(
      irisSend("BEEP")
        ? L("Beep requested.", "تم طلب الصوت.")
        : L("Iris controller offline.", "اللوحة غير متصلة."),
    );
  if (/^(obstacle status|حالة العوائق)$/.test(t)) return notify(obstacleText());
  if (/^(disconnect glasses|افصل النظارة)$/.test(t)) {
    P.irisLink?.(false);
    irisBoard = false;
    irisTelemetry = {};
    P.connect("");
    conn = { main: false, cam: false };
    irisSelected = false;
    irisSeen = 0;
    return notify(deviceText());
  }
  if (/^(gps off|turn off gps|أوقف الموقع)$/.test(t)) {
    gpsOn = false;
    P.locate(false);
    return notify(L("Phone GPS off.", "موقع الهاتف مغلق."));
  }
  if (/^(where am i|أنا فين|انا فين|أين أنا|gps on)$/.test(t)) {
    if (irisBoard) irisSend("LOC");
    if (!fresh(fix) && !gpsOn) {
      gpsOn = true;
      P.locate(true);
      return notify(
        L(
          "Getting GPS. Ask again in a moment.",
          "جاري تحديد الموقع. اسأل مرة أخرى بعد قليل.",
        ),
      );
    }
    return where();
  }
  if (
    /^(identify objects|detect objects|what is this|what is in front of me|تحديد الأشياء|ايه ده|إيه ده)$/.test(
      t,
    )
  )
    return vision(false, undefined, "detect");
  if (
    /^(describe|describe scene|describe the scene|وصف|وصف المشهد|اوصف المشهد)$/.test(
      t,
    )
  )
    return vision(false);
  if (/^(read|read text|read this|اقرأ|اقرا)$/.test(t)) return vision(true);
  if (
    /^(repeat|resume|continue|كرر|عيد|كمل|متابعة|استمر|guide status|حالة المرافق)$/.test(
      t,
    )
  )
    return command(t);
  if (/^(ask|اسأل|اسال)$/.test(t)) {
    listeningPrompt = true;
    return notify(L("What is your question?", "ما سؤالك؟"));
  }
  if (listeningPrompt || /^(ask|اسأل|اسال) /.test(t)) {
    listeningPrompt = false;
    return command(t.replace(/^(ask|اسأل|اسال) /, ""));
  }
  if (/^(alert status|حالة التنبيه)$/.test(t))
    return notify(
      active.map((e) => eventName(e) + " " + delivery(e)).join(". ") ||
        L("No current alert.", "لا يوجد تنبيه حالي."),
    );
  if (/^(nour|noor|نور)$/.test(t)) return tips();
  P.buzz(70);
}
// The phone can overhear the warning from the glasses. Drop those words, keep the command.
function withoutWarning(raw) {
  if (!glassesWarn() || !level) return raw;
  return raw
    .replace(
      /\b(?:object detected|slow down|(?:warning\W+)?you(?: are|['’]re) about to collide|stop now)\b[.,!]?/gi,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
}
async function spoken(raw) {
  if (!hands || signingOut) return;
  raw = withoutWarning(raw);
  if (!raw) return;
  const urgent =
    /^(?:nour |نور )?(sign ?out|log ?out|sign me out|log me out|تسجيل الخروج|تسجيل خروج|سجل خروج|سجل الخروج|sos|s o s|نجدة|نجده|cancel|إلغاء|stop|توقف|pause|وقفة|sleep)$/i.test(
      clean(raw),
    );
  if (requestActive && !urgent) return;
  const task = Symbol();
  requestActive = task;
  if (awaitingRead) awaitingRead = false;
  try {
    await dispatchVoice(raw);
  } finally {
    if (requestActive === task) requestActive = false;
  }
}

if (P) run(boot);
else {
  draw();
  run(async () => {
    sim = (await api("mode")).simulation;
    demoLabel();
  });
}
