UPDATE task
SET document = json_set(document, '$.status',
  CASE json_extract(document, '$.completed') WHEN 1 THEN 'completed' ELSE 'planned' END)
WHERE json_extract(document, '$.status') IS NULL;
