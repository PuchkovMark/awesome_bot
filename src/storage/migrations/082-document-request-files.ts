export const documentRequestFiles = {
  version: 82,
  name: 'document-request-files',
  sql: `
CREATE TABLE document_request_files (
 job_id INTEGER NOT NULL REFERENCES document_requests(job_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL CHECK(ordinal IN (0,1)),
 filename TEXT NOT NULL,
 bytes BLOB NOT NULL,
 attachment TEXT,
 PRIMARY KEY(job_id,ordinal),
 UNIQUE(job_id,filename)
) STRICT;
INSERT INTO document_request_files(job_id,ordinal,filename,bytes,attachment)
 SELECT job_id,0,filename,result_bytes,attachment FROM document_requests
 WHERE filename IS NOT NULL AND result_bytes IS NOT NULL;
ALTER TABLE document_requests DROP COLUMN filename;
ALTER TABLE document_requests DROP COLUMN result_bytes;
ALTER TABLE document_requests DROP COLUMN attachment;
`,
} as const;
