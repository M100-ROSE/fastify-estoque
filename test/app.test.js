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
