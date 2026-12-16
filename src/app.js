import Fastify from 'fastify'
import { emitirToken, hashSenha, verificarToken } from './auth.js'
import {
  atualizarComponente,
  buscarComponente,
  criarBanco,
  criarComponente,
  importarComponentes,
  intervaloDoMes,
  listarComponentesPaginado,
  listarMovimentacoes,
  listarMovimentacoesGerais,
  movimentar,
  paraCsvComponentes,
  registrarMovimentacao,
  removerComponente,
  resolverPeriodoMovimentacoes,
  resumoCategorias,
  resumoEstoque,
  resumoMovimentacoes,
  validarComponente,
  validarMovimentacao,
} from './db.js'

const SEGREDO_PADRAO = 'dev-segredo-mude-em-producao'

export function buildApp({ caminhoBanco = ':memory:', segredo = SEGREDO_PADRAO } = {}) {
  const app = Fastify({ logger: false })
  const db = criarBanco(caminhoBanco)

  // Banco acessível para os testes/inspeção.
  app.decorate('db', db)

  async function autenticar(request, reply) {
    const cabecalho = request.headers.authorization ?? ''
    const token = cabecalho.startsWith('Bearer ') ? cabecalho.slice(7) : null
    const payload = token ? verificarToken(token, segredo) : null
    if (!payload) {
      reply.code(401).send({ erro: 'Não autorizado. Faça login para obter um token válido.' })
      return
    }
    request.usuario = payload.sub
  }

  app.get('/saude', async () => ({ status: 'ok', servico: 'fastify-estoque' }))

  app.post('/auth/login', async (request, reply) => {
    const { usuario, senha } = request.body ?? {}
    if (typeof usuario !== 'string' || typeof senha !== 'string') {
      return reply.code(400).send({ erro: 'Informe usuario e senha.' })
    }
    const linha = db.prepare('SELECT senha_hash FROM usuarios WHERE usuario = ?').get(usuario)
    if (!linha || linha.senha_hash !== hashSenha(usuario, senha)) {
      return reply.code(401).send({ erro: 'Usuário ou senha inválidos.' })
    }
    return { token: emitirToken({ sub: usuario }, segredo), usuario }
  })

  const protegido = { preHandler: autenticar }

  // Handlers das movimentações, compartilhados entre /componentes/:id/... (nome
  // atual no projeto) e o alias /itens/:id/... (mesmo contrato).
  async function listarMovimentacoesDoItem(request, reply, rotuloNaoEncontrado) {
    const componente = buscarComponente(db, Number(request.params.id))
    if (!componente) return reply.code(404).send({ erro: rotuloNaoEncontrado })
    return { movimentacoes: listarMovimentacoes(db, Number(request.params.id)) }
  }

  async function criarMovimentacaoDoItem(request, reply, rotuloNaoEncontrado) {
    const componente = buscarComponente(db, Number(request.params.id))
    if (!componente) return reply.code(404).send({ erro: rotuloNaoEncontrado })
    const erro = validarMovimentacao(request.body)
    if (erro) return reply.code(400).send({ erro })
    try {
      const movimentacao = registrarMovimentacao(db, Number(request.params.id), request.body)
      const atualizado = buscarComponente(db, Number(request.params.id))
      return reply.code(201).send({ ...movimentacao, componente: atualizado, item: atualizado })
    } catch (e) {
      return reply.code(e.statusCode ?? 400).send({ erro: e.message })
    }
  }

  app.get('/componentes', protegido, async (request) =>
    listarComponentesPaginado(db, {
      categoria: request.query.categoria,
      busca: request.query.busca,
      somenteBaixo: request.query.baixo === 'true',
      limite: request.query.limite,
      deslocamento: request.query.deslocamento,
    }),
  )

  app.post('/componentes', protegido, async (request, reply) => {
    const erro = validarComponente(request.body)
    if (erro) return reply.code(400).send({ erro })
    const criado = criarComponente(db, request.body)
    return reply.code(201).send(criado)
  })

  app.get('/estoque/resumo', protegido, async () => resumoEstoque(db))

  // Resumo mensal de movimentações: ?mes=AAAA-MM (padrão: mês atual em UTC).
  app.get('/resumo/movimentacoes', protegido, async (request, reply) => {
    const mes = request.query.mes ?? new Date().toISOString().slice(0, 7)
    if (!intervaloDoMes(mes)) {
      return reply.code(400).send({ erro: 'Parâmetro mes deve estar no formato AAAA-MM.' })
    }
    return resumoMovimentacoes(db, mes)
  })

  // Lista global de movimentações: ?tipo=entrada|saida&de=AAAA-MM-DD&ate=AAAA-MM-DD&itemId=
  app.get('/movimentacoes', protegido, async (request, reply) => {
    const periodo = resolverPeriodoMovimentacoes({
      tipo: request.query.tipo,
      de: request.query.de,
      ate: request.query.ate,
    })
    if (periodo.erro) return reply.code(400).send({ erro: periodo.erro })
    return {
      movimentacoes: listarMovimentacoesGerais(db, {
        ...periodo,
        componenteId: request.query.componenteId ?? request.query.itemId,
      }),
    }
  })

  app.get('/categorias', protegido, async () => ({ categorias: resumoCategorias(db) }))

  // Rota estática registrada antes de /componentes/:id para não colidir com o parâmetro.
  app.get('/componentes/exportar.csv', protegido, async (request, reply) => {
    const csv = paraCsvComponentes(db, {
      categoria: request.query.categoria,
      somenteBaixo: request.query.baixo === 'true',
    })
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="componentes.csv"')
      .send(csv)
  })

  app.post('/componentes/importar', protegido, async (request, reply) => {
    const itens = Array.isArray(request.body) ? request.body : request.body?.componentes
    try {
      const resultado = importarComponentes(db, itens)
      if (resultado.importados === 0) {
        return reply.code(400).send({ erro: 'Nenhum componente válido na importação.', ...resultado })
      }
      return reply.code(201).send(resultado)
    } catch (e) {
      return reply.code(400).send({ erro: e.message })
    }
  })

  app.get('/componentes/:id/movimentacoes', protegido, async (request, reply) =>
    listarMovimentacoesDoItem(request, reply, 'Componente não encontrado.'),
  )

  app.post('/componentes/:id/movimentacoes', protegido, async (request, reply) =>
    criarMovimentacaoDoItem(request, reply, 'Componente não encontrado.'),
  )

  // Alias /itens/:id/movimentacoes — mesmo contrato, prefixo genérico "itens".
  app.get('/itens/:id/movimentacoes', protegido, async (request, reply) =>
    listarMovimentacoesDoItem(request, reply, 'Item não encontrado.'),
  )

  app.post('/itens/:id/movimentacoes', protegido, async (request, reply) =>
    criarMovimentacaoDoItem(request, reply, 'Item não encontrado.'),
  )

  app.get('/componentes/:id', protegido, async (request, reply) => {
    const componente = buscarComponente(db, Number(request.params.id))
    if (!componente) return reply.code(404).send({ erro: 'Componente não encontrado.' })
    return componente
  })

  app.put('/componentes/:id', protegido, async (request, reply) => {
    const erro = validarComponente(request.body)
    if (erro) return reply.code(400).send({ erro })
    try {
      const atualizado = atualizarComponente(db, Number(request.params.id), request.body)
      if (!atualizado) return reply.code(404).send({ erro: 'Componente não encontrado.' })
      return atualizado
    } catch (e) {
      return reply.code(400).send({ erro: e.message })
    }
  })

  app.post('/componentes/:id/movimentar', protegido, async (request, reply) => {
    const delta = request.body?.delta
    try {
      const atualizado = movimentar(db, Number(request.params.id), delta, request.body?.motivo)
      if (!atualizado) return reply.code(404).send({ erro: 'Componente não encontrado.' })
      return atualizado
    } catch (e) {
      return reply.code(e.statusCode ?? 400).send({ erro: e.message })
    }
  })

  app.delete('/componentes/:id', protegido, async (request, reply) => {
    const removeu = removerComponente(db, Number(request.params.id))
    if (!removeu) return reply.code(404).send({ erro: 'Componente não encontrado.' })
    return reply.code(204).send()
  })

  return app
}
