CREATE TABLE task_quick_adds (
  task_id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  original_text text NOT NULL,
  tokens jsonb NOT NULL,
  parser_version text NOT NULL,
  locale text NOT NULL,
  reference_instant timestamptz NOT NULL,
  timezone text NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT task_quick_adds_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT task_quick_adds_fields_check CHECK (length(original_text) BETWEEN 1 AND 2000 AND locale IN ('pl', 'en') AND jsonb_typeof(tokens) = 'array' AND length(parser_version) BETWEEN 1 AND 20)
);
