import type { Cliente } from '../db/conexao.ts';
import type { PipelineDTO, UsuarioDTO } from '../compartilhado/tipos.ts';
import { ErroHttp } from '../http/roteador.ts';

export async function pipelinePadrao(c: Cliente): Promise<PipelineDTO> {
  const p = await c.query<{ id: string; nome: string }>(
    'SELECT id, nome FROM pipeline WHERE padrao ORDER BY criado_em LIMIT 1',
  );
  const pipeline = p.rows[0];
  if (!pipeline) throw new ErroHttp(409, 'sem_pipeline', 'Esta empresa ainda não tem um funil configurado.');
  const etapas = await c.query<{ id: string; nome: string; ordem: number; cor: string }>(
    'SELECT id, nome, ordem, cor FROM etapa WHERE pipeline_id = $1 ORDER BY ordem',
    [pipeline.id],
  );
  const motivos = await c.query<{ id: string; nome: string }>(
    'SELECT id, nome FROM motivo_perda WHERE ativo ORDER BY ordem, nome',
  );
  return { id: pipeline.id, nome: pipeline.nome, etapas: etapas.rows, motivosPerda: motivos.rows };
}

export async function listarUsuarios(c: Cliente): Promise<UsuarioDTO[]> {
  const r = await c.query<UsuarioDTO>(
    'SELECT id, nome, email, papel FROM usuario WHERE ativo ORDER BY nome',
  );
  return r.rows;
}
