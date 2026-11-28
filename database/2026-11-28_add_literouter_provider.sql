-- Add LiteRouter (free tier) as a provider in verxl's dynamic model catalog.
-- Models appear in /v1/models and route through findCatalogModel() -> providers.base_url.
-- Run on charizard:  sudo -u postgres psql -d kiam -f 2026-11-28_add_literouter_provider.sql
-- NOTE: LiteRouter free tier = 200 requests/hour, 600 per 4 h, 1 concurrent, 7 s cooldown,
--       shared by EVERY verxl caller using this row. Context measured 2026-11-27: ≥128k tokens, no summarization.
-- Replace <LITEROUTER_API_KEY> before running (kept out of git on purpose).

INSERT INTO verxl.providers
  (id, name, base_url, api_key, is_official_bridge, status, models_config, fallbacks, created_at)
VALUES
  ('literouter-free-01',
   'LiteRouter (free tier)',
   'https://api.literouter.com/v1',
   '<LITEROUTER_API_KEY>',
   true,
   'ACTIVE',
   '[
     {"model_id": "deepseek-v4.1-flash:free", "context_window": 131072, "prompt_rate": 0, "completion_rate": 0, "cached_prompt_rate": 0,
      "allow_thinking": true, "allow_temperature": true, "allow_tools": true},
     {"model_id": "qwen3.8-27b:free", "context_window": 131072, "prompt_rate": 0, "completion_rate": 0, "cached_prompt_rate": 0,
      "allow_thinking": true, "allow_temperature": true, "allow_tools": true},
     {"model_id": "glm-5.3-flash:free", "context_window": 131072, "prompt_rate": 0, "completion_rate": 0, "cached_prompt_rate": 0,
      "allow_thinking": true, "allow_temperature": true, "allow_tools": true}
   ]'::jsonb,
   '[]'::jsonb,
   now())
ON CONFLICT (id) DO UPDATE
  SET base_url = EXCLUDED.base_url, models_config = EXCLUDED.models_config, status = 'ACTIVE';
