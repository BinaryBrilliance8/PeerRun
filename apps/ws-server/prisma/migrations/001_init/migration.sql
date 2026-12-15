CREATE TABLE rooms (
  id uuid PRIMARY KEY,
  salt text NOT NULL,
  seq integer NOT NULL DEFAULT 0 CHECK (seq >= 0),
  snapshot bytea NOT NULL CHECK (octet_length(snapshot) <= 368640),
  expires_at timestamptz NOT NULL
);
CREATE INDEX rooms_expiry ON rooms (expires_at);
