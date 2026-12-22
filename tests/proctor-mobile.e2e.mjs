// Proctoring on a phone (iPhone without the Fullscreen API), on the mock Firebase: warnings on return,
// automatic submission after the teacher's limit, reloads, split screen, statistics.
// Run: python3 -m http.server 5055 -d docs &  node tests/proctor-mobile.e2e.mjs
import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";
import assert from "node:assert/strict";

const BASE = "http://127.0.0.1:5055";
const SHOTS = process.env.SHOTS || "/tmp/shots-proctor-mobile";
mkdirSync(SHOTS, { recursive: true });
let mock = readFileSync(new URL("./mock-fb.js", import.meta.url), "utf8");
// OLD_RULES=1: the database refuses the proctoring log, as Firebase does when its rules are older than the code.
// The test must still start and save the answers; the teacher sees a warning.
const OLD = !!process.env.OLD_RULES;
if (OLD) for (const fn of ["setDoc", "updateDoc"]) mock = mock.replace(`export async function ${fn}(ref, data`,
  `export async function ${fn}(ref, data, ...rest) { if (ref.path.startsWith("testAttempts/") && data && "proctor" in data) { const e = new Error("Missing or insufficient permissions."); e.code = "permission-denied"; throw e; } return _${fn}(ref, data, ...rest); }\nasync function _${fn}(ref, data`);
const courseText = readFileSync(new URL("../content-private/course.json", import.meta.url), "utf8");
const testText = readFileSync(new URL("../content-private/final-test-units-1-3.json", import.meta.url), "utf8");
const finalTest = JSON.parse(testText).tests[0];

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const ctx = await browser.newContext({ viewport: { width: 1360, height: 950 } });
await ctx.route("**/js/fb.js*", (r) => r.fulfill({ contentType: "text/javascript", body: mock }));
const errors = [];
const page = async (url) => {
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(url + ": " + e.message));
  p.on("dialog", (d) => d.accept());
  await p.goto(BASE + url);
  return p;
};
const shot = (p, n, fullPage = false) => p.screenshot({ path: `${SHOTS}/${n}.png`, fullPage });
const step = (t) => console.log("•", t);
const db = (p) => p.evaluate(() => JSON.parse(localStorage.getItem("mock:db")));

// ---- teacher, course, group
const t = await page("/teacher.html");
await t.evaluate(() => {
  localStorage.setItem("mock:auth", JSON.stringify({ "teacher@uni.ru": { uid: "T1", password: "secret1" } }));
  localStorage.setItem("mock:db", JSON.stringify({ "teachers/T1": { name: "Teacher" } }));
});
await t.reload();
await t.fill("#auth-form [name=email]", "teacher@uni.ru");
await t.fill("#auth-form [name=password]", "secret1");
await t.click("#auth-submit");
await t.waitForSelector("#tool-nav .sb-item");
await t.click('a[href="#tools/content"]');
await t.waitForSelector("#import-text");
await t.evaluate((c) => { document.querySelector("#import-text").value = c; }, courseText);
await t.click("[data-act=import]");
await t.waitForSelector('td:has-text("Modern Technologies")');
await t.click('a[href="#tools/groups"]');
await t.fill("#g-name", "PA 21");
await t.fill("#g-code", "pa-21");
await t.click("[data-act=create-group]");
await t.waitForSelector("code:text('PA-21')");

await t.click('a[href="#tools/tests"]');
await t.waitForSelector("#test-text");
await t.evaluate((c) => { document.querySelector("#test-text").value = c; }, testText);
await t.click("[data-act=test-import]");
await t.waitForSelector("#test-import-status:has-text('Imported')");
await t.waitForSelector('[data-act="test-select"]');
step("teacher sets the limit (2 exits) and opens the test");
await t.click('[data-act="test-select"]');
await t.waitForSelector("#test-max");
await t.waitForTimeout(500);
await t.fill("#test-max", "2");
await t.click('[data-act="test-max"]');
await t.waitForTimeout(300);
await t.click('[data-act="test-open"]');
await t.waitForTimeout(300);
let d = await db(t);
assert.equal(d["groups/PA-21"].tests["u3--final-u1-u3"].maxLeaves, 2, "limit kept when the test is opened");

// ---- student on an "iPhone": no Fullscreen API, touch, narrow screen
const s = await ctx.newPage();
s.on("pageerror", (e) => errors.push("student: " + e.message));
s.on("dialog", (x) => x.accept());
await s.setViewportSize({ width: 390, height: 844 });
await s.addInitScript(() => {
  const ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
  Object.defineProperty(navigator, "userAgent", { get: () => ua });
  Object.defineProperty(navigator, "maxTouchPoints", { get: () => 5 });
  Object.defineProperty(screen, "width", { get: () => 390 });
  Object.defineProperty(screen, "height", { get: () => 844 });
  Element.prototype.requestFullscreen = undefined;
  Element.prototype.webkitRequestFullscreen = undefined;
});
await s.goto(BASE + "/index.html");
await s.click("[data-mode=register]");
await s.fill("[name=name]", "Anna Ivanova");
await s.fill("[name=email]", "anna@uni.ru");
await s.fill("[name=password]", "pass123");
await s.fill("[name=group]", "pa-21");
await s.click("#auth-submit");
await s.waitForSelector("#test-nav a", { timeout: 8000 });
await s.evaluate(() => { location.hash = document.querySelector("#test-nav a").getAttribute("href"); });
await s.waitForSelector("#start-test");
assert.ok(await s.isVisible("text=more than 2 times, it will be submitted automatically"), "the limit is shown before the start");
await shot(s, "01-iphone-rules", true);
await s.click("#start-test");
await s.waitForSelector("#ex-L1");
assert.equal(await s.locator(".proc-veil:not(.proc-warn)").count(), 0, "no full-screen veil on iPhone");
await s.click('[data-ex="L1"][data-item="1"][value="A"]');
if (OLD) {
  step("old database rules: the test runs, answers are saved, the teacher is warned");
  await s.waitForTimeout(1500);
  const dd = await db(s);
  const a0 = Object.entries(dd).find(([k]) => k.startsWith("testAttempts/"))[1];
  assert.equal(a0.status, "in_progress");
  assert.equal(a0.answers.L1["1"], "A", "answers saved without the proctoring log");
  assert.ok(!a0.proctor);
  await t.waitForSelector("text=Proctoring data is not being saved", { timeout: 8000 });
  await shot(t, "00-teacher-old-rules-warning");
  if (errors.length) { console.log("Page errors:", errors); process.exitCode = 1; } else console.log("OK: old rules – the test still works");
  await browser.close();
  process.exit();
}

const away = (ms) => s.evaluate(async (ms) => {
  const setHidden = (v) => { Object.defineProperty(document, "hidden", { configurable: true, get: () => v }); document.dispatchEvent(new Event("visibilitychange")); };
  setHidden(true); await new Promise((r) => setTimeout(r, ms)); setHidden(false);
}, ms);
step("leaves the test once: warning on return");
await away(600);
await s.waitForSelector(".proc-warn");
const w1 = await s.textContent(".proc-warn");
console.log("  warning:", w1.replace(/\s+/g, " ").trim());
assert.ok(/1 time so far/.test(w1) && /automatically/.test(w1));
await shot(s, "02-iphone-warning");
await s.click(".proc-warn button");

step("split screen and a reload");
await s.setViewportSize({ width: 250, height: 844 });
await s.waitForTimeout(300);
await s.setViewportSize({ width: 390, height: 844 });
await s.reload();
await s.waitForSelector("#ex-L1");
await s.waitForTimeout(500);
d = await db(s);
let att = Object.entries(d).find(([k]) => k.startsWith("testAttempts/"))[1];
console.log("  after reload:", JSON.stringify({ ...att.proctor, log: att.proctor.log.map((x) => x.e) }));
assert.equal(att.proctor.opens, 1, "reload counted");
assert.equal(att.proctor.splits, 1, "split screen counted");
assert.equal(att.proctor.fs, false);
assert.equal(att.status, "in_progress");

step("second exit: still a warning; third exit: submitted automatically");
await away(300);
await s.waitForSelector(".proc-warn");
assert.ok(/once more/.test(await s.textContent(".proc-warn")));
await s.click(".proc-warn button");
await away(300);
await s.waitForSelector(".proc-warn:has-text('submitted')");
await shot(s, "03-iphone-auto-submitted");
await s.waitForTimeout(800);
d = await db(s);
att = Object.entries(d).find(([k]) => k.startsWith("testAttempts/"))[1];
assert.equal(att.status, "submitted", "auto-submitted");
assert.equal(att.proctor.leaves, 3);
assert.equal(att.answers.L1["1"], "A", "answers kept");

step("teacher statistics");
await t.waitForSelector("text=auto-submitted");
assert.ok(await t.isVisible("text=opened again ×1"));
assert.ok(await t.isVisible("text=split screen ×1"));
await t.click('[data-act="proc-log"]');
await t.waitForSelector(".proc-log");
await shot(t, "04-teacher-mobile-stats", true);

if (errors.length) { console.log("Page errors:", errors); process.exitCode = 1; }
else console.log("OK: mobile proctoring e2e passed");
await browser.close();
