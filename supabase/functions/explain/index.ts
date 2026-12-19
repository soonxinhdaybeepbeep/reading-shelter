// Explains a passage from a book in Vietnamese: the terms in it, the background, and why it matters.
// Runs on Supabase Edge Functions. The Claude API key is the ANTHROPIC_API_KEY secret, never sent to the app.
// Only signed-in users can call it. If ALLOWED_EMAILS is set (comma-separated), only those accounts can.
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const MODEL = Deno.env.get("EXPLAIN_MODEL") || "claude-sonnet-5-5";
const MAX_CHARS = 4000;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const SYSTEM = `You help a Vietnamese reader who reads English books understand passages they find hard.
Write in Vietnamese. Keep important English terms, names and acronyms in English, with a short Vietnamese gloss the first time.
The passage may come from voice dictation or a photo, so it can contain misheard words (for example "FTO" for "WTO"). If a word looks wrong, say what was most likely meant in "note" and explain the likely meaning.
Be concrete: dates, places, people, numbers. Only state facts you are confident about; if unsure, say so briefly. Do not invent details about the book itself.
Keep it short enough to read on a phone: about 250 to 400 words in total.

Fields:
- gist: 1 to 2 sentences on what the passage says, in plain Vietnamese.
- terms: up to 5 terms, names, events or references in the passage that need explaining. For each, what it is and the notable facts about it.
- context: what was happening around it: the time, the place, the events before and after.
- why: why it mattered, or the deeper meaning the author points to.
- note: misheard-word corrections or uncertainty. Empty string if none.`;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["gist", "terms", "context", "why", "note"],
  properties: {
    gist: { type: "string" },
    terms: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["term", "explain"],
        properties: { term: { type: "string" }, explain: { type: "string" } },
      },
    },
    context: { type: "string" },
    why: { type: "string" },
    note: { type: "string" },
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  const auth = req.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_ANON_KEY")!);
  const { data: { user } } = token ? await sb.auth.getUser(token) : { data: { user: null } };
  if (!user) return json({ error: "Sign in first (Settings)." }, 401);
  const allowed = (Deno.env.get("ALLOWED_EMAILS") || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (allowed.length && !allowed.includes((user.email || "").toLowerCase())) return json({ error: "This account cannot use Explain." }, 403);

  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return json({ error: "The Claude API key is not set yet (Supabase > Edge Functions > Secrets > ANTHROPIC_API_KEY)." }, 500);

  let body: { text?: string; book?: string; author?: string };
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  const text = String(body.text || "").trim();
  if (!text) return json({ error: "Paste a passage first." }, 400);
  if (text.length > MAX_CHARS) return json({ error: `That passage is too long (max ${MAX_CHARS} characters).` }, 400);
  const book = [body.book, body.author].filter(Boolean).join(" by ");

  const client = new Anthropic({ apiKey: key });
  try {
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 3000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      system: SYSTEM,
      messages: [{ role: "user", content: (book ? `Book: ${book}\n\n` : "") + `Passage:\n${text}` }],
    } as any);
    if (res.stop_reason === "refusal") return json({ error: "Claude could not explain this passage." }, 422);
    const out = res.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
    const data = JSON.parse(out);
    return json({ ...data, model: res.model, usage: { input: res.usage.input_tokens, output: res.usage.output_tokens } });
  } catch (e) {
    console.error(e);
    if (e instanceof Anthropic.AuthenticationError) return json({ error: "The Claude API key is wrong. Check the ANTHROPIC_API_KEY secret." }, 500);
    if (e instanceof Anthropic.RateLimitError) return json({ error: "Too many requests. Try again in a minute." }, 429);
    if (e instanceof Anthropic.APIError) return json({ error: `Claude error: ${e.message}` }, 502);
    return json({ error: "Something went wrong. Try again." }, 500);
  }
});
