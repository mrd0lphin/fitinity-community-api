ALTER TABLE users ADD COLUMN username VARCHAR(30);

-- Identificadores iniciais não usam nenhuma parte do e-mail das contas existentes.
UPDATE users SET username = 'fitinity_' || id::text;

ALTER TABLE users
  ALTER COLUMN username SET NOT NULL,
  ALTER COLUMN username SET DEFAULT ('fitinity_' || substr(md5(random()::text), 1, 16)),
  ADD CONSTRAINT users_username_format CHECK (
    username = lower(username) AND username ~ '^[a-z0-9_][a-z0-9._]{1,28}[a-z0-9_]$'
  ),
  ADD CONSTRAINT users_username_key UNIQUE (username);
