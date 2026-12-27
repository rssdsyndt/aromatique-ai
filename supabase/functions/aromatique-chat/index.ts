import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { EMBEDDED_PROMPTS } from "./prompt-text.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const MODEL_VERSION = "p1_order2_tfidf_v3";
const RECOMMENDATION_ENGINE = "accord_cooccurrence_order2";
const OPENAI_CHAT_MODEL = "gpt-4o-mini";
const PROMPT_VERSION = "v1";
const CONDITIONS = ["A", "B", "C"] as const;
const FALLBACK_PUBLIC_KEYS = new Set(["sb_publishable_9uQRBemuF7gAYW4VJLaWrw_VW_NKZxW"]);

type ExplanationType = (typeof CONDITIONS)[number];
type FamiliarityLevel = "pemula" | "penggemar" | "kolektor";
type Msg = { role: "user" | "assistant" | "system"; content: string };
type SupabaseClient = ReturnType<typeof createClient>;

type ProductRow = {
  product_id: string;
  kgat_product_id: number;
  product_name: string;
  visual_note: string | null;
  revolutionize: string | null;
  main_accords: string | null;
  olfactory_family: string | null;
  meaning: string | null;
  data_quality: string | null;
  accords: string[] | null;
  visual_notes: string[] | null;
};

type PreferenceProfile = {
  terms: Set<string>;
  negativeTerms: Set<string>;
  labels: string[];
  summary: string;
  nlu: NluProfile | null;
};

type SharedPair = { accords: [string, string]; contribution: number };

type ScoredProduct = {
  product: ProductRow;
  score: number;
  matchScore: number;
  matchedTerms: Set<string>;
  sharedPairs: SharedPair[];
};

type PromptMetadata = {
  condition: ExplanationType;
  promptName: string;
  promptVersion: string;
  llmModel: string;
};

type ExperimentAssignment = PromptMetadata & {
  conversationId: string | null;
  sessionId: string | null;
};

type NluProfile = {
  liked_terms: string[];
  disliked_terms: string[];
  occasion: string[];
  style: string[];
  intensity: "light" | "moderate" | "strong" | "unknown";
  time_of_use: string[];
  summary: string;
};

type RecommendationOutput = {
  rank: number;
  product_id: string;
  product_name: string;
  olfactory_family: string;
  main_accords: string;
  visual_note: string;
  revolutionize: string | null;
  match_score: number;
  reason: string;
  kg_path: ReturnType<typeof buildKgPath>;
  id: string;
  name: string;
  family: string;
  notes: string[];
  description: string;
  match: number;
};

/**
 * Penjelasan dari LLM dipetakan lewat dua Map terpisah, bukan satu.
 *
 * `product_id` di database ini bertipe TEXT berisi angka ("2", "8", "56"),
 * sementara rank juga "1", "2", "3". Kalau keduanya ditaruh di satu Map, kunci
 * mereka berebut ruang nama: produk ber-product_id "2" di peringkat 1 akan
 * tertimpa oleh penulisan rank "2" milik produk peringkat 2, sehingga produk
 * pertama menampilkan penjelasan produk kedua.
 */
type GptExplanationResult = {
  summary: string | null;
  reasonsByProductId: Map<string, string>;
  reasonsByRank: Map<string, string>;
  payload: Record<string, unknown>;
};

const PROMPT_CONFIG: Record<ExplanationType, { promptName: string; fallbackStyle: string; greeting: string }> = {
  A: {
    promptName: "system_prompt_feature_based_explanation.md",
    fallbackStyle: "Gunakan gaya feature-based: sebutkan atribut aroma seperti family, accords, karakter segar/manis/floral/woody, dan kaitkan secara jelas ke preferensi user.",
    greeting: "Halo! Aku Aromatique AI. Aku akan bantu memetakan preferensi aromamu lewat karakter yang konkret seperti fresh, floral, sweet, woody, dan intensity. Sebelum kita mulai, boleh aku tahu dulu — seberapa familiar kamu dengan dunia parfum?",
  },
  B: {
    promptName: "system_prompt_narrative_based_explanation.md",
    fallbackStyle: "Gunakan gaya narrative-based: jelaskan lewat suasana, emosi, momen, dan gambaran sensoris; hindari istilah teknis berlebihan.",
    greeting: "Halo! Aku Aromatique AI. Aku akan bantu menemukan parfum yang terasa pas dengan suasana, mood, dan kesan yang ingin kamu bawa. Sebelum kita mulai, boleh aku tahu dulu — seberapa familiar kamu dengan dunia parfum?",
  },
  C: {
    promptName: "system_prompt_comparative_based_explanation.md",
    fallbackStyle: "Gunakan gaya comparative-based: bantu user memilih lewat perbandingan, trade-off, dan spektrum antar opsi aroma.",
    greeting: "Halo! Aku Aromatique AI. Aku akan bantu membandingkan pilihan aroma supaya kamu bisa melihat mana yang paling dekat dengan preferensimu. Sebelum kita mulai, boleh aku tahu dulu — seberapa familiar kamu dengan dunia parfum?",
  },
};

const PROMPT_CACHE = new Map<string, string>();

const PREFERENCE_LEXICON: { label: string; aliases: string[]; terms: string[] }[] = [
  { label: "segar", aliases: ["segar", "fresh", "freshy", "bersih", "clean", "ringan", "adem"], terms: ["fresh", "citrus", "aquatic", "green", "aromatic", "ozonic", "marine"] },
  { label: "manis", aliases: ["manis", "sweet", "gourmand", "vanila", "vanilla", "caramel", "karamel"], terms: ["sweet", "vanilla", "caramel", "cacao", "honey", "fruity"] },
  { label: "floral", aliases: ["floral", "bunga", "melati", "mawar", "rose", "jasmine", "feminim"], terms: ["floral", "white floral", "rose", "jasmine", "violet", "iris", "powdery"] },
  { label: "woody", aliases: ["woody", "kayu", "wood", "sandalwood", "cedar", "oud"], terms: ["woody", "sandalwood", "cedar", "oud", "patchouli", "earthy"] },
  { label: "hangat", aliases: ["hangat", "warm", "spicy", "rempah", "malam", "date", "kencan"], terms: ["amber", "warm spicy", "fresh spicy", "balsamic", "musky", "smoky"] },
  { label: "elegan", aliases: ["elegan", "mewah", "luxury", "formal", "premium"], terms: ["amber", "woody", "musky", "powdery", "iris", "oud"] },
  { label: "kasual", aliases: ["kasual", "harian", "daily", "kampus", "kantor", "kerja"], terms: ["fresh", "citrus", "aromatic", "musky", "clean", "green"] },
  { label: "sporty", aliases: ["sport", "sporty", "olahraga", "outdoor", "aktif"], terms: ["fresh", "aquatic", "citrus", "green", "aromatic"] },
  { label: "lembut", aliases: ["lembut", "soft", "calm", "tenang", "nyaman"], terms: ["musky", "powdery", "white floral", "vanilla", "fresh", "floral"] },
];

const RELATION_LABEL: Record<string, string> = {
  shares_accord_pair: "berbagi pasangan accord",
  has_accord: "memiliki accord",
  has_visual_note: "memiliki visual note",
  belongs_to_family: "berada di family",
  inspired_by: "terinspirasi dari",
  has_global_accord: "punya global accord",
  belongs_to_global_family: "berada di global family",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    if (!isAuthorizedRequest(req)) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    const payload = await req.json();
    const messages = sanitizeMessages(Array.isArray(payload.messages) ? payload.messages : []);

    if (payload.mode === "init") {
      return await initSession(req, payload);
    }

    if (payload.mode === "familiarity") {
      return await recordFamiliarity(req, payload);
    }

    if (payload.mode === "recommend") {
      return await recommend(req, messages, payload);
    }

    return await chat(req, messages, payload);
  } catch (e) {
    console.error(e);
    return jsonResponse({ error: e instanceof Error ? e.message : "error" }, 500);
  }
});

function isAuthorizedRequest(req: Request) {
  const apiKey = req.headers.get("apikey") ?? "";
  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const allowed = new Set(
    [
      Deno.env.get("SUPABASE_PUBLISHABLE_KEY"),
      Deno.env.get("SUPABASE_ANON_KEY"),
      ...FALLBACK_PUBLIC_KEYS,
    ].filter((value): value is string => Boolean(value)),
  );
  return allowed.has(apiKey) || allowed.has(bearer);
}

async function initSession(req: Request, payload: Record<string, unknown>) {
  const supabase = createSupabaseClientForRequest(req);
  const assignment = await resolveSessionCondition(supabase, payload);
  return jsonResponse({
    condition: assignment.condition,
    explanation_type: assignment.condition,
    prompt_name: assignment.promptName,
    prompt_version: assignment.promptVersion,
    llm_model: assignment.llmModel,
    recommendation_engine: RECOMMENDATION_ENGINE,
    model_version: MODEL_VERSION,
    greeting: PROMPT_CONFIG[assignment.condition].greeting,
    familiarity_options: [
      { value: "pemula", label: "🌱 Pemula" },
      { value: "penggemar", label: "🌸 Penggemar" },
      { value: "kolektor", label: "💎 Kolektor" },
    ],
  });
}

async function recordFamiliarity(req: Request, payload: Record<string, unknown>) {
  const supabase = createSupabaseClientForRequest(req);
  const assignment = await resolveSessionCondition(supabase, payload);
  const familiarity = normalizeFamiliarity(payload.familiarity);

  if (!familiarity) {
    return jsonResponse({ error: "Invalid familiarity" }, 400);
  }

  await persistFamiliarity(supabase, assignment, familiarity);

  return jsonResponse({
    condition: assignment.condition,
    explanation_type: assignment.condition,
    familiarity,
  });
}

async function chat(req: Request, messages: Msg[], payload: Record<string, unknown>) {
  const supabase = createSupabaseClientForRequest(req);
  const assignment = await resolveSessionCondition(supabase, payload);
  const key = Deno.env.get("OPENAI_API_KEY");
  if (!key) return fallbackChat(messages, assignment.condition);

  const model = Deno.env.get("OPENAI_MODEL") ?? OPENAI_CHAT_MODEL;
  const systemPrompt = await buildChatSystemPrompt(assignment);
  const resp = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages: [{ role: "system", content: systemPrompt }, ...messages],
      stream: true,
      temperature: 0.7,
    }),
  });

  if (!resp.ok) {
    if (resp.status === 429) return jsonResponse({ error: "Terlalu banyak permintaan. Coba lagi sebentar." }, 429);
    if (resp.status === 401) return jsonResponse({ error: "Konfigurasi OpenAI belum valid." }, 500);
    const text = await resp.text();
    console.error("OpenAI error", resp.status, text);
    return jsonResponse({ error: "OpenAI API error" }, 500);
  }

  return new Response(resp.body, { headers: { ...corsHeaders, "Content-Type": "text/event-stream" } });
}

function fallbackChat(messages: Msg[], condition: ExplanationType) {
  const userTurns = messages.filter((message) => message.role === "user").length;
  let content: string;
  if (userTurns <= 1) {
    content = PROMPT_CONFIG[condition].greeting;
  } else if (condition === "A") {
    content = "Aku sudah punya gambaran atribut aromamu. Kalau kamu siap, tekan tombol rekomendasi supaya aku cocokkan preferensimu dengan Top-3 dari knowledge graph Aromatique.";
  } else if (condition === "B") {
    content = "Aku sudah menangkap suasana yang ingin kamu bawa lewat parfum ini. Kalau kamu siap, tekan tombol rekomendasi supaya aku pilihkan tiga aroma yang paling terasa dekat dengan ceritamu.";
  } else {
    content = "Aku sudah punya titik banding yang cukup untuk membedakan opsi aromanya. Kalau kamu siap, tekan tombol rekomendasi supaya aku ambil tiga pilihan yang bisa kamu bandingkan.";
  }
  const chunk = JSON.stringify({ choices: [{ delta: { content } }] });
  return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, {
    headers: { ...corsHeaders, "Content-Type": "text/event-stream" },
  });
}

async function recommend(req: Request, messages: Msg[], payload: Record<string, unknown>) {
  const supabase = createSupabaseClientForRequest(req);
  const assignment = await resolveSessionCondition(supabase, payload);

  // Rekomendasi terkunci: selama partisipan belum menambah pesan sejak batch
  // terakhir dibuat, batch itu yang dikembalikan apa adanya, termasuk teks
  // penjelasannya. Tanpa ini, setiap klik "Lihat Rekomendasi" membuat batch
  // baru yang mengecualikan produk sebelumnya, sehingga produknya berganti
  // padahal preferensi yang diceritakan sama sekali tidak berubah.
  const locked = await findLockedRecommendationBatch(supabase, assignment.conversationId);
  if (locked) return jsonResponse(locked);

  const { data: products, error: productError } = await supabase
    .from("products")
    .select("product_id,kgat_product_id,product_name,visual_note,revolutionize,main_accords,olfactory_family,meaning,data_quality,accords,visual_notes")
    .order("kgat_product_id", { ascending: true })
    .limit(1000);

  if (productError) throw productError;
  if (!products?.length) throw new Error("Product catalog is empty");

  const profile = await extractPreferencesHybrid(messages, products as ProductRow[]);
  const excludedProductIds = await resolveExcludedProductIds(supabase, assignment.conversationId, payload);
  const ranked = selectRecommendationBatch(rankProducts(products as ProductRow[], profile), excludedProductIds, 3);
  const topProductIds = ranked.map((item) => item.product.product_id);

  let recommendations: RecommendationOutput[] = ranked.map((item, index) => {
    const kgPath = buildKgPath(item);
    const reason = buildReason(item, kgPath, assignment.condition);
    return {
      rank: index + 1,
      product_id: item.product.product_id,
      product_name: item.product.product_name,
      olfactory_family: item.product.olfactory_family ?? "",
      main_accords: item.product.main_accords ?? (item.product.accords ?? []).join(", "),
      visual_note: item.product.visual_note ?? (item.product.visual_notes ?? []).join(" / "),
      revolutionize: item.product.revolutionize,
      match_score: item.matchScore,
      reason,
      kg_path: kgPath,
      id: item.product.product_id,
      name: item.product.product_name,
      family: item.product.olfactory_family ?? "",
      notes: (item.product.accords ?? []).slice(0, 6),
      description: item.product.meaning ?? item.product.visual_note ?? "",
      match: item.matchScore,
    };
  });

  const gptExplanation = await explainRecommendationsWithGPT(assignment, profile, recommendations);
  if (gptExplanation.reasonsByProductId.size > 0 || gptExplanation.reasonsByRank.size > 0) {
    recommendations = recommendations.map((recommendation) => ({
      ...recommendation,
      reason: gptExplanation.reasonsByProductId.get(recommendation.product_id)
        ?? gptExplanation.reasonsByRank.get(String(recommendation.rank))
        ?? recommendation.reason,
    }));
  }

  const summary = gptExplanation.summary ?? profile.summary;
  const recommendationId = await persistRecommendationBatch(supabase, payload, assignment, recommendations, summary, gptExplanation.payload);

  return jsonResponse({
    recommendations,
    products: recommendations,
    summary,
    recommendation_engine: RECOMMENDATION_ENGINE,
    model_version: MODEL_VERSION,
    condition: assignment.condition,
    explanation_type: assignment.condition,
    prompt_name: assignment.promptName,
    prompt_version: assignment.promptVersion,
    llm_model: assignment.llmModel,
    explanation_payload: gptExplanation.payload,
    recommendation_id: recommendationId,
    excluded_product_ids: Array.from(excludedProductIds),
    reused: false,
  });
}

async function extractPreferencesHybrid(messages: Msg[], products: ProductRow[]): Promise<PreferenceProfile> {
  const deterministic = extractPreferencesDeterministic(messages, products);
  const nlu = await extractPreferencesWithGPT(messages, products);
  if (!nlu) return deterministic;

  const vocabulary = buildCatalogVocabulary(products);
  const likedTerms = normalizeTermsToVocabulary(
    [...nlu.liked_terms, ...nlu.occasion, ...nlu.style, ...nlu.time_of_use],
    vocabulary,
  );
  const dislikedTerms = normalizeTermsToVocabulary(nlu.disliked_terms, vocabulary);

  likedTerms.forEach((term) => deterministic.terms.add(term));
  dislikedTerms.forEach((term) => {
    deterministic.negativeTerms.add(term);
    deterministic.terms.delete(term);
  });

  const labels = unique([
    ...deterministic.labels,
    ...nlu.liked_terms,
    ...nlu.occasion,
    ...nlu.style,
  ].map((label) => label.trim()).filter(Boolean)).slice(0, 8);

  return {
    terms: deterministic.terms,
    negativeTerms: deterministic.negativeTerms,
    labels: labels.length ? labels : deterministic.labels,
    summary: nlu.summary || deterministic.summary,
    nlu,
  };
}

function extractPreferencesDeterministic(messages: Msg[], products: ProductRow[]): PreferenceProfile {
  const text = normalize(messages.filter((msg) => msg.role === "user").map((msg) => msg.content).join(" "));
  const terms = new Set<string>();
  const negativeTerms = new Set<string>();
  const labels: string[] = [];

  for (const entry of PREFERENCE_LEXICON) {
    const matchedAliases = entry.aliases.filter((alias) => text.includes(normalize(alias)));
    if (matchedAliases.length > 0) {
      const hasNegativeMention = matchedAliases.some((alias) => isNegativeMention(text, normalize(alias)));
      if (hasNegativeMention) {
        entry.terms.forEach((term) => negativeTerms.add(normalize(term)));
        continue;
      }
      labels.push(entry.label);
      entry.terms.forEach((term) => terms.add(normalize(term)));
    }
  }

  const catalogTerms = new Set<string>();
  for (const product of products) {
    productTerms(product).forEach((term) => catalogTerms.add(term));
  }

  for (const term of catalogTerms) {
    if (term.length > 2 && text.includes(term)) terms.add(term);
  }

  const displayLabels = labels.length ? unique(labels) : Array.from(terms).slice(0, 4);
  const summary = displayLabels.length
    ? `Preferensi utama yang terbaca: ${displayLabels.join(", ")}.`
    : "Preferensi pengguna belum spesifik, jadi rekomendasi dipilih dari profil aroma yang lengkap dan mudah dipakai.";

  return { terms, negativeTerms, labels: displayLabels, summary, nlu: null };
}

async function extractPreferencesWithGPT(messages: Msg[], products: ProductRow[]): Promise<NluProfile | null> {
  const key = Deno.env.get("OPENAI_API_KEY");
  if (!key) return null;

  if (!messages.some((msg) => msg.role === "user" && msg.content.trim())) return null;

  // Pertanyaan Aromatique AI ikut dikirim. Tanpa itu, jawaban pendek seperti
  // "childish" atau "hangat" kehilangan maknanya: model tidak tahu apakah itu
  // sesuatu yang disukai atau justru dihindari.
  const transcript = messages
    .filter((msg) => (msg.role === "user" || msg.role === "assistant") && msg.content.trim())
    .map((msg) => `${msg.role === "user" ? "Pengguna" : "Aromatique AI"}: ${msg.content.trim()}`)
    .join("\n");

  const vocabulary = Array.from(buildCatalogVocabulary(products)).slice(0, 260);
  const model = Deno.env.get("OPENAI_MODEL") ?? OPENAI_CHAT_MODEL;
  const resp = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "system",
          // Format keluaran sengaja hanya berupa deskripsi, tanpa nilai contoh.
          // Versi sebelumnya memberi contoh sungguhan (fresh, floral, work,
          // too sweet, ...) dan model sering menyalinnya mentah-mentah ke
          // profil pengguna yang tidak pernah menyebutnya.
          content: [
            "You extract fragrance preferences from an Indonesian conversation between Aromatique AI and a user. Return only valid JSON.",
            "Rules:",
            "- Take preferences only from what the user says. Aromatique AI's questions and the options it lists are context for reading the user's answers, not preferences, unless the user picks or agrees with them.",
            "- Read a short user reply as the answer to the question asked right before it. If Aromatique AI asks what the user wants to avoid and the user names something, it belongs in disliked_terms.",
            "- liked_terms and disliked_terms: fragrance terms from aromatique_vocabulary. Translate moods, places, foods or drinks the user mentions into vocabulary terms only when the link is clear. Do not guess beyond that.",
            "- occasion, style and time_of_use: short English words for what the user actually said.",
            "- Leave any field the user did not talk about empty ([]), and set intensity to \"unknown\" if the user did not say. Never fill a field with generic or typical values.",
            "- summary: one or two sentences in Bahasa Indonesia stating what the user said, adding nothing.",
          ].join("\n"),
        },
        {
          role: "user",
          content: JSON.stringify({
            output_format: {
              liked_terms: "array of strings",
              disliked_terms: "array of strings",
              occasion: "array of strings",
              style: "array of strings",
              intensity: "one of: light, moderate, strong, unknown",
              time_of_use: "array of strings",
              summary: "string",
            },
            aromatique_vocabulary: vocabulary,
            conversation: transcript,
          }),
        },
      ],
      response_format: { type: "json_object" },
      temperature: 0,
      max_tokens: 500,
    }),
  });

  if (!resp.ok) {
    console.error("OpenAI NLU error", resp.status, await resp.text());
    return null;
  }

  const data = await resp.json();
  const content = data?.choices?.[0]?.message?.content;
  const parsed = parseJsonObject(content);
  if (!parsed || typeof parsed !== "object") return null;

  return {
    liked_terms: stringArray((parsed as Record<string, unknown>).liked_terms),
    disliked_terms: stringArray((parsed as Record<string, unknown>).disliked_terms),
    occasion: stringArray((parsed as Record<string, unknown>).occasion),
    style: stringArray((parsed as Record<string, unknown>).style),
    intensity: normalizeIntensity((parsed as Record<string, unknown>).intensity),
    time_of_use: stringArray((parsed as Record<string, unknown>).time_of_use),
    summary: typeof (parsed as Record<string, unknown>).summary === "string" ? ((parsed as Record<string, unknown>).summary as string) : "",
  };
}

/**
 * Pemeringkatan P1 (ko-okurensi accord orde dua) dari tesis Azam Azri Ahmad, v3.
 *
 * Setiap parfum direpresentasikan sebagai token accord tunggal ditambah token
 * pasangan accord (pasangan tak berurutan). Token diberi bobot IDF yang dihaluskan,
 * idf(t) = ln((1 + M) / (1 + df(t))) + 1, dengan df dihitung dari M produk katalog.
 * Vektor biner * idf dinormalisasi L2 bersama (unigram + bigram satu norma), lalu
 * skor = kosinus kueri-produk. Tidak ada parameter terlatih.
 *
 * Kueri adalah himpunan accord preferensi pengguna (profile.terms yang ada di
 * kosakata accord katalog). Accord yang dihindari sudah dikeluarkan dari terms
 * oleh extractPreferencesHybrid.
 */
function rankProducts(products: ProductRow[], profile: PreferenceProfile): ScoredProduct[] {
  const productAccords = products.map((product) => accordSet(product));
  const accordVocab = new Set(productAccords.flatMap((set) => Array.from(set)));
  const queryAccords = new Set(Array.from(profile.terms).filter((term) => accordVocab.has(term)));

  if (queryAccords.size === 0) return rankWithoutPreference(products, productAccords);

  const df = new Map<string, number>();
  const productTokens = productAccords.map((accords) => {
    const tokens = order2Tokens(accords);
    tokens.forEach((token) => df.set(token, (df.get(token) ?? 0) + 1));
    return tokens;
  });
  const m = products.length;
  const idf = (token: string) => Math.log((1 + m) / (1 + (df.get(token) ?? 0))) + 1;

  const queryTokens = order2Tokens(queryAccords);
  const queryNorm = Math.sqrt(queryTokens.reduce((sum, token) => sum + idf(token) ** 2, 0));

  const scored = products.map((product, index) => {
    const tokens = productTokens[index];
    const productNorm = Math.sqrt(tokens.reduce((sum, token) => sum + idf(token) ** 2, 0));
    const denominator = queryNorm * productNorm || 1;
    const tokenSet = new Set(tokens);

    let score = 0;
    const matchedTerms = new Set<string>();
    const sharedPairs: SharedPair[] = [];
    for (const token of queryTokens) {
      if (!tokenSet.has(token)) continue;
      const contribution = idf(token) ** 2 / denominator;
      score += contribution;
      const pair = token.split(PAIR_SEPARATOR);
      if (pair.length === 2) {
        sharedPairs.push({ accords: [pair[0], pair[1]], contribution });
      } else {
        matchedTerms.add(token);
      }
    }
    sharedPairs.sort((a, b) => b.contribution - a.contribution);

    return {
      product,
      score,
      matchScore: Math.max(62, Math.min(98, Math.round(62 + score * 36))),
      matchedTerms,
      sharedPairs,
    };
  });

  return scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.product.kgat_product_id - b.product.kgat_product_id;
  });
}

const PAIR_SEPARATOR = "\u0000";

function accordSet(product: ProductRow) {
  const raw = product.accords?.length ? product.accords : splitTerms(product.main_accords ?? "");
  return new Set(raw.map(normalize).filter(Boolean));
}

function order2Tokens(accords: Set<string>) {
  const sorted = Array.from(accords).sort();
  const tokens = [...sorted];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) tokens.push(sorted[i] + PAIR_SEPARATOR + sorted[j]);
  }
  return tokens;
}

// Tanpa accord preferensi, P1 memberi skor nol untuk semua produk. Urutan cadangan
// ini mempertahankan perilaku lama: produk berdata lengkap dengan accord terbanyak.
function rankWithoutPreference(products: ProductRow[], productAccords: Set<string>[]): ScoredProduct[] {
  return products
    .map((product, index) => {
      const score = (product.data_quality === "COMPLETE" ? 2 : 0) + productAccords[index].size * 0.5 + (product.revolutionize ? 1 : 0);
      return { product, score, matchScore: 62, matchedTerms: new Set<string>(), sharedPairs: [] };
    })
    .sort((a, b) => b.score - a.score || a.product.kgat_product_id - b.product.kgat_product_id);
}

function selectRecommendationBatch(ranked: ScoredProduct[], excludedProductIds: Set<string>, size: number) {
  const fresh = ranked.filter((item) => !excludedProductIds.has(item.product.product_id)).slice(0, size);
  if (fresh.length >= size) return fresh;

  const selectedIds = new Set(fresh.map((item) => item.product.product_id));
  const fallback = ranked
    .filter((item) => !selectedIds.has(item.product.product_id))
    .slice(0, size - fresh.length);

  return [...fresh, ...fallback];
}

// Jalur penjelasan P1: pasangan accord yang dimiliki bersama oleh kueri dan produk,
// diurutkan menurut sumbangan skornya. Bentuk objeknya sama dengan kg_path lama
// supaya frontend dan prompt penjelasan tidak perlu diubah.
function buildKgPath(item: ScoredProduct) {
  if (item.sharedPairs.length > 0) {
    return item.sharedPairs.slice(0, 5).map(({ accords }) => {
      const entity = accords.join(" + ");
      return {
        relation: "shares_accord_pair",
        entity,
        matched: true,
        reason: relationReason("shares_accord_pair", entity, true),
      };
    });
  }

  return Array.from(item.product.accords ?? []).slice(0, 3).map((accord) => ({
    relation: "has_accord",
    entity: accord,
    matched: item.matchedTerms.has(normalize(accord)),
    reason: relationReason("has_accord", accord, item.matchedTerms.has(normalize(accord))),
  }));
}

function buildReason(item: ScoredProduct, kgPath: ReturnType<typeof buildKgPath>, explanationType: ExplanationType) {
  const product = item.product;
  const matched = kgPath.filter((path) => path.matched).map((path) => path.entity).slice(0, 3);
  const leadTerms = matched.length ? matched : (product.accords ?? []).slice(0, 3);

  if (explanationType === "A") {
    return `${product.product_name} cocok karena profil aromanya ${leadTerms.join(", ") || product.olfactory_family || "seimbang"} dan tetap selaras untuk preferensi yang kamu ceritakan.`;
  }

  if (explanationType === "B") {
    return `Kecocokannya terutama datang dari ${leadTerms.join(", ") || "accord utama produk"} pada family ${product.olfactory_family ?? "Aromatique"}, sehingga rekomendasi ini punya arah aroma yang relevan dengan kebutuhanmu.`;
  }

  const pathText = kgPath.slice(0, 3).map((path) => `${RELATION_LABEL[path.relation] ?? path.relation} ${path.entity}`).join("; ");
  return `Jalur pasangan accord untuk ${product.product_name} menunjukkan: ${pathText}. Karena kombinasi accord ini beririsan dengan preferensimu, produk ini masuk Top-3.`;
}

function relationReason(relation: string, entity: string, matched: boolean) {
  if (relation === "shares_accord_pair") return `Kombinasi accord ${entity} sama-sama ada pada preferensi pengguna dan produk.`;
  if (matched) return `Node ${entity} cocok langsung dengan preferensi pengguna.`;
  if (relation === "has_accord") return `Accord ${entity} membentuk karakter aroma produk.`;
  if (relation === "has_visual_note") return `Visual note ${entity} membantu menjelaskan kesan aroma produk.`;
  if (relation === "belongs_to_family") return `Family ${entity} memberi konteks kategori olfaktori produk.`;
  if (relation === "inspired_by") return `Referensi ${entity} memberi konteks inspirasi produk.`;
  return `Relasi ${relation} memberi konteks tambahan untuk rekomendasi.`;
}

function createSupabaseClientForRequest(req: Request) {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const supabaseKey = serviceRoleKey ?? Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  if (!supabaseUrl || !supabaseKey) throw new Error("Missing Supabase Edge Function env");

  return createClient(
    supabaseUrl,
    supabaseKey,
    serviceRoleKey ? {} : { global: { headers: { Authorization: req.headers.get("Authorization") ?? `Bearer ${supabaseKey}` } } },
  );
}

async function resolveSessionCondition(supabase: SupabaseClient, payload: Record<string, unknown>): Promise<ExperimentAssignment> {
  const payloadConversationId = stringValue(payload.conversation_id);
  const payloadSessionId = stringValue(payload.session_id);
  let conversationId = payloadConversationId;
  let sessionId = payloadSessionId;
  let condition: ExplanationType | null = null;

  if (conversationId) {
    const { data: conversation, error } = await supabase
      .from("conversations")
      .select("id,session_id,condition")
      .eq("id", conversationId)
      .maybeSingle();
    if (error) throw error;
    sessionId = sessionId ?? stringValue(conversation?.session_id);
    condition = conditionFromUnknown(conversation?.condition);
  }

  if (!condition && conversationId) {
    const { data: row, error } = await supabase
      .from("experiment_sessions")
      .select("condition")
      .eq("conversation_id", conversationId)
      .maybeSingle();
    if (error) throw error;
    condition = conditionFromUnknown(row?.condition);
  }

  if (!condition && sessionId) {
    const { data: row, error } = await supabase
      .from("experiment_sessions")
      .select("condition")
      .eq("session_id", sessionId)
      .order("assigned_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    condition = conditionFromUnknown(row?.condition);
  }

  if (!condition) {
    condition = await assignBalancedCondition(supabase);
  }

  const assignment = getPromptMetadata(condition, conversationId, sessionId);
  await persistExperimentAssignment(supabase, assignment);
  return assignment;
}

function getPromptMetadata(condition: ExplanationType, conversationId: string | null, sessionId: string | null): ExperimentAssignment {
  const config = PROMPT_CONFIG[condition];
  return {
    condition,
    conversationId,
    sessionId,
    promptName: config.promptName,
    promptVersion: PROMPT_VERSION,
    llmModel: Deno.env.get("OPENAI_MODEL") ?? OPENAI_CHAT_MODEL,
  };
}

async function assignBalancedCondition(supabase: SupabaseClient): Promise<ExplanationType> {
  const { data, error } = await supabase
    .from("experiment_sessions")
    .select("session_id")
    .limit(10000);
  if (error) throw error;

  const sessionCount = new Set((data ?? []).map((row) => stringValue(row.session_id)).filter(Boolean)).size;
  return CONDITIONS[sessionCount % CONDITIONS.length];
}

async function persistExperimentAssignment(supabase: SupabaseClient, assignment: ExperimentAssignment) {
  if (assignment.conversationId) {
    const { error: conversationError } = await supabase
      .from("conversations")
      .update({ condition: assignment.condition })
      .eq("id", assignment.conversationId);
    if (conversationError) throw conversationError;
  }

  if (!assignment.sessionId || !assignment.conversationId) return;

  const { error } = await supabase.from("experiment_sessions").upsert(
    {
      session_id: assignment.sessionId,
      conversation_id: assignment.conversationId,
      condition: assignment.condition,
      explanation_type: assignment.condition,
      recommendation_engine: RECOMMENDATION_ENGINE,
      model_version: MODEL_VERSION,
      prompt_name: assignment.promptName,
      prompt_version: assignment.promptVersion,
      llm_model: assignment.llmModel,
      metadata: { assigned_by: "aromatique-chat", prompt_version: assignment.promptVersion },
    },
    { onConflict: "conversation_id" },
  );
  if (error) throw error;
}

async function persistFamiliarity(supabase: SupabaseClient, assignment: ExperimentAssignment, familiarity: FamiliarityLevel) {
  if (!assignment.conversationId && !assignment.sessionId) return;

  let query = supabase
    .from("experiment_sessions")
    .select("metadata")
    .limit(1);

  query = assignment.conversationId
    ? query.eq("conversation_id", assignment.conversationId)
    : query.eq("session_id", assignment.sessionId);

  const { data: row, error: readError } = await query.maybeSingle();
  if (readError) throw readError;

  const existingMetadata = row?.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
    ? row.metadata as Record<string, unknown>
    : {};

  let updateQuery = supabase
    .from("experiment_sessions")
    .update({
      familiarity,
      metadata: {
        ...existingMetadata,
        familiarity,
        familiarity_recorded_at: new Date().toISOString(),
      },
    });

  updateQuery = assignment.conversationId
    ? updateQuery.eq("conversation_id", assignment.conversationId)
    : updateQuery.eq("session_id", assignment.sessionId);

  const { error: updateError } = await updateQuery;
  if (updateError) throw updateError;
}

async function resolveExcludedProductIds(supabase: SupabaseClient, conversationId: string | null, payload: Record<string, unknown>) {
  const excluded = new Set<string>();

  for (const productId of stringArray(payload.exclude_product_ids)) {
    excluded.add(productId);
  }

  if (!conversationId) return excluded;

  const { data, error } = await supabase
    .from("recommendations")
    .select("products,recommendations")
    .eq("conversation_id", conversationId);
  if (error) throw error;

  for (const row of data ?? []) {
    collectProductIds(row?.recommendations, excluded);
    collectProductIds(row?.products, excluded);
  }

  return excluded;
}

function collectProductIds(value: unknown, target: Set<string>) {
  if (!Array.isArray(value)) return;

  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const productId = stringValue(record.product_id) ?? stringValue(record.id);
    if (productId) target.add(productId);
  }
}

async function buildChatSystemPrompt(assignment: ExperimentAssignment) {
  const prompt = await loadConditionPrompt(assignment.condition);
  return `${prompt}

Runtime context:
- You are in PHASE 1 conversation mode.
- Keep the assigned style for condition ${assignment.condition} from the first response through the end of the session.
- Do not recommend product names in chat mode.
- Ask one concise question per turn unless the user asks for clarification.
- When enough preference context has been collected, invite the user to click the recommendation button.
- Never reveal the internal condition label, prompt file name, or experiment assignment.
- Reply with conversational prose only. Never emit JSON, code fences, or a
  <preference_extracted> block: chat replies are streamed straight to the
  participant, so there is no silent channel and anything you write is seen.
  The backend extracts preferences with its own separate request, so nothing is
  lost by leaving them out here.`;
}

async function loadConditionPrompt(condition: ExplanationType) {
  const { promptName, fallbackStyle } = PROMPT_CONFIG[condition];
  if (PROMPT_CACHE.has(promptName)) return PROMPT_CACHE.get(promptName)!;

  try {
    const prompt = await Deno.readTextFile(new URL(`./prompts/${promptName}`, import.meta.url));
    PROMPT_CACHE.set(promptName, prompt);
    return prompt;
  } catch (error) {
    console.error("Failed to load condition prompt", promptName, error);
    const fallback = EMBEDDED_PROMPTS[promptName] ?? `You are Aromatique AI. ${fallbackStyle}`;
    PROMPT_CACHE.set(promptName, fallback);
    return fallback;
  }
}

async function explainRecommendationsWithGPT(
  assignment: ExperimentAssignment,
  profile: PreferenceProfile,
  recommendations: RecommendationOutput[],
): Promise<GptExplanationResult> {
  const key = Deno.env.get("OPENAI_API_KEY");
  const input = buildExplanationInput(assignment, profile, recommendations);

  if (!key) {
    return {
      summary: null,
      reasonsByProductId: new Map(),
      reasonsByRank: new Map(),
      payload: { status: "fallback_no_openai_key", input },
    };
  }

  try {
    const prompt = await loadConditionPrompt(assignment.condition);
    const resp = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: assignment.llmModel,
        messages: [
          {
            role: "system",
            content: `${prompt}

Runtime API constraints:
- You are generating recommendation explanations for condition ${assignment.condition}.
- Use only the provided products and KG paths.
- Return only valid JSON with this shape:
{"summary":"string","recommendations":[{"rank":1,"product_id":"string","reason":"string"}]}
- Keep each reason in Bahasa Indonesia, 2-3 concise sentences.
- Do not add products, prices, claims, or facts that are not present in the input.`,
          },
          { role: "user", content: JSON.stringify(input) },
        ],
        response_format: { type: "json_object" },
        temperature: 0.35,
        max_tokens: 1000,
      }),
    });

    if (!resp.ok) {
      const text = await resp.text();
      console.error("OpenAI explanation error", resp.status, text);
      return { summary: null, reasonsByProductId: new Map(), reasonsByRank: new Map(), payload: { status: "fallback_openai_error", input, error: text } };
    }

    const data = await resp.json();
    const content = data?.choices?.[0]?.message?.content;
    const parsed = parseJsonObject(content);
    const reasonsByProductId = new Map<string, string>();
    const reasonsByRank = new Map<string, string>();

    if (parsed && typeof parsed === "object") {
      const output = parsed as Record<string, unknown>;
      const productIdsByName = new Map(recommendations.map((recommendation) => [normalize(recommendation.product_name), recommendation.product_id]));
      const rows = Array.isArray(output.recommendations)
        ? output.recommendations
        : Array.isArray(output.recommended_products)
        ? output.recommended_products
        : [];
      for (const row of rows) {
        if (!row || typeof row !== "object") continue;
        const record = row as Record<string, unknown>;
        const reason = typeof record.reason === "string"
          ? record.reason.trim()
          : typeof record.explanation === "string"
          ? record.explanation.trim()
          : "";
        if (!reason) continue;
        const productId = stringValue(record.product_id) ?? productIdsByName.get(normalize(stringValue(record.product_name) ?? ""));
        const rank = typeof record.rank === "number" ? String(record.rank) : stringValue(record.rank);
        if (productId) reasonsByProductId.set(productId, reason);
        if (rank) reasonsByRank.set(rank, reason);
      }

      return {
        summary: typeof output.summary === "string" && output.summary.trim() ? output.summary.trim() : null,
        reasonsByProductId,
        reasonsByRank,
        payload: {
          status: reasonsByProductId.size > 0 || reasonsByRank.size > 0 ? "gpt" : "fallback_invalid_gpt_output",
          input,
          output,
        },
      };
    }

    return { summary: null, reasonsByProductId, reasonsByRank, payload: { status: "fallback_parse_error", input, raw: content } };
  } catch (error) {
    console.error("Explanation generation failed", error);
    return {
      summary: null,
      reasonsByProductId: new Map(),
      reasonsByRank: new Map(),
      payload: { status: "fallback_exception", input, error: error instanceof Error ? error.message : String(error) },
    };
  }
}

function buildExplanationInput(
  assignment: ExperimentAssignment,
  profile: PreferenceProfile,
  recommendations: RecommendationOutput[],
) {
  return {
    condition: assignment.condition,
    user_preference_summary: profile.summary,
    extracted_preferences: profile.nlu,
    prompt_name: assignment.promptName,
    recommendation_engine: RECOMMENDATION_ENGINE,
    model_version: MODEL_VERSION,
    recommendations: recommendations.map((recommendation) => ({
      rank: recommendation.rank,
      product_id: recommendation.product_id,
      product_name: recommendation.product_name,
      olfactory_family: recommendation.olfactory_family,
      main_accords: recommendation.main_accords,
      visual_note: recommendation.visual_note,
      revolutionize: recommendation.revolutionize,
      match_score: recommendation.match_score,
      kg_path: recommendation.kg_path,
    })),
  };
}

async function persistRecommendationBatch(
  supabase: SupabaseClient,
  payload: Record<string, unknown>,
  assignment: ExperimentAssignment,
  recommendations: RecommendationOutput[],
  summary: string,
  explanationPayload: Record<string, unknown>,
) {
  if (!assignment.conversationId) return null;

  const batchIndex = await resolveBatchIndex(supabase, assignment.conversationId, payload.batch_index);
  const kgPaths = recommendations.map((recommendation) => ({
    product_id: recommendation.product_id,
    kg_path: recommendation.kg_path,
  }));

  const { data, error } = await supabase
    .from("recommendations")
    .insert({
      conversation_id: assignment.conversationId,
      batch_index: batchIndex,
      products: recommendations,
      recommendations,
      summary,
      kg_paths: kgPaths,
      explanation_type: assignment.condition,
      recommendation_engine: RECOMMENDATION_ENGINE,
      model_version: MODEL_VERSION,
      prompt_name: assignment.promptName,
      prompt_version: assignment.promptVersion,
      llm_model: assignment.llmModel,
      explanation_payload: explanationPayload,
    })
    .select("id")
    .single();

  if (error) throw error;
  return stringValue(data?.id);
}

// Mengembalikan batch terakhir bila belum ada pesan user yang masuk setelah
// batch itu dibuat, atau null bila rekomendasi memang perlu dibuat ulang.
// Waktu pembanding sama-sama berasal dari now() di database, jadi tidak
// terpengaruh jam perangkat partisipan.
async function findLockedRecommendationBatch(supabase: SupabaseClient, conversationId: string | null) {
  if (!conversationId) return null;

  const { data: batch, error: batchError } = await supabase
    .from("recommendations")
    .select("id,batch_index,products,recommendations,summary,explanation_type,recommendation_engine,model_version,prompt_name,prompt_version,llm_model,explanation_payload,created_at")
    .eq("conversation_id", conversationId)
    .order("batch_index", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (batchError) throw batchError;
  if (!batch) return null;

  const { data: newerMessage, error: messageError } = await supabase
    .from("messages")
    .select("id")
    .eq("conversation_id", conversationId)
    .eq("role", "user")
    .gt("created_at", batch.created_at)
    .limit(1)
    .maybeSingle();
  if (messageError) throw messageError;
  if (newerMessage) return null;

  const recommendations = batch.recommendations ?? batch.products ?? [];
  return {
    recommendations,
    products: recommendations,
    summary: batch.summary,
    recommendation_engine: batch.recommendation_engine ?? RECOMMENDATION_ENGINE,
    model_version: batch.model_version ?? MODEL_VERSION,
    condition: batch.explanation_type,
    explanation_type: batch.explanation_type,
    prompt_name: batch.prompt_name,
    prompt_version: batch.prompt_version,
    llm_model: batch.llm_model,
    explanation_payload: batch.explanation_payload,
    recommendation_id: batch.id,
    batch_index: batch.batch_index,
    reused: true,
  };
}

async function resolveBatchIndex(supabase: SupabaseClient, conversationId: string, value: unknown) {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;

  const { data, error } = await supabase
    .from("recommendations")
    .select("batch_index")
    .eq("conversation_id", conversationId)
    .order("batch_index", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return (typeof data?.batch_index === "number" ? data.batch_index : 0) + 1;
}

function productTerms(product: ProductRow) {
  return unique([
    ...(product.accords ?? []),
    ...(product.visual_notes ?? []),
    product.main_accords ?? "",
    product.visual_note ?? "",
    product.olfactory_family ?? "",
  ].flatMap((value) => splitTerms(value)).map(normalize).filter(Boolean));
}

function splitTerms(value: string) {
  return value.split(/,|\/|;/g).map((term) => term.trim()).filter(Boolean);
}

function buildCatalogVocabulary(products: ProductRow[]) {
  const terms = new Set<string>();
  for (const product of products) {
    productTerms(product).forEach((term) => terms.add(term));
  }
  return terms;
}

function normalizeTermsToVocabulary(values: string[], vocabulary: Set<string>) {
  const normalized = new Set<string>();
  const vocab = Array.from(vocabulary);

  for (const value of values) {
    const term = normalize(value);
    if (!term) continue;
    if (vocabulary.has(term)) {
      normalized.add(term);
      continue;
    }

    const close = vocab.find((candidate) => candidate.includes(term) || term.includes(candidate));
    if (close) normalized.add(close);
  }

  return Array.from(normalized);
}

function isNegativeMention(text: string, alias: string) {
  const index = text.indexOf(alias);
  if (index < 0) return false;
  const context = text.slice(Math.max(0, index - 36), Math.min(text.length, index + alias.length + 16));
  return /\b(tidak|jangan|hindari|avoid|nggak|ngga|gak|ga|kurang suka|terlalu)\b/.test(context);
}

function parseJsonObject(content: unknown): unknown | null {
  if (typeof content !== "string") return null;
  const trimmed = content.trim().replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();

  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function stringArray(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean);
}

function normalizeIntensity(value: unknown): NluProfile["intensity"] {
  const normalized = typeof value === "string" ? normalize(value) : "";
  if (["light", "ringan", "soft", "subtle"].includes(normalized)) return "light";
  if (["moderate", "sedang", "medium", "natural"].includes(normalized)) return "moderate";
  if (["strong", "kuat", "intense", "bold"].includes(normalized)) return "strong";
  return "unknown";
}

function normalizeFamiliarity(value: unknown): FamiliarityLevel | null {
  const normalized = typeof value === "string" ? normalize(value) : "";
  if (["pemula", "beginner", "awam"].includes(normalized)) return "pemula";
  if (["penggemar", "enthusiast", "intermediate"].includes(normalized)) return "penggemar";
  if (["kolektor", "collector", "expert"].includes(normalized)) return "kolektor";
  return null;
}

function conditionFromUnknown(value: unknown): ExplanationType | null {
  return typeof value === "string" && CONDITIONS.includes(value as ExplanationType) ? value as ExplanationType : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function sanitizeMessages(messages: unknown[]): Msg[] {
  return messages
    .filter((message): message is Msg => {
      if (!message || typeof message !== "object") return false;
      const record = message as Record<string, unknown>;
      return (record.role === "user" || record.role === "assistant") && typeof record.content === "string";
    })
    .map((message) => ({ role: message.role, content: message.content }));
}

function normalize(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function unique<T>(items: T[]) {
  return Array.from(new Set(items));
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
