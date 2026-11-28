// Reading Shelter home screen widget for the Scriptable app (iPhone).
// Shows one random saved word or quote, Readwise-style. Tap it to open the app.
//
// Setup: copy this from the app (Settings > Phone widget), paste it into a new
// Scriptable script, run it once, then add a Scriptable widget to your home screen
// and pick this script. Works in small, medium and large sizes.

const SUPABASE_URL = "https://sgbfuypdamwzshdqlizg.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_XUVUAXF40viastjWIkFKDQ_vmvgnFLT";
const APP_URL = "https://soonxinhdaybeepbeep.github.io/reading-shelter/";
const EMAIL = "you@example.com"; // the email you sign in to Reading Shelter with
// The password is asked once and kept in the iPhone Keychain, not in this file.

const BLUE = new Color("#2443d0"), VIOLET = new Color("#4b2bff"), PAPER = new Color("#fbfaf6"), INK = new Color("#121212");

async function password() {
  const k = "shelter-pass";
  if (Keychain.contains(k)) return Keychain.get(k);
  if (config.runsInWidget) throw new Error("Open Scriptable and run this script once to sign in.");
  const a = new Alert(); a.title = "Reading Shelter password"; a.addSecureTextField("Password"); a.addAction("Save");
  await a.present(); const p = a.textFieldValue(0); Keychain.set(k, p); return p;
}

async function token() {
  const r = new Request(`${SUPABASE_URL}/auth/v1/token?grant_type=password`);
  r.method = "POST"; r.headers = { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" };
  r.body = JSON.stringify({ email: EMAIL, password: await password() });
  const j = await r.loadJSON();
  if (!j.access_token) { Keychain.remove("shelter-pass"); throw new Error(j.error_description || j.msg || "Sign in failed"); }
  return j.access_token;
}

async function items(t) {
  const r = new Request(`${SUPABASE_URL}/rest/v1/items?select=id,kind,data&deleted=eq.false&kind=in.(word,quote,book)`);
  r.headers = { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${t}` };
  return r.loadJSON();
}

async function goodreadsBooks() {
  try { return (await new Request(APP_URL + "data/books.json").loadJSON()).books || []; } catch { return []; }
}

function pick(list) {
  // Change once an hour so the widget feels alive but not jumpy.
  const hour = Math.floor(Date.now() / 36e5);
  return list[hour % list.length];
}

async function build() {
  const w = new ListWidget();
  w.url = APP_URL + "#today";
  w.refreshAfterDate = new Date(Date.now() + 30 * 60 * 1000);
  w.setPadding(14, 16, 14, 16);
  let rows;
  try { rows = await items(await token()); } catch (e) {
    w.backgroundColor = BLUE; const t = w.addText(String(e.message || e)); t.textColor = Color.white(); t.font = Font.mediumSystemFont(13); return w;
  }
  const notes = rows.filter(r => r.kind !== "book");
  if (!notes.length) { w.backgroundColor = BLUE; const t = w.addText("Save a word or a quote in Reading Shelter to see it here."); t.textColor = Color.white(); return w; }
  const it = pick(notes.sort((a, b) => a.id.localeCompare(b.id)));
  const books = [...(await goodreadsBooks()), ...rows.filter(r => r.kind === "book").map(r => ({ id: r.id, ...r.data }))];
  const book = books.find(b => b.id === it.data.book);
  const big = config.widgetFamily !== "small";
  w.backgroundColor = it.kind === "quote" ? VIOLET : BLUE;

  const tag = w.addText(it.kind === "quote" ? "quote" : "new word");
  tag.font = Font.semiboldRoundedSystemFont(12); tag.textColor = new Color("#ffffff", 0.8);
  w.addSpacer(6);

  const card = w.addStack(); card.layoutVertically(); card.backgroundColor = PAPER; card.cornerRadius = 4; card.setPadding(10, 12, 10, 12);
  if (it.kind === "word") {
    const t = card.addText(it.data.word); t.font = Font.boldRoundedSystemFont(big ? 30 : 24); t.textColor = INK; t.minimumScaleFactor = 0.6;
    if (it.data.ipa) { const i = card.addText(it.data.ipa); i.font = Font.systemFont(13); i.textColor = new Color("#5b5b66"); }
    card.addSpacer(4);
    const m = card.addText(it.data.meaning_vi || ""); m.font = Font.semiboldSystemFont(big ? 17 : 14); m.textColor = INK;
    if (big && it.data.example) { card.addSpacer(4); const e = card.addText(it.data.example); e.font = Font.italicSystemFont(13); e.textColor = new Color("#333333"); e.lineLimit = 3; }
  } else {
    const q = card.addText("“" + it.data.text + "”"); q.font = Font.mediumSystemFont(big ? 16 : 13); q.textColor = INK; q.minimumScaleFactor = 0.5;
  }
  w.addSpacer();
  if (book) { const s = w.addText(book.title + (book.author ? " · " + book.author : "")); s.font = Font.mediumRoundedSystemFont(12); s.textColor = Color.white(); s.lineLimit = 1; }
  return w;
}

const widget = await build();
if (config.runsInWidget) Script.setWidget(widget); else await widget.presentMedium();
Script.complete();
