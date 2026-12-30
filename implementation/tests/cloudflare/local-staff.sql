-- Local test accounts only. These passwords are public test fixtures.
INSERT INTO staff (id, email, password_hash, full_name, role) VALUES
  ('cf-local-owner', 'owner@example.invalid', 'pbkdf2-sha256$fd91ec3d9ff0482de63fe2a2faee2323$1ccdb38b38383371255470e31cd4f0b4a62a704f93e20e626c746a479867774a', 'Local Owner', 'owner'),
  ('cf-local-tailor', 'tailor@example.invalid', 'pbkdf2-sha256$4cda06c6e9f6be85694e139b534cc5eb$fff928affe01cb68b9b124dc0ec160a470af700977918b693d0655989ca83453', 'Local Tailor', 'tailor')
ON CONFLICT (id) DO NOTHING;
