-- Menambahkan kuesioner versi 2 ke view ekspor dataset penelitian.
--
-- Sejak 27 Desember 2026 kuesioner berisi delapan butir baru dengan skala
-- 7 poin: TR1-TR4 (kepercayaan) dan PIN1-PIN4 (niat pembelian). Butir versi 1
-- (T1, T2, PI1, PI2, U1, U2, S1, S2; skala 5 poin) memakai kode berbeda dan
-- tetap dibaca kolom lamanya, jadi kedua instrumen tidak pernah tercampur di
-- satu kolom. Untuk sesi versi 2 kolom lama bernilai NULL, dan sebaliknya.
--
-- model_version dan recommendation_engine dari batch rekomendasi terakhir ikut
-- ditambahkan, supaya dataset baru (orde-2 dengan kuesioner versi 2) bisa
-- difilter dan diverifikasi langsung dari ekspor tanpa join ke tabel lain.
--
-- Kolom baru ditaruh di akhir: CREATE OR REPLACE VIEW hanya boleh menambah
-- kolom di belakang, dan urutan kolom ekspor yang sudah ada tidak berubah.
-- Selebihnya definisi ini sama persis dengan 20261011000000.

CREATE OR REPLACE VIEW research_dataset AS
WITH first_assistant_msg AS (
  SELECT DISTINCT ON (conversation_id)
    conversation_id, id AS first_msg_id
  FROM messages
  WHERE role = 'assistant'
  ORDER BY conversation_id, created_at ASC
),
familiarity_answer_msg AS (
  SELECT DISTINCT ON (conversation_id)
    conversation_id, id AS familiarity_msg_id, created_at AS familiarity_timestamp
  FROM messages
  WHERE role = 'user'
    AND (
      LOWER(content) LIKE '%pemula%' OR
      LOWER(content) LIKE '%penggemar%' OR
      LOWER(content) LIKE '%kolektor%'
    )
  ORDER BY conversation_id, created_at ASC
),
msg_count AS (
  SELECT m.conversation_id, COUNT(*) AS message_count
  FROM messages m
  JOIN familiarity_answer_msg fm ON fm.conversation_id = m.conversation_id
  WHERE m.created_at > fm.familiarity_timestamp
  GROUP BY m.conversation_id
),
-- Dua pengecualian di bawah adalah data uji, bukan partisipan.
valid_convs AS (
  SELECT c.id AS conversation_id
  FROM conversations c
  JOIN experiment_sessions es ON es.conversation_id = c.id
  LEFT JOIN msg_count mc ON mc.conversation_id = c.id
  WHERE c.condition IS NOT NULL
    AND c.session_id != 'codex-integration-test-1778630494'
    AND c.id != 'f96404df-baf9-45a7-940c-dd14d8ab01b7'
    AND COALESCE(mc.message_count, 0) >= 6
    AND es.familiarity IS NOT NULL
    AND EXISTS (SELECT 1 FROM feedback f WHERE f.conversation_id = c.id)
),
chat_history AS (
  SELECT
    m.conversation_id,
    JSON_AGG(
      JSON_BUILD_OBJECT('role', m.role, 'content', m.content)
      ORDER BY m.created_at
    ) AS chat_history
  FROM messages m
  JOIN first_assistant_msg fa ON fa.conversation_id = m.conversation_id
  JOIN familiarity_answer_msg fm ON fm.conversation_id = m.conversation_id
  WHERE m.id != fa.first_msg_id
    AND m.id != fm.familiarity_msg_id
  GROUP BY m.conversation_id
),
latest_rec AS (
  SELECT DISTINCT ON (conversation_id)
    conversation_id, products, summary, model_version, recommendation_engine
  FROM recommendations
  ORDER BY conversation_id, batch_index DESC
),
regenerated AS (
  SELECT conversation_id,
    CASE WHEN MAX(batch_index) > 1 THEN true ELSE false END AS regenerated
  FROM recommendations
  GROUP BY conversation_id
),
latest_feedback AS (
  SELECT DISTINCT ON (conversation_id)
    conversation_id, answers, response_times, created_at AS feedback_time
  FROM feedback
  ORDER BY conversation_id, created_at DESC
)
SELECT
  c.session_id,
  c.id AS conversation_id,
  es.id AS condition_id,
  c.condition AS condition_type,
  es.familiarity AS familiarity_level,
  c.created_at AS conversation_start,
  lf.feedback_time AS conversation_end,
  ch.chat_history,
  lr.summary AS preference_summary,
  mc.message_count,
  (
    SELECT JSON_AGG(
      JSON_BUILD_OBJECT(
        'rank', (p->>'rank')::int,
        'product_name', p->>'product_name',
        'olfactory_family', p->>'olfactory_family',
        'main_accords', p->>'main_accords',
        'reason', p->>'reason'
      ) ORDER BY (p->>'rank')::int
    )
    FROM jsonb_array_elements(lr.products) AS p
  ) AS recommended_products,
  COALESCE(rg.regenerated, false) AS regenerated,
  (lf.answers->>'T1')::int  AS feedback_T1,
  (lf.answers->>'T2')::int  AS feedback_T2,
  (lf.answers->>'PI1')::int AS feedback_PI1,
  (lf.answers->>'PI2')::int AS feedback_PI2,
  (lf.answers->>'U1')::int  AS feedback_U1,
  (lf.answers->>'U2')::int  AS feedback_U2,
  (lf.answers->>'S1')::int  AS feedback_S1,
  (lf.answers->>'S2')::int  AS feedback_S2,
  (lf.answers->>'smelled_fragrance')::boolean AS smelled_fragrance,
  lf.response_times,
  (lf.response_times->>'total_ms')::int AS questionnaire_total_ms,
  (lf.response_times->>'onset_ms')::int AS questionnaire_onset_ms,
  -- Penanda kualitas data: produk 1 dan 2 memakai penjelasan yang sama.
  COALESCE(
    (lr.products->0->>'reason') = (lr.products->1->>'reason'),
    false
  ) AS duplicate_explanation,
  -- Kuesioner versi 2. Jawaban versi 1 tidak punya kedua key penanda ini,
  -- sehingga terbaca sebagai versi 1 dengan skala 5 poin.
  COALESCE((lf.answers->>'questionnaire_version')::int, 1) AS questionnaire_version,
  COALESCE((lf.answers->>'scale_points')::int, 5) AS scale_points,
  (lf.answers->>'TR1')::int  AS feedback_TR1,
  (lf.answers->>'TR2')::int  AS feedback_TR2,
  (lf.answers->>'TR3')::int  AS feedback_TR3,
  (lf.answers->>'TR4')::int  AS feedback_TR4,
  (lf.answers->>'PIN1')::int AS feedback_PIN1,
  (lf.answers->>'PIN2')::int AS feedback_PIN2,
  (lf.answers->>'PIN3')::int AS feedback_PIN3,
  (lf.answers->>'PIN4')::int AS feedback_PIN4,
  -- Engine yang menghasilkan rekomendasi terakhir. Sesi sebelum 27 Desember
  -- 2026 memakai kgat_baseline_epoch69_v1, sesudahnya p1_order2_tfidf_v3.
  lr.model_version,
  lr.recommendation_engine
FROM valid_convs v
JOIN conversations c ON c.id = v.conversation_id
JOIN experiment_sessions es ON es.conversation_id = v.conversation_id
LEFT JOIN chat_history ch ON ch.conversation_id = v.conversation_id
LEFT JOIN latest_rec lr ON lr.conversation_id = v.conversation_id
LEFT JOIN regenerated rg ON rg.conversation_id = v.conversation_id
LEFT JOIN latest_feedback lf ON lf.conversation_id = v.conversation_id
LEFT JOIN msg_count mc ON mc.conversation_id = v.conversation_id
ORDER BY c.condition, c.created_at;
