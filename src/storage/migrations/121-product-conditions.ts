export const productConditions = {
  version: 121,
  name: 'product-conditions',
  sql: `
CREATE TABLE product_conditions (
  job_id INTEGER PRIMARY KEY REFERENCES queue_jobs(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  previous_answer INTEGER REFERENCES web_product_lists(answer_id),
  decision TEXT CHECK(decision IS NULL OR (json_valid(decision) AND json_extract(decision,'$.kind') IN ('allowed','clarify','unavailable')))
) STRICT;
CREATE INDEX product_conditions_prior ON product_conditions(previous_answer);
CREATE TRIGGER product_conditions_done AFTER UPDATE OF state ON queue_jobs WHEN NEW.state='terminal' BEGIN
  DELETE FROM product_conditions WHERE job_id=NEW.id;
END;
-- Новая подтверждённая реплика меняет условия. Обычный переход этапа оставляет попытку на месте.
CREATE TRIGGER product_conditions_amend AFTER UPDATE OF clarification_id ON long_tasks
WHEN NEW.clarification_id IS NOT NULL AND NEW.clarification_id IS NOT OLD.clarification_id BEGIN
  DELETE FROM product_conditions WHERE job_id=NEW.job_id;
END;
-- Убираем разрешение, сохраняя отметку израсходованной попытки до конца задания.
CREATE TRIGGER product_conditions_revoke BEFORE DELETE ON web_product_lists BEGIN
  UPDATE product_conditions SET previous_answer=NULL,decision='{"kind":"unavailable"}' WHERE previous_answer=OLD.answer_id;
END;
`,
} as const;
