// Страница студента: вход/регистрация, навигация по открытым юнитам,
// упражнения с автосохранением черновика, сдача работы, просмотр результатов.
import {
  auth, db, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  sendPasswordResetEmail, signOut, doc, getDoc, setDoc, updateDoc, onSnapshot, collection, query, orderBy,
  serverTimestamp,
} from "./fb.js?v=20261223a";
import { COURSE_TITLE } from "./firebase-config.js?v=20261223a";
import {
  esc, renderBlocks, readInput, fmtTime, friendlyError, authFormHTML, wireAuthForm, subId, exercisesOf, isAuto,
  isTeacherChecked, wireFlashcards, countWords, DONE, doneMap, exerciseNumbers, planTag,
} from "./common.js?v=20261223a";
import { initShell, renderUnitNav, wireUnitNav } from "./shell.js?v=20261223a";
import { feedbackHTML, pairFeedbackHTML } from "./writing.js?v=20261223a";
import "./speaking.js?v=20261223a";

const $ = (s) => document.querySelector(s);
const S = {
  user: null, profile: null, group: null, units: [],
  content: {},   // unitId -> content | null (нет доступа)
  sub: {},       // unitId -> {answers, status, updatedAt, dirty}
  server: {},    // unitId -> answers as the database has them (needed for exercises the teacher has checked)
  result: {},    // unitId -> result | null
  exr: {},       // unitId -> results of exercises the teacher has checked one by one
  exrVer: 0,
  // timed tests: testKey -> attempt | null, content | null, result | null, local answers
  att: {}, attUnsub: {}, tcontent: {}, tres: {}, tresUnsub: {}, tdraft: {}, tproc: {},
  unsub: [], unitUnsub: {}, resultUnsub: {},
  registering: false,
};
const SAVE_DELAY = 1000;
let saveTimer = null;

document.title = COURSE_TITLE;
document.querySelectorAll("[data-course-title]").forEach((el) => (el.textContent = COURSE_TITLE));
initShell();
wireFlashcards();
protectBook();
wireUnitNav(document.querySelector("#unit-nav"), () => renderNav());

// ------------------------------------------------------------------ auth
$("#auth-screen").innerHTML = authFormHTML({ eyebrow: "Course Workbook", title: COURSE_TITLE, allowRegister: true });
wireAuthForm($("#auth-screen"), {
  async login(f) { await signInWithEmailAndPassword(auth, f.email.trim(), f.password); },
  async reset(f) {
    await sendPasswordResetEmail(auth, f.email.trim());
    return "We have sent you a link to reset your password. Please check your Spam folder too.";
  },
  async register(f) {
    const name = (f.name || "").trim(), group = (f.group || "").trim().toUpperCase();
    if (!name) throw new Error("Please enter your name.");
    if (!group) throw new Error("Please enter your group code.");
    S.registering = true;
    const cred = await createUserWithEmailAndPassword(auth, f.email.trim(), f.password);
    try {
      // правила Firestore проверят, что группа с таким кодом существует
      await setDoc(doc(db, "users", cred.user.uid), {
        name, email: cred.user.email, groupId: group, createdAt: serverTimestamp(),
      });
    } catch (e) {
      await cred.user.delete().catch(() => {});
      throw new Error("There is no group with this code. Please check the code with your teacher.");
    } finally {
      S.registering = false;
    }
  },
});
$("#logout").addEventListener("click", async () => { await flushSave(); signOut(auth); });

onAuthStateChanged(auth, (user) => {
  stopAll();
  S.user = user;
  $("#boot").hidden = true;
  $("#auth-screen").hidden = !!user;
  $("#app").hidden = !user;
  if (!user) return;
  $("#me-email").textContent = user.email;

  S.unsub.push(onSnapshot(doc(db, "users", user.uid), async (snap) => {
    if (!snap.exists()) {
      if (S.registering) return;
      const isTeacher = (await getDoc(doc(db, "teachers", user.uid)).catch(() => null))?.exists();
      $("#content").innerHTML = isTeacher
        ? `<div class="locked-msg"><span class="big">👩‍🏫</span>You are signed in with a teacher account. <a href="teacher.html">Open the Teacher's Edition</a></div>`
        : `<div class="locked-msg">We could not find your student profile. Please contact your teacher.</div>`;
      return;
    }
    const prevGroup = S.profile?.groupId;
    S.profile = snap.data();
    $("#me-name").textContent = S.profile.name;
    if (S.profile.groupId !== prevGroup) subscribeGroup(S.profile.groupId);
  }));

  S.unsub.push(onSnapshot(query(collection(db, "units"), orderBy("order")), (snap) => {
    S.units = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderNav(); renderMain();
  }));
});

function stopAll() {
  S.unsub.forEach((u) => u()); S.unsub = [];
  Object.values(S.unitUnsub).forEach((u) => u()); S.unitUnsub = {};
  Object.values(S.resultUnsub).forEach((u) => u()); S.resultUnsub = {};
  Object.values(S.attUnsub).forEach((u) => u()); S.attUnsub = {};
  Object.values(S.tresUnsub).forEach((u) => u()); S.tresUnsub = {};
  Object.assign(S, { profile: null, group: null, units: [], content: {}, sub: {}, server: {}, result: {}, exr: {}, att: {}, tcontent: {}, tres: {}, tdraft: {} });
}

let groupUnsub = null;
function subscribeGroup(gid) {
  groupUnsub?.();
  groupUnsub = onSnapshot(doc(db, "groups", gid), (snap) => {
    S.group = snap.exists() ? snap.data() : { openUnits: [], releasedUnits: [] };
    Object.keys(S.sub).forEach(lockChecked);
    $("#me-group").textContent = "Group: " + (S.group.name || gid);
    syncUnitSubscriptions();
    renderNav(); renderMain();
  }, () => { S.group = { openUnits: [], releasedUnits: [] }; renderNav(); renderMain(); });
  S.unsub.push(() => groupUnsub?.());
}

const isOpen = (id) => !!S.group?.openUnits?.includes(id);
const isReleased = (id) => !!S.group?.releasedUnits?.includes(id);

// Реакция в реальном времени на открытие/закрытие юнита и включение проверки
function syncUnitSubscriptions() {
  for (const key of Object.keys(S.unitUnsub)) {
    const id = key.replace(/^(sub|exr):/, "");
    if (!isOpen(id)) { S.unitUnsub[key](); delete S.unitUnsub[key]; delete S.content[id]; delete S.sub[id]; delete S.server[id]; delete S.exr[id]; }
  }
  for (const id of Object.keys(S.resultUnsub)) {
    if (!isReleased(id)) { S.resultUnsub[id](); delete S.resultUnsub[id]; delete S.result[id]; }
  }
  for (const id of S.group?.releasedUnits || []) {
    if (S.resultUnsub[id] || !S.sub[id]) continue;
    S.resultUnsub[id] = onSnapshot(doc(db, "results", subId(id, S.user.uid)),
      (snap) => { S.result[id] = snap.exists() ? snap.data() : null; renderMain(); },
      () => { S.result[id] = null; renderMain(); });
  }
}

function ensureUnit(unitId) {
  if (S.unitUnsub[unitId]) return;
  S.unitUnsub[unitId] = onSnapshot(doc(db, "unitContent", unitId),
    (snap) => { S.content[unitId] = snap.exists() ? snap.data() : null; renderMain(); },
    () => { S.content[unitId] = null; renderMain(); });
  // results of exercises that the teacher checks one by one
  S.unitUnsub["exr:" + unitId] = onSnapshot(doc(db, "exerciseResults", subId(unitId, S.user.uid)),
    (snap) => { S.exr[unitId] = snap.exists() ? snap.data() : null; S.exrVer++; renderMain(); },
    () => { S.exr[unitId] = null; });
  // Своя работа — тоже в реальном времени (преподаватель может «вернуть на доработку»)
  const key = "sub:" + unitId;
  S.unitUnsub[key] = onSnapshot(doc(db, "submissions", subId(unitId, S.user.uid)), (snap) => {
    const server = snap.exists() ? snap.data() : { answers: {}, status: "none" };
    const cur = S.sub[unitId];
    if (!cur) {
      S.sub[unitId] = { ...server, answers: structuredClone(server.answers || {}), dirty: false };
      S.server[unitId] = server.answers || {};
      // локальная копия новее серверной? (например, вкладку закрыли до отправки)
      const local = readLocal(unitId);
      const serverMs = server.updatedAt?.toMillis?.() || 0;
      if (local && local.ts > serverMs && server.status !== "submitted" && !isReleased(unitId)) {
        S.sub[unitId].answers = local.answers;
        S.sub[unitId].dirty = true;
        scheduleSave(unitId);
      }
    } else if (!snap.metadata.hasPendingWrites) {
      // обновляем статус; ответы — только если у нас нет несохранённых правок
      Object.assign(cur, { status: server.status, submittedAt: server.submittedAt, updatedAt: server.updatedAt || cur.updatedAt, returnNote: server.returnNote, returnedAt: server.returnedAt });
      S.server[unitId] = server.answers || {};
      if (!cur.dirty) cur.answers = structuredClone(server.answers || {});
    }
    lockChecked(unitId);
    syncUnitSubscriptions();
    renderNav(); renderMain();
  }, () => { S.sub[unitId] ??= { answers: {}, status: "none", dirty: false }; renderMain(); });
}

// ------------------------------------------------------------------ routing
function route() {
  const [unit, section] = location.hash.replace(/^#/, "").split("/");
  return { unit: unit || null, section: section || null };
}
window.addEventListener("hashchange", async () => {
  if (procHoldRoute()) return;
  const keep = pendingScroll;
  await flushSave(); renderNav(); renderMain();
  if (!keep) window.scrollTo(0, 0);
});

// ------------------------------------------------------------------ nav
function renderNav() {
  // tests appear only when the teacher has opened them (or released their results)
  const tests = visibleTests();
  $("#test-nav-wrap").hidden = !tests.length;
  const r = route();
  $("#test-nav").innerHTML = tests.map(([key, t]) => {
    const a = S.att[key];
    const note = t.released ? "Results available" : !t.open ? "Closed" : a?.status === "submitted" ? "Submitted" : a ? "In progress" : `${t.minutes} min · open now`;
    return `<a class="sb-item ${r.unit === "test" && r.section === key ? "on" : ""}" href="#test/${esc(key)}">
      <span class="ic">⏱</span><span class="t">${esc(t.title)}<span class="s">${esc(note)}</span></span></a>`;
  }).join("");
  renderUnitNav($("#unit-nav"), {
    units: S.units,
    route: route(),
    empty: "The course units will appear here.",
    state: (u) => {
      if (u.status === "soon") return { locked: true, note: "Coming soon", noteClass: "lock" };
      if (!isOpen(u.id)) return { locked: true, note: "🔒 Locked", noteClass: "lock" };
      if (isReleased(u.id)) return { locked: false, note: "✓ Results available", noteClass: "good" };
      const st = S.sub[u.id]?.status;
      return { locked: false, note: st === "submitted" ? "Submitted" : "" };
    },
  });
}

// ------------------------------------------------------------------ main
const mediaPlaying = (root) => [...root.querySelectorAll("audio, video")].some((m) => !m.paused && !m.ended)
  || !!root.querySelector(".au-limited.playing, .iplay.on");
function setCrumb(html) { $("#crumb").innerHTML = html; }
const unitNum = (u) => u.order || S.units.indexOf(u) + 1;

function renderMain() {
  if (!S.user || !S.group) return;
  const r = route();
  if (r.unit === "test") { renderTest(r.section); return; }
  procStop(false);
  const unit = S.units.find((u) => u.id === r.unit);
  const content = $("#content");
  content.dataset.test = "";
  if (!unit) {
    const open = S.units.filter((u) => isOpen(u.id) && u.status !== "soon");
    document.title = COURSE_TITLE;
    setCrumb(`<b>${esc(COURSE_TITLE)}</b>`);
    $("#unit-bar").innerHTML = "";
    content.dataset.view = "";
    content.innerHTML = `<header class="page-h"><div class="pe">Welcome</div><h2>Hello${S.profile ? ", " + esc(S.profile.name) : ""}!</h2>
      <p class="pl">${open.length ? "Choose a unit to start working." : "No units are open yet. They will appear here automatically as soon as your teacher opens them."}</p></header>
      ${visibleTests().filter(([, t]) => t.open).map(([key, t]) => `<div class="ub ub-res"><span><b>Test: ${esc(t.title)}</b> · ${t.minutes} minutes</span><a class="btn primary" href="#test/${esc(key)}">Go to the test</a></div>`).join("")}
      ${open.length ? `<div class="cards">${open.map((u) => `<a class="pg" href="#${esc(u.id)}"><span class="d">Unit ${unitNum(u)}</span><span class="t">${esc(u.title)}</span></a>`).join("")}</div>` : ""}`;
    return;
  }
  document.title = `Unit ${unitNum(unit)} · ${unit.title}`;
  setCrumb(`<b>Unit ${unitNum(unit)}</b> &middot; ${esc(unit.title)}`);
  if (!isOpen(unit.id) || unit.status === "soon") {
    $("#unit-bar").innerHTML = "";
    content.dataset.view = "";
    content.innerHTML = `<header class="page-h"><div class="pe">Unit ${unitNum(unit)}</div><h2>${esc(unit.title)}</h2></header>
      <div class="locked-msg"><span class="big">🔒</span>${unit.status === "soon"
        ? "This unit is still being prepared."
        : "This unit is not open yet. It will open automatically when your teacher gives your group access."}</div>`;
    return;
  }
  ensureUnit(unit.id);
  const c = S.content[unit.id], sub = S.sub[unit.id];
  if (c === undefined || !sub) { content.innerHTML = `<p class="muted">Loading…</p>`; return; }
  if (c === null) { content.innerHTML = `<div class="locked-msg">You do not have access to this unit.</div>`; return; }

  const sec = c.sections.find((s) => s.id === r.section) || c.sections[0];
  const secIdx = c.sections.indexOf(sec) + 1;
  const meta = (unit.sections || []).find((s) => s.id === sec.id) || {};
  setCrumb(`<b>Unit ${unitNum(unit)}</b> &middot; ${unitNum(unit)}.${secIdx} ${esc(sec.title)}`);
  const released = isReleased(unit.id);
  const res = released ? S.result[unit.id] : undefined;
  const readOnly = released || sub.status === "submitted";
  const relEx = S.group.releasedEx?.[unit.id] || [];
  const done = doneMap(sub.answers);
  const plan = S.group.plan?.[unit.id] || {};
  const viewKey = `${unit.id}/${sec.id}/${readOnly}/${!!res}/${relEx.join(",")}/${(S.group.feedbackEx?.[unit.id] || []).join(",")}/${S.exrVer}/${stableJSON(done)}/${stableJSON(plan)}/${(S.group.roster || []).map((p) => p.uid).join(",")}`;

  // do not re-render while the student is typing (keeps the cursor in place)
  const active = document.activeElement;
  // ... or while a recording is playing (drawing the page again would stop it and make the page jump)
  if (content.dataset.view === viewKey && ((active?.dataset?.item && content.contains(active)) || mediaPlaying(content))) {
    renderUnitBar(unit, sub, released, res);
    return;
  }
  // the page has to be drawn again: remember where the student is, to put them back there afterwards
  const keep = content.dataset.unit === unit.id && content.dataset.sec === sec.id ? rememberPlace(content) : null;
  content.dataset.view = viewKey;
  content.dataset.unit = unit.id;
  content.dataset.sec = sec.id;
  content.innerHTML = `<header class="page-h"><div class="pe">Unit ${unitNum(unit)} &middot; ${unitNum(unit)}.${secIdx}</div>
      <h2>${esc(sec.title)}</h2>${meta.subtitle || sec.subtitle ? `<p class="pl">${esc(meta.subtitle || sec.subtitle)}</p>` : ""}</header>`
    + renderBlocks(sec.blocks, (ex) => {
      const exDone = relEx.includes(ex.id);   // the teacher has checked this exercise
      const fbOn = (S.group.feedbackEx?.[unit.id] || []).includes(ex.id);
      const fb = fbOn && !res ? S.exr[unit.id]?.feedback?.[ex.id] : null;
      const fbAt = S.exr[unit.id]?.feedbackAt?.[ex.id];
      const isDone = !!done[ex.id];
      const factor = res ? res.factors?.[ex.id] : exDone ? S.exr[unit.id]?.factors?.[ex.id] : undefined;
      return {
        itemExtra: fb ? (itemId) => feedbackHTML(fb[itemId], { checkedAt: fmtTime(fbAt) }) : null,
        answers: sub.answers?.[ex.id] || {},
        speech: sub.answers?._speech?.[ex.id],
        // the classmates for the partner list of a pair discussion (names only, kept by the Teacher's Edition in the group)
        roster: ex.pair ? (S.group.roster || []).filter((p) => p.uid !== S.user?.uid) : undefined,
        readOnly: readOnly || exDone || isDone,
        headExtra: planTag(plan[ex.id]),
        factor,
        cls: isDone || exDone ? "is-done" : "",
        // a pair discussion that the partner recorded: the teacher's check put a copy of the text and the feedback here
        after: (ex.pair && fb?._pair ? pairFeedbackHTML(fb._pair, { checkedAt: fmtTime(fbAt) }) : "") + (readOnly || exDone ? "" : doneFootHTML(ex, isDone, sub.answers?.[ex.id])),
        auto: res ? (isAuto(ex) ? res.auto?.[ex.id] || {} : null) : exDone ? S.exr[unit.id]?.items?.[ex.id] || {} : undefined,
        manual: res?.manual?.[ex.id],
        showPending: !!res,
        tag: ex.check === "teacher" && !res ? (exDone ? "Checked" : fb ? "Feedback ready – you can correct your text" : "Checked by your teacher") : "",
      };
    }, `${unitNum(unit)}.${secIdx}`) + pagerHTML(unit, c, sec);
  renderUnitBar(unit, sub, released, res);
  if (keep) restorePlace(content, keep);
  if (pendingScroll) { const id = pendingScroll; pendingScroll = null; setTimeout(() => scrollToEx(id), 30); }
}

// ------------------------------------------------------------------ keeping the cursor and the scroll position
// The unit page is drawn again when something changes in the database (the teacher marks an exercise In-Class,
// checks an exercise, a save comes back from the server). Without this the cursor left the field the student was
// typing in, and pictures without a known height (they load again) made the page jump up.
const stableJSON = (v) => JSON.stringify(v, (k, x) =>
  x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x);
const fieldSel = (el) => `[data-ex="${CSS.escape(el.dataset.ex)}"][data-item="${CSS.escape(el.dataset.item)}"]`
  + (el.type === "radio" || el.type === "checkbox" ? `[value="${CSS.escape(el.value)}"]` : "");
function rememberPlace(content) {
  const keep = { minH: content.offsetHeight };
  const a = document.activeElement;
  if (a && content.contains(a) && a.dataset?.ex && a.dataset?.item) {
    keep.focus = fieldSel(a);
    try { keep.sel = [a.selectionStart, a.selectionEnd, a.selectionDirection]; } catch {}
    keep.innerTop = a.scrollTop;
    keep.anchor = keep.focus;
    keep.top = a.getBoundingClientRect().top;
  } else {
    // the first exercise (or block) that can be seen on the screen
    const ex = [...content.querySelectorAll(".ex[id], [data-ex][data-item]")].find((el) => el.getBoundingClientRect().bottom > 70);
    if (ex) { keep.anchor = ex.id ? `#${CSS.escape(ex.id)}` : fieldSel(ex); keep.top = ex.getBoundingClientRect().top; }
  }
  // the page must not get shorter for a moment while the pictures load again
  content.style.minHeight = keep.minH + "px";
  return keep;
}
let minHTimer = null;
function restorePlace(content, keep) {
  if (keep.focus) {
    const el = content.querySelector(keep.focus);
    if (el && !el.disabled) {
      el.focus({ preventScroll: true });
      if (keep.sel && el.setSelectionRange && keep.sel[0] != null) { try { el.setSelectionRange(...keep.sel); } catch {} }
      if (keep.innerTop) el.scrollTop = keep.innerTop;
    }
  }
  const fix = () => {
    const el = keep.anchor && content.querySelector(keep.anchor);
    if (el) { const d = el.getBoundingClientRect().top - keep.top; if (Math.abs(d) > 1) window.scrollBy(0, d); }
  };
  fix();
  // when the pictures have loaded, take the height limit away and check the position once more
  const imgs = [...content.querySelectorAll("img")].filter((i) => !i.complete);
  clearTimeout(minHTimer);
  const done = () => { content.style.minHeight = ""; fix(); };
  if (!imgs.length) { minHTimer = setTimeout(done, 50); return; }
  let left = imgs.length;
  imgs.forEach((i) => { i.loading = "eager"; const f = () => { if (--left === 0) { clearTimeout(minHTimer); done(); } }; i.addEventListener("load", f, { once: true }); i.addEventListener("error", f, { once: true }); });
  minHTimer = setTimeout(done, 3000);
}

// ------------------------------------------------------------------ "Done" for each exercise
// A student marks every exercise as done when they have finished it. The exercise is then locked
// (they can open it again with "Change my answers"), and the unit can be submitted only when
// all its exercises are done.
function doneFootHTML(ex, isDone, ans) {
  if (isDone) return `<div class="ex-foot done"><span class="ok-mark">✓ Done</span>
    <button class="btn small" type="button" data-undone="${esc(ex.id)}">Change my answers</button></div>`;
  const total = (ex.items || []).length;
  const filled = (ex.items || []).filter((it) => String(ans?.[it.id] ?? "").trim()).length;
  return `<div class="ex-foot"><span class="muted">${filled} of ${total} answered</span>
    <button class="btn small primary" type="button" data-done="${esc(ex.id)}">Done</button></div>`;
}
let pendingScroll = null;
function scrollToEx(exId) {
  const el = document.getElementById("ex-" + exId);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "start" });
  el.classList.add("flash"); setTimeout(() => el.classList.remove("flash"), 1600);
}
$("#content").addEventListener("click", (e) => {
  const d = e.target.closest?.("[data-done],[data-undone]");
  if (!d) return;
  e.preventDefault();
  const unitId = $("#content").dataset.unit, sub = S.sub[unitId];
  if (!sub || sub.status === "submitted" || isReleased(unitId)) return;
  const exId = d.dataset.done || d.dataset.undone;
  if (d.dataset.done) {
    const ex = exercisesOf(S.content[unitId]).find((x) => x.id === exId);
    const empty = (ex?.items || []).filter((it) => !String(sub.answers?.[exId]?.[it.id] ?? "").trim()).length;
    if (empty && !confirm(`${empty} of ${(ex.items || []).length} items are still empty. Mark this exercise as done anyway?`)) return;
  }
  sub.answers ??= {};
  const map = { ...doneMap(sub.answers) };
  if (d.dataset.done) map[exId] = "1"; else delete map[exId];
  sub.answers[DONE] = map;
  sub.dirty = true;
  writeLocal(unitId, sub.answers);
  clearTimeout(saveTimer);
  saveDraft(unitId).catch(() => {});
  renderMain();
});
// links to the exercises that are not done yet (in the bar above the unit)
document.addEventListener("click", (e) => {
  const a = e.target.closest?.("[data-goto-ex]");
  if (!a) return;
  e.preventDefault();
  const [unitId, secId, exId] = a.dataset.gotoEx.split("|");
  const target = `#${unitId}/${secId}`;
  if (location.hash === target || (route().unit === unitId && route().section === secId)) scrollToEx(exId);
  else { pendingScroll = exId; location.hash = target; }
});

function pagerHTML(unit, c, sec) {
  const i = c.sections.indexOf(sec);
  const prev = c.sections[i - 1], next = c.sections[i + 1];
  const n = unitNum(unit);
  return `<nav class="pager">
    ${prev ? `<a class="pg" href="#${unit.id}/${prev.id}"><span class="d">Previous</span><span class="t">${n}.${i} ${esc(prev.title)}</span></a>` : ""}
    ${next ? `<a class="pg next" href="#${unit.id}/${next.id}"><span class="d">Next</span><span class="t">${n}.${i + 2} ${esc(next.title)}</span></a>` : ""}
  </nav>`;
}

function renderUnitBar(unit, sub, released, res) {
  const bar = $("#unit-bar");
  let html;
  if (released) {
    html = res
      ? `<div class="ub ub-res"><b>Your result: ${res.score} / ${res.max}</b>
         <span>Auto-checked tasks ${res.autoScore}/${res.autoMax}${res.manualMax ? ` · open answers ${res.manualPending ? "being assessed" : res.manualScore + "/" + res.manualMax}` : ""}</span></div>`
      : `<div class="ub">Results are available, but your work for this unit was not submitted.</div>`;
  } else if (sub.status === "submitted") {
    html = `<div class="ub ub-sub">✓ Submitted ${fmtTime(sub.submittedAt)}. Your teacher will release the results.</div>`;
  } else {
    const ret = sub.returnedAt && sub.status === "draft"
      ? `<div class="ub ub-ret"><b>Your teacher has returned this work for revision${sub.returnedAt?.toDate ? ` (${fmtTime(sub.returnedAt)})` : ""}.</b>
         ${sub.returnNote ? `<span class="ret-note">${esc(sub.returnNote)}</span>` : ""}<span class="muted">Make your changes and submit the unit again.</span></div>` : "";
    const p = doneProgress(unit, sub);
    html = ret + `<div class="ub"><span id="save-state" class="muted">${sub.dirty ? "Unsaved changes…" : sub.updatedAt ? "Draft saved " + fmtTime(sub.updatedAt) : "Your answers are saved automatically"}</span>
      <span class="ub-done"><b>${p.done} / ${p.total}</b> exercises done</span>
      <button class="btn primary" id="submit-unit" ${p.left.length ? `disabled title="Mark every exercise as Done first"` : ""}>Submit this unit</button>
      ${p.left.length ? `<div class="ub-left">Click <b>Done</b> under each exercise when you finish it. You can submit the unit when all exercises are done. Not done yet:
        ${p.left.slice(0, 12).map((x) => `<a href="#${esc(unit.id)}/${esc(x.sectionId)}" data-goto-ex="${esc(unit.id)}|${esc(x.sectionId)}|${esc(x.id)}">${esc(x.num)}</a>`).join(" ")}${p.left.length > 12 ? ` <span class="muted">and ${p.left.length - 12} more</span>` : ""}</div>` : ""}</div>`;
  }
  bar.innerHTML = html;
  $("#submit-unit")?.addEventListener("click", () => submitUnit(unit.id));
}

// ------------------------------------------------------------------ answers & autosave
$("#content").addEventListener("input", onAnswer);
$("#content").addEventListener("change", onAnswer);
function onAnswer(e) {
  const el = e.target;
  if (!el.dataset?.item || el.disabled) return;
  const wcEl = document.querySelector(`[data-wc="${CSS.escape(el.dataset.ex + ":" + el.dataset.item)}"]`);
  if (wcEl) wcEl.textContent = countWords(el.value);
  if ($("#content").dataset.test) { onTestAnswer(el); return; }
  const unitId = $("#content").dataset.unit;
  const sub = S.sub[unitId];
  const v = readInput(el);
  if (v === null) return;
  sub.answers ??= {};
  sub.answers[el.dataset.ex] ??= {};
  if (sub.answers[el.dataset.ex][el.dataset.item] === v) return;
  sub.answers[el.dataset.ex][el.dataset.item] = v;
  sub.dirty = true;
  writeLocal(unitId, sub.answers);
  setSaveState("Editing…");
  scheduleSave(unitId);
}

function scheduleSave(unitId) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveDraft(unitId), SAVE_DELAY);
}

// An exercise the teacher has checked is closed: its answers stay exactly as they were checked.
// If this browser still has different (unsaved) answers there, the database would refuse to save
// the whole draft, and nothing typed afterwards would be saved. So the checked answers always win.
function lockChecked(unitId) {
  const sub = S.sub[unitId];
  if (!sub || S.server[unitId] === undefined) return;
  const srv = S.server[unitId];
  sub.answers ??= {};
  for (const exId of S.group?.releasedEx?.[unitId] || []) {
    if (srv[exId] !== undefined) sub.answers[exId] = structuredClone(srv[exId]);
    else delete sub.answers[exId];
  }
}

async function saveDraft(unitId, status = "draft", retry = true) {
  const sub = S.sub[unitId];
  if (!sub || (!sub.dirty && status === "draft")) return;
  lockChecked(unitId);
  sub.dirty = false;
  const data = {
    uid: S.user.uid, groupId: S.profile.groupId, unitId,
    answers: sub.answers || {}, status, updatedAt: serverTimestamp(),
  };
  if (status === "submitted") data.submittedAt = serverTimestamp();
  // the teacher's comment on a returned work stays in the document
  if (sub.returnedAt) { data.returnNote = sub.returnNote || ""; data.returnedAt = sub.returnedAt; }
  setSaveState("Saving…");
  const p = setDoc(doc(db, "submissions", subId(unitId, S.user.uid)), data);
  // запись уже в локальном кэше (IndexedDB) — даже офлайн она не потеряется
  setSaveState("Saved on this device…");
  try {
    await p;
    sub.updatedAt = new Date();
    sub.status = status;
    if (status === "submitted") sub.submittedAt = new Date();
    S.server[unitId] = structuredClone(data.answers);
    clearLocal(unitId);
    setSaveState("✓ Saved " + fmtTime(new Date()));
  } catch (e) {
    sub.dirty = true;
    // the teacher may have just checked an exercise: take the checked answers and try once more
    if (retry && /permission/i.test(String(e?.code || e?.message))) {
      lockChecked(unitId);
      return saveDraft(unitId, status, false);
    }
    setSaveState("⚠ Not saved: " + friendlyError(e));
    throw e;
  }
}

async function flushSave() {
  clearTimeout(saveTimer);
  const unitId = $("#content").dataset.unit;
  if (unitId && S.sub[unitId]?.dirty) await saveDraft(unitId).catch(() => {});
}
document.addEventListener("visibilitychange", () => { if (document.hidden) flushSave(); });
window.addEventListener("pagehide", () => flushSave());

async function submitUnit(unitId) {
  const c = S.content[unitId], sub = S.sub[unitId];
  const unit = S.units.find((u) => u.id === unitId);
  const p = doneProgress(unit, sub);
  if (p.left.length) { alert(`Please finish the unit first: ${p.left.length} ${p.left.length === 1 ? "exercise is" : "exercises are"} not marked as Done (${p.left.map((x) => x.num).join(", ")}).`); return; }
  const total = exercisesOf(c).reduce((n, ex) => n + (ex.items || []).length, 0);
  const filled = exercisesOf(c).reduce((n, ex) => n + (ex.items || []).filter((it) => String(sub.answers?.[ex.id]?.[it.id] ?? "").trim()).length, 0);
  if (!confirm(`Submit your work? You have answered ${filled} of ${total} items.\nYou will not be able to change your answers after submitting.`)) return;
  clearTimeout(saveTimer);
  sub.dirty = true;
  try {
    await saveDraft(unitId, "submitted");
    syncUnitSubscriptions();
    renderMain();
  } catch (e) { alert(friendlyError(e)); }
}

// exercises of the unit that the student has marked as done (exercises the teacher has already checked count as done)
function doneProgress(unit, sub) {
  const c = S.content[unit.id];
  const nums = exerciseNumbers(c, unitNum(unit));
  const done = doneMap(sub.answers), checked = S.group?.releasedEx?.[unit.id] || [];
  const all = exercisesOf(c).map((ex) => ({ ...ex, num: nums[ex.id] }));
  const left = all.filter((ex) => !done[ex.id] && !checked.includes(ex.id));
  return { total: all.length, done: all.length - left.length, left };
}

function setSaveState(t) { const el = $("#save-state"); if (el) el.textContent = t; }

// localStorage — страховка на окно между вводом и отправкой
const lsKey = (unitId) => `draft:${S.user?.uid}:${unitId}`;
function writeLocal(unitId, answers) { try { localStorage.setItem(lsKey(unitId), JSON.stringify({ ts: Date.now(), answers })); } catch {} }
function readLocal(unitId) { try { return JSON.parse(localStorage.getItem(lsKey(unitId))); } catch { return null; } }
function clearLocal(unitId) { try { localStorage.removeItem(lsKey(unitId)); } catch {} }

// ------------------------------------------------------------------ the book cannot be copied or pasted into
function protectBook() {
  document.body.classList.add("protect");
  const content = document.querySelector("#content");
  const isField = (el) => el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");
  let lastNote = 0;
  const note = (t) => {
    if (Date.now() - lastNote < 1500) return;
    lastNote = Date.now();
    const el = document.createElement("div");
    el.className = "toast"; el.textContent = t;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2500);
  };
  ["copy", "cut"].forEach((ev) => content.addEventListener(ev, (e) => { e.preventDefault(); note("Copying is turned off in this course book."); }));
  content.addEventListener("contextmenu", (e) => { if (!isField(e.target)) e.preventDefault(); });
  content.addEventListener("dragstart", (e) => e.preventDefault());
  content.addEventListener("paste", (e) => { e.preventDefault(); note("Pasting is turned off. Please type your answer."); });
  content.addEventListener("drop", (e) => { e.preventDefault(); note("Pasting is turned off. Please type your answer."); });
  content.addEventListener("beforeinput", (e) => {
    if (["insertFromPaste", "insertFromDrop", "insertFromYank", "insertFromPasteAsQuotation"].includes(e.inputType)) {
      e.preventDefault(); note("Pasting is turned off. Please type your answer.");
    }
  });
  document.addEventListener("keydown", (e) => {
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && (k === "p" || k === "s")) { e.preventDefault(); note("Printing and saving are turned off in this course book."); }
  });
}

// ------------------------------------------------------------------ timed tests
function visibleTests() {
  return Object.entries(S.group?.tests || {})
    .filter(([key, t]) => t && (t.open || t.released || S.att[key]))
    .sort((a, b) => (a[1].title || "").localeCompare(b[1].title || ""));
}
const attRef = (key) => doc(db, "testAttempts", `${key}__${S.user.uid}`);

function ensureAttempt(key) {
  if (S.attUnsub[key]) return;
  S.attUnsub[key] = onSnapshot(attRef(key), (snap) => {
    const a = snap.exists() ? snap.data({ serverTimestamps: "estimate" }) : null;
    S.att[key] = a;
    if (a && S.tdraft[key] === undefined) S.tdraft[key] = structuredClone(a.answers || {});
    if (a?.proctor) S.tproc[key] = procMerge(S.tproc[key], a.proctor);
    if (a && S.tcontent[key] === undefined && !snap.metadata.hasPendingWrites) loadTestContent(key);
    renderNav(); renderMain();
  }, () => { S.att[key] = null; renderMain(); });
}
async function loadTestContent(key) {
  S.tcontent[key] = "loading";
  try {
    const snap = await getDoc(doc(db, "testContent", key));
    S.tcontent[key] = snap.exists() ? snap.data() : null;
  } catch { S.tcontent[key] = null; }
  renderMain();
}
function ensureTestResult(key) {
  if (S.tresUnsub[key]) return;
  S.tresUnsub[key] = onSnapshot(doc(db, "testResults", `${key}__${S.user.uid}`),
    (snap) => { S.tres[key] = snap.exists() ? snap.data() : null; renderMain(); },
    () => { S.tres[key] = null; });
}

const deadlineOf = (key) => {
  const a = S.att[key], t = S.group?.tests?.[key];
  const start = a?.startedAt?.toMillis?.();
  return start && t ? start + t.minutes * 60000 : null;
};
const fmtLeft = (ms) => { const sec = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`; };

function renderTest(key) {
  const content = $("#content");
  const t = S.group?.tests?.[key];
  content.dataset.unit = "";
  setCrumb(`<b>Test</b> &middot; ${esc(t?.title || "")}`);
  $("#unit-bar").innerHTML = "";
  if (!t) { content.dataset.view = ""; content.dataset.test = ""; content.innerHTML = `<div class="locked-msg">This test is not available.</div>`; return; }
  ensureAttempt(key);
  if (t.released) ensureTestResult(key);
  const a = S.att[key];
  const head = `<header class="page-h"><div class="pe">Test</div><h2>${esc(t.title)}</h2><p class="pl">Time limit: ${t.minutes} minutes</p></header>`;
  document.title = `Test · ${t.title}`;
  if (a === undefined) { content.dataset.view = ""; content.innerHTML = head + `<p class="muted">Loading…</p>`; return; }
  if (a === null) {
    content.dataset.view = ""; content.dataset.test = "";
    content.innerHTML = head + (t.open
      ? `<div class="box"><p><b>You have ${t.minutes} minutes for this test.</b> The timer starts when you click <b>Start the test</b> and cannot be paused.</p>
         <p>Your answers are saved automatically. When the time is up, the test closes and your answers are submitted as they are.</p>
         ${t.proctor ? procRulesHTML(key) : ""}
         <button class="btn primary" id="start-test">Start the test</button></div>`
      : `<div class="locked-msg">This test is closed.</div>`);
    $("#start-test")?.addEventListener("click", () => startTest(key));
    return;
  }
  const c = S.tcontent[key];
  if (c === undefined || c === "loading") { content.dataset.view = ""; content.innerHTML = head + `<p class="muted">Loading the test…</p>`; return; }
  if (c === null) { content.dataset.view = ""; content.innerHTML = head + `<div class="locked-msg">The test cannot be shown. It may have been closed by your teacher.</div>`; return; }
  const deadline = deadlineOf(key);
  const timeUp = deadline && Date.now() >= deadline;
  const readOnly = a.status === "submitted" || timeUp || !t.open;
  const res = t.released ? S.tres[key] : undefined;
  const viewKey = `test/${key}/${readOnly}/${!!res}`;
  const active = document.activeElement;
  // the test is already on the screen: the answers are in the fields, so it is not drawn again
  // (drawing it again would stop the recording player and make the page jump on phones)
  if (content.dataset.view === viewKey && content.dataset.test === key) { renderTestBar(key, readOnly, res); return; }
  content.dataset.view = viewKey;
  content.dataset.test = key;
  if (readOnly && a.status !== "submitted" && !timeUp) {}  // closed by the teacher
  content.innerHTML = head + (c.rubric ? `<div class="rubric">${c.rubric}</div>` : "")
    + renderBlocks(c.exercises || [], (ex) => ({
      answers: (S.tdraft[key] || a.answers || {})[ex.id] || {},
      readOnly,
      auto: res ? res.items?.[ex.id] || {} : undefined,
    }))
    + (readOnly ? "" : `<div class="row" style="margin-top:24px"><button class="btn primary" id="submit-test">Submit the test</button></div>`);
  $("#submit-test")?.addEventListener("click", () => submitTest(key, true));
  renderTestBar(key, readOnly, res);
  if (!readOnly && t.proctor) procStart(key); else procStop(a.status === "submitted" || timeUp);
  if (!readOnly && timeUp === false) startTicker(key);
  if (timeUp && a.status !== "submitted") submitTest(key, false);
}

function renderTestBar(key, readOnly, res) {
  const t = S.group.tests[key], a = S.att[key];
  let html;
  if (t.released) html = res ? `<div class="ub ub-res"><b>Your result: ${res.score} / ${res.max}</b><span>${esc(t.title)}</span></div>`
                             : `<div class="ub">Results are available, but you did not answer this test.</div>`;
  else if (readOnly) html = `<div class="ub ub-sub">✓ Your answers have been submitted. Your teacher will show the results.</div>`;
  else html = `<div class="ub" style="position:sticky;top:64px;z-index:5"><span id="save-state" class="muted">Your answers are saved automatically</span>${t.proctor ? `<span class="muted" title="Leaving full screen or the page and screenshots are recorded">🛡 Proctored</span>` : ""}
      <b id="test-timer" style="font-family:var(--mono);font-size:18px">${fmtLeft(deadlineOf(key) - Date.now())}</b></div>`;
  $("#unit-bar").innerHTML = html;
}

let ticker = null, tickerKey = null;
function startTicker(key) {
  if (ticker && tickerKey === key) return;
  clearInterval(ticker); tickerKey = key;
  ticker = setInterval(() => {
    if (route().section !== key) { clearInterval(ticker); ticker = null; return; }
    const left = deadlineOf(key) - Date.now();
    const el = $("#test-timer");
    if (el) { el.textContent = fmtLeft(left); el.style.color = left < 60000 ? "var(--bad)" : ""; }
    if (left <= 0) { clearInterval(ticker); ticker = null; submitTest(key, false); }
  }, 1000);
}

async function startTest(key) {
  const proctor = !!S.group?.tests?.[key]?.proctor;
  if (proctor) { await enterFs(); PROC.pageStarted.add(key); S.tproc[key] = procNew(); procLog(key, "start"); procLog(key, fsAvail() ? (fsEl() ? "fs-on" : "fs-exit") : "fs-none"); }
  const base = { uid: S.user.uid, groupId: S.profile.groupId, testKey: key,
    startedAt: serverTimestamp(), updatedAt: serverTimestamp(), answers: {}, status: "in_progress" };
  try {
    await setDoc(attRef(key), proctor ? { ...base, proctor: S.tproc[key] } : base);
  } catch (e) {
    // The database rules may be older than this code and not accept the proctoring log ("proctor").
    // The test must still start: try again without it; the teacher sees a warning in Tests.
    if (proctor && isDenied(e)) {
      PROC.noField = true;
      try { await setDoc(attRef(key), base); return; } catch (e2) { e = e2; }
    }
    alert(friendlyError(e));
  }
}
const isDenied = (e) => /permission/i.test(String(e?.code || e?.message || ""));

let testTimer = null;
function onTestAnswer(el) {
  const key = $("#content").dataset.test;
  const v = readInput(el);
  if (v === null) return;
  const d = (S.tdraft[key] ??= {});
  (d[el.dataset.ex] ??= {})[el.dataset.item] = v;
  setSaveState("Editing…");
  clearTimeout(testTimer);
  testTimer = setTimeout(() => saveTest(key), 800);
}
async function saveTest(key, status) {
  const data = { answers: S.tdraft[key] || {}, updatedAt: serverTimestamp() };
  if (S.tproc[key] && !PROC.noField) data.proctor = S.tproc[key];
  if (status) data.status = status;
  setSaveState("Saving…");
  try { await updateDoc(attRef(key), data); setSaveState("✓ Saved " + fmtTime(new Date())); return true; }
  catch (e) {
    // old database rules without "proctor": save the answers anyway
    if (data.proctor && isDenied(e)) {
      PROC.noField = true; delete data.proctor;
      try { await updateDoc(attRef(key), data); setSaveState("✓ Saved " + fmtTime(new Date())); return true; } catch {}
    }
    setSaveState("⚠ Not saved: the time may be over."); return false;
  }
}
let submitting = false;
async function submitTest(key, ask) {
  if (submitting || S.att[key]?.status === "submitted") return;
  if (ask && !confirm("Submit the test now? You will not be able to change your answers.")) return;
  submitting = true;
  clearTimeout(testTimer);
  if (S.tproc[key]) procLog(key, "submit");
  await saveTest(key, "submitted");
  submitting = false;
  procStop(true);
  renderMain();
}

// ------------------------------------------------------------------ proctoring (tests with "proctoring": true)
// While a proctored test is in progress the page asks for full screen and records, with the attempt:
// full-screen exits, leaving the page (another tab / app), focus loss, screenshot keys, copy / paste attempts.
// Browsers cannot see the operating system: a phone camera or some screenshot tools leave no trace.
// The numbers are signals for the teacher, not proof.
const PROC = { key: null, on: false, hiddenAt: 0, blurAt: 0, blurTimer: null, saveTimer: null, lastShot: 0, lastChord: 0, veil: null, warn: null, narrow: null, pageStarted: new Set() };
const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;
const fsAvail = () => !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen)
  && document.fullscreenEnabled !== false;
async function enterFs() {
  const el = document.documentElement;
  const f = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!f || fsEl()) return;
  try { await f.call(el, { navigationUI: "hide" }); } catch {}
}
function exitFs() {
  const f = document.exitFullscreen || document.webkitExitFullscreen;
  if (fsEl() && f) try { f.call(document); } catch {}
}
const isSEB = () => !!window.SafeExamBrowser || /\bSEB\b/i.test(navigator.userAgent);
function shortUA() {
  const u = navigator.userAgent;
  const os = /iPhone/.test(u) ? "iPhone" : /iPad|Macintosh.*Mobile/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1) ? "iPad"
    : /Android/.test(u) ? "Android" : /Windows/.test(u) ? "Windows" : /Mac OS X/.test(u) ? "Mac" : /CrOS/.test(u) ? "ChromeOS" : /Linux/.test(u) ? "Linux" : "?";
  const br = /YaBrowser/.test(u) ? "Yandex" : /Edg\//.test(u) ? "Edge" : /OPR\//.test(u) ? "Opera" : /Firefox\//.test(u) ? "Firefox"
    : /Chrome\//.test(u) ? "Chrome" : /Safari\//.test(u) ? "Safari" : "browser";
  return `${br} · ${os}${isSEB() ? " · Safe Exam Browser" : ""}`;
}
const PROC_N = ["fsExits", "hidden", "hiddenMs", "blurs", "blurMs", "shots", "shotSuspect", "clip", "plays", "leaves", "opens", "splits", "rotations"];
function procNew() {
  const p = { fs: fsAvail(), extended: !!(window.screen && screen.isExtended), seb: isSEB(), ua: shortUA(), uas: [shortUA()],
    touch: navigator.maxTouchPoints > 0, log: [] };
  for (const k of PROC_N) p[k] = 0;
  return p;
}
// the same attempt open in two tabs: keep the larger numbers and the longer log
function procMerge(local, remote) {
  if (!local) return structuredClone(remote);
  for (const k of PROC_N) local[k] = Math.max(Number(local[k] || 0), Number(remote[k] || 0));
  if ((remote.log || []).length > (local.log || []).length) local.log = structuredClone(remote.log);
  local.uas = [...new Set([...(local.uas || []), ...(remote.uas || [])])];
  return local;
}
function procLog(key, e, d) {
  const p = S.tproc[key];
  if (!p) return;
  p.log.push(d ? { t: Date.now(), e, d: Math.round(d) } : { t: Date.now(), e });
  if (p.log.length > 300) p.log.splice(0, p.log.length - 300);
}
function procEvent(e, counter, d, now = false) {
  if (!PROC.on) return;
  const p = S.tproc[PROC.key];
  if (!p) return;
  if (counter) p[counter] = Number(p[counter] || 0) + 1;
  procLog(PROC.key, e, d);
  clearTimeout(PROC.saveTimer);
  const key = PROC.key;
  PROC.saveTimer = setTimeout(() => saveTest(key), now ? 0 : 700);
}
function procRulesHTML(key) {
  const max = maxLeavesOf(key);
  return `<div class="ub" style="display:block;margin:14px 0"><b>🛡 This test is proctored.</b>
    <ul class="proc-rules">
      <li>The test opens in <b>full-screen mode</b>. Stay in it until you submit the test.</li>
      <li>Do not switch to other tabs, windows or apps, and do not take screenshots. The test cannot be copied or printed.</li>
      <li>Your teacher will see how many times you left full screen or the page, for how long, and any screenshot attempts.</li>
      <li>Close messengers and other programs before you start. On a phone, turn on Do Not Disturb.</li>
      <li><b>On a phone or tablet:</b> do not switch to other apps, open notifications or use split screen, and do not reload the page or open the test on another device – all of this is recorded.</li>
      ${max ? `<li><b>If you leave the test more than ${max} ${max === 1 ? "time" : "times"}, it will be submitted automatically.</b></li>` : ""}
    </ul></div>`;
}
const maxLeavesOf = (key) => Number(S.group?.tests?.[key]?.maxLeaves || 0);
// after leaving the test: a warning on return, and automatic submission once the teacher's limit is passed
function procLeft(key) {
  const p = S.tproc[key];
  p.leaves = Number(p.leaves || 0) + 1;
  const max = maxLeavesOf(key);
  if (max && p.leaves > max) {
    procLog(key, "auto-submit");
    procWarn(`You left the test ${p.leaves} times. The limit is ${max}, so your test has been submitted automatically with the answers you had given.`, true);
    submitTest(key, false);
    return;
  }
}
function procWarn(text, final = false) {
  procWarnClose();
  const el = document.createElement("div");
  el.className = "proc-veil proc-warn"; el.style.zIndex = 9100; el.setAttribute("translate", "no");
  el.innerHTML = `<div class="nt-card"><h3>${final ? "The test has been submitted" : "You left the test"}</h3><p>${text}</p>
    <button class="btn primary" type="button">${final ? "OK" : "Continue the test"}</button></div>`;
  document.body.appendChild(el);
  el.querySelector("button").addEventListener("click", () => { procWarnClose(); document.body.classList.remove("proc-blur"); if (PROC.on && fsAvail()) enterFs(); });
  PROC.warn = el;
}
function procWarnClose() { PROC.warn?.remove(); PROC.warn = null; }
function procReturned(key) {
  if (!PROC.on || PROC.key !== key) return;
  const p = S.tproc[key], max = maxLeavesOf(key), n = Number(p.leaves || 0);
  procWarn(`This has been recorded for your teacher: ${n} ${n === 1 ? "time" : "times"} so far. The timer did not stop.`
    + (max ? ` <b>${n >= max ? "If you leave the test once more" : `If you leave the test ${max - n + 1} more times`}, it will be submitted automatically.</b>` : ""));
}
// split screen or a floating window on a phone / tablet: the page becomes much narrower than the screen
function isNarrow() {
  if (!(navigator.maxTouchPoints > 0)) return false;   // computers: a smaller window is covered by the full-screen check
  const sw = screen.width || 0, sh = screen.height || 0;
  if (!sw || !sh) return false;
  const land = window.innerWidth > window.innerHeight;
  const full = land ? Math.max(sw, sh) : Math.min(sw, sh);
  return window.innerWidth < full * 0.8;
}
function procVeil(show) {
  if (show && !PROC.veil) {
    const el = document.createElement("div");
    el.className = "proc-veil"; el.setAttribute("translate", "no");
    el.innerHTML = `<div class="nt-card"><h3>Return to full screen</h3>
      <p>This test must be taken in full-screen mode. Leaving full screen has been recorded for your teacher. The timer is still running.</p>
      <button class="btn primary" type="button" id="proc-fs">Return to the test</button></div>`;
    document.body.appendChild(el);
    el.querySelector("#proc-fs").addEventListener("click", () => enterFs());
    PROC.veil = el;
  } else if (!show && PROC.veil) { PROC.veil.remove(); PROC.veil = null; }
}
function procStart(key) {
  if (PROC.on && PROC.key === key) return;
  PROC.key = key; PROC.on = true;
  const p = (S.tproc[key] ??= procNew());
  if (fsAvail()) procVeil(!fsEl());
  PROC.narrow = isNarrow();
  // the attempt was started earlier and is opened again: a reload, a new tab or another device
  if (!PROC.pageStarted.has(key)) {
    PROC.pageStarted.add(key);
    const ua = shortUA();
    if ((p.log || []).some((x) => x.e === "start")) {
      procEvent("reopen", "opens", 0, true);
      if (!(p.uas || []).includes(ua)) { p.uas = [...(p.uas || []), ua]; procEvent("device", null, 0, true); }
    }
  }
}
function procStop(leaveFs) {
  if (!PROC.on) return;
  PROC.on = false; clearTimeout(PROC.blurTimer);
  procVeil(false); document.body.classList.remove("proc-blur");
  if (leaveFs) exitFs();
}
// while a proctored test runs, the student stays on the test page (no looking things up in the units)
function procHoldRoute() {
  if (!PROC.on) return false;
  const r = route();
  if (r.unit === "test" && r.section === PROC.key) return false;
  procEvent("nav", "hidden");
  history.replaceState(null, "", `#test/${PROC.key}`);
  const el = document.createElement("div");
  el.className = "toast"; el.textContent = "Please finish and submit the test first.";
  document.body.appendChild(el); setTimeout(() => el.remove(), 2500);
  return true;
}

document.addEventListener("fullscreenchange", onFsChange);
document.addEventListener("webkitfullscreenchange", onFsChange);
function onFsChange() {
  if (!PROC.on) return;
  if (fsEl()) { procEvent("fs-on"); procVeil(false); }
  else {
    procEvent("fs-exit", "fsExits", 0, true); procVeil(true);
    const key = PROC.key;
    // leaving full screen by switching apps is counted once, as leaving the page
    setTimeout(() => { if (PROC.on && !document.hidden && !PROC.hiddenAt) procLeft(key); }, 600);
  }
}
document.addEventListener("visibilitychange", () => {
  if (!PROC.on) return;
  const p = S.tproc[PROC.key];
  if (document.hidden) {
    clearTimeout(PROC.blurTimer); PROC.blurAt = 0;   // counted as leaving the page, not as focus loss
    PROC.hiddenAt = Date.now();
    document.body.classList.add("proc-blur");   // the app switcher shows a blurred page
    procEvent("hidden", "hidden", 0, true);
    procLeft(PROC.key);
  } else if (PROC.hiddenAt) {
    const d = Date.now() - PROC.hiddenAt; PROC.hiddenAt = 0;
    p.hiddenMs = Number(p.hiddenMs || 0) + d;
    procEvent("back", null, d);
    procReturned(PROC.key);
  }
});
window.addEventListener("blur", () => {
  if (!PROC.on) return;
  document.body.classList.add("proc-blur");   // a screenshot taken after this shows a blurred page
  clearTimeout(PROC.blurTimer);
  // switching tabs fires blur and then visibilitychange: wait a moment to count it only once
  PROC.blurTimer = setTimeout(() => { if (!document.hidden && !document.hasFocus()) { PROC.blurAt = Date.now(); procEvent("blur", "blurs"); } }, 400);
});
window.addEventListener("focus", () => {
  if (!PROC.warn) document.body.classList.remove("proc-blur");
  clearTimeout(PROC.blurTimer);
  if (!PROC.on || !PROC.blurAt) return;
  const d = Date.now() - PROC.blurAt; PROC.blurAt = 0;
  const p = S.tproc[PROC.key];
  p.blurMs = Number(p.blurMs || 0) + d;
  procEvent("focus", null, d);
});
// Screenshot keys. Windows: Print Screen (the browser usually sees only keyup), Win+Shift+S;
// macOS: Cmd+Shift+3/4/5 – the system often takes these keys before the browser, so holding
// Cmd/Win + Shift together is counted as a possible screenshot.
function onShotKey(e) {
  if (!PROC.on) return;
  const now = Date.now();
  if (e.key === "PrintScreen" || e.code === "PrintScreen") {
    if (now - PROC.lastShot < 800) return;
    PROC.lastShot = now;
    procEvent("shot", "shots", 0, true);
    try { navigator.clipboard?.writeText("Screenshots are not allowed during the test.").catch(() => {}); } catch {}
    return;
  }
  if (e.type !== "keydown") return;
  const chord = e.metaKey && e.shiftKey;
  const shotKey = /^(Digit[3456]|KeyS)$/.test(e.code) || ["Meta", "OS", "Shift"].includes(e.key);
  if (chord && shotKey && now - PROC.lastChord > 2000) { PROC.lastChord = now; procEvent("shot?", "shotSuspect", 0, true); }
}
document.addEventListener("keydown", onShotKey, true);
document.addEventListener("keyup", onShotKey, true);
["copy", "cut", "paste"].forEach((ev) => document.addEventListener(ev, (e) => {
  if (!PROC.on) return;
  e.preventDefault();
  procEvent(ev === "paste" ? "paste" : "copy", "clip");
}, true));
window.addEventListener("beforeprint", () => procEvent("print", "clip"));
document.addEventListener("au-play", () => procEvent("play", "plays"));
window.addEventListener("pagehide", () => { if (PROC.on) saveTest(PROC.key); });
window.addEventListener("resize", () => {
  if (!PROC.on) return;
  const n = isNarrow();
  if (n && PROC.narrow === false) procEvent("split", "splits", 0, true);
  if (!n && PROC.narrow) procEvent("unsplit");
  PROC.narrow = n;
});
(screen.orientation || window).addEventListener(screen.orientation ? "change" : "orientationchange", () => procEvent("rotate", "rotations"));

// ------------------------------------------------------------------ the book cannot be translated by the browser
// The page asks browsers not to translate it (translate="no", meta google notranslate). A hidden probe sentence is left
// translatable on purpose: if any translator (Chrome, Yandex, Edge, Safari) changes it, the book is hidden until the
// student switches the translation off and reloads the page.
function guardTranslation() {
  const probe = document.getElementById("tr-probe");
  if (!probe) return;
  const ORIGINAL = probe.textContent;
  const html = document.documentElement;
  let shown = false;
  const translated = () =>
    probe.textContent !== ORIGINAL || probe.querySelector("font") ||
    /\btranslated-(ltr|rtl)\b/.test(html.className) || (html.lang && !/^en\b/i.test(html.lang));
  const block = () => {
    if (shown || !translated()) return;
    shown = true;
    const app = document.getElementById("app");
    if (app) app.style.visibility = "hidden";
    const el = document.createElement("div");
    el.className = "no-translate";
    el.setAttribute("translate", "no");
    el.innerHTML = `<div class="nt-card"><h3>Translation is turned off</h3>
      <p>This course book must be read in English. Please switch off the translation in your browser (choose <b>Show original</b>),
      then reload the page.</p></div>`;
    document.body.appendChild(el);
  };
  const mo = new MutationObserver(block);
  mo.observe(probe, { childList: true, characterData: true, subtree: true });
  mo.observe(html, { attributes: true, attributeFilter: ["class", "lang"] });
  setInterval(block, 2000);
  block();
}
guardTranslation();
