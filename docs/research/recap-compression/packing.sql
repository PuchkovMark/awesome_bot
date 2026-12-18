-- Только для чтения на доступной беседе VK за одни местные сутки.
-- :chat_id, :from_ms включительно, :to_ms исключительно. Смена смещения UTC
-- внутри дня здесь не моделируется. Считаем число первых обращений, без повторов.
-- 742 единицы занимает запрос с пустым массивом для даты 2026-12-15 и +03:00.
-- Измерено estimateRequestInput для основной инструкции фрагмента (> 8 строк).
WITH RECURSIVE
sizes AS (
  SELECT row_number() OVER (ORDER BY m.id) AS pos, m.timestamp AS ts, m.id AS seq,
    CASE WHEN trim(replace(replace(m.text,'О','о'),'К','к'), ' '||char(10)||char(9)||char(13))
              IN ('','+','👍','ок') THEN 0
    ELSE length(CAST(json_array(
      CASE WHEN m.timestamp%1000=0 THEN '00:00:00'
           ELSE '00:00:00.'||rtrim(printf('%03d',m.timestamp%1000),'0') END,
      m.author_name, m.text) AS BLOB)) END AS bytes
  FROM recap_visible_messages m
  JOIN chats c USING(chat_id)
  JOIN chat_connections a USING(chat_id)
  LEFT JOIN history_retention_boundaries b
    ON b.chat_id=m.chat_id AND b.generation=a.generation
  WHERE m.chat_id=:chat_id AND c.enabled=1 AND m.purpose='conversation'
    AND m.chat_id LIKE 'vk:%' AND CAST(substr(m.chat_id,4) AS integer)>=2000000000
    AND m.id>coalesce(b.cleared_through,0)
    AND m.timestamp>max(coalesce(b.expired_through,-1),
        coalesce(unixepoch('now')*1000-(SELECT retention_ms FROM history_retention_policy WHERE singleton=1),-1))
    AND m.timestamp>=:from_ms AND m.timestamp<:to_ms
),
limits(budget) AS (VALUES (8000),(16000),(24000),(32000),(48000),(64000),(96000)),
frags(f) AS (VALUES (250),(500),(1500)),
ordered AS (
  SELECT f, row_number() OVER (PARTITION BY f ORDER BY (pos-1)/f,ts,seq) AS rn, bytes
  FROM sizes CROSS JOIN frags
),
pack(f,budget,rn,used,batches) AS (
  SELECT f,budget,0,0,0 FROM limits CROSS JOIN frags
  UNION ALL
  SELECT p.f,budget,r.rn,
    CASE WHEN (r.rn-1)%p.f=0 THEN r.bytes
         WHEN r.bytes=0 THEN used
         WHEN used=0 OR used+r.bytes+1>budget-742 THEN r.bytes ELSE used+1+r.bytes END,
    batches+(r.bytes>0 AND ((r.rn-1)%p.f=0 OR used=0 OR used+r.bytes+1>budget-742))
  FROM pack p JOIN ordered r ON r.f=p.f AND r.rn=p.rn+1
)
SELECT f, budget, max(rn) AS messages, (SELECT sum(bytes>0) FROM sizes) AS with_text,
       CASE WHEN (SELECT max(bytes) FROM sizes)<=budget-742
            THEN max(batches) END AS primary_calls
FROM pack WHERE rn>0 GROUP BY f,budget ORDER BY f,budget;
