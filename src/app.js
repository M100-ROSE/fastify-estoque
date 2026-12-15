import Fastify from 'fastify'
import { emitirToken, hashSenha, verificarToken } from './auth.js'
import {
  atualizarComponente,
  buscarComponente,
  criarBanco,
  criarComponente,
  listarComponentesPaginado,
  listarMovimentacoes,
  movimentar,
  removerComponente,
  resumoEstoque,
  validarComponente,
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

  app.get('/componentes/:id/movimentacoes', protegido, async (request, reply) => {
    const componente = buscarComponente(db, Number(request.params.id))
    if (!componente) return reply.code(404).send({ erro: 'Componente não encontrado.' })
    return { movimentacoes: listarMovimentacoes(db, Number(request.params.id)) }
  })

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
      const atualizado = movimentar(db, Number(request.params.id), delta)
      if (!atualizado) return reply.code(404).send({ erro: 'Componente não encontrado.' })
      return atualizado
    } catch (e) {
      return reply.code(400).send({ erro: e.message })
    }
  })

  app.delete('/componentes/:id', protegido, async (request, reply) => {
    const removeu = removerComponente(db, Number(request.params.id))
    if (!removeu) return reply.code(404).send({ erro: 'Componente não encontrado.' })
    return reply.code(204).send()
  })

  return app
}
