-- Free demo history: each exchange (question, answer) with when, where from and which site embedded it.
CREATE SCHEMA IF NOT EXISTS verxl;

CREATE TABLE IF NOT EXISTS verxl.demo_requests (
    id bigserial PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now(),
    ip text,
    country text,
    region text,
    city text,
    site text,          -- verxl.com / simonhavlik.com / other hostname / unknown
    origin text,
    user_agent text,
    model text,
    prompt text,        -- visitor's last message (max 4000 chars)
    response text,      -- model's answer (max 20000 chars)
    outcome text        -- ok / rate_limited / upstream_error / upstream_failed
);
CREATE INDEX IF NOT EXISTS demo_requests_created_at ON verxl.demo_requests (created_at DESC);
CREATE INDEX IF NOT EXISTS demo_requests_ip ON verxl.demo_requests (ip);
