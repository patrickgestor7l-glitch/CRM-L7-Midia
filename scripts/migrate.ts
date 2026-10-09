/** npm run db:migrate — provisiona roles/banco e aplica migrações pendentes. */
import { provisionarTudo } from '../server/db/provisionamento.ts';
import { log, prepararBanco } from './ambiente.ts';

const banco = await prepararBanco();
try {
  const aplicadas = await provisionarTudo({
    adminUrl: banco.adminUrl, nomeBanco: banco.nomeBanco, senhaApp: banco.senhaApp, pastaMigracoes: 'db/migrations', log,
  });
  log(aplicadas.length ? `${aplicadas.length} migração(ões) aplicada(s)` : 'banco já está atualizado');
} finally {
  await banco.embutido?.parar();
}
