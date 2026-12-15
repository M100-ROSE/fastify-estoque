import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { buildApp } from '../src/app.js'
import { verificarToken, emitirToken } from '../src/auth.js'

const SEGREDO = 'segredo-de-teste'
let app
let token

before(async () => {
  app = buildApp({ segredo: SEGREDO })
  const login = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { usuario: 'admin', senha: 'm1000senha' },
  })
  assert.equal(login.statusCode, 200)
  token = login.json().token
})

after(async () => {
  await app.close()
})

const auth = () => ({ authorization: `Bearer ${token}` })

describe('saúde e autenticação', () => {
  it('/saude responde ok sem autenticação', async () => {
    const res = await app.inject({ method: 'GET', url: '/saude' })
    assert.equal(res.statusCode, 200)
    assert.equal(res.json().status, 'ok')
  })

  it('rotas protegidas exigem token (401 sem token)', async () => {
    const res = await app.inject({ method: 'GET', url: '/componentes' })
    assert.equal(res.statusCode, 401)
  })

  it('login com senha errada retorna 401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { usuario: 'admin', senha: 'errada' },
    })
    assert.equal(res.statusCode, 401)
  })

  it('token emitido é HS256 válido e expira', () => {
    const payload = verificarToken(token, SEGREDO)
    assert.ok(payload)
    assert.equal(payload.sub, 'admin')
    const expirado = emitirToken({ sub: 'admin' }, SEGREDO, -10)
    assert.equal(verificarToken(expirado, SEGREDO), null)
    assert.equal(verificarToken(token, 'outro-segredo'), null)
  })
})

describe('CRUD de componentes', () => {
  let id

  it('cria um componente e lista com filtro de categoria', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/componentes',
      headers: auth(),
      payload: {
        nome: 'Resistor 220Ω',
        categoria: 'resistores',
        quantidade: 100,
        precoCentavos: 5,
        localizacao: 'Caixa A1',
      },
    })
    assert.equal(res.statusCode, 201)
    id = res.json().id
    assert.ok(Number.isInteger(id))

    const lista = await app.inject({
      method: 'GET',
      url: '/componentes?categoria=resistores',
      headers: auth(),
    })
    assert.equal(lista.statusCode, 200)
    assert.equal(lista.json().componentes.length, 1)
  })

  it('rejeita payload inválido com 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/componentes',
      headers: auth(),
      payload: { nome: '', categoria: 'x', quantidade: -1, precoCentavos: 0 },
    })
    assert.equal(res.statusCode, 400)
  })

  it('movimenta estoque (entrada/saída) e barra saída maior que o estoque', async () => {
    const saida = await app.inject({
      method: 'POST',
      url: `/componentes/${id}/movimentar`,
      headers: auth(),
      payload: { delta: -30 },
    })
    assert.equal(saida.statusCode, 200)
    assert.equal(saida.json().quantidade, 70)

    const excessivo = await app.inject({
      method: 'POST',
      url: `/componentes/${id}/movimentar`,
      headers: auth(),
      payload: { delta: -999 },
    })
    assert.equal(excessivo.statusCode, 400)
  })

  it('resumo do estoque soma itens, unidades e valor', async () => {
    const res = await app.inject({ method: 'GET', url: '/estoque/resumo', headers: auth() })
    assert.equal(res.statusCode, 200)
    const resumo = res.json()
    assert.equal(resumo.itens, 1)
    assert.equal(resumo.unidades, 70)
    assert.equal(resumo.valorCentavos, 70 * 5)
  })

  it('alerta estoque baixo, filtra ?baixo=true e pagina a listagem', async () => {
    const criado = await app.inject({
      method: 'POST',
      url: '/componentes',
      headers: auth(),
      payload: {
        nome: 'Capacitor 10uF',
        categoria: 'capacitores',
        quantidade: 3,
        precoCentavos: 2,
        estoqueMinimo: 10,
      },
    })
    assert.equal(criado.statusCode, 201)
    assert.equal(criado.json().baixoEstoque, true)
    assert.equal(criado.json().estoqueMinimo, 10)

    const baixos = await app.inject({ method: 'GET', url: '/componentes?baixo=true', headers: auth() })
    assert.equal(baixos.statusCode, 200)
    assert.ok(baixos.json().componentes.some((c) => c.nome === 'Capacitor 10uF'))
    assert.ok(baixos.json().componentes.every((c) => c.baixoEstoque))

    const pagina = await app.inject({
      method: 'GET',
      url: '/componentes?limite=1&deslocamento=0',
      headers: auth(),
    })
    assert.equal(pagina.statusCode, 200)
    assert.equal(pagina.json().componentes.length, 1)
    assert.equal(pagina.json().total, 2)
    assert.equal(pagina.json().limite, 1)

    const resumo = await app.inject({ method: 'GET', url: '/estoque/resumo', headers: auth() })
    assert.ok(resumo.json().itensBaixos >= 1)
  })

  it('registra o histórico de movimentações do componente', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/componentes/${id}/movimentacoes`,
      headers: auth(),
    })
    assert.equal(res.statusCode, 200)
    const historico = res.json().movimentacoes
    assert.equal(historico.length, 1)
    assert.equal(historico[0].delta, -30)
    assert.equal(historico[0].quantidadeResultante, 70)
    assert.ok(historico[0].criadoEm)

    const inexistente = await app.inject({
      method: 'GET',
      url: '/componentes/99999/movimentacoes',
      headers: auth(),
    })
    assert.equal(inexistente.statusCode, 404)
  })

  it('resume por categoria e exporta CSV', async () => {
    const categorias = await app.inject({ method: 'GET', url: '/categorias', headers: auth() })
    assert.equal(categorias.statusCode, 200)
    const lista = categorias.json().categorias
    const resistores = lista.find((c) => c.categoria === 'resistores')
    assert.ok(resistores)
    assert.equal(resistores.unidades, 70)
    assert.ok(lista.some((c) => c.categoria === 'capacitores' && c.itensBaixos >= 1))

    const csv = await app.inject({
      method: 'GET',
      url: '/componentes/exportar.csv',
      headers: auth(),
    })
    assert.equal(csv.statusCode, 200)
    assert.match(csv.headers['content-type'], /text\/csv/)
    const corpo = csv.payload.replace(/^﻿/, '')
    const linhas = corpo.split('\n')
    assert.equal(linhas[0], 'id;nome;categoria;quantidade;precoCentavos;estoqueMinimo;localizacao;baixoEstoque')
    assert.ok(linhas.some((l) => l.includes('Resistor 220')))
    assert.ok(linhas.some((l) => l.includes('Capacitor 10uF')))
  })

  it('importa em lote pulando itens inválidos com relatório', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/componentes/importar',
      headers: auth(),
      payload: {
        componentes: [
          { nome: 'LED vermelho', categoria: 'leds', quantidade: 40, precoCentavos: 15 },
          { nome: '', categoria: 'leds', quantidade: 1, precoCentavos: 1 },
          { nome: 'LED azul', categoria: 'leds', quantidade: 25, precoCentavos: 18 },
        ],
      },
    })
    assert.equal(res.statusCode, 201)
    const corpo = res.json()
    assert.equal(corpo.importados, 2)
    assert.equal(corpo.erros.length, 1)
    assert.equal(corpo.erros[0].indice, 1)
    assert.match(corpo.erros[0].erro, /nome/i)

    const leds = await app.inject({
      method: 'GET',
      url: '/componentes?categoria=leds',
      headers: auth(),
    })
    assert.equal(leds.json().total, 2)

    const vazio = await app.inject({
      method: 'POST',
      url: '/componentes/importar',
      headers: auth(),
      payload: { componentes: [] },
    })
    assert.equal(vazio.statusCode, 400)

    const semAuth = await app.inject({
      method: 'GET',
      url: '/componentes/exportar.csv',
    })
    assert.equal(semAuth.statusCode, 401)
  })

  it('atualiza e remove o componente', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: `/componentes/${id}`,
      headers: auth(),
      payload: {
        nome: 'Resistor 220Ω',
        categoria: 'resistores',
        quantidade: 80,
        precoCentavos: 5,
        localizacao: 'Caixa A2',
      },
    })
    assert.equal(put.statusCode, 200)
    assert.equal(put.json().quantidade, 80)

    const del = await app.inject({ method: 'DELETE', url: `/componentes/${id}`, headers: auth() })
    assert.equal(del.statusCode, 204)

    const busca = await app.inject({ method: 'GET', url: `/componentes/${id}`, headers: auth() })
    assert.equal(busca.statusCode, 404)
  })
})
