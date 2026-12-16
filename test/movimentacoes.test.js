import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, it } from 'node:test'
import { buildApp } from '../src/app.js'

const SEGREDO = 'segredo-de-teste-movimentacoes'
let app
let token
let id

before(async () => {
  app = buildApp({ segredo: SEGREDO })
  const login = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { usuario: 'admin', senha: 'm1000senha' },
  })
  assert.equal(login.statusCode, 200)
  token = login.json().token

  const criado = await app.inject({
    method: 'POST',
    url: '/componentes',
    headers: auth(),
    payload: {
      nome: 'Sensor ultrassônico',
      categoria: 'sensores',
      quantidade: 10,
      precoCentavos: 4500,
      estoqueMinimo: 2,
    },
  })
  assert.equal(criado.statusCode, 201)
  id = criado.json().id
})

after(async () => {
  await app.close()
})

const auth = () => ({ authorization: `Bearer ${token}` })
const hoje = () => new Date().toISOString().slice(0, 10)
const mesAtual = () => new Date().toISOString().slice(0, 7)

async function saldo() {
  const res = await app.inject({ method: 'GET', url: `/componentes/${id}`, headers: auth() })
  assert.equal(res.statusCode, 200)
  return res.json().quantidade
}

async function historico() {
  const res = await app.inject({ method: 'GET', url: `/componentes/${id}/movimentacoes`, headers: auth() })
  assert.equal(res.statusCode, 200)
  return res.json().movimentacoes
}

describe('movimentações de estoque (tipo/quantidade/motivo)', () => {
  it('entrada soma ao estoque e retorna a movimentação criada (201)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/componentes/${id}/movimentacoes`,
      headers: auth(),
      payload: { tipo: 'entrada', quantidade: 5, motivo: 'Compra do fornecedor' },
    })
    assert.equal(res.statusCode, 201)
    const corpo = res.json()
    assert.equal(corpo.tipo, 'entrada')
    assert.equal(corpo.quantidade, 5)
    assert.equal(corpo.motivo, 'Compra do fornecedor')
    assert.equal(corpo.itemId, id)
    assert.equal(corpo.componenteId, id)
    assert.equal(corpo.delta, 5)
    assert.equal(corpo.quantidadeResultante, 15)
    assert.ok(corpo.criadoEm)
    assert.equal(corpo.item.quantidade, 15)
    assert.equal(await saldo(), 15)
  })

  it('saída válida subtrai (também pelo alias /itens) e a listagem vem em ordem desc', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/itens/${id}/movimentacoes`,
      headers: auth(),
      payload: { tipo: 'saida', quantidade: 4, motivo: 'Montagem do drone LITO' },
    })
    assert.equal(res.statusCode, 201)
    assert.equal(res.json().tipo, 'saida')
    assert.equal(res.json().delta, -4)
    assert.equal(res.json().quantidadeResultante, 11)
    assert.equal(await saldo(), 11)

    const lista = await app.inject({ method: 'GET', url: `/itens/${id}/movimentacoes`, headers: auth() })
    assert.equal(lista.statusCode, 200)
    const movimentacoes = lista.json().movimentacoes
    assert.equal(movimentacoes.length, 2)
    // Desc: a mais recente (saída) primeiro.
    assert.equal(movimentacoes[0].tipo, 'saida')
    assert.equal(movimentacoes[0].motivo, 'Montagem do drone LITO')
    assert.ok(movimentacoes[0].id > movimentacoes[1].id)
    assert.equal(movimentacoes[1].tipo, 'entrada')
  })

  it('saída maior que o estoque falha com 422 e deixa saldo e histórico intactos', async () => {
    const antes = await historico()
    const res = await app.inject({
      method: 'POST',
      url: `/componentes/${id}/movimentacoes`,
      headers: auth(),
      payload: { tipo: 'saida', quantidade: 999 },
    })
    assert.equal(res.statusCode, 422)
    assert.match(res.json().erro, /Estoque insuficiente/)
    assert.equal(await saldo(), 11)
    assert.equal((await historico()).length, antes.length)
  })

  it('rejeita tipo inválido e quantidade não positiva com 400', async () => {
    for (const payload of [
      { tipo: 'ajuste', quantidade: 1 },
      { tipo: 'entrada', quantidade: 0 },
      { tipo: 'entrada', quantidade: -3 },
      { tipo: 'saida', quantidade: 1.5 },
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: `/componentes/${id}/movimentacoes`,
        headers: auth(),
        payload,
      })
      assert.equal(res.statusCode, 400, JSON.stringify(payload))
      assert.ok(res.json().erro)
    }
    assert.equal(await saldo(), 11)
  })

  it('item inexistente retorna 404 ao listar e ao movimentar', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/componentes/99999/movimentacoes',
      headers: auth(),
      payload: { tipo: 'entrada', quantidade: 1 },
    })
    assert.equal(post.statusCode, 404)

    const postItens = await app.inject({
      method: 'POST',
      url: '/itens/99999/movimentacoes',
      headers: auth(),
      payload: { tipo: 'entrada', quantidade: 1 },
    })
    assert.equal(postItens.statusCode, 404)

    const get = await app.inject({ method: 'GET', url: '/itens/99999/movimentacoes', headers: auth() })
    assert.equal(get.statusCode, 404)
  })

  it('exige autenticação nas novas rotas (401 sem token)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/componentes/${id}/movimentacoes`,
      payload: { tipo: 'entrada', quantidade: 1 },
    })
    assert.equal(res.statusCode, 401)
    const global = await app.inject({ method: 'GET', url: '/movimentacoes' })
    assert.equal(global.statusCode, 401)
  })

  it('GET /movimentacoes global filtra por tipo e por período de/ate', async () => {
    const entradas = await app.inject({ method: 'GET', url: '/movimentacoes?tipo=entrada', headers: auth() })
    assert.equal(entradas.statusCode, 200)
    assert.ok(entradas.json().movimentacoes.length >= 1)
    assert.ok(entradas.json().movimentacoes.every((m) => m.tipo === 'entrada'))
    // Ordem desc (com um só lançamento até aqui, primeiro = último).
    const ids = entradas.json().movimentacoes.map((m) => m.id)
    assert.deepEqual(ids, [...ids].sort((a, b) => b - a))

    const saidas = await app.inject({ method: 'GET', url: '/movimentacoes?tipo=saida', headers: auth() })
    assert.ok(saidas.json().movimentacoes.every((m) => m.tipo === 'saida'))
    assert.ok(saidas.json().movimentacoes.some((m) => m.itemId === id && m.quantidade === 4))

    // Dia de hoje (de = ate = data) cobre o dia inteiro.
    const deHoje = await app.inject({
      method: 'GET',
      url: `/movimentacoes?de=${hoje()}&ate=${hoje()}`,
      headers: auth(),
    })
    assert.equal(deHoje.statusCode, 200)
    assert.ok(deHoje.json().movimentacoes.some((m) => m.itemId === id))

    const futuro = await app.inject({ method: 'GET', url: '/movimentacoes?de=2099-01-01&ate=2099-01-31', headers: auth() })
    assert.equal(futuro.json().movimentacoes.length, 0)

    const tipoInvalido = await app.inject({ method: 'GET', url: '/movimentacoes?tipo=foo', headers: auth() })
    assert.equal(tipoInvalido.statusCode, 400)

    const dataInvalida = await app.inject({ method: 'GET', url: '/movimentacoes?de=abc', headers: auth() })
    assert.equal(dataInvalida.statusCode, 400)

    const periodoInvertido = await app.inject({
      method: 'GET',
      url: '/movimentacoes?de=2099-02-01&ate=2099-01-01',
      headers: auth(),
    })
    assert.equal(periodoInvertido.statusCode, 400)
  })

  it('PUT continua editando a quantidade, reflete no saldo e registra ajuste no histórico', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: `/componentes/${id}`,
      headers: auth(),
      payload: {
        nome: 'Sensor ultrassônico',
        categoria: 'sensores',
        quantidade: 20,
        precoCentavos: 4500,
        estoqueMinimo: 2,
      },
    })
    assert.equal(put.statusCode, 200)
    assert.equal(put.json().quantidade, 20)

    const historicoAposPut = await historico()
    const ajuste = historicoAposPut[0]
    assert.equal(ajuste.tipo, 'entrada')
    assert.equal(ajuste.quantidade, 9)
    assert.equal(ajuste.quantidadeResultante, 20)
    assert.equal(ajuste.motivo, 'Ajuste manual via PUT')

    // Saída maior que o saldo vindo do PUT continua barrada...
    const excessiva = await app.inject({
      method: 'POST',
      url: `/componentes/${id}/movimentacoes`,
      headers: auth(),
      payload: { tipo: 'saida', quantidade: 25 },
    })
    assert.equal(excessiva.statusCode, 422)
    assert.equal(await saldo(), 20)

    // ...e a saída válida parte do saldo atual (20), não do anterior.
    const saida = await app.inject({
      method: 'POST',
      url: `/componentes/${id}/movimentacoes`,
      headers: auth(),
      payload: { tipo: 'saida', quantidade: 15, motivo: 'Reposição de bancada' },
    })
    assert.equal(saida.statusCode, 201)
    assert.equal(saida.json().quantidadeResultante, 5)
    assert.equal(await saldo(), 5)
  })

  it('endpoint legado POST /componentes/:id/movimentar continua funcionando (com motivo)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/componentes/${id}/movimentar`,
      headers: auth(),
      payload: { delta: 5, motivo: 'Achado no inventário' },
    })
    assert.equal(res.statusCode, 200)
    assert.equal(res.json().quantidade, 10)

    const [ultima] = await historico()
    assert.equal(ultima.tipo, 'entrada')
    assert.equal(ultima.quantidade, 5)
    assert.equal(ultima.motivo, 'Achado no inventário')
  })

  it('GET /resumo/movimentacoes totaliza por tipo e por item no mês; /estoque/resumo inclui o mês', async () => {
    // Total esperado a partir da lista global (todas as movimentações são deste mês).
    const global = await app.inject({ method: 'GET', url: '/movimentacoes', headers: auth() })
    const todas = global.json().movimentacoes
    const soma = (tipo) => todas.filter((m) => m.tipo === tipo).reduce((acc, m) => acc + m.quantidade, 0)

    const res = await app.inject({
      method: 'GET',
      url: `/resumo/movimentacoes?mes=${mesAtual()}`,
      headers: auth(),
    })
    assert.equal(res.statusCode, 200)
    const resumo = res.json()
    assert.equal(resumo.mes, mesAtual())
    assert.equal(resumo.entradas, soma('entrada'))
    assert.equal(resumo.saidas, soma('saida'))
    assert.equal(resumo.totalEntradas, resumo.entradas)
    assert.equal(resumo.totalSaidas, resumo.saidas)
    assert.equal(resumo.porTipo.find((t) => t.tipo === 'entrada').quantidade, soma('entrada'))
    assert.equal(resumo.porTipo.find((t) => t.tipo === 'saida').quantidade, soma('saida'))

    const doItem = resumo.porItem.find((i) => i.itemId === id)
    assert.ok(doItem)
    assert.equal(doItem.nome, 'Sensor ultrassônico')
    assert.equal(doItem.entradas, soma('entrada'))
    assert.equal(doItem.saidas, soma('saida'))

    const padrao = await app.inject({ method: 'GET', url: '/resumo/movimentacoes', headers: auth() })
    assert.equal(padrao.statusCode, 200)
    assert.equal(padrao.json().mes, mesAtual())

    const mesVazio = await app.inject({ method: 'GET', url: '/resumo/movimentacoes?mes=2000-01', headers: auth() })
    assert.equal(mesVazio.json().entradas, 0)
    assert.equal(mesVazio.json().porItem.length, 0)

    const invalido = await app.inject({ method: 'GET', url: '/resumo/movimentacoes?mes=2026-13', headers: auth() })
    assert.equal(invalido.statusCode, 400)

    const estoqueResumo = await app.inject({ method: 'GET', url: '/estoque/resumo', headers: auth() })
    assert.equal(estoqueResumo.json().entradasMes, soma('entrada'))
    assert.equal(estoqueResumo.json().saidasMes, soma('saida'))
    assert.equal(estoqueResumo.json().movimentacoesMes.mes, mesAtual())
  })
})

describe('migração de banco antigo (movimentações só com delta)', () => {
  it('preenche tipo/quantidade/motivo a partir do delta e volta a movimentar', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'estoque-mig-'))
    const caminho = join(dir, 'antigo.db')
    const legado = new DatabaseSync(caminho)
    legado.exec(`
      CREATE TABLE componentes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL, categoria TEXT NOT NULL,
        quantidade INTEGER NOT NULL DEFAULT 0,
        preco_centavos INTEGER NOT NULL DEFAULT 0,
        localizacao TEXT NOT NULL DEFAULT '',
        estoque_minimo INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE movimentacoes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        componente_id INTEGER NOT NULL, delta INTEGER NOT NULL,
        quantidade_resultante INTEGER NOT NULL, criado_em TEXT NOT NULL
      );
      CREATE TABLE usuarios (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        usuario TEXT NOT NULL UNIQUE, senha_hash TEXT NOT NULL
      );
      INSERT INTO componentes (id, nome, categoria, quantidade, preco_centavos)
        VALUES (1, 'Placa antiga', 'placas', 7, 100);
      INSERT INTO movimentacoes (componente_id, delta, quantidade_resultante, criado_em)
        VALUES (1, -3, 7, '2026-01-10T12:00:00.000Z');
    `)
    legado.close()

    const appAntigo = buildApp({ caminhoBanco: caminho, segredo: SEGREDO })
    try {
      const login = await appAntigo.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { usuario: 'admin', senha: 'm1000senha' },
      })
      const cab = { authorization: `Bearer ${login.json().token}` }

      const historico = await appAntigo.inject({ method: 'GET', url: '/componentes/1/movimentacoes', headers: cab })
      assert.equal(historico.statusCode, 200)
      const [antiga] = historico.json().movimentacoes
      assert.equal(antiga.tipo, 'saida')
      assert.equal(antiga.quantidade, 3)
      assert.equal(antiga.delta, -3)
      assert.equal(antiga.motivo, '')

      const filtradas = await appAntigo.inject({ method: 'GET', url: '/movimentacoes?tipo=saida', headers: cab })
      assert.equal(filtradas.json().movimentacoes.length, 1)

      const entrada = await appAntigo.inject({
        method: 'POST',
        url: '/itens/1/movimentacoes',
        headers: cab,
        payload: { tipo: 'entrada', quantidade: 2 },
      })
      assert.equal(entrada.statusCode, 201)
      assert.equal(entrada.json().quantidadeResultante, 9)
    } finally {
      await appAntigo.close()
      appAntigo.db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
