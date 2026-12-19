// The final test with proctoring, on the mock Firebase: import into Tests, full screen, leaving the page,
// screenshot keys, statistics for the teacher, a repeated course import keeps the test.
// Run: python3 -m http.server 5055 -d docs &  node tests/proctor.e2e.mjs
import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";
import assert from "node:assert/strict";

const BASE = "http://127.0.0.1:5055";
const SHOTS = process.env.SHOTS || "/tmp/shots-proctor";
mkdirSync(SHOTS, { recursive: true });
const mock = readFileSync(new URL("./mock-fb.js", import.meta.url), "utf8");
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

step("import the final test in Tests");
await t.click('a[href="#tools/tests"]');
await t.waitForSelector("#test-text");
await t.evaluate((c) => { document.querySelector("#test-text").value = c; }, testText);
await t.click("[data-act=test-import]");
await t.waitForSelector("#test-import-status:has-text('Imported')");
let d = await db(t);
const tc = d["testContent/u3--final-u1-u3"];
assert.ok(tc, "test content stored");
assert.equal(tc.minutes, 90);
assert.equal(tc.proctor, true);
assert.ok(!JSON.stringify(tc).includes('"answer"'), "no keys in the student copy");
assert.ok(!JSON.stringify(tc).includes("IRINA:"), "audio script is not sent to students");
assert.ok(d["answerKeys/u3"].tests["final-u1-u3"].keys.L1["1"] === "A", "keys stored");
assert.ok(d["answerKeys/u3"].exercises && Object.keys(d["answerKeys/u3"].exercises).length > 10, "unit keys kept");
assert.ok(d["units/u3"].status !== "soon", "unit not changed");
await t.waitForSelector('td:has-text("Final test")');
await shot(t, "01-teacher-tests-list");

step("re-importing the course keeps the test");
await t.click('a[href="#tools/content"]');
await t.evaluate((c) => { document.querySelector("#import-text").value = c; }, courseText);
await t.click("[data-act=import]");
await t.waitForSelector("#import-status:has-text('Imported')");
d = await db(t);
assert.ok(d["answerKeys/u3"].tests?.["final-u1-u3"], "test keys survive a course re-import");

// ---- student
const s = await page("/index.html");
await s.click("[data-mode=register]");
await s.fill("[name=name]", "Anna Ivanova");
await s.fill("[name=email]", "anna@uni.ru");
await s.fill("[name=password]", "pass123");
await s.fill("[name=group]", "pa-21");
await s.click("#auth-submit");
await s.waitForSelector("text=No units are open yet");

step("teacher opens the test");
await t.click('a[href="#tools/tests"]');
await t.waitForSelector('[data-act="test-open"]');
await t.click('[data-act="test-open"]');
await s.waitForSelector("#test-nav a", { timeout: 5000 });
await s.click("#test-nav a");
await s.waitForSelector("#start-test");
assert.ok(await s.isVisible("text=This test is proctored"), "rules are shown before the start");
await shot(s, "02-student-before-start");
await s.click("#start-test");
await s.waitForSelector("#test-timer");
await s.waitForSelector("#ex-L1");
const fs = await s.evaluate(() => !!document.fullscreenElement);
console.log("  full screen after start:", fs);
assert.equal(await s.locator(".proc-veil").count(), fs ? 0 : 1, "the veil is shown only outside full screen");
assert.ok(await s.isVisible(".au-play"), "limited player is shown");
assert.ok((await s.textContent(".au-left")).includes("2 of 2"));
// answer a few questions
await s.click('[data-ex="L1"][data-item="1"][value="A"]');
await s.fill('[data-ex="G1"][data-item="7"]', "repeating");
await s.fill('[data-ex="T1"][data-item="2"]', "not to share");
await shot(s, "03-student-test", true);

step("leave full screen, leave the page, screenshot keys, try to paste, try to open a unit");
if (fs) {
  await s.evaluate(() => document.exitFullscreen());
  await s.waitForSelector(".proc-veil");
  await shot(s, "04-student-veil");
  await s.click("#proc-fs");
  await s.waitForTimeout(300);
}
await s.evaluate(async () => {
  const setHidden = (v) => { Object.defineProperty(document, "hidden", { configurable: true, get: () => v }); Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (v ? "hidden" : "visible") }); document.dispatchEvent(new Event("visibilitychange")); };
  setHidden(true); await new Promise((r) => setTimeout(r, 1200)); setHidden(false);
  document.dispatchEvent(new KeyboardEvent("keyup", { key: "PrintScreen", code: "PrintScreen", bubbles: true }));
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", code: "ShiftLeft", metaKey: true, shiftKey: true, bubbles: true }));
  document.querySelector('[data-ex="T1"][data-item="3"]').dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true }));
});
await s.waitForSelector(".proc-warn");
await s.click(".proc-warn button");
await s.evaluate(() => { location.hash = "#u1"; });
await s.waitForTimeout(400);
assert.ok((await s.evaluate(() => location.hash)).startsWith("#test/"), "the student stays on the test page");
await s.waitForTimeout(1200);
d = await db(s);
const att = Object.entries(d).find(([k]) => k.startsWith("testAttempts/"))[1];
console.log("  proctor:", JSON.stringify({ ...att.proctor, log: att.proctor.log.map((x) => x.e) }));
assert.equal(att.proctor.fsExits, fs ? 1 : 0);
assert.equal(att.proctor.hidden, 2, "left the page once + tried to open a unit");
assert.ok(att.proctor.hiddenMs >= 1000);
assert.equal(att.proctor.shots, 1);
assert.equal(att.proctor.shotSuspect, 1);
assert.equal(att.proctor.clip, 1);
assert.equal(att.answers.G1["7"], "repeating");

step("teacher sees the statistics");
await t.click('[data-act="test-select"]');
await t.waitForSelector("th:has-text('Full screen exits')");
await t.click('[data-act="proc-log"]');
await t.waitForSelector(".proc-log");
const logText = await t.textContent(".proc-log");
assert.ok(/left the page/.test(logText) && /Print Screen/.test(logText), "log lists the events");
await shot(t, "05-teacher-proctoring", true);

step("submit, check, results");
await s.click("#submit-test");
await s.waitForSelector(".ub-sub");
assert.equal(await s.evaluate(() => !!document.fullscreenElement), false, "full screen is closed after submitting");
await t.click('[data-act="test-release"]');
await t.waitForTimeout(800);
d = await db(t);
const res = Object.entries(d).find(([k]) => k.startsWith("testResults/"))[1];
console.log("  result:", res.score, "/", res.max);
assert.equal(res.max, 111);
assert.equal(res.score, 3);
await s.waitForSelector(".ub-res");
await shot(s, "06-student-result");

if (errors.length) { console.log("Page errors:", errors); process.exitCode = 1; }
else console.log("OK: proctoring e2e passed");
await browser.close();
