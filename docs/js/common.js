// Общие функции: отрисовка упражнений, автопроверка, подсчёт баллов.
// Используются и студенческой, и преподавательской страницей.
import { metricsLine } from "./transcribe.js?v=20261223a";

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Нормализация ответа перед сравнением с ключом:
// регистр, апострофы, пробелы, знаки препинания и сокращения (don't = do not) не важны
const CONTR = [[/\bcan't\b|\bcan not\b/g, "cannot"], [/\bwon't\b/g, "will not"], [/\bshan't\b/g, "shall not"],
  [/n't\b/g, " not"], [/'m\b/g, " am"], [/'re\b/g, " are"], [/'ve\b/g, " have"], [/'ll\b/g, " will"]];
// punct = true: commas, colons, semicolons and question/exclamation marks count (punctuation exercises)
export function norm(s, punct = false) {
  let t = String(s ?? "")
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/[“”"«»]/g, " ")
    .replace(punct ? /\s*([,!?;:])\s*/g : /[,!?;:]/g, punct ? "$1 " : " ")
    .replace(/\.+(\s|$)/g, " ");
  for (const [re, to] of CONTR) t = t.replace(re, to);
  return t.replace(/\s+/g, " ").trim();
}

// Варианты ключа: "(that)" — необязательное слово, "he/she" — любое из слов
export function expandKey(k) {
  let out = [String(k ?? "")];
  for (let guard = 0; guard < 8; guard++) {
    const next = [];
    let changed = false;
    for (const v of out) {
      const m = v.match(/\(([^()]+)\)/);
      if (m) { changed = true; next.push(v.replace(m[0], m[1]), v.replace(m[0], "")); }
      else next.push(v);
    }
    out = next;
    if (!changed) break;
  }
  const slash = /([A-Za-z'’-]+(?:\/[A-Za-z'’-]+)+)/;
  for (let guard = 0; guard < 6; guard++) {
    const next = [];
    let changed = false;
    for (const v of out) {
      const m = v.match(slash);
      if (m) { changed = true; for (const w of m[1].split("/")) next.push(v.replace(m[1], w)); }
      else next.push(v);
    }
    out = next;
    if (!changed || out.length > 400) break;
  }
  return out;
}

export const KIND_LABEL = { gap: "Gap fill", match: "Matching", mcq: "Multiple choice", open: "Open answer" };
// auto-checked: has keys (not "open", not marked "graded": false)
export const isAuto = (ex) => ex.kind !== "open" && ex.graded !== false;
// marked by the teacher by hand
export const isManual = (ex) => ex.kind === "open" && ex.graded !== false;
// checked by the teacher separately, exercise by exercise ("check": "teacher")
export const isTeacherChecked = (ex) => isAuto(ex) && ex.check === "teacher";
const NOAUTO = `autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"`;

export const subId = (unitId, uid) => `${unitId}__${uid}`;

export function exercisesOf(content) {
  const out = [];
  for (const s of content?.sections || [])
    for (const b of s.blocks || [])
      if (b.type === "exercise") out.push({ ...b, sectionId: s.id, sectionTitle: s.title });
  return out;
}

export function itemMax(ex, item) {
  return isManual(ex) ? Number(item.max ?? ex.max ?? 5) : 1;
}

export function keyText(key) {
  return Array.isArray(key) ? key.join(" / ") : String(key ?? "");
}

// the answer shown to the student after checking: the first accepted variant
export const firstKey = (key) => expandKey(Array.isArray(key) ? key[0] ?? "" : key ?? "")[0].replace(/\s+/g, " ").trim();

export function isCorrect(given, key, opts = {}) {
  if (given == null || norm(given) === "") return false;
  const P = !!opts.punct;
  const variants = (Array.isArray(key) ? key : [key]).flatMap(expandKey);
  // "'d" can mean "had" or "would": try both, in the answer and in the key
  const expandD = (list) => {
    for (let i = 0; i < 3 && list.some((x) => /'d\b/.test(x)); i++)
      list = list.flatMap((x) => (/'d\b/.test(x) ? [x.replace(/'d\b/, " had"), x.replace(/'d\b/, " would")] : [x])).map((x) => x.replace(/\s+/g, " "));
    return list;
  };
  const gs = expandD([norm(given, P)]);
  const keysN = new Set(expandD(variants.map((v) => norm(v, P))));
  return gs.some((x) => keysN.has(x));
}

// Автопроверка: answers = {exId:{itemId:value}}, keys = {exId:{itemId:answer}}
export function gradeAuto(content, answers, keys) {
  const items = {};
  let score = 0, max = 0;
  for (const ex of exercisesOf(content)) {
    if (!isAuto(ex)) continue;
    items[ex.id] = {};
    for (const it of ex.items || []) {
      const given = answers?.[ex.id]?.[it.id] ?? "";
      const key = keys?.[ex.id]?.[it.id];
      const ok = isCorrect(given, key, { punct: ex.punct });
      items[ex.id][it.id] = { given, ok, correct: firstKey(key) };
      max += 1;
      if (ok) score += 1;
    }
  }
  return { items, score, max };
}

// Check one exercise (used when the teacher checks a single exercise)
export function gradeExercise(ex, answers, keys) {
  const items = {};
  let score = 0;
  for (const it of ex.items || []) {
    const given = answers?.[it.id] ?? "";
    const key = keys?.[it.id];
    const ok = isCorrect(given, key, { punct: ex.punct });
    items[it.id] = { given, ok, correct: firstKey(key) };
    if (ok) score += 1;
  }
  return { items, score, max: (ex.items || []).length };
}

// Итоговый документ results/{unitId__uid}
// factors = {exId: 0.25}: the student was absent from the lesson where this in-class exercise was done,
// so the exercise brings only 25% of its points.
export const r2 = (x) => Math.round(x * 100) / 100;
export function buildResult({ sub, content, keys, manual = {}, showCorrect = true, factors = {} }) {
  const auto = gradeAuto(content, sub.answers, keys);
  if (!showCorrect)
    for (const ex of Object.values(auto.items)) for (const r of Object.values(ex)) delete r.correct;
  let aScore = 0;
  for (const [exId, items] of Object.entries(auto.items))
    aScore += Object.values(items).filter((r) => r.ok).length * (factors[exId] ?? 1);
  let mScore = 0, mMax = 0, pending = 0;
  for (const ex of exercisesOf(content)) {
    if (!isManual(ex)) continue;
    for (const it of (ex.items || []).filter((x) => !x.plain)) {   // "plain": an extra line (a partner's name) that gets no points
      mMax += itemMax(ex, it);
      const g = manual?.[ex.id]?.[it.id];
      if (g && g.score !== null && g.score !== "" && g.score !== undefined) mScore += Number(g.score) * (factors[ex.id] ?? 1);
      else pending += 1;
    }
  }
  aScore = r2(aScore); mScore = r2(mScore);
  return {
    uid: sub.uid, groupId: sub.groupId, unitId: sub.unitId,
    auto: auto.items, manual,
    autoScore: aScore, autoMax: auto.max,
    manualScore: mScore, manualMax: mMax, manualPending: pending,
    score: r2(aScore + mScore), max: auto.max + mMax,
    factors: Object.fromEntries(Object.entries(factors).filter(([, f]) => f !== 1)),
    showCorrect,
  };
}

// ------------------------------------------------------------------ exercises marked "Done" by the student
// Stored inside the answers map under a key that is never an exercise id: answers._done = {exId: "1"}.
// (This needs no change to the database rules: answers is already a free map.)
export const DONE = "_done";
export const doneMap = (answers) => (answers && typeof answers[DONE] === "object" && answers[DONE]) || {};

// translation exercises are left out of the live statistics
export const isTranslation = (ex) => ex.stats === false || /translat/i.test(`${ex.title || ""} ${ex.rubric || ""}`.replace(/<[^>]*>/g, ""));

// numbers of the exercises as the book shows them: {exId: "1.4.2"}
export function exerciseNumbers(content, unitN) {
  const out = {};
  (content?.sections || []).forEach((s, i) => {
    let n = 0;
    for (const b of s.blocks || []) {
      if (b.type === "exercise") { n += 1; out[b.id] = `${unitN}.${i + 1}.${n}`; }
      else if (b.type === "flashcards" && b.numbered) n += 1;
    }
  });
  return out;
}

// In-Class / HA labels and the teacher's "done" ticks: groups/{gid}.plan[unitId][exId] = {as, done, date}
export const PLAN_LABEL = { class: "In-Class", home: "HA" };
export function planTag(p) {
  if (!p?.as) return "";
  return `<span class="ex-plan ${p.as === "home" ? "home" : "class"}${p.done ? " done" : ""}" title="${p.as === "home" ? "Home assignment" : "Done in class"}${p.done && p.date ? " · " + esc(fmtDate(p.date)) : ""}">${p.done ? "✓ " : ""}${PLAN_LABEL[p.as] || ""}</span>`;
}
export const fmtDate = (iso) => { const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? `${m[3]}.${m[2]}.${m[1]}` : String(iso || ""); };
export const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

// the answer as a person reads it: for matching, the letter with the text of the option
export function answerLabel(ex, v) { return showAns(ex, v); }

// ---------------------------------------------------------------------
//  Отрисовка
//  opts: {
//    answers: {itemId: value}   — ответы студента на это упражнение
//    readOnly: bool
//    key:     {itemId: answer}  — показать ключ (преподаватель)
//    auto:    {itemId: {given, ok, correct}} — результат автопроверки
//    manual:  {itemId: {score, comment}}     — ручная оценка
//    grading: bool              — поля для выставления оценки (преподаватель)
//  }
// ---------------------------------------------------------------------
export function renderBlocks(blocks, exOpts, numPrefix = "") {
  let n = 0;
  return (blocks || []).map((b) => {
    if (b.type === "html") return `<div class="block-html">${b.html}</div>`;
    if (b.type === "teacher-note") return `<div class="tnote"><div class="tn-h"><span class="tn-ic">T</span>Teaching notes</div><div class="tn-b">${b.html}</div></div>`;
    if (b.type === "flashcards") { if (b.numbered) n += 1; return renderFlashcards(b, b.numbered ? (numPrefix ? `${numPrefix}.${n}` : String(n)) : ""); }
    if (b.type === "image") return renderImages([b], b.layout);
    if (b.type === "images") return renderImages(b.items || [], b.layout || "grid");
    if (b.type === "audio") return renderAudio(b);
    if (b.type === "video") return renderVideo(b);
    if (b.type === "speaking") return `<div class="block-spk">${speakingHTML(b, "blk-" + (b.id || hashStr(JSON.stringify(b))))}</div>`;
    if (b.type === "exercise") { n += 1; return renderExercise(b, { num: numPrefix ? `${numPrefix}.${n}` : String(n), ...exOpts(b) }); }
    return "";
  }).join("\n");
}

export function renderExercise(ex, o = {}) {
  const a = o.answers || {};
  const dis = o.readOnly ? "disabled" : "";
  let scoreLine = "";
  if (o.auto && isAuto(ex)) {
    const vals = Object.values(o.auto);
    const ok = vals.filter((v) => v.ok).length;
    scoreLine = o.factor && o.factor !== 1
      ? `<span class="ex-score low" title="You were absent from the lesson where this exercise was done in class: it brings ${Math.round(o.factor * 100)}% of the points.">${ok} / ${vals.length} · ${Math.round(o.factor * 100)}% = ${r2(ok * o.factor)}</span>`
      : `<span class="ex-score">${ok} / ${vals.length}</span>`;
  } else if (o.factor && o.factor !== 1) {
    scoreLine = `<span class="ex-score low" title="You were absent from the lesson where this exercise was done in class.">${Math.round(o.factor * 100)}% of the points</span>`;
  }
  const stat = (id) => (o.itemStat ? o.itemStat(id) : "");
  const options = ex.kind === "match" && ex.showOptionList !== false
    ? `<div class="opt-list">${(ex.options || []).map((op) => `<b>${esc(op.id)}</b>&nbsp;${op.text}`).join(" &nbsp;&middot;&nbsp; ")}</div>` : "";

  const inlineCtl = {};
  const items = (ex.items || []).map((it) => {
    const val = a[it.id] ?? "";
    const r = o.auto?.[it.id];
    const mark = r ? (r.ok ? "ok" : "bad") : "";
    const attrs = `data-ex="${esc(ex.id)}" data-item="${esc(it.id)}" ${dis}`;
    const corr = r && !r.ok && r.correct ? `<span class="corr">Correct: ${esc(showAns(ex, r.correct))}</span>` : "";
    const keyHint = o.key && o.key[it.id] !== undefined ? `<span class="keyhint">✓ ${esc(showAns(ex, keyText(o.key[it.id])))}</span>` : "";
    let body = "";
    const play = it.audio ? itemPlayButton(it.audio, ex.once) : "";

    if (ex.kind === "gap") {
      const size = it.size || ex.size || 14;
      // "choices": the word is chosen from a dropdown list instead of being typed
      const input = it.choices
        ? `<select class="gap ${mark}" ${attrs}><option value="">choose…</option>${it.choices.map((c) => `<option value="${esc(c)}" ${val === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>`
        : `<input class="gap ${ex.box ? "box" : ""} ${mark}" ${attrs} value="${esc(val)}" size="${size}" ${ex.box ? `style="width:${size + 1}ch"` : ""} ${NOAUTO}>`;
      if (ex.inline) { inlineCtl[it.id] = `${ex.inlineNums === false ? "" : `<span class="gn">${esc(it.id)}</span>`}${input}${corr}${keyHint}${stat(it.id)}`; return ""; }
      body = (it.text || "").includes("___") ? it.text.replace("___", input) : `<span class="li-t">${it.text || ""}</span>${input}`;
      body += corr + keyHint + stat(it.id);
    } else if (ex.kind === "match") {
      const opts = (ex.options || []).map((op) =>
        `<option value="${esc(op.id)}" ${val === op.id ? "selected" : ""}>${ex.plain ? "" : esc(op.id) + ". "}${esc(stripTags(op.text))}</option>`).join("");
      body = `<span class="m-word">${it.text}</span> <select class="gap ${mark}" ${attrs}><option value="">choose…</option>${opts}</select>${corr}${keyHint}${stat(it.id)}`;
    } else if (ex.kind === "mcq") {
      const name = `${ex.id}__${it.id}`;
      const letters = "ABCDEFGH";
      const opts = (it.options || []).map((t, i) => {
        const L = letters[i];
        const cls = r && val === L ? (r.ok ? "ok" : "bad") : (o.key && o.key[it.id] === L ? "right" : "");
        return `<label class="${cls}"><input type="radio" name="${esc(name)}" value="${L}" ${val === L ? "checked" : ""} ${attrs}><span class="l">${L}</span><span>${t}</span></label>`;
      }).join("");
      body = `${it.text}${stat(it.id)}<div class="mcq ${ex.columns === 2 ? "cols2" : ""}">${opts}</div>${corr}`;
    } else if (ex.kind === "open") {
      const m = o.manual?.[it.id];
      const max = itemMax(ex, it);
      let grade = "";
      if (o.grading && !it.plain) {
        grade = `<div class="grade-box">
          <label>Score <input type="number" min="0" max="${max}" step="0.5" class="g-score" data-ex="${esc(ex.id)}" data-item="${esc(it.id)}" value="${esc(m?.score ?? "")}"> / ${max}</label>
          <textarea class="g-comment" rows="2" placeholder="Comment for the student" data-ex="${esc(ex.id)}" data-item="${esc(it.id)}">${esc(m?.comment ?? "")}</textarea>
        </div>`;
      } else if (m && (m.score !== undefined || m.comment)) {
        grade = `<div class="feedback"><b>${m.score ?? "—"} / ${max}</b>${m.comment ? ` · ${esc(m.comment)}` : ""}</div>`;
      } else if (o.auto !== undefined && o.showPending) {
        grade = `<div class="feedback muted">Waiting for the teacher's assessment</div>`;
      }
      const minW = it.minWords || ex.minWords;
      const wc = minW ? `<div class="wc"><span class="wc-n" data-wc="${esc(ex.id)}:${esc(it.id)}">${countWords(val)}</span> words <span class="muted">· at least ${minW}</span></div>` : "";
      const model = o.key && o.key[it.id] ? `<div class="keyhint model"><b>Model answer:</b> ${esc(keyText(o.key[it.id]))}</div>` : "";
      // "transcript": the text is written by the speech recogniser (speaking block with "transcribe"), not typed
      const tr = ex.transcript && it === ex.items[0];
      let spLine = "";
      if (tr) { try { spLine = o.speech ? metricsLine(JSON.parse(o.speech)) : ""; } catch {} }
      const extra = tr ? `<input type="hidden" data-ex="_speech" data-item="${esc(ex.id)}" value="${esc(o.speech || "")}" ${dis}><div class="sp-line" data-sp-line="${esc(ex.id)}">${esc(spLine)}</div>` : "";
      const ph = o.readOnly ? "" : tr ? "Record your answer above and click Transcribe: the text will appear here." : "Type your answer here…";
      // the partner in a pair discussion: chosen from the students of the group (the value is the student's id)
      if (ex.pair && it.plain && Array.isArray(o.roster)) {
        const known = o.roster.some((p) => p.uid === val);
        const optsP = o.roster.map((p) => `<option value="${esc(p.uid)}" ${p.uid === val ? "selected" : ""}>${esc(p.name)}</option>`).join("");
        body = `${it.text}<select class="gap partner-sel" ${attrs}><option value="">choose your partner…</option>${optsP}`
          + `${val && !known ? `<option value="${esc(val)}" selected>${esc(val)}</option>` : ""}</select>${o.itemExtra ? o.itemExtra(it.id) : ""}`;
        return `<li>${body}</li>`;
      }
      body = `${it.text}${model}<textarea class="open-answer ${tr ? "transcript" : ""}" rows="${it.rows || 5}" ${attrs} ${tr ? "readonly" : ""} ${NOAUTO} placeholder="${ph}">${esc(val)}</textarea>${extra}${wc}${o.itemExtra ? o.itemExtra(it.id) : ""}${grade}`;
    }
    return `<li${play ? ' class="has-play"' : ""}>${play}${play ? `<div class="li-body">${body}</div>` : body}</li>`;
  }).join("\n");

  const count = (ex.items || []).length;
  let body = `<ol class="items ${ex.layout === "two" ? "two" : ""} ${ex.wide ? "wide" : ""} ${ex.quotes ? "quotes" : ""}">${items}</ol>`;
  // "inline": a whole text (html) with {{itemId}} where each gap goes
  if (ex.inline) body = `<div class="inline-text">${ex.inline.replace(/\{\{([\w-]+)\}\}/g, (m, id) => inlineCtl[id] ?? m)}</div>`;
  if (ex.kind === "match" && ex.display === "letters") {
    // as in the printed workbook: type the letter next to each phrase, meanings listed on the right
    const left = (ex.items || []).map((it) => {
      const val = a[it.id] ?? "";
      const r = o.auto?.[it.id];
      const mark = r ? (r.ok ? "ok" : "bad") : "";
      const corr = r && !r.ok && r.correct ? `<span class="corr">Correct: ${esc(r.correct)}</span>` : "";
      const keyHint = o.key && o.key[it.id] !== undefined ? `<span class="keyhint">✓ ${esc(keyText(o.key[it.id]))}</span>` : "";
      return `<li><span class="m-word">${it.text}</span> <input class="gap ${mark}" style="width:5ch" maxlength="2" data-ex="${esc(ex.id)}" data-item="${esc(it.id)}" ${dis} value="${esc(val)}" ${NOAUTO}>${corr}${keyHint}${stat(it.id)}</li>`;
    }).join("");
    const right = (ex.options || []).map((op) => `<li>${op.text}</li>`).join("");
    body = `<div class="match"><ol class="m-left">${left}</ol><ol class="m-right" type="a">${right}</ol></div>`;
  }
  const tag = o.tag ? `<span class="ex-tag">${o.tag}</span>` : "";
  return `${o.before || ""}<section class="ex ${o.cls || ""}" id="ex-${esc(ex.id)}">
  <div class="ex-h">${o.num ? `<span class="ex-n">${esc(o.num)}</span>` : ""}<span class="ex-t">${esc(ex.title || "")}</span>${o.headExtra || ""}${tag}${scoreLine}</div>
  ${ex.rubric ? `<p class="ex-i">${ex.rubric}</p>` : ""}
  ${ex.display === "letters" ? "" : options}
  ${body}
  ${o.after || ""}
</section>`;
}

// Для matching показываем не только букву, но и текст варианта
function showAns(ex, v) {
  if (ex.kind !== "match") return v;
  const op = (ex.options || []).find((o) => o.id === v);
  return op ? (ex.plain ? stripTags(op.text) : `${v}. ${stripTags(op.text)}`) : v;
}

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”",
  ndash: "–", mdash: "—", hellip: "…", middot: "·", pound: "£", euro: "€", times: "×" };
// plain text for <option> labels and answers: no tags, entities decoded (esc() is applied afterwards)
function stripTags(s) {
  return String(s ?? "").replace(/<[^>]*>/g, "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&([a-z]+);/g, (m, n) => ENT[n] ?? m);
}

// Значение поля ответа из DOM-элемента
export function readInput(el) {
  if (el.type === "radio") return el.checked ? el.value : null;
  return el.value;
}

export function fmtTime(ts) {
  const d = ts?.toDate ? ts.toDate() : ts instanceof Date ? ts : null;
  if (!d) return "";
  return d.toLocaleString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function friendlyError(e) {
  const c = e?.code || "";
  const map = {
    "auth/invalid-credential": "Incorrect email or password.",
    "auth/wrong-password": "Incorrect email or password.",
    "auth/user-not-found": "No account with this email.",
    "auth/email-already-in-use": "This email is already registered.",
    "auth/weak-password": "The password is too short (at least 6 characters).",
    "auth/invalid-email": "Please enter a valid email address.",
    "auth/too-many-requests": "Too many attempts. Please try again later.",
    "permission-denied": "You do not have permission to do this.",
    "unavailable": "No connection. Your changes will be saved when the connection is back.",
  };
  return map[c] || e?.message || String(e);
}

// Форма входа / регистрации / восстановления пароля (общая разметка)
export function authFormHTML({ title, eyebrow = "", allowRegister }) {
  return `
  <div class="auth-card">
    ${eyebrow ? `<div class="crs">${esc(eyebrow)}</div>` : ""}
    <h1>${esc(title)}</h1>
    <div class="auth-tabs">
      <button data-mode="login" class="on">Sign in</button>
      ${allowRegister ? `<button data-mode="register">Create account</button>` : ""}
      <button data-mode="reset">Forgot password?</button>
    </div>
    <form id="auth-form" novalidate>
      <label class="f-register">Full name<input name="name" autocomplete="name"></label>
      <label>Email<input name="email" type="email" autocomplete="email" required></label>
      <label class="f-pass">Password<input name="password" type="password" autocomplete="current-password" minlength="6"></label>
      <label class="f-register">Group code (from your teacher)<input name="group" autocomplete="off"></label>
      <button type="submit" class="btn primary" id="auth-submit">Sign in</button>
      <p class="auth-msg" id="auth-msg"></p>
    </form>
  </div>`;
}

export function wireAuthForm(root, handlers) {
  let mode = "login";
  const form = root.querySelector("#auth-form");
  const msg = root.querySelector("#auth-msg");
  const setMode = (m) => {
    mode = m;
    root.querySelectorAll(".auth-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.mode === m));
    root.querySelectorAll(".f-register").forEach((el) => (el.hidden = m !== "register"));
    root.querySelector(".f-pass").hidden = m === "reset";
    root.querySelector("#auth-submit").textContent = { login: "Sign in", register: "Create account", reset: "Send reset link" }[m];
    msg.textContent = "";
    msg.className = "auth-msg";
  };
  root.querySelectorAll(".auth-tabs button").forEach((b) => b.addEventListener("click", (e) => { e.preventDefault(); setMode(b.dataset.mode); }));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form).entries());
    msg.className = "auth-msg";
    msg.textContent = "…";
    try {
      const text = await handlers[mode](f);
      msg.textContent = text || "";
      msg.className = "auth-msg good";
    } catch (err) {
      msg.textContent = friendlyError(err);
      msg.className = "auth-msg bad";
    }
  });
  setMode("login");
}

// ---------------------------------------------------------------------
//  Flashcards: word on the front; translation and an example on the back
// ---------------------------------------------------------------------
export function renderFlashcards(b, num = "") {
  const cards = b.cards || [];
  const data = esc(JSON.stringify(cards));
  const style = b.style === "discussion" ? "discussion" : "words";
  return `<section class="fc ${style === "discussion" ? "fc-disc" : ""}" data-cards="${data}" data-i="0" data-style="${style}">
    <div class="fc-h">${num ? `<span class="ex-n">${esc(num)}</span>` : `<span class="ic"></span>`}<span class="ex-t">${esc(b.title || "Flashcards")}</span></div>
    ${b.rubric ? `<p class="ex-i">${b.rubric}</p>` : ""}
    <div class="fc-stage">${fcCard(cards[0], 0, cards.length, style)}</div>
    <div class="fc-nav">
      <button class="btn small" type="button" data-fc="prev">Previous</button>
      <span class="fc-count">1 / ${cards.length}</span>
      <button class="btn small" type="button" data-fc="next">Next</button>
      <button class="btn small" type="button" data-fc="shuffle" title="Mix the cards">Shuffle</button>
    </div>
    <div class="fc-dots">${cards.map((_, i) => `<i class="${i === 0 ? "on" : ""}"></i>`).join("")}</div>
  </section>`;
}
function fcCard(c, i, n, style) {
  if (!c) return "";
  // discussion cards: one side only, the question to talk about
  if (style === "discussion") return `<div class="fc-card fc-one" tabindex="0">
    <span class="fc-face fc-front"><span class="lbl">Card ${i + 1}</span><span class="q">${esc(c.front)}</span></span></div>`;
  return `<button type="button" class="fc-card" data-fc="flip" aria-label="Turn the card over">
    <span class="fc-inner">
      <span class="fc-face fc-front"><span class="w">${esc(c.front)}</span>${c.ipa ? `<span class="ipa">${esc(c.ipa)}</span>` : ""}<span class="hint">Click to see the translation</span></span>
      <span class="fc-face fc-back"><span class="w2">${esc(c.front)}</span>${c.ipa ? `<span class="ipa">${esc(c.ipa)}</span>` : ""}<span class="tr">${esc(c.back)}</span>${c.example ? `<span class="eg">${esc(c.example)}</span>` : ""}</span>
    </span></button>`;
}
let fcWired = false;
export function wireFlashcards(root = document) {
  if (fcWired) return;
  fcWired = true;
  const go = (fc, delta, shuffle) => {
    let cards = JSON.parse(fc.dataset.cards);
    let i = Number(fc.dataset.i);
    if (shuffle) {
      for (let k = cards.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [cards[k], cards[j]] = [cards[j], cards[k]]; }
      fc.dataset.cards = JSON.stringify(cards);
      i = 0;
    } else i = (i + delta + cards.length) % cards.length;
    fc.dataset.i = i;
    fc.querySelector(".fc-stage").innerHTML = fcCard(cards[i], i, cards.length, fc.dataset.style);
    fc.querySelector(".fc-count").textContent = `${i + 1} / ${cards.length}`;
    fc.querySelectorAll(".fc-dots i").forEach((d, k) => d.classList.toggle("on", k === i));
  };
  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-fc]");
    if (!b) return;
    const fc = b.closest(".fc");
    const act = b.dataset.fc;
    if (act === "flip") b.classList.toggle("flip");
    if (act === "next") go(fc, 1);
    if (act === "prev") go(fc, -1);
    if (act === "shuffle") go(fc, 0, true);
  });
  root.addEventListener("keydown", (e) => {
    const fc = e.target.closest?.(".fc");
    if (!fc) return;
    if (e.key === "ArrowRight") { e.preventDefault(); go(fc, 1); fc.querySelector(".fc-card")?.focus(); }
    if (e.key === "ArrowLeft") { e.preventDefault(); go(fc, -1); fc.querySelector(".fc-card")?.focus(); }
  });
}

// ---------------------------------------------------------------------
//  Pictures and audio. Files live on GitHub Pages in docs/media/…,
//  the unit only stores the path, e.g. "media/u1/listening-1.mp3".
// ---------------------------------------------------------------------
const mediaSrc = (src) => esc(String(src || "").replace(/^\/+/, ""));
function renderImages(items, layout) {
  const figs = items.map((it) => `<figure class="pic" data-file="${esc(String(it.src || "").split("/").pop())}">
      <img src="${mediaSrc(it.src)}" alt="${esc(it.alt || it.caption || "")}" loading="lazy" draggable="false" onerror="this.parentNode.classList.add('missing')">
      ${it.caption || it.label ? `<figcaption class="cap">${it.label ? `<b>${esc(it.label)}</b>` : ""}${it.caption ? esc(it.caption) : ""}</figcaption>` : ""}
    </figure>`).join("");
  return `<div class="pics ${items.length > 1 ? (layout === "row" ? "row" : "grid") : "one"}">${figs}</div>`;
}
// speaking timers with a voice recorder: drawn by speaking.js (registered there)
let speakingImpl = () => "";
export function registerSpeaking(fn) { speakingImpl = fn; }
const speakingHTML = (t, key) => speakingImpl(t, key);
export function hashStr(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return (h >>> 0).toString(36); }

// video from Rutube (or another site that allows embedding): b.src = embed address, b.url = page to open if the player does not load
function renderVideo(b) {
  const src = String(b.src || "");
  const ok = /^https:\/\//.test(src);
  return `<div class="video"><div class="vid-t">${esc(b.title || "Watch")}</div>
    ${ok ? `<div class="vid-box"><iframe src="${esc(src)}" title="${esc(b.title || "Video")}" allow="clipboard-write; autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe></div>` : ""}
    ${b.url ? `<div class="vid-n">If the video does not play, <a href="${esc(b.url)}" target="_blank" rel="noopener">open it on ${esc(b.site || "Rutube")}</a>.</div>` : ""}
    ${b.note ? `<div class="vid-n">${esc(b.note)}</div>` : ""}
  </div>`;
}

function renderAudio(b) {
  // "plays": N – a recording for a test: no seeking, no speed change, at most N plays (the teacher has no limit)
  if (Number(b.plays) > 0) {
    const s = mediaSrc(b.src), max = Number(b.plays);
    const left = isTeacherPage() ? max : Math.max(0, max - playCount(s));
    return `<div class="audio au-limited" data-src="${s}" data-max="${max}"><div class="au-ic"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/></svg></div><div class="au-b">
      <div class="au-t">${esc(b.title || "Listen")}</div>
      <div class="au-row"><button type="button" class="btn primary au-play" ${left ? "" : "disabled"}>▶ Play</button>
        <div class="au-bar"><i></i></div><span class="au-time">0:00</span></div>
      <div class="au-n"><b class="au-left">${isTeacherPage() ? "Teacher: no limit" : `Plays left: ${left} of ${max}`}</b>${b.note ? ` · ${esc(b.note)}` : ""}</div>
    </div></div>`;
  }
  return `<div class="audio"><div class="au-ic"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/></svg></div><div class="au-b">
      <div class="au-t">${esc(b.title || "Listen")}</div>
      <audio controls preload="none" controlslist="nodownload noplaybackrate" src="${mediaSrc(b.src)}"></audio>
      ${b.note ? `<div class="au-n">${esc(b.note)}</div>` : ""}
    </div></div>`;
}

export const countWords = (t) => (String(t || "").match(/[A-Za-z]+(?:['’][A-Za-z]+)?/g) || []).length;

// ------------------------------------------------------------------ short recordings inside an exercise
// item.audio = "media/u1/file.mp3"; exercise.once = true: a student can play each recording only once
const isTeacherPage = () => typeof document !== "undefined" && document.body?.classList.contains("teacher");
function playedBefore(src) { try { return localStorage.getItem("played:" + src) === "1"; } catch { return false; } }
function markPlayed(src) { try { localStorage.setItem("played:" + src, "1"); } catch {} }
function itemPlayButton(src, once) {
  const s = mediaSrc(src);
  const used = once && !isTeacherPage() && playedBefore(s);
  return `<button type="button" class="iplay ${used ? "used" : ""}" data-src="${s}" ${once ? 'data-once="1"' : ""} ${used ? "disabled" : ""}
    aria-label="Play the recording" title="${used ? "You have already listened to this recording" : "Play"}"><span class="tri"></span></button>`;
}
// recordings with a play limit (renderAudio with "plays"): the count is kept in this browser
// and reported to the page by the "au-play" event (the test page saves it with the attempt)
function playCount(src) { try { return Number(localStorage.getItem("plays:" + src) || 0); } catch { return 0; } }
const fmtSec = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
if (typeof document !== "undefined") document.addEventListener("click", (e) => {
  const btn = e.target.closest?.(".au-play");
  if (!btn || btn.disabled) return;
  const box = btn.closest(".au-limited");
  const src = box.dataset.src, max = Number(box.dataset.max), teacher = isTeacherPage();
  if (!teacher && playCount(src) >= max) { btn.disabled = true; return; }
  const a = new Audio(src);
  btn.disabled = true; btn.textContent = "Playing…"; box.classList.add("playing");
  const bar = box.querySelector(".au-bar i"), time = box.querySelector(".au-time"), leftEl = box.querySelector(".au-left");
  a.ontimeupdate = () => { if (a.duration) bar.style.width = `${(a.currentTime / a.duration) * 100}%`; time.textContent = fmtSec(a.currentTime); };
  const done = () => {
    const left = teacher ? max : Math.max(0, max - playCount(src));
    btn.textContent = "▶ Play"; btn.disabled = !left; bar.style.width = "0"; box.classList.remove("playing");
    if (!teacher) leftEl.textContent = `Plays left: ${left} of ${max}`;
  };
  a.onended = done;
  a.onerror = () => { done(); time.textContent = "The recording has not been added yet"; };
  a.play().then(() => {
    if (teacher) return;
    const n = playCount(src) + 1;
    try { localStorage.setItem("plays:" + src, String(n)); } catch {}
    leftEl.textContent = `Playing: ${n} of ${max}`;
    document.dispatchEvent(new CustomEvent("au-play", { detail: { src, n } }));
  }).catch(() => done());
});

let curAudio = null, curBtn = null;
if (typeof document !== "undefined") document.addEventListener("click", (e) => {
  const b = e.target.closest?.(".iplay");
  if (!b || b.disabled) return;
  e.preventDefault();
  const once = b.dataset.once === "1" && !isTeacherPage();
  if (curAudio && curBtn === b && !curAudio.paused) { if (!once) { curAudio.pause(); b.classList.remove("on"); } return; }
  if (curAudio) { curAudio.pause(); curBtn?.classList.remove("on"); }
  const src = b.dataset.src;
  curAudio = new Audio(src); curBtn = b;
  b.classList.add("on");
  curAudio.onended = () => { b.classList.remove("on"); if (once) { b.disabled = true; b.classList.add("used"); b.title = "You have already listened to this recording"; } };
  curAudio.onerror = () => { b.classList.remove("on"); b.classList.add("missing"); b.title = "This recording has not been added yet"; };
  curAudio.play().then(() => { if (once) markPlayed(src); }).catch(() => {});
});
