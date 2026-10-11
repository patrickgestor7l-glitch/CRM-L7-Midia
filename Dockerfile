# CRM L7 — imagem de produção.
# Node 22 (>=22.6) roda TypeScript direto via --experimental-strip-types.
FROM node:22-slim

WORKDIR /app

# Dependências primeiro (melhor cache). Instala tudo (inclui vite p/ build do web).
COPY package*.json ./
RUN npm ci

# Código e build do frontend.
COPY . .
RUN npx vite build web --emptyOutDir

# O servidor conecta SEMPRE como crm_app (DATABASE_URL). A URL administrativa,
# quando presente, é usada só pelo entrypoint para migrar/provisionar.
ENV PORT=3000
EXPOSE 3000

RUN chmod +x deploy/entrypoint.sh
CMD ["./deploy/entrypoint.sh"]
