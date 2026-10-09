/** npm run db:seed — popula a demonstração se o banco ainda não tiver dados demo. */
import { provisionarTudo } from '../server/db/provisionamento.ts';
import { popularDemo } from '../seed/demo.ts';
import { log, prepararBanco } from './ambiente.ts';

const banco = await prepararBanco();
try {
  await provisionarTudo({
    adminUrl: banco.adminUrl, nomeBanco: banco.nomeBanco, senhaApp: banco.senhaApp, pastaMigracoes: 'db/migrations', log,
  });
  await popularDemo(banco.adminUrlNoBanco, log);
} finally {
  await banco.embutido?.parar();
}
