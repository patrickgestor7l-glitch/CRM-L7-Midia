#!/bin/sh
# Entrypoint de produção: provisiona o banco, garante a empresa/admin e sobe o CRM.
# Tudo idempotente — pode reiniciar o container quantas vezes quiser.
set -e

echo "→ provisionando roles/banco e aplicando migrações..."
node --experimental-strip-types scripts/migrate.ts

if [ -n "$ADMIN_EMAIL" ]; then
  echo "→ garantindo empresa e usuário admin..."
  node --experimental-strip-types scripts/criar-empresa.ts
fi

echo "→ iniciando o CRM..."
exec node --experimental-strip-types server/main.ts
