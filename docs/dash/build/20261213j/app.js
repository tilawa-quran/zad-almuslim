// Admin dashboard for زاد المسلم.
// Identity: Google sign-in only. Authority: the admins/{uid} document in Firestore — the page
// never holds an email list or a key, and the security rules enforce the same check server-side.
import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, getRedirectResult, onAuthStateChanged, signInWithPopup,
  signInWithRedirect, signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  addDoc, collection, deleteDoc, doc, getDoc, getDocs, getFirestore, limit, onSnapshot,
  orderBy, query, serverTimestamp, setDoc, updateDoc,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const BUILD = "20261213j";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const $ = (id) => document.getElementById(id);
const gate = $("gate");
const denied = $("denied");
const dash = $("dash");

let adminDoc = null;   // { uid, username }
let users = [];
let usersLoaded = false;
let filterText = "";

const GENDER_LABEL = { male: "ذكر", female: "أنثى" };

function show(section) {
  gate.hidden = section !== "gate";
  denied.hidden = section !== "denied";
  dash.hidden = section !== "dash";
}

function fmtDate(value) {
  if (!value) return "—";
  let date = null;
  if (typeof value === "number") date = new Date(value);
  else if (typeof value === "string") date = new Date(value);
  else if (value && typeof value.toDate === "function") date = value.toDate();
  if (!date || isNaN(date.getTime())) return "—";
  return date.toLocaleString("ar-EG", { dateStyle: "short", timeStyle: "short" });
}

function lastSeenMillis(value) {
  if (!value) return 0;
  if (typeof value === "number") return value;
  if (typeof value === "string") return new Date(value).getTime() || 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.seconds === "number") return value.seconds * 1000;
  return 0;
}

// Phone browsers block the sign-in popup, which left the page sitting on the gate with nothing
// after it. On a small screen the redirect flow is used instead, and it comes back here.
const isPhoneBrowser = () =>
  window.matchMedia("(max-width: 820px)").matches ||
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");

$("google-signin").addEventListener("click", async () => {
  $("gate-error").hidden = true;
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  if (isPhoneBrowser()) {
    try {
      sessionStorage.setItem("auth-attempt", "1");
      await signInWithRedirect(auth, provider);
    } catch (error) {
      $("gate-error").textContent = "مش قادر أدخل بحساب جوجل: " + (error.code || error.message);
      $("gate-error").hidden = false;
    }
    return;
  }
  try {
    await signInWithPopup(auth, provider);
  } catch (error) {
    // A blocked popup on desktop too: fall back to the redirect flow rather than dead-ending.
    if (error && /popup/i.test(error.code || "")) {
      sessionStorage.setItem("auth-attempt", "1");
      await signInWithRedirect(auth, provider);
      return;
    }
    $("gate-error").textContent = "مش قادر أدخل بحساب جوجل: " + (error.code || error.message);
    $("gate-error").hidden = false;
  }
});

getRedirectResult(auth).catch((error) => {
  const box = $("gate-error");
  if (!box) return;
  box.textContent = "مش قادر أدخل بحساب جوجل: " + (error.code || error.message);
  box.hidden = false;
});

$("signout-denied").addEventListener("click", () => signOut(auth));

const buildTag = $("build-tag");
if (buildTag) buildTag.textContent = "نسخة " + BUILD;

const hardReload = $("hard-reload");
if (hardReload) {
  hardReload.addEventListener("click", () => {
    location.replace(location.pathname + "?v=" + Date.now());
  });
}

// A cached copy of app.js is the usual reason the dashboard looks out of date on a phone.
// Compare what the server has with what is running, reload once, then say so plainly.
(async () => {
  try {
    const res = await fetch("./build.txt", { cache: "reload" });
    const latest = (await res.text()).trim();
    // Only warn when the server has something NEWER than what is running. An older marker just
    // means this edge has not caught up with the build the page already loaded.
    if (!latest || latest <= BUILD) return;
    if (!sessionStorage.getItem("build-reload")) {
      sessionStorage.setItem("build-reload", "1");
      location.reload();
      return;
    }
    const box = $("stale");
    if (box) {
      box.textContent = "الملفات اللي محمّلة عندك قديمة (" + BUILD + " والمتاح " + latest + "). اضغط «تحديث الصفحة».";
      box.hidden = false;
    }
  } catch (error) {
    // offline or blocked: nothing to compare against
  }
})();

function showAccountCode(uid, isAdmin) {
  const card = $("code-card");
  const value = $("code-value");
  const status = $("code-status");
  if (!uid) {
    card.hidden = true;
    return;
  }
  value.textContent = uid;
  status.className = "pill " + (isAdmin ? "admin" : "notadmin");
  status.textContent = isAdmin ? "أنت أدمن — اللوحة مفعّلة لك" : "أنت مش أدمن — ابعته للمسؤول عشان يضيفك";
  card.hidden = false;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    // Older browsers: select the text so it can be copied by hand.
    const range = document.createRange();
    range.selectNodeContents($("code-value"));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return false;
  }
}

$("copy-code").addEventListener("click", async () => {
  const uid = $("code-value").textContent || "";
  if (!uid) return;
  const copied = await copyText(uid);
  $("copy-code").textContent = copied ? "اتنسخ" : "حدد وانسخ";
});

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    adminDoc = null;
    $("who").textContent = "";
    showAccountCode(null, false);
    show("gate");
    if (sessionStorage.getItem("auth-attempt")) {
      setTimeout(() => {
        if (auth.currentUser) return;
        const box = $("gate-error");
        if (!box) return;
        box.textContent = "جوجل رجّع الصفحة من غير تسجيل دخول. اضغط «الدخول بحساب جوجل» تاني.";
        box.hidden = false;
      }, 6000);
    }
    return;
  }
  sessionStorage.removeItem("auth-attempt");
  const who = [user.displayName || "", user.email || ""].filter(Boolean).join(" · ");
  $("who").textContent = who;
  try {
    const snapshot = await getDoc(doc(db, "admins", user.uid));
    if (!snapshot.exists()) {
      adminDoc = null;
      showAccountCode(user.uid, false);
      show("denied");
      return;
    }
    adminDoc = { uid: user.uid, ...snapshot.data() };
    // The email written into an admins document by hand goes stale. Each admin records their own
    // signed-in email here instead, so the list shows what the account itself reports.
    if (user.email && adminDoc.email !== user.email) {
      try {
        await updateDoc(doc(db, "admins", user.uid), { email: user.email });
        adminDoc.email = user.email;
      } catch (error) {
        // rules may not allow it yet: the list simply falls back to the uid
      }
    }
    // The admin's app account is optional: without a username the page still works.
    if (!adminDoc.username) {
      try {
        const own = await getDoc(doc(db, "users", user.uid));
        if (own.exists() && own.data().username) adminDoc.username = own.data().username;
      } catch (error) {
        // nothing to do: the dashboard simply shows no highlighted row
      }
    }
    showAccountCode(user.uid, true);
    show("dash");
    await loadUsers();
    refreshTargets();
    watchMessages();
    loadAdmins();
    loadAds();
  } catch (error) {
    adminDoc = null;
    showAccountCode(user.uid, false);
    show("denied");
  }
});

async function loadUsers() {
  const errorBox = $("dash-error");
  errorBox.hidden = true;
  try {
    const snapshot = await getDocs(collection(db, "users"));
    users = snapshot.docs.map((d) => ({ uid: d.id, ...d.data() }));
    usersLoaded = true;
    renderStats();
    renderRows();
  } catch (error) {
    errorBox.textContent = "مش قادر أقرا المستخدمين: " + (error.code || error.message);
    errorBox.hidden = false;
  }
}

function renderStats() {
  const now = Date.now();
  const week = 7 * 24 * 60 * 60 * 1000;
  $("stat-users").textContent = users.length;
  $("stat-active").textContent = users.filter((u) => now - lastSeenMillis(u.lastSeen) <= week && lastSeenMillis(u.lastSeen) > 0).length;
  $("stat-banned").textContent = users.filter((u) => u.banned === true).length;
  $("stat-public").textContent = users.filter((u) => u.public === true).length;
}

function renderRows() {
  const body = $("users-body");
  body.innerHTML = "";
  const needle = filterText.trim().toLowerCase();
  const rows = users
    .filter((u) => !needle ||
      (u.username || "").toLowerCase().includes(needle) ||
      (u.displayName || "").toLowerCase().includes(needle))
    .sort((a, b) => lastSeenMillis(b.lastSeen) - lastSeenMillis(a.lastSeen));

  for (const user of rows) {
    const tr = document.createElement("tr");
    const isAdminUser = adminDoc && adminDoc.username && adminDoc.username === user.username;
    if (isAdminUser) tr.className = "me";

    const cells = [
      "@" + (user.username || "—"),
      user.displayName || "—",
      GENDER_LABEL[user.gender] || "—",
      user.avatarId || "—",
      user.rank || "—",
      String(user.completedMissions ?? 0),
      String(user.todayProgress ?? 0),
      fmtDate(user.lastSeen),
    ];
    const HEAD = ["اسم المستخدم", "الاسم", "النوع", "الأفاتار", "المستوى", "مهام خلّصها", "تقدم النهاردة", "آخر ظهور"];
    cells.forEach((value, index) => {
      const td = document.createElement("td");
      td.textContent = value;
      td.dataset.label = HEAD[index];
      if (index === 0) td.dir = "ltr";
      tr.appendChild(td);
    });

    const stateTd = document.createElement("td");
    stateTd.dataset.label = "الحالة";
    const pill = document.createElement("span");
    if (user.banned === true) {
      pill.className = "pill banned";
      pill.textContent = "محظور";
    } else {
      pill.className = "pill ok";
      pill.textContent = "نشط";
    }
    stateTd.appendChild(pill);
    if (user.public !== true) {
      const hiddenPill = document.createElement("span");
      hiddenPill.className = "pill hidden-profile";
      hiddenPill.textContent = "مخفي من البحث";
      stateTd.appendChild(document.createTextNode(" "));
      stateTd.appendChild(hiddenPill);
    }
    tr.appendChild(stateTd);

    const actionTd = document.createElement("td");
    const actions = document.createElement("div");
    actions.className = "actions";

    const banButton = document.createElement("button");
    banButton.className = "ghost";
    banButton.textContent = user.banned === true ? "إلغاء الحظر" : "حظر";
    banButton.addEventListener("click", () => setBanned(user, user.banned !== true));
    actions.appendChild(banButton);

    const deleteButton = document.createElement("button");
    deleteButton.className = "danger";
    deleteButton.textContent = "مسح";
    deleteButton.addEventListener("click", () => removeUser(user));
    actions.appendChild(deleteButton);

    actionTd.appendChild(actions);
    tr.appendChild(actionTd);
    body.appendChild(tr);
  }
}

async function setBanned(user, banned) {
  const errorBox = $("dash-error");
  errorBox.hidden = true;
  try {
    await updateDoc(doc(db, "users", user.uid), { banned });
    user.banned = banned;
    renderStats();
    renderRows();
  } catch (error) {
    errorBox.textContent = "مش قادر أغيّر حالة المستخدم: " + (error.code || error.message);
    errorBox.hidden = false;
  }
}

async function removeUser(user) {
  const sure = window.confirm("مسح بيانات حساب @" + user.username + " من قاعدة البيانات؟ الخطوة دي مش بترجع.");
  if (!sure) return;
  const errorBox = $("dash-error");
  errorBox.hidden = true;
  try {
    if (user.username) {
      await deleteDoc(doc(db, "usernames", user.username));
    }
    await deleteDoc(doc(db, "users", user.uid));
    users = users.filter((u) => u.uid !== user.uid);
    renderStats();
    renderRows();
  } catch (error) {
    errorBox.textContent = "مش قادر أمسح الحساب: " + (error.code || error.message);
    errorBox.hidden = false;
  }
}

$("filter").addEventListener("input", (event) => {
  filterText = event.target.value || "";
  renderRows();
});

$("refresh").addEventListener("click", loadUsers);


// ---------------------------------------------------------------- notifications
// The page never sends a push itself: it records a message document, and the trusted sender
// picks it up, sends it through FCM and writes the state back here.

const STATUS_LABEL = { pending: "قيد الإرسال", sent: "اتبعت", failed: "فشل" };
let messagesUnsub = null;

function refreshTargets() {
  const select = $("msg-target");
  if (!select) return;
  const current = select.value;
  select.textContent = "";
  const all = document.createElement("option");
  all.value = "all";
  all.textContent = "كل المستخدمين";
  select.appendChild(all);
  users
    .slice()
    .sort((a, b) => (a.username || "").localeCompare(b.username || ""))
    .forEach((user) => {
      const option = document.createElement("option");
      option.value = user.uid;
      option.textContent = user.username ? "@" + user.username : user.uid.slice(0, 8);
      select.appendChild(option);
    });
  if ([...select.options].some((o) => o.value === current)) select.value = current;
}

function targetLabel(message) {
  if (message.target === "all") return "كل المستخدمين";
  return message.targetLabel || (message.targetUid || "").slice(0, 8) || "—";
}

function renderMessages(rows) {
  const body = $("messages-body");
  if (!body) return;
  body.textContent = "";
  if (!rows.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 5;
    td.className = "muted";
    td.textContent = "مفيش رسائل لسه.";
    tr.appendChild(td);
    body.appendChild(tr);
    return;
  }
  rows.forEach((message) => {
    const tr = document.createElement("tr");

    const wroteTd = document.createElement("td");
    wroteTd.dataset.label = "كتبتها";
    wroteTd.textContent = fmtDate(message.createdAt);
    tr.appendChild(wroteTd);

    // createdAt is when he pressed send; sentAt is when the notification actually left.
    const sentTd = document.createElement("td");
    sentTd.dataset.label = "اتبعتت";
    sentTd.textContent = message.sentAt ? fmtDate(message.sentAt) : "—";
    tr.appendChild(sentTd);

    const targetTd = document.createElement("td");
    targetTd.textContent = targetLabel(message);
    tr.appendChild(targetTd);

    const titleTd = document.createElement("td");
    titleTd.textContent = message.title || "—";
    tr.appendChild(titleTd);

    const statusTd = document.createElement("td");
    const pill = document.createElement("span");
    const state = message.status || "pending";
    pill.className = "pill " + (state === "sent" ? "ok" : state === "failed" ? "danger" : "hidden-profile");
    pill.textContent = STATUS_LABEL[state] || state;
    statusTd.appendChild(pill);
    if (state === "failed" && message.error) {
      const reason = document.createElement("div");
      reason.className = "muted small";
      reason.textContent = message.error;
      statusTd.appendChild(reason);
    }
    tr.appendChild(statusTd);

    body.appendChild(tr);
  });
}

function watchMessages() {
  if (messagesUnsub) return;
  const messagesQuery = query(collection(db, "messages"), orderBy("createdAt", "desc"), limit(20));
  messagesUnsub = onSnapshot(
    messagesQuery,
    (snapshot) => renderMessages(snapshot.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (error) => {
      const body = $("messages-body");
      if (!body) return;
      body.textContent = "";
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.className = "error";
      td.textContent = "مش قادر أقرا الرسائل: " + (error.code || error.message);
      tr.appendChild(td);
      body.appendChild(tr);
    },
  );
}

async function sendMessage() {
  const errorBox = $("msg-error");
  const okBox = $("msg-ok");
  errorBox.hidden = true;
  okBox.hidden = true;
  const target = $("msg-target").value;
  const title = $("msg-title").value.trim();
  const body = $("msg-body").value.trim();
  if (!title || !body) {
    errorBox.textContent = "العنوان والنص مطلوبين.";
    errorBox.hidden = false;
    return;
  }
  const button = $("msg-send");
  button.disabled = true;
  try {
    const user = users.find((u) => u.uid === target);
    await addDoc(collection(db, "messages"), {
      target: target === "all" ? "all" : "user",
      targetUid: target === "all" ? "" : target,
      targetLabel: target === "all" ? "" : (user && user.username ? "@" + user.username : ""),
      title,
      body,
      status: "pending",
      createdAt: serverTimestamp(),
      createdBy: (auth.currentUser || {}).uid || "",
    });
    $("msg-title").value = "";
    $("msg-body").value = "";
    okBox.textContent = "الرسالة اتسجلت وطالعة في القائمة تحت بحالة «قيد الإرسال».";
    okBox.hidden = false;
  } catch (error) {
    errorBox.textContent = "مش قادر أسجل الرسالة: " + (error.code || error.message);
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
  }
}

const sendButton = $("msg-send");
if (sendButton) sendButton.addEventListener("click", sendMessage);


// ------------------------------------------------------------------- admins
// An admin can hand the role to another account by pasting its uid. The rules allow only an
// existing admin to create the document, so this box cannot be used by anyone else.

// A uid on its own says nothing, and the email written into admins/{uid} when the role was handed
// out can go stale. The profile in users/{uid} is the live record, so the list is built from it.
function identityFor(uid) {
  const found = users.find((entry) => entry.uid === uid);
  if (!found) return null;
  const bits = [];
  if (found.username) bits.push("@" + found.username);
  if (found.displayName) bits.push(found.displayName);
  return bits.length ? bits.join(" · ") : null;
}

async function loadAdmins() {
  const list = $("admins-list");
  if (!list) return;
  list.textContent = "";
  try {
    if (!usersLoaded) await loadUsers();
    const snapshot = await getDocs(collection(db, "admins"));
    if (snapshot.empty) {
      const li = document.createElement("li");
      li.className = "muted";
      li.textContent = "مفيش أدمن مسجل.";
      list.appendChild(li);
      return;
    }
    snapshot.docs.forEach((entry) => {
      const li = document.createElement("li");
      const code = document.createElement("code");
      code.dir = "ltr";
      code.textContent = entry.id;
      li.appendChild(code);
      const note = document.createElement("span");
      note.className = "muted small";
      const bits = [];
      const identity = identityFor(entry.id);
      if (identity) bits.push(identity);
      else if (entry.data().email) bits.push(entry.data().email);
      else bits.push("مفيش برايفل ولا إيميل لسه");
      const me = (auth.currentUser || {}).uid || "";
      if (entry.id === me) bits.push("(أنت)");
      note.textContent = "  " + bits.join(" · ");
      li.appendChild(note);
      // Nobody can take the admin role off his own account, so his row has no button.
      if (entry.id !== me) {
        const block = document.createElement("button");
        block.className = "danger small-btn";
        block.textContent = "حظر";
        block.addEventListener("click", () => blockAdmin(entry.id));
        li.appendChild(block);
      }
      list.appendChild(li);
    });
  } catch (error) {
    const li = document.createElement("li");
    li.className = "error";
    li.textContent = "مش قادر أقرا قائمة الأدمن: " + (error.code || error.message);
    list.appendChild(li);
  }
}

async function blockAdmin(uid) {
  const list = $("admins-list");
  const ok = window.confirm("تشيل صلاحية الأدمن عن الحساب ده؟\n\n" + uid);
  if (!ok) return;
  try {
    await deleteDoc(doc(db, "admins", uid));
    if (list) {
      const done = document.createElement("li");
      done.className = "muted small";
      done.textContent = "اتشالت صلاحية الأدمن عن: " + uid;
      list.appendChild(done);
    }
    loadAdmins();
  } catch (error) {
    if (list) {
      const failed = document.createElement("li");
      failed.className = "error";
      failed.textContent = "مش قادر أشيل الصلاحية: " + (error.code || error.message);
      list.appendChild(failed);
    }
  }
}

// ------------------------------------------------------------------- ads
// The app reads settings/ads at launch. Everything here is plain data: no keys, no secrets.
const TEST_ADS = {
  appId: "ca-app-pub-3940256099942544~3347511713",
  banner: "ca-app-pub-3940256099942544/6300978111",
  interstitial: "ca-app-pub-3940256099942544/1033173712",
};

async function loadAds() {
  if (!$("ads-card")) return;
  try {
    const snapshot = await getDoc(doc(db, "settings", "ads"));
    const data = snapshot.exists() ? snapshot.data() : {};
    $("ads-enabled").checked = data.enabled === true;
    $("ads-app-id").value = data.appId || "";
    $("ads-banner").value = data.bannerUnitId || "";
    $("ads-inter").value = data.interstitialUnitId || "";
    $("ads-link").value = data.link || "";
  } catch (error) {
    const box = $("ads-error");
    if (box) {
      box.textContent = "مش قادر أقرا إعدادات الإعلانات: " + (error.code || error.message);
      box.hidden = false;
    }
  }
}

async function saveAds() {
  const errorBox = $("ads-error");
  const okBox = $("ads-ok");
  if (errorBox) errorBox.hidden = true;
  if (okBox) okBox.hidden = true;
  const button = $("ads-save");
  if (button) button.disabled = true;
  try {
    await setDoc(doc(db, "settings", "ads"), {
      enabled: $("ads-enabled").checked === true,
      appId: ($("ads-app-id").value || "").trim(),
      bannerUnitId: ($("ads-banner").value || "").trim(),
      interstitialUnitId: ($("ads-inter").value || "").trim(),
      link: ($("ads-link").value || "").trim(),
      updatedBy: (auth.currentUser || {}).uid || "",
      updatedAt: serverTimestamp(),
    }, { merge: true });
    if (okBox) {
      okBox.textContent = "اتحفظت إعدادات الإعلانات.";
      okBox.hidden = false;
    }
  } catch (error) {
    if (errorBox) {
      errorBox.textContent = "مش قادر أحفظ الإعلانات: " + (error.code || error.message);
      errorBox.hidden = false;
    }
  } finally {
    if (button) button.disabled = false;
  }
}

const adsSaveButton = $("ads-save");
if (adsSaveButton) adsSaveButton.addEventListener("click", saveAds);
const adsTestButton = $("ads-test");
if (adsTestButton) {
  adsTestButton.addEventListener("click", () => {
    $("ads-app-id").value = TEST_ADS.appId;
    $("ads-banner").value = TEST_ADS.banner;
    $("ads-inter").value = TEST_ADS.interstitial;
  });
}

async function addAdmin() {
  const errorBox = $("admin-error");
  const okBox = $("admin-ok");
  errorBox.hidden = true;
  okBox.hidden = true;
  const uid = ($("admin-uid").value || "").trim();
  if (!uid) {
    errorBox.textContent = "الصق كود الحساب الأول.";
    errorBox.hidden = false;
    return;
  }
  const me = (auth.currentUser || {}).uid || "";
  const button = $("admin-add");
  button.disabled = true;
  try {
    await setDoc(doc(db, "admins", uid), {
      admin: true,
      addedBy: me,
      addedAt: serverTimestamp(),
    }, { merge: true });
    $("admin-uid").value = "";
    okBox.textContent = "اتضاف أدمن: " + uid;
    okBox.hidden = false;
    loadAdmins();
  } catch (error) {
    errorBox.textContent = "مش قادر أضيف الأدمن: " + (error.code || error.message);
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
  }
}

const addAdminButton = $("admin-add");
if (addAdminButton) addAdminButton.addEventListener("click", addAdmin);
